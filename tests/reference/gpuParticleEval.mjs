// GPU particles in JavaScript: the closed form the vertex shaders (src/shaders/gpuParticle.*) evaluate, for the tests
// and as the function GpuParticles.evaluate takes ("where is that particle now?", debugging). It takes a particle's
// numbers once drawn: a record (gpuParticleLayout.js GPU_REC), which src/util/gpuParticleRecord.js makes from its call's
// recipe. A particle is where a stepped one (steppedParticles.mjs) is at whole frames, by semi-implicit Euler (v += a;
// p += v), so without drag
//   p(t) = p0 + v0·t + a·(t² + t) / 2              t = age in frames (ms / 16.67)
// and with drag d (per frame) the exact solution of dv/dt = a - d·v:
//   p(t) = p0 + (a/d)·t + (v0 - a/d)·(1 - e^(-d·t)) / d
// Flat: gravity on y. Heighted: the ground point (x, y) moves without gravity, the height z with it (px of height,
// positive up, as Transform.z: gravity takes from vz), drawn z x heightScaleY higher (the camera's). It lands, bounces,
// rests and fades by the stepped one's rule, walked flight by flight from its birth. Eases are applyParticleEase (its
// expo eases sample a 256-entry table; the shaders compute them exactly, within
// 1e-3).

import { applyParticleEase } from '../../src/util/particleTween.js';
import {
  GPU_FLAG, GPU_FLIGHT, GPU_FLOOR, GPU_FRAME_MS, GPU_REC,
} from '../../src/util/gpuParticleLayout.js';

const _f = new Float32Array(1);
const _u = new Uint32Array(_f.buffer);

/** The uint32 bits of a float (a record's `_T` fields). */
export function floatBits(v) {
  _f[0] = v;
  return _u[0];
}

/**
 * Position along one axis after `t` frames with constant acceleration `a` and drag `d` per frame.
 * @param {number} p0
 * @param {number} v0
 * @param {number} a
 * @param {number} d
 * @param {number} t
 */
export function gpuTravel(p0, v0, a, d, t) {
  if (d < GPU_FLIGHT.DRAG_MIN) return p0 + v0 * t + (a * (t * t + t)) * 0.5;
  const terminal = a / d;
  return p0 + terminal * t + ((v0 - terminal) * (1 - Math.exp(-d * t))) / d;
}

/**
 * The shaders' flightFrames: the whole frames a flight takes from height `z0` at speed `vz` (px of height/frame,
 * positive up) to the floor, under gravity `g` and drag `d` per frame. GPU_FLIGHT.NEVER: it does not come down.
 */
export function flightFrames(z0, vz, g, d) {
  const dragged = d >= GPU_FLIGHT.DRAG_MIN;
  const rise = dragged ? vz : vz - 0.5 * g;
  const under = rise * rise + 2 * g * z0;
  if (rise < 0 ? under < 0 : g <= 0) return z0 + rise - g > 0 ? GPU_FLIGHT.NEVER : 0; // 0: still, on the floor
  let n = rise < 0 ? (2 * z0) / (Math.sqrt(under) - rise) : (rise + Math.sqrt(under)) / g;
  if (dragged) {
    const terminal = -g / d;
    const extra = vz - terminal;
    if (g > 0) {
      const line = (z0 + extra / d) / -terminal;
      n = extra > 0 ? Math.min(n, line) : Math.max(n, line);
    }
    for (let k = 0; k < GPU_FLIGHT.DRAG_STEPS; k++) {
      const left = Math.exp(-d * n);
      n -= (z0 + terminal * n + (extra * (1 - left)) / d) / Math.min(terminal + extra * left, -1e-6);
    }
  }
  return Math.ceil(n - GPU_FLIGHT.SLACK);
}

/**
 * The shaders' floorWalk: a particle `t` frames old that has been at the floor.
 * @param {number} floorBits GPU_REC.FLOOR_T
 * @returns {{ run: number, z: number, rest: number, bounced: number }} the frames of ground travel it has made at the
 *   speed it was born with, its height, the frames since it came to rest (-1: it is in a bounce), and its bounces so far
 */
export function floorWalk(t, z0, vz, g, d, floorBits) {
  const bounces = (floorBits >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
  const friction = ((floorBits >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
  const bounciness = ((floorBits >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
  const euler = d < GPU_FLIGHT.DRAG_MIN ? g : 0;
  const weakest = Math.max(GPU_FLIGHT.MIN_REBOUND_FRAMES * g, GPU_FLIGHT.MIN_REBOUND);
  let run = 0;
  let ground = 1;
  let bounced = 0;
  for (let k = 0; k <= bounces; k++) {
    const n = flightFrames(z0, vz, g, d);
    if (t < n) {
      return { run: gpuTravel(run, ground, 0, d, t), z: Math.max(gpuTravel(z0, vz, -g, d, t), 0), rest: -1, bounced };
    }
    t -= n;
    const slowed = d < GPU_FLIGHT.DRAG_MIN ? 1 : Math.exp(-d * n);
    const reach = d < GPU_FLIGHT.DRAG_MIN ? n : (1 - slowed) / d;
    run += ground * reach;
    const rebound = (g * reach + euler - vz * slowed) * bounciness;
    if (k === bounces || rebound <= weakest) break;
    bounced++;
    ground *= friction * slowed;
    z0 = 0;
    vz = rebound + Math.max(euler, 0);
  }
  return { run, z: 0, rest: t, bounced };
}

function lerpRgb(from, to, e) {
  const fr = (from >>> 16) & 255, fg = (from >>> 8) & 255, fb = from & 255;
  const tr = (to >>> 16) & 255, tg = (to >>> 8) & 255, tb = to & 255;
  const r = Math.min(255, Math.max(0, Math.round(fr + (tr - fr) * e)));
  const g = Math.min(255, Math.max(0, Math.round(fg + (tg - fg) * e)));
  const b = Math.min(255, Math.max(0, Math.round(fb + (tb - fb) * e)));
  return (r << 16) | (g << 8) | b;
}

const STILL = { growth: 0, fade: 0 };

/** The most frames the landing pass walks a life (gpuParticleLandings.js): 2^23, where a frame count is a whole float. */
const LANDING_FRAMES_MOST = 8388608;

/**
 * DX-GPUDECALS: where and when the particle at `base` stays on the floor (stayOnTheFloor), as the landing pass works it
 * out (gpuParticleLandings.js landingVertex): the frame after it comes to rest, if that is within its life. `at`: ms on
 * its ring's epoch, Infinity where it does not land.
 * @param {Float32Array} rec
 * @param {number} base
 * @param {object} [out]
 * @returns {{ at: number, x: number, y: number }}
 */
export function gpuLanding(rec, base, out = {}) {
  out.at = Infinity;
  out.x = 0;
  out.y = 0;
  const bits = floatBits(rec[base + GPU_REC.EASES_T]);
  if ((bits & GPU_FLAG.HEIGHTED) === 0) return out;
  const life = rec[base + GPU_REC.LIFE];
  const t = Math.min(life / GPU_FRAME_MS, LANDING_FRAMES_MOST);
  const d = rec[base + GPU_REC.DRAG];
  const g = rec[base + GPU_REC.GRAVITY];
  const z0 = rec[base + GPU_REC.Z0];
  const vz = rec[base + GPU_REC.VZ];
  if (!(gpuTravel(z0, vz, -g, d, t) <= 0 || (g < 0 && vz < 0))) return out;
  const walk = floorWalk(t, z0, vz, g, d, floatBits(rec[base + GPU_REC.FLOOR_T]));
  if (!(walk.rest >= 0 && (t - walk.rest + 1) * GPU_FRAME_MS < life)) return out;
  out.at = rec[base + GPU_REC.BIRTH] + (t - walk.rest + 1) * GPU_FRAME_MS;
  out.x = rec[base + GPU_REC.X0] + rec[base + GPU_REC.VX] * walk.run;
  out.y = rec[base + GPU_REC.Y0] + rec[base + GPU_REC.VY] * walk.run;
  return out;
}

/**
 * Evaluate the record at `base` (a float index into `rec`) at `nowMs` on its ring's epoch.
 * @param {Float32Array} rec
 * @param {number} base
 * @param {number} nowMs
 * @param {object} [out]
 * @param {number} [heightScaleY=1] the camera's: screen px a px of height rises (y is drawn z times it higher)
 * @param {{ growth: number, fade: number }} [towards] a camera that height points at: how much larger and fainter a px
 *   of it makes the particle
 * @param {number|null} [stamped] DX-GPUDECALS: the renderer's last frame (ms on the epoch): a particle that stays on the
 *   floor is gone once a frame up to it stamped its landing (gpuLanding), a frame of 60 Hz before `nowMs` by default;
 *   -Infinity, never; null, particle.decals off: it leaves as one that despawns
 * @returns {{ alive: boolean, x: number, y: number, groundY: number, z: number, rest: number, bounced: number,
 *   scaleX: number, scaleY: number, alpha: number, tint: number, rotation: number, frame: number, textureId: number }}
 *   rest: the frames since it came to rest on the floor, -1 before
 */
export function evaluateGpuParticle(rec, base, nowMs, out = {}, heightScaleY = 1, towards = STILL, stamped = nowMs - GPU_FRAME_MS) {
  const birth = rec[base + GPU_REC.BIRTH];
  const life = rec[base + GPU_REC.LIFE];
  let ageMs = nowMs - birth;
  out.alive = ageMs >= 0 && ageMs < life;
  if (!out.alive) return out;
  const t = ageMs / GPU_FRAME_MS;
  let lp = ageMs / life;
  const bits = floatBits(rec[base + GPU_REC.EASES_T]);
  const heighted = (bits & GPU_FLAG.HEIGHTED) !== 0;
  const d = rec[base + GPU_REC.DRAG];
  const g = rec[base + GPU_REC.GRAVITY];
  let x = gpuTravel(rec[base + GPU_REC.X0], rec[base + GPU_REC.VX], 0, d, t);
  let y = gpuTravel(rec[base + GPU_REC.Y0], rec[base + GPU_REC.VY], heighted ? 0 : g, d, t);
  let z = 0;
  let alphaLp = lp;
  let lit = 1;
  out.rest = -1;
  out.bounced = 0;
  if (heighted) {
    const z0 = rec[base + GPU_REC.Z0];
    const vz = rec[base + GPU_REC.VZ];
    z = gpuTravel(z0, vz, -g, d, t);
    if (z <= 0 || (g < 0 && vz < 0)) {
      const floorBits = floatBits(rec[base + GPU_REC.FLOOR_T]);
      const walk = floorWalk(t, z0, vz, g, d, floorBits);
      out.rest = walk.rest;
      out.bounced = walk.bounced;
      x = rec[base + GPU_REC.X0] + rec[base + GPU_REC.VX] * walk.run;
      y = rec[base + GPU_REC.Y0] + rec[base + GPU_REC.VY] * walk.run;
      z = walk.z;
      const landed = Math.min(ageMs, (t - walk.rest + 1) * GPU_FRAME_MS);
      const fade = ((floorBits & GPU_FLOOR.FADE_MASK) * GPU_FLOOR.FADE_MS) / GPU_FRAME_MS;
      let drawn = GPU_FLIGHT.NEVER;
      if (floorBits & GPU_FLOOR.DESPAWN) {
        drawn = 1;
      } else if (floorBits & GPU_FLOOR.STAY) {
        drawn = stamped === null ? 1 : GPU_FLIGHT.NEVER;
        if (walk.rest >= 0) {
          ageMs = landed;
          lp = ageMs / life;
          alphaLp = lp;
          if (stamped !== null && birth + (t - walk.rest + 1) * GPU_FRAME_MS <= stamped) drawn = 0;
        }
      } else if (fade > 0) {
        drawn = fade;
        if (walk.rest >= 0) {
          alphaLp = landed / life;
          lit = 1 - walk.rest / drawn;
        }
      }
      if (walk.rest >= drawn) {
        out.alive = false;
        return out;
      }
    }
  }
  const ease = (shift, at = lp) => applyParticleEase(at, (bits >>> shift) & 15);
  out.x = x;
  out.groundY = y;
  out.z = z;
  out.y = y - z * heightScaleY;
  out.alpha = (rec[base + GPU_REC.ALPHA_FROM] + (rec[base + GPU_REC.ALPHA_TO] - rec[base + GPU_REC.ALPHA_FROM]) * ease(0, alphaLp)) * lit * (1 - Math.min(z * towards.fade, 1));
  out.scaleX = rec[base + GPU_REC.SCALE_X_FROM] + (rec[base + GPU_REC.SCALE_X_TO] - rec[base + GPU_REC.SCALE_X_FROM]) * ease(4);
  out.scaleY = rec[base + GPU_REC.SCALE_Y_FROM] + (rec[base + GPU_REC.SCALE_Y_TO] - rec[base + GPU_REC.SCALE_Y_FROM]) * ease(8);
  out.scaleX *= 1 + z * towards.growth;
  out.scaleY *= 1 + z * towards.growth;
  out.tint = lerpRgb(floatBits(rec[base + GPU_REC.TINT_FROM_T]), floatBits(rec[base + GPU_REC.TINT_TO_T]), ease(12));
  const rot = rec[base + GPU_REC.ROT_FROM] + (rec[base + GPU_REC.ROT_TO] - rec[base + GPU_REC.ROT_FROM]) * ease(16);
  const spin = rec[base + GPU_REC.SPIN_FROM] + (rec[base + GPU_REC.SPIN_TO] - rec[base + GPU_REC.SPIN_FROM]) * ease(20);
  out.rotation = rot + spin * ageMs;
  const frames = ((bits & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1;
  let f = Math.floor(lp * frames);
  if (f >= frames) f = frames - 1;
  out.frame = f;
  const word = floatBits(rec[base + GPU_REC.TEX01_T + (f >> 1)]);
  out.textureId = f & 1 ? word >>> 16 : word & 0xffff;
  return out;
}
