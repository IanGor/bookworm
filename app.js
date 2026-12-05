import { addBook, bookFile, books, saveBook } from './db.js';

const byId = id => document.getElementById(id);
const library = byId('library');
const reader = byId('reader');
const paper = byId('paper');
const canvas = byId('page');
const context = canvas.getContext('2d', { alpha: false });
const fileInput = byId('files');
const status = byId('status');
let active;
let image;
let worker;
let busy = false;
let fontSize = Number(localStorage.getItem('bookworm-font-size')) || 22;
let dark = (localStorage.getItem('bookworm-dark') ?? 'false') === 'true';
let sequence = 0;

function showStatus(message = '') {
  status.textContent = message;
  status.hidden = !message;
}

function syncButtons() {
  for (const button of document.querySelectorAll('button')) button.disabled = busy;
  byId('prev').disabled = busy || !image || image.page === 0;
  byId('next').disabled = busy || !image || image.page + 1 >= image.count;
}

async function run(action, message) {
  if (busy) return;
  busy = true;
  syncButtons();
  showStatus(message);
  try {
    await action();
    showStatus();
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error));
  } finally {
    busy = false;
    syncButtons();
  }
}

function call(action, args, transfers = []) {
  worker ??= new Worker('./worker.js', { type: 'module' });
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const onMessage = event => {
      if (event.data.id !== id) return;
      cleanup();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.value);
    };
    const onError = () => {
      cleanup();
      worker.terminate();
      worker = undefined;
      reject(new Error('Не удалось запустить движок читалки.'));
    };
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ id, action, args }, transfers);
  });
}

function geometry() {
  const scale = Math.min(devicePixelRatio || 1, 2);
  return {
    width: Math.max(300, Math.min(2400, Math.round(paper.clientWidth * scale))),
    height: Math.max(320, Math.min(3200, Math.round(paper.clientHeight * scale))),
    size: fontSize * scale,
  };
}

function updateTheme() {
  document.documentElement.toggleAttribute('data-dark', dark);
  byId('theme').setAttribute('aria-pressed', String(dark));
  document.querySelector('meta[name=theme-color]').content = dark ? '#201f1b' : '#f7f3eb';
}

function cover(book) {
  const tile = document.createElement('span');
  tile.className = 'cover';
  tile.dataset.palette = parseInt(book.id.slice(0, 2), 16) % 6;
  tile.setAttribute('aria-hidden', 'true');
  const title = document.createElement('span');
  title.className = 'cover-title';
  title.textContent = book.title;
  const author = document.createElement('span');
  author.className = 'cover-author';
  author.textContent = book.author;
  tile.append(title, author);
  return tile;
}

function bookButton(book, resume = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.disabled = busy;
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
  details.append(title, author);
  if (book.percent) {
    const progress = document.createElement('small');
    progress.className = 'book-progress';
    progress.textContent = book.percent + '%';
    details.append(progress);
  }
  button.append(cover(book), details);
  button.onclick = () => run(() => openBook(book), 'Открываем книгу…');
  return button;
}

async function listBooks() {
  const records = (await books()).sort((a, b) => b.lastOpened - a.lastOpened);
  const items = records.map(book => {
    const item = document.createElement('li');
    item.append(bookButton(book));
    return item;
  });
  const current = records.find(book => book.percent > 0 && book.percent < 100);
  const resume = byId('resume');
  resume.replaceChildren(...(current ? [bookButton(current, true)] : []));
  resume.hidden = !current;
  byId('books').replaceChildren(...items);
  byId('empty').hidden = records.length > 0;
}

function showReaderControls(visible) {
  reader.toggleAttribute('data-immersive', !visible);
  for (const id of ['reader-header', 'reader-footer']) byId(id).inert = !visible;
  if (!visible) paper.focus({ preventScroll: true });
}

function toggleReaderControls() {
  if (active && !busy) showReaderControls(reader.hasAttribute('data-immersive'));
}

async function paint(frame, savePosition = true) {
  image = { ...frame, pixels: undefined };
  canvas.width = frame.width;
  canvas.height = frame.height;
  context.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels.buffer), frame.width, frame.height), 0, 0);
  byId('progress').textContent = (frame.page + 1) + ' / ' + frame.count;
  canvas.setAttribute('aria-label', 'Страница ' + (frame.page + 1) + ' из ' + frame.count);
  if (!savePosition) return;
  active.position = frame.position;
  active.percent = Math.round((frame.page + 1) * 100 / frame.count);
  active.lastOpened = Date.now();
  await saveBook(active);
}

async function openBook(book) {
  const stored = await bookFile(book.id);
  if (!stored) throw new Error('Файл книги отсутствует в библиотеке.');
  const file = await stored.arrayBuffer();
  library.hidden = true;
  reader.hidden = false;
  showReaderControls(true);
  canvas.hidden = true;
  byId('book-title').textContent = book.title;
  byId('progress').textContent = '';
  try {
    const { image: frame } = await call('open', { file, geometry: geometry(), position: book.position, dark }, [file]);
    active = book;
    await paint(frame, false);
    active.lastOpened = Date.now();
    await saveBook(active);
    canvas.hidden = false;
    paper.focus({ preventScroll: true });
  } catch (error) {
    active = undefined;
    reader.hidden = true;
    library.hidden = false;
    throw error;
  }
}

async function importBooks(files) {
  const existing = new Set((await books()).map(book => book.id));
  const failures = [];
  for (const original of files) {
    try {
      if (original.size > 64 * 1024 * 1024) throw new Error('файл больше 64 МБ');
      const file = await original.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', file));
      const id = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
      if (existing.has(id)) continue;
      const { title, author } = await call('open', {
        file, geometry: { width: 720, height: 900, size: 22 },
      }, [file]);
      await addBook({
        id, title: title.trim() || original.name, author, position: [0, 0],
        percent: 0, lastOpened: Date.now(),
      }, original);
      existing.add(id);
    } catch (error) {
      failures.push(original.name + ' — ' + (error.message ?? error));
    }
  }
  await listBooks();
  if (failures.length) throw new Error(failures.join(' · '));
}

function turn(delta) {
  if (!active || !image || busy) return;
  const page = image.page + delta;
  if (page < 0 || page >= image.count) return;
  void run(async () => paint(await call('page', { page, dark })));
}

function resize() {
  const next = geometry();
  if (!active || !image) return;
  const position = active.position;
  return call('resize', { geometry: next, position, dark }).then(frame => paint(frame, false));
}

function changeFont(delta) {
  if (!active || busy) return;
  const previous = fontSize;
  const next = Math.max(16, Math.min(46, fontSize + delta));
  if (next === previous) return;
  void run(async () => {
    fontSize = next;
    try {
      await resize();
      localStorage.setItem('bookworm-font-size', String(fontSize));
    } catch (error) {
      fontSize = previous;
      throw error;
    }
  }, 'Перевёрстываем страницы…');
}

byId('import').onclick = () => { if (!busy) fileInput.click(); };
fileInput.onchange = () => {
  const files = Array.from(fileInput.files);
  fileInput.value = '';
  if (files.length) void run(() => importBooks(files), 'Добавляем книги…');
};
byId('back').onclick = () => void run(async () => {
  active = undefined;
  image = undefined;
  worker?.terminate();
  worker = undefined;
  reader.hidden = true;
  library.hidden = false;
  await listBooks();
});
byId('prev').onclick = () => turn(-1);
byId('next').onclick = () => turn(1);
byId('smaller').onclick = () => changeFont(-2);
byId('larger').onclick = () => changeFont(2);
byId('theme').onclick = () => void run(async () => {
  dark = !dark;
  updateTheme();
  localStorage.setItem('bookworm-dark', String(dark));
  if (image) await paint(await call('page', { page: image.page, dark }), false);
});
document.addEventListener('keydown', event => {
  if (!active || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Escape' || (event.key === 'Enter' && event.target === paper)) {
    event.preventDefault();
    toggleReaderControls();
    return;
  }
  const step = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 }[event.key];
  if (!step && (event.key !== ' ' || event.target instanceof HTMLButtonElement)) return;
  event.preventDefault();
  turn(step || (event.shiftKey ? -1 : 1));
});
let start;
paper.addEventListener('pointerdown', event => {
  if (event.isPrimary) start = [event.clientX, event.clientY];
});
paper.addEventListener('pointercancel', () => { start = undefined; });
paper.addEventListener('pointerup', event => {
  if (!start || !event.isPrimary) return;
  const dx = event.clientX - start[0];
  const dy = event.clientY - start[1];
  start = undefined;
  if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy)) turn(dx < 0 ? 1 : -1);
  else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) toggleReaderControls();
});
let resizeTimer;
function scheduleResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!active || !image) return;
    if (busy) return scheduleResize();
    const next = geometry();
    if (image.width !== next.width || image.height !== next.height) {
      void run(resize, 'Перевёрстываем страницы…');
    }
  }, 200);
}
new ResizeObserver(scheduleResize).observe(paper);
window.addEventListener('resize', scheduleResize);
updateTheme();
void run(listBooks);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    showStatus('Не удалось подготовить приложение для запуска офлайн.');
  });
}
