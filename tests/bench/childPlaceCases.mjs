/**
 * WS-7: pre-render's children passes, the JavaScript (tests/reference/childPlaceJs.mjs ChildPassesJs: _composeChildren and
 * _placeChildren as they were, in doubles) against the kernel (wasm/childPlace.c through childPlaceClient.js, in the order
 * preRenderWorker.js calls it), on one world of parentStress's shape (tests/bench/stressScenes/parentStressScene.js):
 * parents with a body each, drifting and spinning, each with `children` sprites on a ring turned with it, chains `depth`
 * deep, the children listed parents first. Browser-safe: childPlaceMicrobench.mjs runs the cases in Node,
 * chrome/childPlace.mjs in Chrome.
 *
 * A frame: the bodies' latched poses at frame f (a closed form of f, so the sides see the same frames), logic's poses of
 * the children (its walk, in floats), the logic frame held with the children's local poses copied (N-714), then the timed
 * compose, the collect's rows (every parent and child drawn, in entity order, at the poses logic gave them: not timed),
 * the timed placement. The sides alternate rep by rep on the one world, each with its own marks, caches and poses; the
 * rows are written again before each placement.
 */
import { LINK_LIST_COUNT, LINK_LIST_SEQ, Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { memoryFence } from '../../src/util/memoryFence.js';
import {
  PLACE_ALOFT, PLACE_ANGLE, PLACE_ANGLE_CHILD, PLACE_MARKED, PLACE_MOVED, PLACE_TURNED,
} from '../../src/core/childPlaceLayout.js';
import { childPlaceKernelOf, writeComposeColumns, writeRowColumns } from '../../src/workers/childPlaceClient.js';
import { ChildPassesJs } from '../reference/childPlaceJs.mjs';
import { sincosInFloats } from '../reference/childWalk.mjs';
import { mulberry32 } from './benchMath.js';
import { collectMemory, useBodies, useSortY } from './preRenderCollectKernel.mjs';

const f = Math.fround;
const Y_SORT_K = DECORATION_Y_SORT_SCALE;
const FIRST = 4; // parentStress's four walls come first
const WORLD_W = 4000;
const WORLD_H = 3000;
const DT = 1 / 60;
const POSE_F32 = new Float32Array(1);
const POSE_U32 = new Uint32Array(POSE_F32.buffer);
const SINCOS = new Float32Array(2);

/**
 * The world: `parents` parents (a body each with `bodies`, else body-less posts at Transform's pose), `children` ring
 * children each, chains `depth` deep, listed level by level (`order` 'shuffled': each level's entries shuffled). `still`:
 * nothing moves. `held`: a logic frame held (capture bound) with the children's local poses copied. `sortY`: the Y-sort
 * key of each moved row; `anchors` 'center' (parentStress's sprites: the foot line through the frame's size) or 'feet'.
 */
export function placeWorld({
  parents = 3000, children = 4, depth = 1, bodies = true, still = false, held = true, interpolate = false, sortY = false,
  anchors = 'center', order = 'ordered', wide = false, seed = 0x9a7e,
} = {}) {
  const kids = parents * children * depth;
  const n = FIRST + parents + kids;
  const js = new ChildPassesJs();
  const m = collectMemory(js, n, n, { capture: held, wide });
  const v = m.views;
  const rng = mulberry32(seed);
  const drawn = (e, scale) => {
    v.tActive[e] = 1;
    v.sActive[e] = 1;
    v.sVisible[e] = 1;
    v.halfW[e] = 50 * scale;
    v.halfH[e] = 50 * scale;
    v.anchorX[e] = 0.5;
    v.anchorY[e] = anchors === 'feet' ? 1 : 0.5;
    v.scaleX[e] = scale;
    v.scaleY[e] = scale;
    v.faceC[e] = 1;
    v.lastTexture[e] = 0;
  };
  v.frameW.fill(100);
  v.frameH.fill(100);
  // The parents' motion, a closed form of the frame (motion(f) below).
  const x0 = new Float64Array(n);
  const y0 = new Float64Array(n);
  const a0 = new Float64Array(n);
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const spin = new Float64Array(n);
  for (let p = 0; p < parents; p++) {
    const e = FIRST + p;
    drawn(e, 0.2);
    const angle = rng() * Math.PI * 2;
    x0[e] = 60 + rng() * (WORLD_W - 120);
    y0[e] = 60 + rng() * (WORLD_H - 120);
    a0[e] = angle;
    vx[e] = still ? 0 : Math.cos(angle) * 120;
    vy[e] = still ? 0 : Math.sin(angle) * 120;
    spin[e] = still ? 0 : (rng() * 2 - 1) * 2;
    if (bodies) v.rb[e] = 1;
  }
  // The children: spawn order (a ring child, then its chain), as the scene spawns them.
  const levels = Array.from({ length: depth }, () => []);
  let c = FIRST + parents;
  for (let p = 0; p < parents; p++) {
    for (let k = 0; k < children; k++) {
      const turn = (k / children) * Math.PI * 2;
      let up = FIRST + p;
      for (let d = 0; d < depth; d++, c++) {
        drawn(c, 0.1);
        Transform.parent[c] = up;
        Transform.localX[c] = d === 0 ? Math.cos(turn) * 22 : 12;
        Transform.localY[c] = d === 0 ? Math.sin(turn) * 22 : 0;
        Transform.localRotation[c] = d === 0 ? turn : 0.3;
        levels[d].push(c);
        up = c;
      }
    }
  }
  if (order === 'shuffled') {
    for (const level of levels) {
      for (let i = level.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [level[i], level[j]] = [level[j], level[i]];
      }
    }
  }
  const list = levels.flat();
  Transform.childList.set(list);
  Transform.links[LINK_LIST_COUNT] = list.length;
  Transform.links[LINK_LIST_SEQ] = 2;
  // The logic frame held: its local poses, copied for every child (each is under a body at some depth).
  let slot = null;
  if (held) {
    slot = m.capture.slots[0];
    slot.localX.set(Transform.localX);
    slot.localY.set(Transform.localY);
    slot.localRotation.set(Transform.localRotation);
    slot.localZ.set(Transform.localZ);
    if (bodies) for (const e of list) slot.localFrame[e] = 1;
  }
  const fields = (w) => {
    for (const key of ['_renderableY', '_renderableType', '_renderableIndex', '_collectPx', '_collectPy', '_collectRotC',
      '_collectRotS', '_collectZ', '_spriteRowOf']) {
      w[key] = js[key];
    }
    if (bodies) useBodies(w, m, { prev: interpolate, interpolate, alpha: 0.5 });
    if (sortY) useSortY(w, m, () => 0);
    w._rowIndexByKernel = true;
    w._captureBound = held;
    w._heldFrame = held ? 1 : 0;
    if (held) {
      w._heldLocalX = slot.localX;
      w._heldLocalY = slot.localY;
      w._heldLocalRot = slot.localRotation;
      w._heldLocalZ = slot.localZ;
      w._heldLocalFrame = slot.localFrame;
    }
  };
  fields(js);
  js._childMark = new Uint8Array(n);
  return { n, m, v, js, fields, list, levels, x0, y0, a0, vx, vy, spin, parents, bodies, still };
}

/** The bodies' poses at frame `frame` (both generations: the one before at frame - 1), Transform's, and logic's walk. */
export function motion(w, frame) {
  const { v, n } = w;
  for (let e = FIRST; e < FIRST + w.parents; e++) {
    for (let g = 0; g < 2; g++) {
      const t = (frame - g) * DT;
      let x = (w.x0[e] + w.vx[e] * t) % WORLD_W;
      let y = (w.y0[e] + w.vy[e] * t) % WORLD_H;
      if (x < 0) x += WORLD_W;
      if (y < 0) y += WORLD_H;
      const a = w.a0[e] + w.spin[e] * t;
      if (g === 0) {
        v.px[e] = v.x[e] = x;
        v.py[e] = v.y[e] = y;
        v.pc[e] = v.rotC[e] = Math.cos(a);
        v.ps[e] = v.rotS[e] = Math.sin(a);
      } else {
        v.qx[e] = x;
        v.qy[e] = y;
        v.qc[e] = Math.cos(a);
        v.qs[e] = Math.sin(a);
      }
    }
  }
  // Logic's walk (wasm/childCompose.c's arithmetic), parents first.
  const parent = Transform.parent;
  for (const c of w.list) {
    if (c >= n) continue;
    const p = parent[c];
    sincosInFloats(Transform.localRotation[c], SINCOS);
    const pc = v.rotC[p];
    const ps = v.rotS[p];
    const lx = Transform.localX[c];
    const ly = Transform.localY[c];
    v.x[c] = f(v.x[p] + f(pc * lx)) - f(ps * ly);
    v.y[c] = f(v.y[p] + f(ps * lx)) + f(pc * ly);
    v.rotC[c] = f(pc * SINCOS[0]) - f(ps * SINCOS[1]);
    v.rotS[c] = f(ps * SINCOS[0]) + f(pc * SINCOS[1]);
    v.z[c] = v.z[p] + Transform.localZ[c];
  }
}

/** The collect's rows: every drawn entity in entity order, at Transform's pose (the bodies' latched pose). */
export function stampRows(w, side) {
  const { v, n } = w;
  let r = 0;
  for (let e = FIRST; e < n; e++) {
    v.oIndex[r] = e;
    v.oType[r] = 0;
    const body = w.bodies && e < FIRST + w.parents;
    v.oX[r] = body ? v.px[e] : v.x[e];
    v.oPy[r] = body ? v.py[e] : v.y[e];
    v.oRc[r] = body ? v.pc[e] : v.rotC[e];
    v.oRs[r] = body ? v.ps[e] : v.rotS[e];
    v.oZ[r] = v.z[e];
    v.oY[r] = 0;
    v.rowOf[e] = r;
    r++;
  }
  side._renderableCount = r;
  side._collectSame = true;
  side._poseSeen = 0;
}

/** The kernel's side: the reference's fields (its _storeEntitySortY), the kernel and its region's columns. */
export function kernelSide(w, exports) {
  const side = new ChildPassesJs();
  w.fields(side);
  const b = childPlaceKernelOf(exports, w.m.memory, w.m.layout.childPlaceByte, w.n);
  side._childMark = b.region.mark;
  side._childMarked = b.region.marked;
  side.b = b;
  return side;
}

/** preRenderWorker.js _composeChildren with the kernel. */
export function kernelCompose(side) {
  const b = side.b;
  const words = Transform.links;
  const seq = Atomics.load(words, LINK_LIST_SEQ);
  const count = (seq & 1) === 0 ? Atomics.load(words, LINK_LIST_COUNT) : 0;
  const marked = side._childMarkedCount;
  if (count === 0 && marked === 0) return;
  side._childMarkedCount = 0;
  const list = Transform.childList;
  let end = count < list.length ? count : list.length;
  if (end !== 0 && !writeComposeColumns(b, side, Transform)) end = 0;
  const alpha = side._poseAlpha;
  let e = b.compose(b.tableByte, 0, end, marked, b.composeMode, alpha);
  while (e < end) {
    const c = b.results[PLACE_ANGLE_CHILD];
    POSE_U32[0] = b.results[PLACE_ANGLE];
    const lr = POSE_F32[0];
    b.region.turn[c] = lr;
    b.region.cos[c] = Math.cos(lr);
    b.region.sin[c] = Math.sin(lr);
    e = b.compose(b.tableByte, e, end, 0, b.composeMode, alpha);
  }
  side._childMarkedCount = b.results[PLACE_MARKED];
  memoryFence();
}

/** preRenderWorker.js _placeChildren with the kernel. */
export function kernelPlace(side) {
  const b = side.b;
  if (!writeRowColumns(b, side, SpriteRenderer)) throw new Error('childPlaceCases: a row column outside the memory');
  const back = b.place(b.tableByte, side._childMarkedCount, b.placeMode, side._poseAlpha, Y_SORT_K);
  const res = b.results;
  if (res[PLACE_MOVED] !== 0) side._collectSame = false;
  if (res[PLACE_ALOFT] !== 0) side._poseSeen |= 2;
  if (res[PLACE_TURNED] !== 0) side._poseSeen |= 4;
  const region = b.region;
  const pose = side._childRowPose;
  for (let k = 0; k < back; k++) {
    const c = region.back[k];
    const r = side._spriteRowOf[c];
    pose[0] = region.poseX[c];
    pose[1] = region.poseY[c];
    pose[2] = region.poseC[c];
    pose[3] = region.poseS[c];
    side._storeEntitySortY(side._renderableType[r], c, pose, side._renderableY, r);
  }
}

const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

/**
 * One case: per side, the median over `reps` reps (after two warm-up reps) of the ms a frame of the compose and the
 * placement, ns a child, and how far the sides' rows ended apart (px; the kernel composes in floats, the JavaScript in
 * doubles).
 */
export async function benchPlace(wasmBytes, {
  cold = true, frames = 60, reps = 7, sides = ['js', 'simd'], ...spec
} = {}) {
  const module = await WebAssembly.compile(wasmBytes);
  const w = placeWorld(spec);
  const instance = await WebAssembly.instantiate(module, { env: { memory: w.m.memory } });
  const by = { js: w.js, simd: kernelSide(w, instance.exports) };
  const passes = {
    js: [() => w.js._composeChildren(), () => w.js._placeChildren()],
    simd: [() => kernelCompose(by.simd), () => kernelPlace(by.simd)],
  };
  const times = Object.fromEntries(sides.map((s) => [s, []]));
  const rows = {};
  for (let r = 0; r < reps + 2; r++) {
    for (const side of sides) {
      const s = by[side];
      const [compose, place] = passes[side];
      let ms = 0;
      for (let frame = 1; frame <= frames; frame++) {
        motion(w, w.still ? 1 : r * frames + frame);
        if (cold) evict();
        let t0 = performance.now();
        compose();
        ms += performance.now() - t0;
        stampRows(w, s);
        if (cold) evict();
        t0 = performance.now();
        if (s._childMarkedCount !== 0) place();
        ms += performance.now() - t0;
      }
      if (r >= 2) times[side].push(ms / frames);
      if (r === reps + 1) rows[side] = [w.v.oX.slice(), w.v.oPy.slice(), w.v.oRc.slice(), w.v.oRs.slice()];
    }
  }
  const result = { ...spec, cold, frames, reps, children: w.list.length };
  for (const side of sides) {
    const sorted = times[side].slice().sort((a, b) => a - b);
    const ms = sorted[reps >> 1];
    result[side] = { msPerFrame: ms, nsPerChild: (ms * 1e6) / w.list.length, min: sorted[0], max: sorted[reps - 1] };
  }
  // The sides' last rows apart: the largest difference, px (positions) and in a turn's cos or sin.
  let px = 0;
  let turn = 0;
  if (rows.js && rows.simd) {
    for (let c = 0; c < 4; c++) {
      const a = rows.js[c];
      const b = rows.simd[c];
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        if (c < 2) px = d > px ? d : px;
        else turn = d > turn ? d : turn;
      }
    }
  }
  result.apart = { px, turn };
  result.same = px < 1e-2 && turn < 1e-5;
  return result;
}

/**
 * The plan's cases: parentStress's defaults (3 000 bodies, 12 000 children, a logic frame held, no Y-sort: the main
 * case), its Y-sorted and interpolated forms, chains 3 deep, a shuffled list, body-less posts at rest (?still=1: nothing
 * placed) and moving body-less parents with no frame held.
 */
export const PLACE_CASES = [
  { parents: 3000, children: 4 },
  { parents: 3000, children: 4, sortY: true },
  { parents: 3000, children: 4, interpolate: true },
  { parents: 1000, children: 4, depth: 3 },
  { parents: 3000, children: 4, order: 'shuffled' },
  { parents: 3000, children: 4, bodies: false, still: true },
  { parents: 3000, children: 4, bodies: false, held: false },
];
