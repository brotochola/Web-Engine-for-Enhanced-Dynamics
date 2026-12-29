// river.js: the river between the two bases, from one edge of the world to the other, the same turned round: a bridge where
// the road crosses it, and fords, where people wade more slowly. It is one line of points; from it come what stops the
// feet (Bank, for the navigation), how deep it is at a place (RiverBed, which the shader reads too) and the paint.

import { FIRST_H, FIRST_W, GHOST_LAYER, SIZE, WORLD_H, WORLD_W } from './params.js';

const { Collider, GameObject, Layer, ParticleEmitter, SharedResource, SpriteRenderer } = WEED;
const TAU = Math.PI * 2;

/** Half the river's width, px, and how much it varies. */
const HALF = 82;
const VARIES = 13;
/** From the middle of the first world down to its edge; the rest is this turned round. */
const DOWNSTREAM = [[3200, 2400], [3232, 2720], [3470, 3060], [3610, 3420], [3530, 3800], [3690, 4200], [3950, 4560], [3990, 4920]];
const LINE = (() => {
  const place = ([x, y]) => [WORLD_W / 2 + (x - FIRST_W / 2) * SIZE, WORLD_H / 2 + (y - FIRST_H / 2) * SIZE];
  const down = DOWNSTREAM.map(place);
  const points = [...down.slice(1).map(([x, y]) => [WORLD_W - x, WORLD_H - y]).reverse(), ...down];
  // Round the bends (Catmull-Rom), a point each 40 px or so.
  const line = [];
  for (let k = 0; k + 1 < points.length; k++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, k - 1)], points[k], points[k + 1], points[Math.min(points.length - 1, k + 2)]];
    const n = Math.ceil(Math.sqrt((p2[0] - p1[0]) ** 2 + (p2[1] - p1[1]) ** 2) / 40);
    for (let j = 0; j < n; j++) {
      const t = j / n;
      const at = (a) => 0.5 * (2 * p1[a] + (p2[a] - p0[a]) * t + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t * t + (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * t * t * t);
      line.push([at(0), at(1)]);
    }
  }
  line.push(points[points.length - 1]);
  return line;
})();
const MIDDLE = (LINE.length - 1) / 2;
const halfAt = (k) => HALF + VARIES * Math.sin(Math.abs(k - MIDDLE) * 0.31);

/** The bridges: the middle, how long (across the river) and how wide. The road goes over the first. */
export const BRIDGE = Object.freeze({ long: 268, wide: 150 });
export const BRIDGES = Object.freeze([{ x: WORLD_W / 2, y: WORLD_H / 2 }]);
/** The fords: px of river each side of these places of it, counted from the middle. */
const FORD_HALF = 175;
const FORDS = (() => {
  const every = SIZE === 1 ? [1240] : SIZE < 2.5 ? [1000, 2100] : [1000, 2000, 3100, 4300];
  const along = [];
  for (const way of [1, -1]) {
    let gone = 0;
    let next = 0;
    for (let k = MIDDLE; next < every.length && k + way >= 0 && k + way < LINE.length; k += way) {
      gone += Math.sqrt((LINE[k + way][0] - LINE[k][0]) ** 2 + (LINE[k + way][1] - LINE[k][1]) ** 2);
      if (gone < every[next]) continue;
      along.push({ x: LINE[k][0], y: LINE[k][1] });
      next++;
    }
  }
  return along;
})();
export const CROSSINGS = Object.freeze([...BRIDGES, ...FORDS]);

/** The nearest place of the river to (x, y): { d: px to its middle, half: half its width there, ux, uy: where it flows }. */
function nearest(x, y) {
  let least = Infinity;
  let at = 0;
  for (let k = 0; k < LINE.length; k++) {
    const d = (LINE[k][0] - x) ** 2 + (LINE[k][1] - y) ** 2;
    if (d < least) {
      least = d;
      at = k;
    }
  }
  const from = LINE[Math.max(0, at - 1)];
  const to = LINE[Math.min(LINE.length - 1, at + 1)];
  const long = Math.sqrt((to[0] - from[0]) ** 2 + (to[1] - from[1]) ** 2);
  const ux = (to[0] - from[0]) / long;
  const uy = (to[1] - from[1]) / long;
  return { d: Math.abs((x - LINE[at][0]) * uy - (y - LINE[at][1]) * ux), half: halfAt(at), ux, uy };
}

/** The bed, a cell each 16 px. */
const CELL = 16;
const COLUMNS = Math.ceil(WORLD_W / CELL / 64) * 64;
const ROWS = Math.ceil(WORLD_H / CELL);
/** Px from the bank a byte of `bed` tells: from 127 out to 128 in. */
const TELLS = 127;

export class RiverBed extends SharedResource {
  /** The same on every page, from the seed. */
  static networkSync = false;

  static schema = {
    /** Four bytes a cell: px in from the bank and TELLS, where it flows (x, y), how much of a ford it is. */
    bed: { type: Uint8Array, length: COLUMNS * ROWS * 4 },
    /** 1: all of it can be waded (a battle). */
    low: { type: Uint8Array, length: 1 },
  };
}

/** Writes the bed (on the page, once). */
export function digRiver() {
  const { bed } = RiverBed;
  bed.fill(0);
  const done = new Uint8Array(COLUMNS * ROWS);
  for (const [px, py] of LINE) {
    const c0 = Math.floor(px / CELL);
    const r0 = Math.floor(py / CELL);
    for (let r = Math.max(0, r0 - 12); r <= Math.min(ROWS - 1, r0 + 12); r++) {
      for (let c = Math.max(0, c0 - 12); c <= Math.min(COLUMNS - 1, c0 + 12); c++) {
        const cell = r * COLUMNS + c;
        if (done[cell] === 1) continue;
        done[cell] = 1;
        const x = (c + 0.5) * CELL;
        const y = (r + 0.5) * CELL;
        const { d, half, ux, uy } = nearest(x, y);
        let ford = 0;
        for (const f of FORDS) ford = Math.max(ford, Math.min(1, Math.max(0, 1.35 - Math.sqrt((f.x - x) ** 2 + (f.y - y) ** 2) / (FORD_HALF * 0.86))));
        bed[cell * 4] = Math.max(0, Math.min(255, Math.round(half - d + TELLS)));
        bed[cell * 4 + 1] = Math.round((ux * 0.5 + 0.5) * 255);
        bed[cell * 4 + 2] = Math.round((uy * 0.5 + 0.5) * 255);
        bed[cell * 4 + 3] = Math.round(ford * 255);
      }
    }
  }
  Layer.get('river')?.updateTexture('bed', bed);
}

const onBridge = (x, y) => BRIDGES.some((b) => Math.abs(x - b.x) < BRIDGE.long / 2 && Math.abs(y - b.y) < BRIDGE.wide / 2);
/** Px of water between (x, y) and the bank; 0 on land, and on a bridge. From any thread. */
export function wetAt(x, y) {
  const c = (x / CELL) | 0;
  const r = (y / CELL) | 0;
  if (c < 0 || r < 0 || c >= COLUMNS || r >= ROWS) return 0;
  const inside = RiverBed.bed[(r * COLUMNS + c) * 4] - TELLS;
  return inside > 6 && !onBridge(x, y) ? inside : 0;
}
/** Whether (x, y) is nearer than `margin` px to the water. Pure: for the map's layout. */
export function byRiver(x, y, margin = 0) {
  const { d, half } = nearest(x, y);
  return d < half + margin;
}

/** Whether (x, y) is on blue's bank. */
export function onBlueBank(x, y) {
  let k = 0;
  while (k < LINE.length - 1 && LINE[k][1] < y) k++;
  return x < LINE[k][0];
}

/** Where nobody can go: circles along the river, but at the crossings. */
const BLOCKS = (() => {
  const blocks = [];
  let since = Infinity;
  for (let k = 0; k < LINE.length; k++) {
    const [x, y] = LINE[k];
    const r = halfAt(k) * 0.9;
    if (k > 0) since += Math.sqrt((x - LINE[k - 1][0]) ** 2 + (y - LINE[k - 1][1]) ** 2);
    if (BRIDGES.some((b) => (b.x - x) ** 2 + (b.y - y) ** 2 < (BRIDGE.wide / 2 + r - 6) ** 2)) continue;
    if (FORDS.some((f) => (f.x - x) ** 2 + (f.y - y) ** 2 < (FORD_HALF + r * 0.5) ** 2)) continue;
    if (since < 44) continue;
    since = 0;
    blocks.push({ x, y, r });
  }
  return blocks;
})();
export const BANKS = BLOCKS.length;

/** What wading leaves: a ring that opens; and a tank's spray. */
export const RIPPLE = ParticleEmitter.define({
  texture: 'ripple', layer: 'blood', flat: true, speed: { min: 0, max: 3 }, lifespan: { min: 420, max: 760 }, scale: { from: 0.12, to: { min: 0.5, max: 0.8 } },
  tint: 0xe8f4f0, alpha: { from: 0.75, to: 0 },
});
export const SPLASH = ParticleEmitter.define({
  texture: '_whiteCircle', angleXY: { min: 0, max: TAU }, speed: { min: 14, max: 60 }, vz: { min: 40, max: 120 }, gravity: 420,
  lifespan: { min: 260, max: 520 }, scale: { min: 0.15, max: 0.5 }, tint: { min: 0xa8ccd0, max: 0xf0fafa }, alpha: { from: 0.8, to: 0.1 },
});

/** What the navigation goes round: a stretch of deep water. */
export class Bank extends GameObject {
  static isStatic = true;
  static components = [Collider];

  static onSpawned(i, { r = 70 } = {}) {
    Collider.setRadius(i, r);
    Collider.visualRange[i] = 0;
    // Bullets fly over the water.
    Collider.setCollisionLayer(i, GHOST_LAYER);
    Collider.isTrigger[i] = 1;
    Collider.setCollisionMask(i, 0);
  }
}

/** Deep: only the crossings are left. Low: anybody wades it anywhere. */
export function fillRiver(deep) {
  RiverBed.low[0] = deep ? 0 : 1;
  if (deep === Bank.activeCount > 0) return;
  if (deep) for (const block of BLOCKS) Bank.spawn(block);
  else Bank.despawnAll();
}

/** A bridge: over the water and under whoever is on it. */
export class Bridge extends GameObject {
  static isStatic = true;
  static components = [SpriteRenderer];

  static onSpawned(i) {
    SpriteRenderer.setSprite(i, 'bridge');
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    SpriteRenderer.setScale(i, 0.5, 0.5);
    GameObject.setLayer(i, 'bridges');
  }
}

const SHADERS = '/demos/warScene/shaders/';
export const riverLayers = {
  river: {
    zIndex: 1.6, // over the ground's paint: what bleeds in it is washed away
    shader: {
      fragment: { webgl: `${SHADERS}river.frag`, webgpu: `${SHADERS}river.wgsl` },
      cache: false,
      worldRect: { width: WORLD_W, height: WORLD_H },
      textures: [{ name: 'bed', format: 'rgba8unorm', size: { width: COLUMNS, height: ROWS } }],
      uniforms: { uCell: { value: CELL, type: 'f32' } },
    },
  },
  bridges: { zIndex: 1.7, maxItems: 32 },
};

/** Its line, for the minimap: [x, y, half]. */
export const riverLine = () => LINE.map(([x, y], k) => [x, y, halfAt(k)]);
export const fords = () => FORDS;
