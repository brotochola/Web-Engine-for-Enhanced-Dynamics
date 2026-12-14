/**
 * Pack LiquidFun HEAP poses into a compute layer's particles SSBO.
 */
import { LiquidFun } from '../core/liquidFun.js';
import { onSceneReset } from '../util/sceneReset.js';

export const PARTICLE_FLOATS = 8;

/** Reused pack result (no alloc in the hot loop). */
export const PARTICLE_OUT = { particleCount: 0 };

let _overflowWarned = 0;

let _packU32 = null;
let _packU32Buf = null;
let _packU32Off = 0;
let _packU32Len = 0;

// N-666: the next scene warns again, and the view of its layer's particles goes with it.
onSceneReset(() => {
  _overflowWarned = 0;
  _packU32 = null;
  _packU32Buf = null;
  _packU32Off = 0;
  _packU32Len = 0;
});

function u32View(particleData) {
  const buf = particleData.buffer;
  const off = particleData.byteOffset;
  const len = particleData.length;
  if (_packU32 && _packU32Buf === buf && _packU32Off === off && _packU32Len === len) {
    return _packU32;
  }
  _packU32 = new Uint32Array(buf, off, len);
  _packU32Buf = buf;
  _packU32Off = off;
  _packU32Len = len;
  return _packU32;
}

function packOne(particleData, u32, written, x, y, vx, vy, userData) {
  const b = written * PARTICLE_FLOATS;
  particleData[b] = x;
  particleData[b + 1] = y;
  particleData[b + 2] = vx;
  particleData[b + 3] = vy;
  u32[b + 4] = userData >>> 0;
  u32[b + 5] = 0;
  u32[b + 6] = 0;
  u32[b + 7] = 0;
}

/**
 * Pack live particles whose emit `layer` / `layers` include this compute layer.
 * Missing `layerMask` column (heap-only tests) packs the live LF prefix.
 * @param {number} layerId
 * @param {Float32Array} particleData
 * @param {number} maxParticles
 * @returns {{ particleCount: number }}
 */
export function packLiquidFunParticles(layerId, particleData, maxParticles) {
  const cap = maxParticles | 0;
  if (!particleData || cap <= 0) {
    PARTICLE_OUT.particleCount = 0;
    return PARTICLE_OUT;
  }
  const want = 1 << (layerId | 0);
  let written = 0;
  const u32 = u32View(particleData);

  const views = LiquidFun.getViews();
  if (views && views.count && views.x && views.y) {
    const live = views.count[0] | 0;
    const maxN = views.maxCount | 0;
    const n = live < maxN ? live : maxN;
    const x = views.x;
    const y = views.y;
    const vx = views.vx;
    const vy = views.vy;
    const mask = views.layerMask;
    const userData = views.userData;
    for (let i = 0; i < n; i++) {
      if (mask && !(mask[i] & want)) continue;
      if (written >= cap) {
        if (!_overflowWarned) {
          _overflowWarned = 1;
          console.warn(`packLiquidFunParticles: overflow (maxParticles=${cap})`);
        }
        PARTICLE_OUT.particleCount = written;
        return PARTICLE_OUT;
      }
      packOne(particleData, u32, written, x[i], y[i], vx ? vx[i] : 0, vy ? vy[i] : 0, userData ? userData[i] : 0);
      written++;
    }
  }

  PARTICLE_OUT.particleCount = written;
  return PARTICLE_OUT;
}
