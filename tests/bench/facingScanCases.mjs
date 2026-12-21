/**
 * WS-1: the facing pass's bench cases, browser-safe: facingScanMicrobench.mjs runs them in Node, chrome/facingScan.mjs in
 * Chrome (chromeKernel.mjs). One crowd of N DirectionalSprite entities with bodies in a shared wasm memory, as the engine
 * block holds them (Transform, DirectionalSprite, RigidBody, the velocities, the logicScan region), facing their
 * velocity; a frame turns the walkers (not timed), then the pass (timed):
 *   js      the logic worker's loop as it is without the kernel (logicWorker.js _resolveListDirections, no hook)
 *   simd    the scan kernel's SIMD form then the kept ids' loop (logicWorker.js _scanDirections, _resolveKeptDirections)
 * standing: the share of the crowd that stands for good (0.97 is Predator crowd's, E-597; 1 all; 0 all walk: the kernel
 * leaves nothing out). order: ordered (the active list in spawn order: the kernel's runs of four), shuffled. cold: a
 * 32 MB sweep between the step and the pass (the columns out of cache, as the logic worker finds them after its ticks).
 * The checksum is the directions drawn after the run: every side's must be equal.
 */
import { mulberry32 } from './benchMath.js';
import { DirectionalSprite, FACING_FROM, NO_DIRECTION } from '../../src/components/directionalSprite.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { FACING_MIN_SPEED } from '../../src/core/facingColumns.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { facingScanKernelOf, writeFacingScanTable } from '../../src/core/facingScanClient.js';
import { installAtlas } from '../helpers/atlas.mjs';

const VELOCITY = FACING_FROM.VELOCITY;
const SPEED2 = FACING_MIN_SPEED * FACING_MIN_SPEED;
const LPC = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];

/** The crowd in a fresh shared memory: n entities, `standing` of them still; its list and the kernel's slice byte. */
function crowd(n, standing, order, seed) {
  const sizes = [Transform, DirectionalSprite, RigidBody].map((C) => C.getBufferSize(n));
  const total = sizes.reduce((a, b) => a + b, 0) + n * 8 + logicScanBytes(1) + 64 * 8;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, n, place(sizes[0]));
  DirectionalSprite.initializeArrays(memory.buffer, n, place(sizes[1]));
  RigidBody.initializeArrays(memory.buffer, n, place(sizes[2]));
  RigidBody.vx = new Float32Array(memory.buffer, place(n * 4), n);
  RigidBody.vy = new Float32Array(memory.buffer, place(n * 4), n);
  const scanByte = place(logicScanBytes(1));
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(n)), n);
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(n);
  LightEmitter.clearArrays();
  SpriteSheetRegistry.clearForSceneUnload();
  DirectionalSprite._tables = [];
  installAtlas({ animations: {}, sheets: { civil: { animations: Object.fromEntries(LPC.map((a) => [a, 1])) } } },
    { civil: { directions: buildDirectionTable('civil', { walk: { up: LPC[0], left: LPC[1], down: LPC[2], right: LPC[3] } }, LPC) } });
  const id = SpriteSheetRegistry.getSpritesheetId('civil');
  const rand = mulberry32(seed);
  const heading = new Float64Array(n);
  const walks = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    Transform.active[i] = 1;
    RigidBody.active[i] = 1;
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.scaleX[i] = 1;
    SpriteRenderer.scaleY[i] = 1;
    SpriteRenderer.spritesheetId[i] = id;
    SpriteRenderer.animationState[i] = 255;
    DirectionalSprite.resetRow(i);
    DirectionalSprite.facingFrom[i] = VELOCITY;
    DirectionalSprite.setGroup(i, 'walk');
    heading[i] = rand() * Math.PI * 2;
    walks[i] = rand() >= standing ? 1 : 0;
    // A stander's last step: it faces where it stopped.
    RigidBody.vx[i] = Math.cos(heading[i]) * 60;
    RigidBody.vy[i] = Math.sin(heading[i]) * 60;
    DirectionalSprite.resolve(i);
    DirectionalSprite.notified[i] = DirectionalSprite.directionIndex[i];
    if (!walks[i]) {
      RigidBody.vx[i] = 0;
      RigidBody.vy[i] = 0;
    }
  }
  const ids = Array.from({ length: n }, (_, i) => i);
  if (order === 'shuffled') {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = ids[i];
      ids[i] = ids[j];
      ids[j] = t;
    }
  }
  const list = new Uint32Array(n + 1);
  list[0] = n;
  list.set(ids, 1);
  return { memory, scanByte, list, heading, walks };
}

/** A frame's turn of the walkers (60 px/s along a heading that turns 0.02 rad). */
function step(n, heading, walks) {
  const vx = RigidBody.vx;
  const vy = RigidBody.vy;
  for (let i = 0; i < n; i++) {
    if (walks[i] === 0) continue;
    const h = heading[i] + (i & 1 ? 0.02 : -0.02);
    heading[i] = h;
    vx[i] = Math.cos(h) * 60;
    vy[i] = Math.sin(h) * 60;
  }
}

/** logicWorker.js _resolveListDirections (no hook: the direction heard is only written). */
function jsPass(list, from, to) {
  const C = DirectionalSprite;
  const active = Transform.active;
  const directionIndex = C.directionIndex;
  const notified = C.notified;
  const facingFrom = C.facingFrom;
  const body = RigidBody.active;
  const vx = RigidBody.vx;
  const vy = RigidBody.vy;
  for (let idx = from; idx < to; idx++) {
    const e = list[1 + idx];
    if (active[e] === 0) continue;
    if (facingFrom[e] === VELOCITY && body[e] !== 0 && directionIndex[e] !== NO_DIRECTION
      && !(vx[e] * vx[e] + vy[e] * vy[e] > SPEED2)) {
      if (directionIndex[e] !== notified[e]) notified[e] = directionIndex[e];
      continue;
    }
    C.resolve(e);
    if (directionIndex[e] !== notified[e]) notified[e] = directionIndex[e];
  }
}

/** logicWorker.js _resolveKeptDirections (no hook). */
function keptPass(out, kept) {
  const C = DirectionalSprite;
  const active = Transform.active;
  const directionIndex = C.directionIndex;
  const notified = C.notified;
  const facingFrom = C.facingFrom;
  const body = RigidBody.active;
  const vx = RigidBody.vx;
  const vy = RigidBody.vy;
  for (let j = 0; j < kept; j++) {
    const e = out[j];
    if (active[e] === 0) continue;
    if (facingFrom[e] === VELOCITY && body[e] !== 0 && directionIndex[e] !== NO_DIRECTION
      && !(vx[e] * vx[e] + vy[e] * vy[e] > SPEED2)) {
      if (directionIndex[e] !== notified[e]) notified[e] = directionIndex[e];
      continue;
    }
    C.resolve(e);
    if (directionIndex[e] !== notified[e]) notified[e] = directionIndex[e];
  }
}

/** logicWorker.js _scanDirections, its back-off in `type` (scanSkip, scanWait). */
function scanPass(k, table, list, from, to, type) {
  const chunk = k.ids;
  for (let pos = from; pos < to; pos += SCAN_CHUNK) {
    const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
    if (type.scanSkip > 0) {
      type.scanSkip--;
      jsPass(list, pos, end);
      continue;
    }
    chunk.set(list.subarray(1 + pos, 1 + end));
    const kept = k.scan(table, end - pos);
    if (kept * 2 > end - pos) {
      type.scanSkip = type.scanWait;
      type.scanWait = type.scanWait < 32 ? type.scanWait * 2 : 32;
    } else {
      type.scanWait = 1;
    }
    keptPass(k.out, kept);
  }
}

const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

function checksum(n) {
  let h = 0x811c9dc5;
  const d = DirectionalSprite.directionIndex;
  const a = SpriteRenderer.animationState;
  for (let i = 0; i < n; i++) h = Math.imul(h ^ (d[i] * 257 + a[i]), 0x01000193);
  return h >>> 0;
}

/**
 * One case: per side, the median ms a frame of the pass over `reps` reps of `frames` frames (after two warm-up reps),
 * ns an entity, and the checksum.
 */
export async function benchFacing(wasmBytes, {
  n = 40000, standing = 0.97, order = 'ordered', cold = true, frames = 60, reps = 7,
  sides = ['js', 'simd'], seed = 0x5ca9,
} = {}) {
  const module = await WebAssembly.compile(wasmBytes);
  const result = { n, standing, order, cold, frames, reps };
  for (const side of sides) {
    const w = crowd(n, standing, order, seed);
    let pass;
    if (side === 'js') {
      pass = () => jsPass(w.list, 0, n);
    } else {
      const instance = await WebAssembly.instantiate(module, { env: { memory: w.memory } });
      const k = facingScanKernelOf(instance.exports, w.memory, { logicScanByte: w.scanByte, entities: n }, 0);
      const table = writeFacingScanTable(k, 0, DirectionalSprite, Transform.active, RigidBody.active, RigidBody.vx, RigidBody.vy);
      if (table < 0) throw new Error('facingScanCases: a column outside the memory');
      const type = { scanSkip: 0, scanWait: 1 };
      pass = () => scanPass(k, table, w.list, 0, n, type);
    }
    const perRep = [];
    for (let r = 0; r < reps + 2; r++) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        step(n, w.heading, w.walks);
        if (cold) evict();
        const t0 = performance.now();
        pass();
        ms += performance.now() - t0;
      }
      if (r >= 2) perRep.push(ms / frames);
    }
    const sorted = perRep.slice().sort((a, b) => a - b);
    const ms = sorted[reps >> 1];
    result[side] = { msPerFrame: ms, nsPerEntity: (ms * 1e6) / n, min: sorted[0], max: sorted[reps - 1], checksum: checksum(n) };
  }
  const sums = sides.map((s) => result[s].checksum);
  result.same = sums.every((c) => c === sums[0]);
  return result;
}

/** The plan's cases: 97 % standing (the main one), all standing, all walking; ordered and shuffled; 40 000 and 240 000. */
export const FACING_CASES = [
  { n: 40000, standing: 0.97, order: 'ordered' },
  { n: 40000, standing: 0.97, order: 'shuffled' },
  { n: 40000, standing: 1, order: 'ordered' },
  { n: 40000, standing: 0, order: 'ordered' },
  { n: 240000, standing: 0.97, order: 'ordered' },
  { n: 240000, standing: 0, order: 'ordered' },
];
