// fog.js: the fog of war. What a side has never seen is dark, what it has seen before is dim and shows no enemy that moves, and
// round its own people it is clear. The director counts it a few times a second on the watch's cells (watch.js: soldiers and
// tanks mark where they are), each enemy hides itself by it as it thinks, and the page paints it, a pixel a cell, for the
// map and for a layer of the engine's over the world (shaders/fog.frag), which softens it at any zoom and never trails the view.

import { BUILDINGS } from './buildings.js';
import { WORLD_H, WORLD_W } from './params.js';
import { Unit } from './unit.js';
import { FIRST_BUILDING } from './units.js';
import { CELLS, COLUMNS, ROWS, WATCH_CELL, Watch, cellOf } from './watch.js';

const { Camera, Layer, SharedResource, SpriteRenderer, Transform } = WEED;

const DARK = 0;
const DIM = 1;
const CLEAR = 2;
/** How far a soldier or a tank sees, and a building with nothing said (buildings.js, `sees`), in cells. */
const SEES = 5;
const BASE_SEES = 6;

export class Fog extends SharedResource {
  /** What this page sees, worked out here. */
  static networkSync = false;

  static schema = {
    /** What each side sees of each cell, blue's then red's. */
    seen: { type: Uint8Array, length: 2 * CELLS },
    /** 1: there is fog. And whose eyes the page looks through. */
    on: { type: Uint8Array, length: 1 },
    mine: { type: Uint8Array, length: 1 },
    /** The layer's picture, rgba: how dark each cell is. */
    shade: { type: Uint8Array, length: CELLS * 4 },
  };
}

const SHADERS = '/demos/warScene/shaders/';
export const fogLayers = {
  fog: {
    zIndex: 5.2, // over the world, its lights and its fires
    shader: {
      fragment: { webgl: `${SHADERS}fog.frag`, webgpu: `${SHADERS}fog.wgsl` },
      cache: false,
      worldRect: { width: WORLD_W, height: WORLD_H },
      textures: [{ name: 'shade', format: 'rgba8unorm', size: { width: COLUMNS, height: ROWS } }],
      uniforms: { uCell: { value: WATCH_CELL, type: 'f32' } },
    },
  },
};

/** Whether `side` sees (x, y) now. */
export const sees = (side, x, y) => Fog.on[0] === 0 || Fog.seen[side * CELLS + cellOf(x, y)] === CLEAR;
/** Whether the player does. */
export const shown = (x, y) => sees(Fog.mine[0], x, y);
/** Whether the player has a chance of seeing what happens at (x, y): on the screen and out of the fog. */
export const watched = (x, y, margin = 0) => Camera.isOnScreen(x, y, margin) && shown(x, y);
export const explored = (side, x, y) => Fog.on[0] === 0 || Fog.seen[side * CELLS + cellOf(x, y)] !== DARK;

/** An enemy of the player's is drawn only where it is seen. */
export function veil(i, side, x, y) {
  SpriteRenderer.setVisible(i, side === Fog.mine[0] || shown(x, y));
}

/** For each reach in cells, how many cells wide a circle is at each row. */
const spans = new Map();
function spanOf(reach) {
  if (!spans.has(reach)) spans.set(reach, Array.from({ length: 2 * reach + 1 }, (_, k) => Math.floor(Math.sqrt((reach + 0.4) ** 2 - (k - reach) ** 2))));
  return spans.get(reach);
}

const now = new Uint8Array(CELLS);

function clearRound(cell, reach) {
  const c = cell % COLUMNS;
  const r = (cell - c) / COLUMNS;
  const span = spanOf(reach);
  for (let k = 0; k < span.length; k++) {
    const row = r + k - reach;
    if (row < 0 || row >= ROWS) continue;
    now.fill(1, row * COLUMNS + Math.max(0, c - span[k]), row * COLUMNS + Math.min(COLUMNS - 1, c + span[k]) + 1);
  }
}

/** The director's: what each side sees. `marks`: not 0 where somebody of the side is. */
export function lookRound(marks, most) {
  if (Fog.on[0] === 0) return;
  const { steelCount, steelList } = Watch;
  for (let side = 0; side < 2; side++) {
    now.fill(0);
    const from = side * CELLS;
    for (let c = 0; c < CELLS; c++) if (marks[from + c] !== 0) clearRound(c, SEES);
    for (let k = 0; k < steelCount[side]; k++) {
      const i = steelList[side * most + k];
      const kind = Unit.kind[i];
      if (kind >= FIRST_BUILDING) clearRound(cellOf(Transform.x[i], Transform.y[i]), BUILDINGS[kind - FIRST_BUILDING].sees ?? BASE_SEES);
    }
    const { seen } = Fog;
    for (let c = 0; c < CELLS; c++) {
      if (now[c] === 1) seen[from + c] = CLEAR;
      else if (seen[from + c] === CLEAR) seen[from + c] = DIM;
    }
  }
}

const SHADES = [1, 0.5, 0];

/** The page's picture of it, for the map and for the layer. */
export class FogPicture {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = COLUMNS;
    this.canvas.height = ROWS;
    this.context = this.canvas.getContext('2d');
    this.image = this.context.createImageData(COLUMNS, ROWS);
    this.shade = new Float32Array(CELLS).fill(1);
    this.soft = new Float32Array(CELLS);
    this.at = 0;
  }

  reset() {
    this.shade.fill(1);
    this.at = 0;
    if (Fog.on[0] === 0) this.show();
  }

  /** The layer shows what there is, or nothing. */
  show() {
    if (Fog.on[0] === 0) Fog.shade.fill(0);
    Layer.get('fog').updateTexture('shade', Fog.shade);
  }

  /** Eases to what is seen now, and blurs it. A few dozen times a second. */
  update(ms) {
    const { shade, soft, image } = this;
    const from = Fog.mine[0] * CELLS;
    const ease = this.at === 0 ? 1 : Math.min(1, ms / 170);
    this.at = 1;
    for (let c = 0; c < CELLS; c++) shade[c] += (SHADES[Fog.seen[from + c]] - shade[c]) * ease;
    // Along the rows, then the columns: a quarter, a half, a quarter.
    for (let r = 0; r < ROWS; r++) {
      const row = r * COLUMNS;
      for (let c = 0; c < COLUMNS; c++) soft[row + c] = shade[row + c] * 0.5 + (shade[row + Math.max(0, c - 1)] + shade[row + Math.min(COLUMNS - 1, c + 1)]) * 0.25;
    }
    for (let r = 0; r < ROWS; r++) {
      const up = Math.max(0, r - 1) * COLUMNS;
      const here = r * COLUMNS;
      const down = Math.min(ROWS - 1, r + 1) * COLUMNS;
      for (let c = 0; c < COLUMNS; c++) {
        const p = (here + c) * 4;
        image.data[p] = 9;
        image.data[p + 1] = 12;
        image.data[p + 2] = 17;
        image.data[p + 3] = Fog.shade[p] = (soft[here + c] * 0.5 + (soft[up + c] + soft[down + c]) * 0.25) * 255;
      }
    }
    this.context.putImageData(image, 0, 0);
    this.show();
  }

  drawMap(context, w, h) {
    context.imageSmoothingEnabled = true;
    context.drawImage(this.canvas, 0, 0, WORLD_W / WATCH_CELL, WORLD_H / WATCH_CELL, 0, 0, w, h);
  }
}
