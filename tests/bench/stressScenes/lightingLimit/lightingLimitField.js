// Where lightingLimitStressScene puts its lamps, sprites and walls, and the work that makes for the lighting worker. Plain
// functions of the load, without the engine: the scene spawns from them, and lightingWorkerLimit.mjs counts with them.
import { mulberry32 } from '../../benchMath.js';

const SEED = 0x11617;
/**
 * The world fills a 1920 x 1080 canvas at this zoom. Further away the engine keeps fewer shadows a lamp (N-413: from zoom x
 * lighting.shadowResolution under 0.25), so this is the widest view in which nothing is spared.
 */
export const ZOOM = 0.5;
export const WORLD_W = 1920 / ZOOM;
export const WORLD_H = 1080 / ZOOM;
/** How far a lamp sways from its place (px), so no row of the walls is kept from the frame before. */
export const SWAY_PX = 12;

/** The lamps on a grid with some jitter; the sprites and the walls anywhere. Each kind has a seed of its own. */
export function lightingField({ lamps, sprites, walls }) {
  const lampRng = mulberry32(SEED);
  const cols = Math.max(1, Math.round(Math.sqrt(lamps * (WORLD_W / WORLD_H))));
  const rows = Math.max(1, Math.ceil(lamps / cols));
  const lampAt = [];
  for (let i = 0; i < lamps; i++) {
    lampAt.push({
      x: (((i % cols) + 0.5 + (lampRng() - 0.5) * 0.4) / cols) * WORLD_W,
      y: ((Math.floor(i / cols) + 0.5 + (lampRng() - 0.5) * 0.4) / rows) * WORLD_H,
      phase: lampRng() * 6.283,
    });
  }
  const spriteRng = mulberry32(SEED ^ 0x5b17e);
  const spriteAt = [];
  for (let i = 0; i < sprites; i++) {
    spriteAt.push({
      x: spriteRng() * WORLD_W, y: spriteRng() * WORLD_H, r: 20 + spriteRng() * 40,
      pace: 0.4 + spriteRng() * 0.8, phase: spriteRng() * 6.283, scale: 0.5 + spriteRng() * 0.4,
    });
  }
  const wallRng = mulberry32(SEED ^ 0x3a11);
  const wallAt = [];
  for (let i = 0; i < walls; i++) {
    wallAt.push({ x: wallRng() * WORLD_W, y: wallRng() * WORLD_H, width: 16 + wallRng() * 32, height: 16 + wallRng() * 32 });
  }
  return { lampAt, spriteAt, wallAt };
}

/**
 * The pairs the lighting worker goes through: the shadows it packs (a lamp and a sprite in its reach, `perLamp` at most) and
 * the walls it sweeps (a lamp and a wall in its reach). `shadows` 0: none are packed. Counted from the places at the start.
 */
export function lightingLoad({ lampAt, spriteAt, wallAt }, { reach, perLamp, shadows: shadowsOn }) {
  const near = (lamp, others) => {
    let n = 0;
    for (const o of others) {
      const dx = o.x - lamp.x;
      const dy = o.y - lamp.y;
      if (dx * dx + dy * dy <= reach * reach) n++;
    }
    return n;
  };
  let shadows = 0;
  let wallPairs = 0;
  for (const lamp of lampAt) {
    if (shadowsOn) shadows += Math.min(perLamp, near(lamp, spriteAt));
    wallPairs += near(lamp, wallAt);
  }
  return { shadows, wallPairs };
}
