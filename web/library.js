import { addBook, books, deleteBook, saveBook } from './db.js';

const byId = id => document.getElementById(id);
const info = byId('book-info');
let edit;
let requests;
let objectUrls = [];
let open;
let run;

function cover(book) {
  const tile = document.createElement('span');
  tile.className = 'cover';
  tile.dataset.palette = parseInt(book.id.slice(0, 2), 16) % 6;
  tile.setAttribute('aria-hidden', 'true');
  if (book.cover instanceof Blob) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = URL.createObjectURL(book.cover);
    objectUrls.push(image.src);
    tile.append(image);
    return tile;
  }
  for (const [part, text] of [['title', book.title], ['author', book.author]]) {
    const line = document.createElement('span');
    line.className = 'cover-' + part;
    line.textContent = text;
    tile.append(line);
  }
  return tile;
}

function bookButton(book, resume = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = resume ? 'resume-book' : 'book';
  const details = document.createElement('span');
  details.className = 'book-details';
  if (resume) {
    const label = document.createElement('span');
    label.className = 'resume-label';
    label.textContent = 'Продолжить чтение';
    details.append(label);
  }
  const title = document.createElement('strong');
  title.textContent = book.title;
  const author = document.createElement('small');
  author.textContent = book.author;
  const progress = document.createElement('small');
  progress.className = 'book-progress';
  progress.textContent = [book.percent ? book.percent + '%' : 'Новая', book.finished ? 'Прочитано' : ''].filter(Boolean).join(' · ');
  details.append(title, author, progress);
  button.append(cover(book), details);
  button.onclick = () => run(() => open(book), 'Открываем книгу…');
  button.oncontextmenu = event => {
    event.preventDefault();
    showInfo(book);
  };
  return button;
}

export async function listBooks() {
  const records = (await books()).sort((a, b) => b.lastOpened - a.lastOpened);
  const visible = byId('filter').checked ? records.filter(book => !book.finished) : records;
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls = [];
  const items = visible.map(book => {
    const item = document.createElement('li');
    const actions = document.createElement('button');
    actions.type = 'button';
    actions.className = 'book-actions';
    actions.textContent = '⋯';
    actions.setAttribute('aria-label', 'Сведения о книге «' + book.title + '»');
    actions.onclick = () => showInfo(book);
    item.append(bookButton(book), actions);
    return item;
  });
  const current = visible.find(book => book.percent > 0 && book.percent < 100 && !book.finished);
  const resume = byId('resume');
  resume.replaceChildren(...(current ? [bookButton(current, true)] : []));
  resume.hidden = !current;
  byId('books').replaceChildren(...items);
  byId('empty').hidden = visible.length > 0;
  byId('empty').querySelector('p').textContent = records.length ? 'Все книги скрыты фильтром' : 'Пока нет книг';
  byId('empty').querySelector('small').hidden = records.length > 0;
  byId('filter-row').hidden = records.length === 0;
}

export async function importBooks(files, read) {
  const existing = new Set((await books()).map(book => book.id));
  const failures = [];
  const added = [];
  for (const original of files) {
    try {
      if (original.size > 64 * 1024 * 1024) throw new Error('файл больше 64 МБ');
      const file = await original.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', file));
      const id = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
      if (existing.has(id)) continue;
      const metadata = await read(file);
      const title = metadata.title.trim() || original.name;
      const author = metadata.author;
      const book = { id, title, author, sourceTitle: title, sourceAuthor: author, position: [0, 0],
        percent: 0, lastOpened: Date.now() };
      await addBook(book, original);
      added.push(book);
      existing.add(id);
    } catch (error) {
      failures.push(original.name + ' — ' + (error.message ?? error));
    }
  }
  await listBooks();
  if (failures.length) throw new Error(failures.join(' · '));
  if (files.length === 1 && added.length === 1) await open(added[0]);
}

function infoStatus(message = '') {
  byId('info-status').hidden = !message;
  byId('info-status').textContent = message;
}

function showInfo(book) {
  if (info.open) return;
  edit = { ...book, sourceTitle: book.sourceTitle ?? book.title, sourceAuthor: book.sourceAuthor ?? book.author };
  byId('info-title').value = book.title;
  byId('info-author').value = book.author;
  byId('info-finished').checked = Boolean(book.finished);
  byId('info-results').replaceChildren();
  infoStatus();
  info.returnValue = 'cancel';
  info.showModal();
}

async function metadata(query, signal) {
  try {
    const google = await fetch('https://www.googleapis.com/books/v1/volumes?maxResults=8&q=' + encodeURIComponent(query), { signal });
    if (google.ok) {
      const result = await google.json();
      const matches = (result.items ?? []).map(({ volumeInfo: item }) => ({
        title: item.title,
        author: (item.authors ?? []).join(', '),
        cover: item.imageLinks?.thumbnail?.replace(/^http:/, 'https:'),
      })).filter(item => item.title);
      if (matches.length) return matches;
    }
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const library = await fetch('https://openlibrary.org/search.json?limit=8&fields=title,author_name,cover_i&q=' + encodeURIComponent(query), { signal });
  if (!library.ok) throw new Error('Поиск недоступен. Попробуйте позже.');
  const result = await library.json();
  return (result.docs ?? []).map(item => ({
    title: item.title,
    author: (item.author_name ?? []).join(', '),
    cover: item.cover_i && 'https://covers.openlibrary.org/b/id/' + item.cover_i + '-M.jpg',
  })).filter(item => item.title);
}

async function searchInfo() {
  const query = [byId('info-title').value.trim(), byId('info-author').value.trim()].filter(Boolean).join(' ');
  if (!query) return infoStatus('Введите название или автора.');
  requests?.abort();
  requests = new AbortController();
  const { signal } = requests;
  const results = byId('info-results');
  results.replaceChildren();
  infoStatus('Ищем…');
  try {
    const matches = await metadata(query, signal);
    if (signal.aborted) return;
    infoStatus(matches.length ? '' : 'Совпадений нет.');
    results.replaceChildren(...matches.map(match => {
      const item = document.createElement('li');
      const option = document.createElement('button');
      option.type = 'button';
      option.textContent = [match.title, match.author].filter(Boolean).join(' · ');
      option.onclick = async () => {
        byId('info-title').value = match.title;
        byId('info-author').value = match.author;
        results.replaceChildren();
        if (!match.cover) return;
        const save = info.querySelector('[value=save]');
        save.disabled = true;
        infoStatus('Загружаем обложку…');
        try {
          const response = await fetch(match.cover, { signal });
          const image = await response.blob();
          if (!response.ok || !/^image\/(jpeg|png|webp|gif)$/.test(image.type) || image.size > 4_000_000) {
            throw new Error('Не удалось скачать обложку.');
          }
          if (!signal.aborted) {
            edit.cover = image;
            infoStatus();
          }
        } catch {
          if (!signal.aborted) infoStatus('Название и автор подставлены. Обложка недоступна.');
        } finally {
          save.disabled = false;
        }
      };
      item.append(option);
      return item;
    }));
  } catch {
    if (!signal.aborted) infoStatus('Поиск недоступен. Проверьте подключение.');
  }
}

export function setupLibrary(openBook, runAction) {
  open = openBook;
  run = runAction;
  byId('filter').checked = localStorage.getItem('bookworm-filter') === 'true';
  byId('filter').onchange = () => {
    localStorage.setItem('bookworm-filter', byId('filter').checked);
    void run(listBooks);
  };
  byId('info-search').onclick = () => void searchInfo();
  byId('info-reset').onclick = () => {
    byId('info-title').value = edit.sourceTitle;
    byId('info-author').value = edit.sourceAuthor;
    delete edit.cover;
  };
  byId('info-delete').onclick = () => {
    if (confirm('Удалить «' + edit.title + '» из этой библиотеки?')) info.close('delete');
  };
  info.onclose = () => {
    requests?.abort();
    if (info.returnValue === 'save') {
      edit.title = byId('info-title').value.trim() || edit.sourceTitle;
      edit.author = byId('info-author').value.trim();
      edit.finished = byId('info-finished').checked;
      void run(async () => { await saveBook(edit); await listBooks(); });
    } else if (info.returnValue === 'delete') {
      void run(async () => { await deleteBook(edit.id); await listBooks(); });
    }
  };
}
