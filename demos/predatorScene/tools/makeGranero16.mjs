// Predator's barn (demos/predatorScene/assets/granero16*): the light bench's granero at half size, every other view
// (32 -> 16), in a 4 x 4 grid. Run from anywhere:
//   node demos/predatorScene/tools/makeGranero16.mjs
// Colour: an area filter over premultiplied alpha (2 x 2 blocks). Heights: the mean height of the block's opaque pixels
// (weighted by alpha), halved (they are in the picture's own px, R*256 + G in 1/64 px). Normals: the mean of the block's
// opaque normals, renormalized. A map texel holds data (alpha 255) where any pixel of its block was opaque, else 0.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from '../../lightBenchScene/tools/png.mjs';

const repo = `${path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))}/`;
const srcDir = repo + 'demos/lightBenchScene/assets/';
const outDir = repo + 'demos/predatorScene/assets/';
fs.mkdirSync(outDir, { recursive: true });

const json = JSON.parse(fs.readFileSync(srcDir + 'granero.json', 'utf8'));
const c = decodePng(fs.readFileSync(srcDir + 'granero.png'));
const h = decodePng(fs.readFileSync(srcDir + 'granero_h.png'));
const n = decodePng(fs.readFileSync(srcDir + 'granero_n.png'));
const SW = c.width;

const SRC_VIEWS = 32;
const VIEWS = 16;
const CW = 432;
const CH = 442;
const SRC_COLS = SW / CW;
const OW = CW / 2;
const OH = CH / 2;
const COLS = 4;
const ROWS = Math.ceil(VIEWS / COLS);
const W = COLS * OW;
const H = ROWS * OH;
if (CW % 2 || CH % 2) throw new Error('cells must be even');
// Every frame is a full cell at its grid place (the converter's layout): check it.
for (let o = 0; o < SRC_VIEWS; o++) {
  const f = json.frames[`granero_${o}`].frame;
  if (f.x !== (o % SRC_COLS) * CW || f.y !== Math.floor(o / SRC_COLS) * CH || f.w !== CW || f.h !== CH) {
    throw new Error(`granero_${o} is not where expected`);
  }
}

const outC = new Uint8Array(W * H * 4);
const outH = new Uint8Array(W * H * 4);
const outN = new Uint8Array(W * H * 4);
const enc = (v) => Math.max(0, Math.min(255, Math.round((v + 1) * 127.5)));

let maxZ = 0;
for (let k = 0; k < VIEWS; k++) {
  const o = k * (SRC_VIEWS / VIEWS);
  const sx0 = (o % SRC_COLS) * CW;
  const sy0 = Math.floor(o / SRC_COLS) * CH;
  const dx0 = (k % COLS) * OW;
  const dy0 = Math.floor(k / COLS) * OH;
  for (let y = 0; y < OH; y++) {
    for (let x = 0; x < OW; x++) {
      let sa = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let wz = 0;
      let sz = 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 2; i++) {
          const q = ((sy0 + 2 * y + j) * SW + sx0 + 2 * x + i) * 4;
          const a = c.data[q + 3];
          sa += a;
          sr += c.data[q] * a;
          sg += c.data[q + 1] * a;
          sb += c.data[q + 2] * a;
          if (a > 127) {
            const w = a / 255;
            wz += w;
            sz += w * ((h.data[q] * 256 + h.data[q + 1]) / 64);
            nx += w * (n.data[q] / 127.5 - 1);
            ny += w * (n.data[q + 1] / 127.5 - 1);
            nz += w * (n.data[q + 2] / 127.5 - 1);
          }
        }
      }
      const d = ((dy0 + y) * W + dx0 + x) * 4;
      if (sa > 0) {
        outC[d] = Math.round(sr / sa);
        outC[d + 1] = Math.round(sg / sa);
        outC[d + 2] = Math.round(sb / sa);
        outC[d + 3] = Math.round(sa / 4);
      }
      if (wz > 0) {
        const z = sz / wz / 2;
        if (z > maxZ) maxZ = z;
        const v = Math.min(65535, Math.round(z * 64));
        outH[d] = v >> 8;
        outH[d + 1] = v & 255;
        outH[d + 3] = 255;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        outN[d] = enc(nx / l);
        outN[d + 1] = enc(ny / l);
        outN[d + 2] = enc(nz / l);
        outN[d + 3] = 255;
      }
    }
  }
}

const half = (v) => Math.round((v / 2) * 1000) / 1000;
const l3 = json.meta.light3d;
const out = {
  frames: {},
  animations: {},
  directions: { stand: { count: VIEWS, startAngle: Math.PI / 2, clockwise: false, anims: 'granero_{i}' } },
  meta: {
    image: 'granero16.png',
    size: { w: W, h: H },
    scale: 1,
    light3d: {
      kind: l3.kind,
      cast: l3.cast,
      zmax: half(l3.zmax),
      footprints: Array.from({ length: VIEWS }, (_, k) => l3.footprints[k * (SRC_VIEWS / VIEWS)].map(([px, py]) => [half(px), half(py)])),
      box: l3.box.map(half),
      hull: { v: l3.hull.v.map((p) => p.map(half)), t: l3.hull.t },
    },
  },
};
for (let k = 0; k < VIEWS; k++) {
  const name = `granero_${k}`;
  out.frames[name] = {
    frame: { x: (k % COLS) * OW, y: Math.floor(k / COLS) * OH, w: OW, h: OH },
    sourceSize: { w: OW, h: OH },
    spriteSourceSize: { x: 0, y: 0, w: OW, h: OH },
  };
  out.animations[name] = [name];
}

fs.writeFileSync(path.join(outDir, 'granero16.json'), JSON.stringify(out));
fs.writeFileSync(path.join(outDir, 'granero16.png'), encodePng(W, H, outC));
fs.writeFileSync(path.join(outDir, 'granero16_h.png'), encodePng(W, H, outH));
fs.writeFileSync(path.join(outDir, 'granero16_n.png'), encodePng(W, H, outN));
console.log(`granero16: ${VIEWS} frames of ${OW}x${OH}, sheet ${W}x${H}; tallest height ${maxZ.toFixed(3)} px (json zmax ${out.meta.light3d.zmax}); box ${JSON.stringify(out.meta.light3d.box)}`);
