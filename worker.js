import init, { Reader } from './engine/bookworm_web.js';

const ready = init();
let reader;
let bytes;
let geometry;
let starts;
let total;

function load(file, next) {
  const instance = new Reader(file, next.width, next.height, next.size, next.family,
    next.custom ?? [], next.bionic, next.scroll, next.verticalMargin, next.horizontalMargin, next.lineSpacing);
  reader?.free();
  reader = instance;
  bytes = file;
  geometry = next;
  starts = [];
  total = 0;
  if (geometry.scroll) {
    for (const height of reader.heights()) {
      starts.push(total);
      total += Math.ceil(height);
    }
  }
}

function chapterAt(offset) {
  let left = 0;
  let right = starts.length;
  while (left + 1 < right) {
    const middle = Math.floor((left + right) / 2);
    if (starts[middle] <= offset) left = middle;
    else right = middle;
  }
  return left;
}

function renderColumn(location, palette) {
  const { width, height, scroll } = geometry;
  if (!scroll) {
    if (location >= reader.page_count()) return [];
    return [{ page: location, y: 0, top: 0, height, pixels: reader.pixels(location, 0, height, palette) }];
  }
  const tiles = [];
  for (let y = 0; y < height && location < total;) {
    const page = chapterAt(location);
    const top = location - starts[page];
    const end = starts[page + 1] ?? total;
    const rows = Math.min(end - location, height - y);
    tiles.push({ page, y, top, height: rows, pixels: reader.pixels(page, top, rows, palette) });
    y += rows;
    location += rows;
  }
  return tiles;
}

function draw(location, palette) {
  const { width, height, columns, scroll } = geometry;
  const count = scroll ? total : reader.page_count();
  const stride = scroll ? height : 1;
  const limit = scroll ? Math.max(0, total - height * columns) : count - 1;
  location = Math.max(0, Math.min(limit, Math.round(location)));
  const parts = Array.from({ length: columns }, (_, column) => renderColumn(location + column * stride, palette));
  const page = scroll ? chapterAt(location) : location;
  const top = scroll ? location - starts[page] : 0;
  const end = Math.min(count, location + columns * stride);
  return {
    location, count, limit, stride, end, width, height, parts, scroll, background: palette[0],
    page, time: reader.footer(page, top), horizontalMargin: geometry.horizontalMargin,
    verticalMargin: geometry.verticalMargin,
    position: [...reader.position(page, top)],
  };
}

function atPosition([block, offset]) {
  const page = reader.first_page_at(block, offset);
  return geometry.scroll ? starts[page] + reader.top(page, block, offset) : page;
}

function selectionCells(frame, columns) {
  return columns.flatMap((tiles, column) => tiles.flatMap(({ page, top, y, height }) =>
    reader.cells(page, top, height).trim().split('\n').filter(Boolean).map(line => {
      const [start, end, x1, y1, x2, y2] = line.split(' ').map(Number);
      return [start, end, x1 + column * frame.width, y1 - top + y, x2 + column * frame.width, y2 - top + y];
    })));
}

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    await ready;
    let value;
    if (action === 'open' || action === 'resize') {
      load(action === 'open' ? new Uint8Array(args.file) : bytes, args.geometry);
      value = { title: reader.title(), author: reader.author(), toc: reader.toc() };
      if (args.position) value.image = draw(atPosition(args.position), args.palette);
    } else if (action === 'page' || action === 'chapter') {
      value = draw(action === 'chapter' ? (starts[args.page] ?? args.page) : args.location, args.palette);
    } else if (action === 'position') {
      value = draw(atPosition(args.position), args.palette);
    } else if (action === 'textPosition') {
      value = [...reader.position_at_text(args.offset)];
    } else if (action === 'note') {
      const note = reader.note_at(args.page, args.x, args.y);
      value = note ? { text: reader.note_text(note), pixels: reader.note_pixels(note, args.palette), width: geometry.width } : null;
    } else if (action === 'select') {
      value = { cells: selectionCells(args, args.parts), text: args.includeText ? reader.text() : null };
    } else if (action === 'report') {
      value = reader.report(args.start, args.end);
    }
    const parts = (value?.image ?? value)?.parts;
    const transfers = parts?.flatMap(tiles => tiles.map(tile => tile.pixels.buffer)) ?? [];
    if (value?.pixels) transfers.push(value.pixels.buffer);
    self.postMessage({ id, value }, transfers);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
