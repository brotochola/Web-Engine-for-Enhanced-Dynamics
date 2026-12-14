/**
 * Compare Playwright PNG buffers using the browser's image decoder.
 * No extra deps — OffscreenCanvas + getImageData.
 */

export async function analyzePng(page, pngBuffer) {
  return page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    const d = img.data;
    let nonBlack = 0;
    let maxChannel = 0;
    const colours = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (r > maxChannel) maxChannel = r;
      if (g > maxChannel) maxChannel = g;
      if (b > maxChannel) maxChannel = b;
      if (r > 8 || g > 8 || b > 8) nonBlack++;
      const key = (r << 16) | (g << 8) | b;
      colours.set(key, (colours.get(key) || 0) + 1);
    }
    // The picture's commonest colour (its clear colour, when it has one), and the pixels more than 8 of 255 off it in a
    // channel: none on a black or an empty canvas.
    let commonest = 0;
    let most = -1;
    for (const [key, n] of colours) {
      if (n > most) {
        most = n;
        commonest = key;
      }
    }
    const cr = commonest >> 16;
    const cg = (commonest >> 8) & 255;
    const cb = commonest & 255;
    let offCommonest = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (Math.abs(d[i] - cr) > 8 || Math.abs(d[i + 1] - cg) > 8 || Math.abs(d[i + 2] - cb) > 8) offCommonest++;
    }
    return {
      width: img.width,
      height: img.height,
      pixels: (d.length / 4) | 0,
      nonBlack,
      maxChannel,
      offCommonest,
    };
  }, pngBuffer.toString('base64'));
}

export async function diffPngs(page, pngA, pngBufferB) {
  return page.evaluate(
    async ({ a64, b64 }) => {
      async function load(b64) {
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bin], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, bmp.width, bmp.height);
      }
      const A = await load(a64);
      const B = await load(b64);
      if (A.width !== B.width || A.height !== B.height) {
        return {
          sameSize: false,
          widthA: A.width,
          heightA: A.height,
          widthB: B.width,
          heightB: B.height,
          differing: -1,
          maxDelta: 0,
          pixels: 0,
        };
      }
      const a = A.data;
      const b = B.data;
      let differing = 0;
      let maxDelta = 0;
      for (let i = 0; i < a.length; i += 4) {
        const dr = Math.abs(a[i] - b[i]);
        const dg = Math.abs(a[i + 1] - b[i + 1]);
        const db = Math.abs(a[i + 2] - b[i + 2]);
        const d = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
        if (d > 0) {
          differing++;
          if (d > maxDelta) maxDelta = d;
        }
      }
      return {
        sameSize: true,
        widthA: A.width,
        heightA: A.height,
        pixels: (a.length / 4) | 0,
        differing,
        maxDelta,
      };
    },
    { a64: pngA.toString('base64'), b64: pngBufferB.toString('base64') },
  );
}

export function verdictFromDiff({ black, differing, pixels, maxDelta }) {
  if (black) return 'black';
  if (differing === 0) return 'exact';
  const frac = pixels > 0 ? differing / pixels : 1;
  if (frac < 0.001 && maxDelta <= 16) return 'near';
  return 'drift';
}

// In priority order. These used to be one comma list, which matches the union
// in document order, so the plain `canvas` fallback let a debug or audio-graph
// canvas that came first in the DOM be the one compared (review M9).
const CANVAS_SELECTORS = [
  'body > canvas:not(#debug-visualization-canvas):not(.debug-ui-audio-graph)',
  'canvas:not(#debug-visualization-canvas):not(.debug-ui-audio-graph)',
  'canvas',
];

export async function captureCanvasPng(page) {
  for (const selector of CANVAS_SELECTORS) {
    const locator = page.locator(selector);
    const count = await locator.count();
    for (let i = 0; i < count; i++) {
      const box = await locator.nth(i).boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        return page.screenshot({ type: 'png', clip: box });
      }
    }
  }
  return page.locator('canvas').first().screenshot({ type: 'png' });
}
