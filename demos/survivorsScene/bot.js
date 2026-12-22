// bot.js: plays by itself (?bot=1): away from where the crowd is thickest, round in a wide circle, and toward the gems.
// For watching a long run, and for the tests that need one.

import { COPS_MASK, EDGE, QUERY_BIT, WORLD_H, WORLD_W } from './params.js';
import { Pickup } from './pickups.js';

const { Grid, Time, Transform } = WEED;
const _near = new Int32Array(1024);
const DIRECTIONS = 16;
const LOOK = [40, 85, 150];
/** It goes for what lies this near (px). */
const GEM_PX = 260;

/** The way to the nearest thing to pick up, a unit vector into _gem; 0, 0 with nothing near. */
function nearestPickup(hero) {
  const lying = Pickup.getAllActive();
  let best = GEM_PX * GEM_PX;
  _gem.x = _gem.y = 0;
  for (let k = 0; k < lying.length; k++) {
    const dx = Transform.x[lying[k]] - hero.x;
    const dy = Transform.y[lying[k]] - hero.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= best) continue;
    best = d2;
    const d = Math.sqrt(d2) || 1;
    _gem.x = dx / d;
    _gem.y = dy / d;
  }
}
const _gem = { x: 0, y: 0 };

/** Where to go from the hero's place into `out` (a unit vector). */
export function bot(hero, out) {
  let bestScore = -Infinity;
  const turn = Time.simNowMs * 0.00006;
  nearestPickup(hero);
  for (let k = 0; k < DIRECTIONS; k++) {
    const a = (k / DIRECTIONS) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Keeps to its circle round the farm, and to where it was going.
    const toX = WORLD_W * (0.5 + 0.28 * Math.cos(turn)) - hero.x;
    const toY = WORLD_H * (0.5 + 0.28 * Math.sin(turn)) - hero.y;
    const to = Math.sqrt(toX * toX + toY * toY) || 1;
    let score = ((toX * c + toY * s) / to) * Math.min(1, to / 500) * 0.5
      + (out.x * c + out.y * s) * 0.5 + (_gem.x * c + _gem.y * s) * 1.3;
    for (const far of LOOK) {
      const x = hero.x + c * far;
      const y = hero.y + s * far;
      const crowd = Math.min(_near.length, Grid.overlapCircle(x, y, far * 0.42, _near, COPS_MASK, QUERY_BIT));
      score -= (crowd * 28) / far;
      if (x < EDGE + 40 || y < EDGE + 40 || x > WORLD_W - EDGE - 40 || y > WORLD_H - EDGE - 40) score -= 4;
    }
    if (score > bestScore) {
      bestScore = score;
      _best.x = c;
      _best.y = s;
    }
  }
  out.x = _best.x;
  out.y = _best.y;
}
const _best = { x: 1, y: 0 };
