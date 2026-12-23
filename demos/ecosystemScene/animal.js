// animal.js: the animals. Each decides once in TICK_EVERY frames (where to go, and how to keep off its neighbours) and
// writes a velocity; Walk (walk.js) moves them all by it every frame, so they go smoothly between their ticks.
// There is no physics engine: two that stand too close each go half of the way apart until they next decide.

import { walkable } from './land.js';
import { SIGHT } from './params.js';

const { GameObject, Component, Collider, Grid, SpriteRenderer, Transform, rng } = WEED;

const TICK_EVERY = 10;
/** px two of them keep between their edges. */
export const GAP = 2;
/** How far it looks for water and rock ahead, px past where it will be at its next tick. */
const LOOK = 14;
const LOOK_BACK = 50;
/** Two farther apart than this, edge to edge, do not meet before the next tick, px. */
const REACH = 24;
const TURNS = [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9, 2.6, -2.6, Math.PI];

export class AnimalState extends Component {
  static ARRAY_SCHEMA = {
    radius: Float32Array, // px
    speed: Float32Array, // px/s it walks at
    heading: Float32Array, // radians
    vx: Float32Array, // px/s it goes at until its next tick: its walk and the push off its neighbours
    vy: Float32Array,
  };
}

export class Animal extends GameObject {
  static components = [SpriteRenderer, Collider, AnimalState];
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  static onSpawned(i) {
    const size = rng();
    const radius = 4 + size * size * 6;
    AnimalState.radius[i] = radius;
    AnimalState.speed[i] = 18 + rng() * 34;
    AnimalState.heading[i] = rng() * Math.PI * 2;
    AnimalState.vx[i] = AnimalState.vy[i] = 0;
    SpriteRenderer.setSprite(i, '_whiteCircle_64x64');
    SpriteRenderer.setDisplaySize(i, radius * 2);
    // Any colour, until it comes from the genes.
    SpriteRenderer.setTint(i, brightTint(rng()));
    // A point in the grid, with a list of whom it sees.
    Collider.active[i] = 0;
    Collider.visualRange[i] = SIGHT;
  }

  static tickAll(list, count, dtRatio) {
    const { radius, speed, heading, vx, vy } = AnimalState;
    const { x: X, y: Y } = Transform;
    const rows = Grid.neighborData;
    // Seconds to their next tick, at the pace the frames come: one short frame must not make a push a leap.
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (Math.max(this.pace, dtRatio) * TICK_EVERY) / 60;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = X[i];
      const y = Y[i];

      // It wanders, and turns from water and rock.
      const wish = heading[i] + (rng() - 0.5) * 0.7;
      const stride = speed[i] * s;
      // One that a slow frame carried off the land looks farther, and walks back.
      const dry = walkable(x, y);
      const far = stride + (dry ? LOOK : LOOK_BACK);
      let wx = 0;
      let wy = 0;
      for (let t = 0; t < TURNS.length; t++) {
        const a = wish + TURNS[t];
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        if (!walkable(x + ux * far, y + uy * far)) continue;
        wx = ux * stride;
        wy = uy * stride;
        heading[i] = a;
        break;
      }

      // Where it and each neighbour will be at its next tick: if they would stand too close, it gives half of the way,
      // and the neighbour the other half when it decides.
      const mine = radius[i] + GAP;
      const toX = x + wx;
      const toY = y + wy;
      let px = 0;
      let py = 0;
      const row = Grid.getNeighborOffset(i);
      for (let n = 1, end = rows[row]; n <= end; n++) {
        const j = rows[row + n];
        const near = mine + radius[j];
        let dx = x - X[j];
        let dy = y - Y[j];
        const reach = near + REACH;
        if (dx * dx + dy * dy >= reach * reach) continue;
        dx = toX - X[j] - vx[j] * s;
        dy = toY - Y[j] - vy[j] * s;
        const d2 = dx * dx + dy * dy;
        if (d2 >= near * near) continue;
        if (d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const half = (near - d) / (2 * d);
          px += dx * half;
          py += dy * half;
        } else {
          // One on top of the other: they part along a line their two ids choose.
          const a = (i + j) * 2.4;
          const side = i < j ? near / 2 : -near / 2;
          px += Math.cos(a) * side;
          py += Math.sin(a) * side;
        }
      }
      // No farther than its own size in one go: a crowd eases apart.
      const push = Math.sqrt(px * px + py * py);
      if (push > mine) {
        px *= mine / push;
        py *= mine / push;
      }

      // Its next place has to be dry: else without the push, else it stays.
      if (!dry || walkable(toX + px, toY + py)) {
        vx[i] = (wx + px) / s;
        vy[i] = (wy + py) / s;
      } else if (walkable(toX, toY)) {
        vx[i] = wx / s;
        vy[i] = wy / s;
      } else {
        vx[i] = 0;
        vy[i] = 0;
      }
    }
  }
}

/** A bright colour of hue `h`, 0 to 1. */
function brightTint(h) {
  const part = (shift) => {
    const t = Math.abs(((h + shift) % 1) * 6 - 3) - 1;
    return Math.round(255 * (0.3 + 0.7 * Math.min(1, Math.max(0, t))));
  };
  return (part(0) << 16) | (part(2 / 3) << 8) | part(1 / 3);
}
