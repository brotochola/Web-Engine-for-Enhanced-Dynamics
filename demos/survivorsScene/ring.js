// ring.js: where the police come from: just out of the picture, all round the hero, on ground one can stand on.

import { WORLD_H, WORLD_W } from './params.js';
import { heroIndex } from './run.js';

const { Camera, NavGrid, Transform, rng } = WEED;

const OUT = 34; // past the picture's edge, px

/** Half of what the camera shows, px of world, into `out`. */
export function viewHalf(out) {
  const zoom = Camera.zoom || 1;
  out.x = Camera.canvasWidth / zoom / 2;
  out.y = Camera.canvasHeight / zoom / 2;
  return out;
}

const _half = { x: 0, y: 0 };

/** A place out of the picture into `out`, up to `depth` px past its edge. `angle`: from that side, else from any. */
export function ringSpot(out, depth, angle = NaN) {
  const hero = heroIndex();
  if (hero < 0) return false;
  viewHalf(_half);
  const hx = Transform.x[hero];
  const hy = Transform.y[hero];
  for (let tries = 0; tries < 10; tries++) {
    const a = Number.isNaN(angle) || tries > 5 ? rng() * Math.PI * 2 : angle + (rng() - 0.5) * 0.5;
    const past = OUT + rng() * depth;
    const w = _half.x + past;
    const h = _half.y + past;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Out along the angle to the edge of the picture.
    const far = Math.min(w / Math.max(1e-6, Math.abs(c)), h / Math.max(1e-6, Math.abs(s)));
    const x = hx + c * far;
    const y = hy + s * far;
    if (x < 20 || y < 20 || x > WORLD_W - 20 || y > WORLD_H - 20) continue;
    if (!NavGrid.isPositionWalkable(x, y)) continue;
    out.x = x;
    out.y = y;
    return true;
  }
  return false;
}
