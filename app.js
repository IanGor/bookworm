import { bookFile, customFonts, latestReport, saveBook, saveFonts, saveReport } from './db.js';
import { importBooks, listBooks, setupLibrary } from './library.js';

const byId = id => document.getElementById(id);
const library = byId('library');
const reader = byId('reader');
const paper = byId('paper');
const canvas = byId('page');
const context = canvas.getContext('2d', { alpha: false });
const fileInput = byId('files');
const status = byId('status');
const settingsDialog = byId('settings');
const readerDialog = byId('reader-dialog');
const mediaTheme = matchMedia('(prefers-color-scheme: dark)');
const storedTheme = localStorage.getItem('bookworm-dark');
const defaults = {
  font: 'PT Serif', size: Number(localStorage.getItem('bookworm-font-size')) || 22,
  columns: 1, scroll: false, theme: storedTheme === null ? 'auto' : storedTheme === 'true' ? 'night' : 'day',
  bionic: false, brightness: 100,
};
const settings = { ...defaults, ...JSON.parse(localStorage.getItem('bookworm-settings') ?? '{}') };
const builtIn = ['PT Serif', 'PT Sans', 'Charis SIL', 'Literata'];
let ownFonts = [];
let lastReport;
let active;
let image;
let worker;
let busy = false;
let sequence = 0;
let TOC = [];
let selection;
let wholeText;
let cells = [];
let pointer;
let scrollTarget;
let resizeTimer;

const dark = () => settings.theme === 'night' || (settings.theme === 'auto' && mediaTheme.matches);

function showStatus(message = '') {
  status.textContent = message;
  status.hidden = !message;
}

async function run(action, message) {
  if (busy) return;
  busy = true;
  showStatus(message);
  try {
    await action();
    showStatus();
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error));
  } finally {
    busy = false;
    if (scrollTarget !== undefined && active && image?.scroll) {
      const target = scrollTarget;
      scrollTarget = undefined;
      go(target);
    }
  }
}

function call(action, args, transfers = []) {
  worker ??= new Worker('./worker.js', { type: 'module' });
  const instance = worker;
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
      instance.terminate();
      if (worker === instance) worker = undefined;
      reject(new Error('Не удалось запустить движок читалки.'));
    };
    const cleanup = () => {
      instance.removeEventListener('message', onMessage);
      instance.removeEventListener('error', onError);
    };
    instance.addEventListener('message', onMessage);
    instance.addEventListener('error', onError);
    instance.postMessage({ id, action, args }, transfers);
  });
}

function geometry() {
  const scale = Math.min(devicePixelRatio || 1, 2);
  const own = ownFonts.find(font => font.id === settings.font);
  return {
    width: Math.max(120, Math.min(2400, Math.floor(paper.clientWidth * scale / settings.columns))),
    height: Math.max(260, Math.min(3200, Math.round(paper.clientHeight * scale))),
    size: settings.size * scale,
    columns: settings.columns,
    family: own?.id ?? (builtIn.includes(settings.font) ? settings.font : defaults.font),
    custom: own?.faces.map(bytes => new Uint8Array(bytes)),
    bionic: settings.bionic,
    scroll: settings.scroll,
    top: 0,
  };
}

function updateAppearance() {
  document.documentElement.toggleAttribute('data-dark', dark());
  document.querySelector('meta[name=theme-color]').content = dark() ? '#201f1b' : '#f7f3eb';
  paper.style.setProperty('--reading-brightness', settings.brightness / 100);
}

function showControls(visible) {
  reader.toggleAttribute('data-immersive', !visible);
  for (const id of ['reader-header', 'reader-footer']) byId(id).inert = !visible;
  if (!visible) paper.focus({ preventScroll: true });
}

function toggleControls() {
  showControls(reader.hasAttribute('data-immersive'));
}

function setToc(raw) {
  TOC = raw.split('\n').filter(Boolean).map(line => {
    const [level, page, title] = line.split('\t');
    return { level: Number(level), page: Number(page), title };
  });
  byId('toc-button').disabled = TOC.length === 0;
}

async function paint(frame, persist = true) {
  const { width, height, parts } = frame;
  canvas.width = width * parts.length;
  canvas.height = height;
  context.fillStyle = dark() ? '#181715' : '#faf9f5';
  context.fillRect(0, 0, canvas.width, canvas.height);
  parts.forEach((column, i) => {
    for (const tile of column) {
      context.putImageData(new ImageData(new Uint8ClampedArray(tile.pixels.buffer), width, tile.height), i * width, tile.y);
      delete tile.pixels;
    }
  });
  image = frame;
  const percent = Math.min(100, Math.round(frame.end * 100 / frame.count));
  byId('progress').textContent = [percent + '%', frame.time].filter(Boolean).join(' · ');
  byId('scrubber').max = frame.limit;
  byId('scrubber').value = frame.location;
  canvas.setAttribute('aria-label', frame.scroll ? 'Прочитано ' + percent + '%' :
    'Страница ' + (frame.location + 1) + ' из ' + frame.count);
  if (selection) await refreshSelection();
  if (persist) {
    active.position = frame.position;
    active.percent = Math.max(1, percent);
    active.lastOpened = Date.now();
    await saveBook(active);
  }
}

async function openBook(book) {
  const stored = await bookFile(book.id);
  if (!stored) throw new Error('Файл книги отсутствует в библиотеке.');
  const file = await stored.arrayBuffer();
  library.hidden = true;
  reader.hidden = false;
  showControls(false);
  canvas.hidden = true;
  byId('book-title').textContent = book.title;
  try {
    const opened = await call('open', { file, geometry: geometry(), position: book.position, dark: dark() }, [file]);
    active = book;
    setToc(opened.toc);
    await paint(opened.image, false);
    active.lastOpened = Date.now();
    active.percent ||= 1;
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

async function repaginate() {
  if (!active || !image) return;
  const value = await call('resize', { geometry: geometry(), position: active.position, dark: dark() });
  setToc(value.toc);
  await paint(value.image, false);
}

function go(location) {
  if (!active || !image) return;
  if (busy) {
    if (image.scroll) scrollTarget = location;
    return;
  }
  location = Math.max(0, Math.min(image.limit, Math.round(location)));
  if (location === image.location) return;
  void run(async () => paint(await call('page', { location, dark: dark() })));
}

function turn(delta) {
  if (!image) return;
  if (delta > 0 && image.end >= image.count) return;
  const distance = image.stride * image.parts.length;
  go((scrollTarget ?? image.location) + delta * distance);
}

function saveSettings() {
  localStorage.setItem('bookworm-settings', JSON.stringify(settings));
}

function showSettings() {
  if (busy || settingsDialog.open) return;
  const font = byId('font');
  font.replaceChildren(...[
    ...builtIn.map(name => new Option(name, name)),
    ...ownFonts.map(item => new Option(item.name, item.id)),
  ]);
  font.value = settings.font;
  byId('font-size').value = settings.size;
  byId('columns').value = settings.columns;
  byId('scroll').value = settings.scroll;
  byId('theme').value = settings.theme;
  byId('bionic').checked = settings.bionic;
  byId('brightness').value = settings.brightness;
  byId('recent-report').hidden = !lastReport;
  settingsDialog.showModal();
}

async function applySettings() {
  const previous = { ...settings };
  Object.assign(settings, {
    font: byId('font').value || settings.font,
    size: Number(byId('font-size').value),
    columns: Number(byId('columns').value),
    scroll: byId('scroll').value === 'true',
    theme: byId('theme').value,
    bionic: byId('bionic').checked,
    brightness: Number(byId('brightness').value),
  });
  updateAppearance();
  try {
    if (active && ['font', 'size', 'columns', 'scroll', 'bionic'].some(key => settings[key] !== previous[key])) {
      await repaginate();
    } else if (active && settings.theme !== previous.theme) {
      await paint(await call('page', { location: image.location, dark: dark() }), false);
    }
    saveSettings();
  } catch (error) {
    Object.assign(settings, previous);
    updateAppearance();
    throw error;
  }
}

async function installFonts(files) {
  const groups = new Map();
  for (const file of files) {
    if (!/\.(ttf|otf)$/i.test(file.name) || file.size > 12_000_000) continue;
    const filename = file.name.replace(/\.(ttf|otf)$/i, '');
    const name = filename.replace(/[-_ ]?(bolditalic|boldoblique|semibolditalic|regular|bold|semibold|italic|oblique|medium|book)$/i, '') || filename;
    const index = (/italic|oblique/i.test(filename) ? 1 : 0) + (/bold/i.test(filename) ? 2 : 0);
    const bytes = await file.arrayBuffer();
    const browserFont = new FontFace('BookwormFontCheck', bytes);
    await browserFont.load();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)[index] = bytes;
  }
  if (!groups.size) throw new Error('Выберите файлы TTF или OTF размером до 12 МБ.');
  const fonts = [...groups].map(([name, faces]) => {
    const regular = faces[0] ?? faces.find(Boolean);
    return { id: 'custom-' + crypto.randomUUID(), name, faces: [regular, faces[1] ?? regular, faces[2] ?? regular, faces[3] ?? faces[1] ?? faces[2] ?? regular] };
  });
  ownFonts = [...ownFonts.filter(item => !groups.has(item.name)), ...fonts];
  await saveFonts(ownFonts);
  byId('font').replaceChildren(...[
    ...builtIn.map(name => new Option(name, name)),
    ...ownFonts.map(item => new Option(item.name, item.id)),
  ]);
  byId('font').value = fonts[0].id;
}

function showReaderDialog(title, body) {
  byId('reader-dialog-title').textContent = title;
  byId('reader-dialog-content').replaceChildren(body);
  readerDialog.showModal();
}

function showToc() {
  if (!active || busy || !TOC.length) return;
  const list = document.createElement('ol');
  list.className = 'toc';
  const current = TOC.findLastIndex(entry => entry.page <= image.page);
  TOC.forEach((entry, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = entry.title;
    button.style.paddingInlineStart = (.75 + Math.min(entry.level, 5) * .55) + 'rem';
    if (current === index) button.setAttribute('aria-current', 'location');
    button.onclick = () => {
      readerDialog.close();
      void run(async () => paint(await call('chapter', { page: entry.page, dark: dark() })));
    };
    item.append(button);
    list.append(item);
  });
  showReaderDialog('Оглавление', list);
  list.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
}

function point(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * canvas.width / rect.width,
    y: (event.clientY - rect.top) * canvas.height / rect.height,
  };
}

async function readNote({ x, y }) {
  const column = Math.floor(x / image.width);
  const tile = image.parts[column]?.find(tile => y >= tile.y && y < tile.y + tile.height);
  if (!tile) return false;
  const note = await call('note', { page: tile.page, x: x % image.width, y: y - tile.y + tile.top, dark: dark() });
  if (!note) return false;
  const body = document.createElement(note.pixels.length ? 'canvas' : 'p');
  body.className = 'note-text';
  if (note.pixels.length) {
    body.width = note.width;
    body.height = note.pixels.length / (4 * note.width);
    body.setAttribute('role', 'img');
    body.setAttribute('aria-label', note.text);
    body.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(note.pixels.buffer), body.width, body.height), 0, 0);
  } else {
    body.textContent = note.text;
  }
  showReaderDialog('Сноска', body);
  return true;
}

async function refreshSelection(includeText = false) {
  const { width, parts } = image;
  const data = await call('select', { width, parts, includeText });
  cells = data.cells;
  if (data.text !== null) wholeText = data.text;
  drawSelection();
}

function nearestCell({ x, y }, maxDistance = Infinity) {
  let nearest;
  for (const cell of cells) {
    const [, , x1, y1, x2, y2] = cell;
    const distance = Math.max(x1 - x, x - x2, 0) + 2 * Math.max(y1 - y, y - y2, 0);
    if (distance < maxDistance) {
      nearest = cell;
      maxDistance = distance;
    }
  }
  return nearest;
}

function drawSelection() {
  const overlay = byId('selection');
  overlay.replaceChildren();
  byId('selection-tools').hidden = !selection;
  if (!selection) return;
  const [start, end] = selection;
  for (const [a, b, x1, y1, x2, y2] of cells) {
    if (a >= end || b <= start) continue;
    const mark = document.createElement('span');
    mark.style.left = 100 * x1 / canvas.width + '%';
    mark.style.top = 100 * y1 / canvas.height + '%';
    mark.style.width = 100 * (x2 - x1) / canvas.width + '%';
    mark.style.height = 100 * (y2 - y1) / canvas.height + '%';
    if (a === start) mark.classList.add('range-start');
    if (b === end) mark.classList.add('range-end');
    overlay.append(mark);
  }
}

function clearSelection() {
  selection = undefined;
  drawSelection();
}

function selectWord(at) {
  if (busy || !image) return;
  const gesture = pointer;
  void run(async () => {
    await refreshSelection(wholeText === undefined);
    if (pointer !== gesture) return;
    const cell = nearestCell(at, image.width * .035);
    if (!cell) return;
    let [start, end] = cell;
    const before = wholeText.slice(0, start).match(/[\p{L}\p{M}\p{N}]+$/u)?.[0] ?? '';
    const after = wholeText.slice(end).match(/^[\p{L}\p{M}\p{N}]+/u)?.[0] ?? '';
    if (/[\p{L}\p{M}\p{N}]/u.test(wholeText.slice(start, end))) {
      start -= before.length;
      end += after.length;
    }
    selection = [start, end];
    pointer.edge = 'end';
    drawSelection();
  });
}

function selectUntil(at) {
  const cell = nearestCell(at);
  if (!cell) return;
  if (pointer.edge === 'start') selection[0] = Math.min(cell[0], selection[1] - 1);
  else selection[1] = Math.max(cell[1], selection[0] + 1);
  drawSelection();
}

function readTap(at) {
  if (busy || !image) return;
  void run(async () => {
    if (await readNote(at)) return;
    const y = at.y / image.height;
    const x = at.x / canvas.width;
    if (y >= 1 / 3 && y <= 2 / 3 && x >= 1 / 3 && x <= 2 / 3) {
      toggleControls();
      return;
    }
    if (y >= 1 / 3 && y <= 2 / 3) return;
    const delta = y < 1 / 3 ? -1 : 1;
    if (delta > 0 && image.end >= image.count) return;
    const location = image.location + delta * image.stride * image.parts.length;
    if (location < 0 && image.location === 0) return;
    await paint(await call('page', { location, dark: dark() }));
  });
}

byId('import').onclick = () => { if (!busy) fileInput.click(); };
fileInput.onchange = () => {
  const files = Array.from(fileInput.files);
  fileInput.value = '';
  if (files.length) void run(() => importBooks(files, file => call('open', {
    file,
    geometry: {
      width: 720, height: 900, size: 22, family: defaults.font,
      columns: 1, bionic: false, scroll: false, top: 0,
    },
  }, [file])), 'Добавляем книги…');
};

byId('back').onclick = () => void run(async () => {
  active = undefined;
  image = undefined;
  wholeText = undefined;
  cells = [];
  scrollTarget = undefined;
  clearSelection();
  worker?.terminate();
  worker = undefined;
  reader.hidden = true;
  library.hidden = false;
  await listBooks();
});
byId('library-settings').onclick = showSettings;
byId('reader-settings').onclick = showSettings;
byId('toc-button').onclick = showToc;
byId('scrubber').oninput = event => {
  const value = Number(event.target.value);
  const percent = Math.round(Math.min(image.count, value + image.stride * image.parts.length) * 100 / image.count);
  byId('progress').textContent = percent + '%';
};
byId('scrubber').onchange = event => go(Number(event.target.value));
settingsDialog.onclose = () => void run(applySettings);
byId('font-files').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  const done = settingsDialog.querySelector('button');
  done.disabled = true;
  void installFonts(files).catch(error => alert(error.message)).finally(() => { done.disabled = false; });
};
byId('brightness').oninput = event => paper.style.setProperty('--reading-brightness', Number(event.target.value) / 100);
mediaTheme.addEventListener('change', () => {
  if (settings.theme !== 'auto') return;
  updateAppearance();
  if (active && image) void run(async () => paint(await call('page', { location: image.location, dark: dark() }), false));
});

async function copyText() {
  const text = wholeText?.slice(...selection);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    clearSelection();
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    showReaderDialog('Копирование', field);
    field.select();
  }
}

function reportSelection() {
  const range = [...selection];
  const body = document.createElement('div');
  const label = document.createElement('label');
  label.textContent = 'Что выглядит неправильно и как должно быть?';
  const comment = document.createElement('textarea');
  label.append(comment);
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary';
  save.textContent = 'Сохранить TXT';
  save.onclick = () => {
    if (!comment.value.trim()) return comment.focus();
    void run(async () => {
      const report = await call('report', { start: range[0], end: range[1] });
      const contents = [
        'Bookworm PWA — ошибка вёрстки', 'Книга: ' + active.title, 'Автор: ' + active.author,
        'SHA-256: ' + active.id, 'Параметры: ' + JSON.stringify(settings),
        'Холст: ' + image.width + ' × ' + image.height,
        'Комментарий: ' + comment.value.trim(), 'Фрагмент:', wholeText.slice(...range), report,
      ].join('\n\n');
      await saveReport(contents);
      lastReport = contents;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([contents], { type: 'text/plain;charset=utf-8' }));
      link.download = 'bookworm-report.txt';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      readerDialog.close();
    });
  };
  body.append(label, save);
  showReaderDialog('Ошибка вёрстки', body);
}
byId('copy').onclick = () => void copyText();
byId('select-all').onclick = () => {
  selection = [0, wholeText.length];
  drawSelection();
};
byId('report').onclick = reportSelection;
byId('clear').onclick = clearSelection;
byId('recent-report').onclick = () => {
  const panel = document.createElement('div');
  const field = document.createElement('textarea');
  field.value = lastReport;
  field.readOnly = true;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'primary';
  copy.textContent = 'Копировать отчёт';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(lastReport); copy.textContent = 'Скопировано'; }
    catch { field.select(); }
  };
  panel.append(field, copy);
  showReaderDialog('Последний отчёт', panel);
};

document.addEventListener('keydown', event => {
  if (!active || settingsDialog.open || readerDialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === 'Escape' || event.key === 'Enter' && event.target === paper) {
    event.preventDefault();
    if (selection && event.key === 'Escape') clearSelection();
    else toggleControls();
    return;
  }
  const step = { ArrowLeft: -1, ArrowUp: -1, PageUp: -1, ArrowRight: 1, ArrowDown: 1, PageDown: 1 }[event.key];
  if (!step && (event.key !== ' ' || event.target instanceof HTMLButtonElement)) return;
  event.preventDefault();
  turn(step || (event.shiftKey ? -1 : 1));
});

function stopPointer() {
  clearTimeout(pointer?.hold);
  clearInterval(pointer?.edgeTimer);
  pointer = undefined;
}

paper.addEventListener('contextmenu', event => event.preventDefault());
paper.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || !image) return;
  const at = point(event);
  paper.setPointerCapture(event.pointerId);
  pointer = {
    x: event.clientX, y: event.clientY, location: image.location,
    lastY: event.clientY, lastTime: performance.now(), speed: 0,
    started: performance.now(), size: settings.size, brightness: settings.brightness,
    fraction: at.x / canvas.width,
  };
  if (selection) {
    const cell = nearestCell(at);
    if (cell) pointer.edge = Math.abs(cell[0] - selection[0]) < Math.abs(cell[1] - selection[1]) ? 'start' : 'end';
    return;
  }
  pointer.hold = setTimeout(() => selectWord(at), 420);
});

paper.addEventListener('pointermove', event => {
  if (!pointer || !image || !event.isPrimary) return;
  const dx = event.clientX - pointer.x;
  const dy = event.clientY - pointer.y;
  if (!pointer.moved && Math.hypot(dx, dy) < 10) return;
  pointer.moved = true;
  clearTimeout(pointer.hold);
  if (selection && pointer.edge) {
    selectUntil(point(event));
    const at = point(event);
    const edge = at.y < image.height * .06 ? -1 : at.y > image.height * .94 ? 1 : 0;
    if (edge !== pointer.pageEdge) {
      clearInterval(pointer.edgeTimer);
      pointer.pageEdge = edge;
      if (edge) pointer.edgeTimer = setInterval(() => {
        if (!pointer || busy) return;
        selectUntil(at);
        turn(edge);
      }, 400);
    }
    return;
  }
  if (!pointer.mode) {
    if (Math.abs(dx) > Math.abs(dy)) pointer.mode = 'swipe';
    else if (pointer.fraction < .045) pointer.mode = 'size';
    else if (pointer.fraction > .955) pointer.mode = 'brightness';
    else pointer.mode = 'scroll';
  }
  if (pointer.mode === 'brightness') {
    settings.brightness = Math.max(25, Math.min(100, Math.round(pointer.brightness - dy / 3)));
    updateAppearance();
  } else if (pointer.mode === 'scroll' && image.scroll) {
    const now = performance.now();
    pointer.speed = (pointer.lastY - event.clientY) / Math.max(1, now - pointer.lastTime);
    pointer.lastY = event.clientY;
    pointer.lastTime = now;
    go(pointer.location - dy * image.height / canvas.clientHeight);
  }
});

paper.addEventListener('pointerup', event => {
  if (!pointer || !event.isPrimary) return;
  const gesture = pointer;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  const at = point(event);
  stopPointer();
  if (selection) {
    if (!gesture.moved && !gesture.edge) clearSelection();
    return;
  }
  if (gesture.mode === 'brightness') saveSettings();
  else if (gesture.mode === 'size') {
    const size = Math.max(16, Math.min(46, Math.round(gesture.size - dy / 30)));
    if (size !== settings.size) void run(async () => {
      settings.size = size;
      await repaginate();
      saveSettings();
    });
  } else if (gesture.mode === 'scroll' && image.scroll) {
    const elapsed = performance.now() - gesture.lastTime;
    const velocity = elapsed < 90 ? Math.max(-2.2, Math.min(2.2, gesture.speed)) : 0;
    go(gesture.location + (-dy + velocity * 105) * image.height / canvas.clientHeight);
  } else if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy)) turn(dx < 0 ? 1 : -1);
  else if (!gesture.moved && performance.now() - gesture.started < 420) readTap(at);
});
paper.addEventListener('pointercancel', stopPointer);
paper.addEventListener('wheel', event => {
  if (!image?.scroll) return;
  event.preventDefault();
  const distance = event.deltaY * (event.deltaMode ? 22 : 1);
  go((scrollTarget ?? image.location) + distance * image.height / canvas.clientHeight);
}, { passive: false });

new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  const resize = () => {
    if (!active || !image) return;
    if (busy) { resizeTimer = setTimeout(resize, 120); return; }
    const next = geometry();
    if (image.width !== next.width || image.height !== next.height) {
      void run(repaginate, 'Перевёрстываем страницы…');
    }
  };
  resizeTimer = setTimeout(resize, 160);
}).observe(paper);

setupLibrary(openBook, run);
updateAppearance();
void run(async () => {
  ownFonts = await customFonts() ?? [];
  lastReport = await latestReport();
  await listBooks();
});
if ('serviceWorker' in navigator) {
  const update = byId('update-available');
  update.onclick = () => { if (!busy) location.assign('./update.html'); };
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
    const showUpdate = () => { update.hidden = !registration.waiting || !navigator.serviceWorker.controller; };
    const watch = () => registration.installing?.addEventListener('statechange', showUpdate);
    registration.addEventListener('updatefound', watch);
    navigator.serviceWorker.addEventListener('controllerchange', showUpdate);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void registration.update().catch(() => {});
    });
    watch();
    showUpdate();
  }).catch(() => {
    showStatus('Не удалось подготовить приложение для запуска офлайн.');
  });
}
