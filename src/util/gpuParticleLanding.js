// Where and when GPU particles come to rest on the floor, for the thread that stamps their decals
// (workers/gpuDecalStamps.js): nothing reads the particles back, so it works it out from their numbers. The same closed
// form the vertex shaders draw them by (gpuParticle.vert.glsl floorWalk and flightFrames, with the reasons;
// tests/reference/gpuParticleEval.mjs), here in one loop without a call: a burst has hundreds of thousands of them, and
// a double passed to or returned from a call is boxed.

import {
  GPU_FLAG,
  GPU_FLIGHT,
  GPU_FLOOR,
  GPU_FRAME_MS,
  GPU_REC,
  GPU_RECORD_FLOATS,
} from './gpuParticleLayout.js';

/** A landing in the output of gpuParticleLandings: GPU_LANDING_FIELDS doubles. */
export const GPU_LANDING_FIELDS = 3;
export const GPU_LANDING = Object.freeze({
  AGE: 0, // ms since its birth; Infinity: it does not land within its life, or has no height
  X: 1, Y: 2, // the ground point it rests at, world px
});

const { DRAG_MIN, DRAG_STEPS, SLACK, NEVER, MIN_REBOUND, MIN_REBOUND_FRAMES } = GPU_FLIGHT;

/**
 * The landings of `count` particles, from their numbers as gpuParticleRecords draws them. A landing is the frame the CPU
 * runs its floor rule on, one after the particle reached the floor for the last time: when a particle that stays
 * is stamped, one that despawns is gone, and a fade has run for a frame.
 * @param {Float32Array} rec GPU_RECORD_FLOATS a particle (GPU_REC), from 0
 * @param {Uint32Array} bits the same memory
 * @param {number} count
 * @param {Float64Array} out GPU_LANDING_FIELDS a particle, from 0
 */
export function gpuParticleLandings(rec, bits, count, out) {
  for (let k = 0, b = 0, o = 0; k < count; k++, b += GPU_RECORD_FLOATS, o += GPU_LANDING_FIELDS) {
    out[o + GPU_LANDING.AGE] = Infinity;
    if ((bits[b + GPU_REC.EASES_T] & GPU_FLAG.HEIGHTED) === 0) continue;
    const g = rec[b + GPU_REC.GRAVITY];
    const d = rec[b + GPU_REC.DRAG];
    const dragged = d >= DRAG_MIN;
    let z0 = rec[b + GPU_REC.Z0];
    let vz = rec[b + GPU_REC.VZ];
    // Drag alone stops it before the floor: the shaders find it above it at any age.
    if (g === 0 && dragged && z0 + vz / d > 0) continue;
    // An endless life still ends before a flight that never comes down.
    const lifeFrames = Math.min(rec[b + GPU_REC.LIFE] / GPU_FRAME_MS, NEVER);
    const floorBits = bits[b + GPU_REC.FLOOR_T];
    const bounces = (floorBits >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
    const friction = ((floorBits >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
    const bounciness = ((floorBits >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
    const euler = dragged ? 0 : g;
    const weakest = Math.max(MIN_REBOUND_FRAMES * g, MIN_REBOUND);
    let landed = 0; // the frame it is at the floor
    let run = 0; // frames of ground travel at the speed it was born with
    let ground = 1; // the share of that speed left
    for (let flight = 0; flight <= bounces; flight++) {
      const rise = vz - 0.5 * euler;
      const under = rise * rise + 2 * g * z0;
      let n = 0;
      const down = rise < 0 ? under >= 0 : g > 0;
      if (!down) n = z0 + rise - g > 0 ? NEVER : 0;
      else if (rise < 0) n = (2 * z0) / (Math.sqrt(under) - rise);
      else n = (rise + Math.sqrt(under)) / g;
      if (dragged && down) {
        const terminal = -g / d;
        const extra = vz - terminal;
        if (g > 0) {
          const line = (z0 + extra / d) / -terminal;
          n = extra > 0 ? Math.min(n, line) : Math.max(n, line);
        }
        for (let step = 0; step < DRAG_STEPS; step++) {
          const left = Math.exp(-d * n);
          n -= (z0 + terminal * n + (extra * (1 - left)) / d) / Math.min(terminal + extra * left, -1e-6);
        }
      }
      n = Math.ceil(n - SLACK);
      landed += n;
      if (!(landed + 1 < lifeFrames)) break;
      let slowed = 1;
      let reach = n;
      if (dragged) {
        slowed = Math.exp(-d * n);
        reach = (1 - slowed) / d;
      }
      run += ground * reach;
      const rebound = (g * reach + euler - vz * slowed) * bounciness;
      if (rebound <= weakest) break;
      ground *= friction * slowed;
      z0 = 0;
      vz = rebound + Math.max(euler, 0);
    }
    if (!(landed + 1 < lifeFrames)) continue;
    out[o + GPU_LANDING.AGE] = (landed + 1) * GPU_FRAME_MS;
    out[o + GPU_LANDING.X] = rec[b + GPU_REC.X0] + rec[b + GPU_REC.VX] * run;
    out[o + GPU_LANDING.Y] = rec[b + GPU_REC.Y0] + rec[b + GPU_REC.VY] * run;
  }
}
