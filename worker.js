import init, { Reader } from './engine/bookworm_web.js';

const ready = init();
let reader;
let bytes;
let width;
let height;

function load(file, geometry) {
  reader?.free();
  reader = undefined;
  bytes = file;
  ({ width, height } = geometry);
  reader = new Reader(bytes, width, height, geometry.size);
}

function draw(page, dark) {
  const pixels = reader.pixels(page, dark);
  return {
    page,
    count: reader.page_count(),
    position: [...reader.position(page)],
    width,
    height,
    pixels,
  };
}

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    await ready;
    let value;
    if (action === 'open') {
      load(new Uint8Array(args.file), args.geometry);
      value = { title: reader.title(), author: reader.author() };
      if (args.position) value.image = draw(reader.first_page_at(...args.position), args.dark);
    } else if (action === 'resize') {
      load(bytes, args.geometry);
      value = draw(reader.first_page_at(...args.position), args.dark);
    } else if (action === 'page') {
      value = draw(args.page, args.dark);
    }
    const pixels = (value?.image ?? value)?.pixels;
    self.postMessage({ id, value }, pixels ? [pixels.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
