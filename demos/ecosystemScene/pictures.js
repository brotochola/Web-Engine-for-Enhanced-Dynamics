// pictures.js: the scene's own drawings, for its panels: a frame of a sheet, tinted, on a canvas.

const sheets = new Map();

/** The sheet of that name (img/): { image, frames }. */
export function sheetOf(name) {
  if (!sheets.has(name)) {
    const at = new URL(`./img/${name}`, import.meta.url).href;
    const image = new Image();
    image.src = `${at}.png`;
    sheets.set(name, Promise.all([fetch(`${at}.json`).then((r) => r.json()), image.decode()]).then(([{ frames }]) => ({ image, frames })));
  }
  return sheets.get(name);
}

/** One frame in a colour: { canvas, x, y, w, h }, where x and y are from the foot of who is drawn to its corner. */
export function tinted({ image, frames }, name, tint) {
  const { frame, spriteSourceSize: at, sourceSize: whole } = frames[name] ?? frames[`${name}-0`];
  const { w, h } = frame;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d');
  const draw = () => g.drawImage(image, frame.x, frame.y, w, h, 0, 0, w, h);
  draw();
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = `#${tint.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'destination-in';
  draw();
  return { canvas, x: at.x - whole.w / 2, y: at.y - whole.h * 0.9, w, h };
}

/** A canvas of w by h px of the page, as sharp as the screen. */
export function canvasOf(className, w, h) {
  const ratio = Math.min(3, devicePixelRatio || 1);
  const canvas = Object.assign(document.createElement('canvas'), { className, width: w * ratio, height: h * ratio });
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.getContext('2d').scale(ratio, ratio);
  return canvas;
}

/** Draws a picture as big as it goes in a square of `side` px, standing on its lower edge. */
export function icon(canvas, { canvas: picture, w, h }, side) {
  const g = canvas.getContext('2d');
  const fits = Math.min(1, side / Math.max(w, h));
  g.imageSmoothingEnabled = fits < 1;
  g.drawImage(picture, (side - w * fits) / 2, side - h * fits, w * fits, h * fits);
}

/** The same, and small pictures are made as big as that. */
export function portrayed(canvas, { canvas: picture, w, h }, side) {
  const g = canvas.getContext('2d');
  const fits = side / Math.max(w, h);
  g.imageSmoothingEnabled = fits < 1;
  g.drawImage(picture, (side - w * fits) / 2, side - h * fits, w * fits, h * fits);
}
