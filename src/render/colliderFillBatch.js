/**
 * Instanced fill of this entity's collider (LAYER_KIND.MESH).
 * Explicit MeshGeometry wins. Else fixtures, else primary polygon / box /
 * display 8-gon for a physics circle. Per-vertex UVs go to packMeshUvVerts (E-453).
 * One PIXI.Mesh per MESH slot. VS applies packed pose (published display pose
 * when pixi latched it, else live Transform).
 * Static bodies pack live Transform: pose lags a remesh/spawn and the island snaps.
 * A dynamic body whose published rotation is still zero (slot reuse) does too.
 * Pixi skips pack+upload when ColliderFixture.revision, MeshGeometry.revision,
 * mesh pose, and paint match.
 *
 * Instance floats (18): v0, v1, v2, xy, rotCS, tintBits, depth, texId, tileInv, tileOff, body.
 * World verts. Camera is the RT render root, not baked here.
 */

import {
  Geometry,
  Mesh,
  Shader,
  GpuProgram,
  GlProgram,
  Buffer,
  BufferUsage,
  State,
  TextureSource,
} from '../vendor/pixi.min.js';
import { whiteAtlasSource } from './atlasPages.js';

import { MAX_POLYGON_VERTICES, ShapeType, SPRITE_TILE_MODE } from '../util/configDefaults.js';
import { colliderFillGpuProgram } from './webgpu/colliderFillWgsl.js';
import { glProgramFrom } from './webgl/glProgram.js';
import { dummyLutSource } from './instancedSpriteBatch.js';
import { MESH_NO_TEXTURE } from '../components/meshRenderer.js';

// One fill row, by float. Both batches' vertex attributes (here and in
// meshUvFillBatch.js) take their offsets from these. The pack writers below
// index with literals on purpose: in an OSR compile V8 reads a module const
// from the context with a TDZ check each time, which cost the pose-only
// refill 7 % (review R13). colliderFillPack.test.js ties the literals
// to this table.
const R_V0 = 0; // local corner 0: x, y
const R_V1 = 2;
const R_V2 = 4;
const R_POS = 6; // world x, y
const R_ROT = 8; // cos, sin
const R_TINT_BITS = 10; // u32: alpha << 24 | rgb
const R_DEPTH = 11;
const R_TEX_ID = 12;
const R_TILE_INV = 13; // tix, tiy
const R_TILE_OFF = 15; // tou, tov
const R_BODY = 17;
const R_UV0 = 18; // MESH_UV_FILL rows only: u, v per corner
const R_UV1 = 20;
const R_UV2 = 22;

export const FILL_ROW = Object.freeze({
  V0: R_V0,
  V1: R_V1,
  V2: R_V2,
  POS: R_POS,
  ROT: R_ROT,
  TINT_BITS: R_TINT_BITS,
  DEPTH: R_DEPTH,
  TEX_ID: R_TEX_ID,
  TILE_INV: R_TILE_INV,
  TILE_OFF: R_TILE_OFF,
  BODY: R_BODY,
  UV0: R_UV0,
  UV1: R_UV1,
  UV2: R_UV2,
});

export const COLLIDER_FILL_FLOATS = R_BODY + 1;
export const COLLIDER_FILL_STRIDE = COLLIDER_FILL_FLOATS * 4;
/** E-452: the vec4 attributes a collider row is read as (aRow0..aRow3); its last 2 floats are aRow4, a vec2. */
export const COLLIDER_ROW_VEC4 = COLLIDER_FILL_FLOATS >> 2;
/** Explicit mesh with per-vertex UVs. 18 collider floats plus uv0, uv1, uv2. */
export const MESH_UV_FILL_FLOATS = R_UV2 + 2;
export const MESH_UV_FILL_STRIDE = MESH_UV_FILL_FLOATS * 4;
/** lastRevision < 0 means no packed frame yet (always pack). */
export const COLLIDER_FILL_PACK_FIRST_FRAME = -1;

const INV = 0xffff;
const TWO_PI = Math.PI * 2;
const STRETCH = SPRITE_TILE_MODE.STRETCH;
const WORLD = SPRITE_TILE_MODE.WORLD;

let _warnedMeshLayer = false;
let _warnedNoDrawable = false;

export function resetColliderFillMeshLayerWarn() {
  _warnedMeshLayer = false;
  _warnedNoDrawable = false;
}

function explicitMeshOffset(i, views) {
  const off = views.meshVertOffset;
  if (!off) return -1;
  const o = off[i] | 0;
  return o >= 0 ? o : -1;
}

function entityHasDrawableCollider(i, views) {
  if ((views.fixtureCount[i] | 0) >= 1) return true;
  const st = views.primaryShapeType ? views.primaryShapeType[i] | 0 : -1;
  if (st === ShapeType.Polygon && views.primaryPolyCount && (views.primaryPolyCount[i] | 0) >= 3) {
    return true;
  }
  if (st === ShapeType.Box && views.primaryWidth && views.primaryHeight) {
    return views.primaryWidth[i] > 0 && views.primaryHeight[i] > 0;
  }
  if (st === ShapeType.Circle && views.primaryRadius) {
    return views.primaryRadius[i] > 0;
  }
  return false;
}

const _paint = { texId: -1, tix: 0, tiy: 0, tou: 0, tov: 0 };

// E-277: the triangle being written and its pose, read by writeFillTri and fanLocalVerts, which take integers only: a
// double passed to (or stored by) a call TurboFan leaves out is a heap number (E-85; destructibleTerrain's Pixi made
// 13.9 MB/s of them here). Corners 0..5 (x0, y0, x1, y1, x2, y2), the pose 6..9 (wx, wy, c, s), FILL_OUTSET the
// entity's visual outset.
const FILL_F = new Float64Array(11);
const FILL_POSE = 6;
const FILL_OUTSET = 10;
// The packed alpha and tint: an int32 that is not a small integer for alphas 64..191.
const FILL_PACKED = new Int32Array(1);

/** (x, y) pushed out from the shape's centre by FILL_F[FILL_OUTSET], into FILL_F[at], FILL_F[at + 1]. */
function radialOutset(x, y, at) {
  const outset = FILL_F[FILL_OUTSET];
  if (!(outset > 0)) {
    FILL_F[at] = x;
    FILL_F[at + 1] = y;
    return;
  }
  // H-03: sqrt, not Math.hypot - the overflow/underflow guard is wasted here.
  // Measured ~16x cheaper (5/5 counterbalanced rounds, 1e-3..1e7). NOT
  // bit-identical to hypot: it agrees on ~64% of in-range pairs and differs by
  // a few ulps on the rest, because hypot is deliberately the more accurate of
  // the two. That is ~1e-16 relative, far under the Float32 this value is
  // stored into. Overflow is unreachable (Float64 squares overflow past ~1.34e154).
  // Do not reintroduce hypot here without measuring it again.
  const len = Math.sqrt(x * x + y * y);
  if (len < 1e-6) {
    FILL_F[at] = x;
    FILL_F[at + 1] = y;
    return;
  }
  const k = 1 + outset / len;
  FILL_F[at] = x * k;
  FILL_F[at + 1] = y * k;
}

function bindMeshPaint(i, views) {
  const tex = views.meshTextureId;
  const anim = tex ? tex[i] : MESH_NO_TEXTURE;
  const hasTex = anim !== MESH_NO_TEXTURE;
  const starts = views.animationFrameStart;
  if (!hasTex) {
    _paint.texId = -1;
  } else if (starts) {
    const s = starts[anim];
    _paint.texId = s == null ? -1 : +s;
  } else {
    _paint.texId = anim;
  }
  const mode = views.meshTileMode ? views.meshTileMode[i] : 0;
  const rx = views.meshRepeatX ? views.meshRepeatX[i] : 0;
  const ry = views.meshRepeatY ? views.meshRepeatY[i] : 0;
  if (!hasTex || mode === STRETCH || (rx <= 0 && ry <= 0)) {
    _paint.tix = 0;
    _paint.tiy = 0;
  } else if (mode === WORLD) {
    _paint.tix = rx > 0 ? 1 / rx : 0;
    _paint.tiy = ry > 0 ? 1 / ry : 0;
  } else {
    _paint.tix = rx > 0 ? -(1 / rx) : 0;
    _paint.tiy = ry > 0 ? -(1 / ry) : 0;
  }
  const ou = views.meshTileOffU;
  const ov = views.meshTileOffV;
  _paint.tou = ou ? (ou[i] & 65535) / 65535 : 0;
  _paint.tov = ov ? (ov[i] & 65535) / 65535 : 0;
  FILL_F[FILL_OUTSET] = views.meshVisualOutset ? views.meshVisualOutset[i] : 0;
}

/**
 * Write one triangle: its corners FILL_F[0..5], its pose FILL_F[FILL_POSE..+3], its colour FILL_PACKED[0]. Returns the
 * new written count, or -1 if the cap is hit.
 */
function writeFillTri(out, outU32, base, written, maxOut, depthDenom) {
  if (written >= maxOut) return -1;
  out[base] = FILL_F[0];
  out[base + 1] = FILL_F[1];
  out[base + 2] = FILL_F[2];
  out[base + 3] = FILL_F[3];
  out[base + 4] = FILL_F[4];
  out[base + 5] = FILL_F[5];
  out[base + 6] = FILL_F[FILL_POSE];
  out[base + 7] = FILL_F[FILL_POSE + 1];
  out[base + 8] = FILL_F[FILL_POSE + 2];
  out[base + 9] = FILL_F[FILL_POSE + 3];
  outU32[base + 10] = FILL_PACKED[0] >>> 0;
  out[base + 11] = 1.0 - (written + 1) / depthDenom;
  out[base + 12] = _paint.texId;
  out[base + 13] = _paint.tix;
  out[base + 14] = _paint.tiy;
  out[base + 15] = _paint.tou;
  out[base + 16] = _paint.tov;
  out[base + 17] = _packEntity;
  if (_instanceEntity) _instanceEntity[written] = _packEntity;
  return written + 1;
}

let _instanceEntity = null;
let _packEntity = 0;

const _fanOut = { written: 0, base: 0, full: false };

/** Reused when the caller omits views.outU32 (tests / kernel). Pixi passes dataU32. */
let _packOutU32 = null;

function packOutU32(out, views) {
  if (views.outU32) return views.outU32;
  if (
    _packOutU32 &&
    _packOutU32.buffer === out.buffer &&
    _packOutU32.byteOffset === out.byteOffset &&
    _packOutU32.length === out.length
  ) {
    return _packOutU32;
  }
  _packOutU32 = new Uint32Array(out.buffer, out.byteOffset, out.length);
  return _packOutU32;
}

/** A fan of the polygon at vx/vy[vb..vb + n), its pose and colour already in the scratch (writeFillTri). */
function fanLocalVerts(out, outU32, base, written, maxOut, depthDenom, vx, vy, vb, n) {
  radialOutset(vx[vb], vy[vb], 0);
  const fans = n - 2;
  for (let t = 0; t < fans; t++) {
    radialOutset(vx[vb + t + 1], vy[vb + t + 1], 2);
    radialOutset(vx[vb + t + 2], vy[vb + t + 2], 4);
    const next = writeFillTri(out, outU32, base, written, maxOut, depthDenom);
    if (next < 0) {
      _fanOut.written = written;
      _fanOut.base = base;
      _fanOut.full = true;
      return _fanOut;
    }
    written = next;
    base += COLLIDER_FILL_FLOATS;
  }
  _fanOut.written = written;
  _fanOut.base = base;
  _fanOut.full = false;
  return _fanOut;
}

/**
 * Grow reused pose/presence scratch for MF4 skip. No alloc when already large enough.
 * @param {object} prevPose
 * @param {number} entityCount
 */
export function ensureMeshFillPoseScratch(prevPose, entityCount) {
  const n = entityCount | 0;
  if (!prevPose.x || prevPose.x.length < n || (prevPose.z ? prevPose.z.length : 0) < n) allocMeshFillPoseScratch(prevPose, n);
  return prevPose;
}

function allocMeshFillPoseScratch(prevPose, n) {
  prevPose.x = new Float32Array(n);
  prevPose.y = new Float32Array(n);
  prevPose.rotC = new Float32Array(n);
  prevPose.rotS = new Float32Array(n);
  prevPose.z = new Float32Array(n);
  prevPose.active = new Uint8Array(n);
  prevPose.visible = new Uint8Array(n);
}

// DX-WORLD3D 1g: views without Transform.z (tests, tools) read this, so the loops below keep one shape.
let _zeroZ = new Float32Array(0);
const NO_Z_VIEWS = { z: null };

/** The entities' Transform.z (world, px of height), or zeros when the views carry none that covers `n`. */
function meshZColumn(views, n) {
  const z = views.z;
  if (z && z.length >= n) return z;
  if (_zeroZ.length < n) _zeroZ = new Float32Array(n);
  return _zeroZ;
}

/** The camera's screen px per px of height, which turns a z into the lift the pose table holds. */
function meshHeightScale(views) {
  const hs = views.heightScaleY;
  return hs > 0 ? +hs : 1;
}

const MESH_LIVE_POSE_SLACK_SQ = 48 * 48;

/** Where a mesh's pose comes from: the latched (published) pose, the live Transform, or its sprite's this frame. */
const POSE_LATCHED = 0;
const POSE_LIVE = 1;
const POSE_QUEUE = 2;

function meshFillPoseSource(i, views) {
  // N-138: the pose its sprite was drawn at this frame, so a volume shadow does not run ahead of its sprite. The
  // frame is -1 (or absent) in a scene without the lists, whose stamps are empty.
  const frame = views.queueFrame;
  if (frame > 0 && views.queueStamp[i] === frame) return POSE_QUEUE;
  if (!views.liveX || !views.liveY) return POSE_LATCHED;
  if (views.rbStatic && views.rbStatic[i]) return POSE_LIVE;
  const c = views.rotC ? views.rotC[i] : 1;
  const s = views.rotS ? views.rotS[i] : 0;
  // Same gate as poseRotationLive: zeros mean this life has not been published.
  if (c * c + s * s <= 0.25) return POSE_LIVE;
  const dx = views.liveX[i] - views.x[i];
  const dy = views.liveY[i] - views.y[i];
  return dx * dx + dy * dy > MESH_LIVE_POSE_SLACK_SQ ? POSE_LIVE : POSE_LATCHED;
}

// E-261: a mesh's pose as readMeshFillPose last read it: x, y, cos, sin. A module Float64Array: an object's fields went
// tagged and each store made a heap number (E-66), 62.8 KB/s of Pixi's garbage in Sun Street.
const MESH_POSE = new Float64Array(4);

export function sampleMeshFillPose(i, views) {
  return readMeshFillPose(i, views, meshFillPoseSource(i, views));
}

function readMeshFillPose(i, views, source) {
  if (source === POSE_QUEUE) {
    const q = views.queuePose;
    const o = i * 4;
    MESH_POSE[0] = q[o];
    MESH_POSE[1] = q[o + 1];
    MESH_POSE[2] = q[o + 2];
    MESH_POSE[3] = q[o + 3];
    return MESH_POSE;
  }
  const useLive = source === POSE_LIVE;
  MESH_POSE[0] = useLive ? views.liveX[i] : views.x[i];
  MESH_POSE[1] = useLive ? views.liveY[i] : views.y[i];
  if (useLive && views.liveRotC) MESH_POSE[2] = views.liveRotC[i];
  else MESH_POSE[2] = views.rotC ? views.rotC[i] : 1;
  if (useLive && views.liveRotS) MESH_POSE[3] = views.liveRotS[i];
  else MESH_POSE[3] = views.rotS ? views.rotS[i] : 0;
  return MESH_POSE;
}

/**
 * Copy current mesh pose + presence into prevPose after a successful pack.
 * @param {object} views
 * @param {object} prevPose
 */
export function copyMeshFillPoseScratch(views, prevPose) {
  const n = views.entityCount | 0;
  ensureMeshFillPoseScratch(prevPose, n);
  const px = prevPose.x;
  const py = prevPose.y;
  const pc = prevPose.rotC;
  const ps = prevPose.rotS;
  const pz = prevPose.z;
  const pa = prevPose.active;
  const pv = prevPose.visible;
  const active = views.meshActive;
  const visible = views.meshVisible;
  const vz = meshZColumn(views, n);
  const hs = meshHeightScale(views);
  for (let i = 0; i < n; i++) {
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    px[i] = pose[0];
    py[i] = pose[1];
    pc[i] = pose[2];
    ps[i] = pose[3];
    pz[i] = vz[i] * hs;
    pa[i] = active[i];
    pv[i] = visible[i];
  }
}

/**
 * True if any mesh-active/visible bit or Transform pose drifted vs prevPose.
 * @param {object} views
 * @param {object} prevPose
 */
export function meshFillPoseOrPresenceChanged(views, prevPose) {
  const n = views.entityCount | 0;
  const px = prevPose && prevPose.x;
  if (!px || px.length < n) return true;
  const py = prevPose.y;
  const pc = prevPose.rotC;
  const ps = prevPose.rotS;
  // A record from before DX-WORLD3D 1g held no lifts: every mesh on the floor.
  const pz = prevPose.z && prevPose.z.length >= n ? prevPose.z : meshZColumn(NO_Z_VIEWS, n);
  const pa = prevPose.active;
  const pv = prevPose.visible;
  const active = views.meshActive;
  const visible = views.meshVisible;
  const vz = meshZColumn(views, n);
  const hs = meshHeightScale(views);
  for (let i = 0; i < n; i++) {
    const a = active[i] | 0;
    const vis = visible[i] | 0;
    if ((pa[i] | 0) !== a || (pv[i] | 0) !== vis) return true;
    if (!a || !vis) continue;
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    if (pose[0] !== px[i] || pose[1] !== py[i] || pose[2] !== pc[i] || pose[3] !== ps[i]) return true;
    if (Math.fround(vz[i] * hs) !== pz[i]) return true;
  }
  return false;
}

/** trackMeshFillPose: a mesh's pose or an entity's presence moved (meshFillPoseOrPresenceChanged's question). */
export const MESH_FILL_MOVED = 1;
/** trackMeshFillPose: an entity's presence moved, so the packed rows are stale. Comes with MESH_FILL_MOVED. */
export const MESH_FILL_PRESENCE_MOVED = 2;

/**
 * A MESH layer's one pass over every entity per frame, where Pixi ran up to four (meshFillPoseOrPresenceChanged
 * twice, a presence scan and copyMeshFillPoseScratch), each deciding every pose again: decides the pose source of
 * each live, visible mesh once (meshFillPoseSource's tests, in its order), compares that pose and every entity's
 * presence with the layer's record (prevPose) as those compared them, and writes into the record what moved.
 * After it the record holds every entity's presence and every live, visible mesh's pose this frame, as the Float32
 * the pose table stores: uploadPoseTable takes those poses from it (framePose). A hidden mesh's pose is left as it
 * was, as nothing reads it: the compare skips a hidden mesh, and one shown again has moved its presence.
 * @param {object} views
 * @param {object} prevPose the layer's record; new arrays (and everything moved) when it holds fewer entities
 * @returns {number} 0 when nothing moved, else MESH_FILL_MOVED, with MESH_FILL_PRESENCE_MOVED if a presence moved
 */
export function trackMeshFillPose(views, prevPose) {
  const n = views.entityCount | 0;
  let moved = 0;
  if (
    !prevPose.x || prevPose.x.length < n || (prevPose.z ? prevPose.z.length : 0) < n ||
    !prevPose.active || prevPose.active.length < n
  ) {
    allocMeshFillPoseScratch(prevPose, n);
    moved = MESH_FILL_MOVED | MESH_FILL_PRESENCE_MOVED;
  }
  if (
    views.liveX && views.liveY && views.liveRotC && views.liveRotS &&
    views.x && views.y && views.rotC && views.rotS && views.rbStatic
  ) {
    if (!(views.queueFrame > 0)) return moved | trackMeshPoseLiveOrLatched(views, prevPose, n);
    if (views.queueStamp && views.queuePose) return moved | trackMeshPoseQueued(views, prevPose, n);
  }
  return moved | trackMeshPoseAnyViews(views, prevPose, n);
}

/**
 * trackMeshFillPose with every pose column and no frame of sprite poses: the live pose for a static body, a rotation
 * not published yet or a published pose past the slack, else the published one. The moved bits are literals: an OSR
 * compile reads a module const with a TDZ check (R13).
 */
function trackMeshPoseLiveOrLatched(views, prevPose, n) {
  const active = views.meshActive;
  const visible = views.meshVisible;
  const rbStatic = views.rbStatic;
  const bx = views.x;
  const by = views.y;
  const bc = views.rotC;
  const bs = views.rotS;
  const lx = views.liveX;
  const ly = views.liveY;
  const lc = views.liveRotC;
  const ls = views.liveRotS;
  const pa = prevPose.active;
  const pv = prevPose.visible;
  const px = prevPose.x;
  const py = prevPose.y;
  const pc = prevPose.rotC;
  const ps = prevPose.rotS;
  const pz = prevPose.z;
  const vz = meshZColumn(views, n);
  const hs = meshHeightScale(views);
  const slackSq = MESH_LIVE_POSE_SLACK_SQ;
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const a = active[i] | 0;
    const vis = visible[i] | 0;
    if ((pa[i] | 0) !== a || (pv[i] | 0) !== vis) {
      moved = 3;
      pa[i] = a;
      pv[i] = vis;
    }
    if (a === 0 || vis === 0) continue;
    let live = true;
    if (!rbStatic[i]) {
      const rc = bc[i];
      const rs = bs[i];
      // Same gate as poseRotationLive: zeros mean this life has not been published.
      if (!(rc * rc + rs * rs <= 0.25)) {
        const dx = lx[i] - bx[i];
        const dy = ly[i] - by[i];
        live = dx * dx + dy * dy > slackSq;
      }
    }
    let x;
    let y;
    let c;
    let s;
    if (live) {
      x = lx[i];
      y = ly[i];
      c = lc[i];
      s = ls[i];
    } else {
      x = bx[i];
      y = by[i];
      c = bc[i];
      s = bs[i];
    }
    const zs = Math.fround(vz[i] * hs);
    if (x !== px[i] || y !== py[i] || c !== pc[i] || s !== ps[i] || zs !== pz[i]) {
      moved |= 1;
      px[i] = x;
      py[i] = y;
      pc[i] = c;
      ps[i] = s;
      pz[i] = zs;
    }
  }
  return moved;
}

/** trackMeshPoseLiveOrLatched on a frame of sprite poses: a mesh whose sprite was drawn this frame takes its pose. */
function trackMeshPoseQueued(views, prevPose, n) {
  const active = views.meshActive;
  const visible = views.meshVisible;
  const rbStatic = views.rbStatic;
  const bx = views.x;
  const by = views.y;
  const bc = views.rotC;
  const bs = views.rotS;
  const lx = views.liveX;
  const ly = views.liveY;
  const lc = views.liveRotC;
  const ls = views.liveRotS;
  const frame = views.queueFrame;
  const stamp = views.queueStamp;
  const queued = views.queuePose;
  const pa = prevPose.active;
  const pv = prevPose.visible;
  const px = prevPose.x;
  const py = prevPose.y;
  const pc = prevPose.rotC;
  const ps = prevPose.rotS;
  const pz = prevPose.z;
  const vz = meshZColumn(views, n);
  const hs = meshHeightScale(views);
  const slackSq = MESH_LIVE_POSE_SLACK_SQ;
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const a = active[i] | 0;
    const vis = visible[i] | 0;
    if ((pa[i] | 0) !== a || (pv[i] | 0) !== vis) {
      moved = 3;
      pa[i] = a;
      pv[i] = vis;
    }
    if (a === 0 || vis === 0) continue;
    let x;
    let y;
    let c;
    let s;
    if (stamp[i] === frame) {
      const o = i * 4;
      x = queued[o];
      y = queued[o + 1];
      c = queued[o + 2];
      s = queued[o + 3];
    } else {
      let live = true;
      if (!rbStatic[i]) {
        const rc = bc[i];
        const rs = bs[i];
        if (!(rc * rc + rs * rs <= 0.25)) {
          const dx = lx[i] - bx[i];
          const dy = ly[i] - by[i];
          live = dx * dx + dy * dy > slackSq;
        }
      }
      if (live) {
        x = lx[i];
        y = ly[i];
        c = lc[i];
        s = ls[i];
      } else {
        x = bx[i];
        y = by[i];
        c = bc[i];
        s = bs[i];
      }
    }
    const zs = Math.fround(vz[i] * hs);
    if (x !== px[i] || y !== py[i] || c !== pc[i] || s !== ps[i] || zs !== pz[i]) {
      moved |= 1;
      px[i] = x;
      py[i] = y;
      pc[i] = c;
      ps[i] = s;
      pz[i] = zs;
    }
  }
  return moved;
}

/** trackMeshFillPose on views short of a pose column (tests, tools): meshFillPoseSource, readMeshFillPose per mesh. */
function trackMeshPoseAnyViews(views, prevPose, n) {
  const active = views.meshActive;
  const visible = views.meshVisible;
  const pa = prevPose.active;
  const pv = prevPose.visible;
  const px = prevPose.x;
  const py = prevPose.y;
  const pc = prevPose.rotC;
  const ps = prevPose.rotS;
  const pz = prevPose.z;
  const vz = meshZColumn(views, n);
  const hs = meshHeightScale(views);
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const a = active[i] | 0;
    const vis = visible[i] | 0;
    if ((pa[i] | 0) !== a || (pv[i] | 0) !== vis) {
      moved = 3;
      pa[i] = a;
      pv[i] = vis;
    }
    if (a === 0 || vis === 0) continue;
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const zs = Math.fround(vz[i] * hs);
    if (pose[0] !== px[i] || pose[1] !== py[i] || pose[2] !== pc[i] || pose[3] !== ps[i] || zs !== pz[i]) {
      moved |= 1;
      px[i] = pose[0];
      py[i] = pose[1];
      pc[i] = pose[2];
      ps[i] = pose[3];
      pz[i] = zs;
    }
  }
  return moved;
}

/**
 * Both batches' uploadPoseTable: the texel (x, y, cos, sin at entity * 4) of each entity in instanceEntity[0, n),
 * once per stamp (a run of its rows, or a later one), in [0, entityCount). With framePose, the layer's record after
 * this frame's trackMeshFillPose, a mesh it recorded live and visible takes the pose recorded there: this frame's,
 * already the Float32 the table stores, so the same bits. Any other entity, or no framePose, samples its pose.
 * DX-WORLD3D 1g: and each one's lift, its Transform.z x heightScaleY (screen px), at zAt + entity (the rows after the
 * poses: meshPoseTableRows), which the record holds too.
 * @returns {number} the tallest lift written, 0 when none is above the floor
 */
export function writeMeshPoseTable(table, gen, stamp, instanceEntity, n, entityCount, views, framePose, zAt) {
  const za = zAt | 0;
  let tallest = 0;
  if (
    framePose && framePose.x && framePose.x.length >= entityCount &&
    framePose.active && framePose.active.length >= entityCount &&
    framePose.z && framePose.z.length >= entityCount
  ) {
    const fa = framePose.active;
    const fv = framePose.visible;
    const fx = framePose.x;
    const fy = framePose.y;
    const fc = framePose.rotC;
    const fs = framePose.rotS;
    const fz = framePose.z;
    let k = 0;
    while (k < n) {
      const i = instanceEntity[k] | 0;
      let end = k + 1;
      while (end < n && (instanceEntity[end] | 0) === i) end++;
      k = end;
      if (i < 0 || i >= entityCount || gen[i] === stamp) continue;
      gen[i] = stamp;
      const o = i * 4;
      if (fa[i] !== 0 && fv[i] !== 0) {
        table[o] = fx[i];
        table[o + 1] = fy[i];
        table[o + 2] = fc[i];
        table[o + 3] = fs[i];
        table[za + i] = fz[i];
      } else {
        // Packed though the record saw it hidden: its presence moved since this frame's pass.
        const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
        table[o] = pose[0];
        table[o + 1] = pose[1];
        table[o + 2] = pose[2];
        table[o + 3] = pose[3];
        table[za + i] = meshZColumn(views, entityCount)[i] * meshHeightScale(views);
      }
      if (table[za + i] > tallest) tallest = table[za + i];
    }
    return tallest;
  }
  const vz = meshZColumn(views, entityCount);
  const hs = meshHeightScale(views);
  let k = 0;
  while (k < n) {
    const i = instanceEntity[k] | 0;
    let end = k + 1;
    while (end < n && (instanceEntity[end] | 0) === i) end++;
    k = end;
    if (i < 0 || i >= entityCount || gen[i] === stamp) continue;
    gen[i] = stamp;
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const o = i * 4;
    table[o] = pose[0];
    table[o + 1] = pose[1];
    table[o + 2] = pose[2];
    table[o + 3] = pose[3];
    table[za + i] = vz[i] * hs;
    if (table[za + i] > tallest) tallest = table[za + i];
  }
  return tallest;
}

/**
 * DX-WORLD3D 1g: the mesh pose table's rows for `entityCount` entities, 256 texels wide: one texel a pose (x, y, cos,
 * sin) in the first `poseRows`, then a quarter as many rows holding four lifts a texel, entity i's at float
 * poseRows * 1024 + i. The shaders find poseRows from the table's height alone (rows * 4 / 5), so no uniform says it.
 * @returns {number} the table's height in rows (poseRows from Math.max(1, ...), so at least 2)
 */
export function meshPoseTableRows(entityCount) {
  const poseRows = Math.max(1, ((entityCount + 255) / 256) | 0);
  return poseRows + ((poseRows + 3) >> 2);
}

export function meshFillPaintDirty(views) {
  const ep = views.paintEpoch;
  if (ep) return (ep[0] | 0) !== (views.lastPaintEpoch | 0);
  const d = views.meshDirty;
  if (!d) return false;
  const n = views.entityCount | 0;
  for (let i = 0; i < n; i++) {
    if (d[i]) return true;
  }
  return false;
}

export function clearMeshFillPaintDirty(views) {
  const d = views.meshDirty;
  if (d) d.fill(0);
}

function readFixtureRevision(views) {
  return views.fixtureRevision ? (views.fixtureRevision[0] | 0) : 0;
}

function readMeshGeomRevision(views) {
  return views.meshGeomRevision ? (views.meshGeomRevision[0] | 0) : 0;
}

/**
 * True when pack+upload can be skipped.
 * ponytail: first frame and any fixture replace / mesh edit / pose / paint always pack.
 * @param {object} views
 * @param {number} lastRevision
 * @param {object} prevPose
 */
export function colliderFillCanSkipPack(views, lastRevision, prevPose) {
  if (!prevPose || !colliderFillEpochsMatch(views, lastRevision)) return false;
  return !meshFillPoseOrPresenceChanged(views, prevPose);
}

/**
 * colliderFillCanSkipPack without its pose scan: true when the layer has packed and no fixture revision, mesh
 * revision, outset, vertex epoch or paint moved since. Pixi asks trackMeshFillPose about poses and presence.
 * @param {object} views
 * @param {number} lastRevision
 */
export function colliderFillEpochsMatch(views, lastRevision) {
  if ((lastRevision | 0) < 0) return false;
  if (readFixtureRevision(views) !== (lastRevision | 0)) return false;
  if (views.meshGeomRevision) {
    if (readMeshGeomRevision(views) !== (views.lastMeshRevision | 0)) return false;
  }
  if (views.outsetEpoch) {
    if ((views.outsetEpoch[0] | 0) !== (views.lastOutsetEpoch | 0)) return false;
  }
  if (views.meshVertEpoch) {
    if (Atomics.load(views.meshVertEpoch, 0) !== (views.lastVertEpoch >>> 0)) return false;
  }
  if (views.paintEpoch) {
    if ((views.paintEpoch[0] | 0) !== (views.lastPaintEpoch | 0)) return false;
  } else if (meshFillPaintDirty(views)) {
    return false;
  }
  return true;
}

/**
 * Pack collider fans for one MESH layer bit into `out`.
 * Explicit mesh wins (no visualOutset, no collider offset). Else fixtures,
 * else primary polygon, box (two tris), or a display regular 8-gon for a
 * physics circle. Circle physics stays a true circle. Per-vertex UVs are skipped
 * here; packMeshUvFill writes those. Sets views.layerHasVertexUv.
 * @param {Float32Array} out
 * @param {number} cap
 * @param {number} layerId
 * @param {object} views
 * @returns {number} instance count
 */
export function packColliderFill(out, cap, layerId, views) {
  const maxOut = cap | 0;
  if (!out || maxOut <= 0) return 0;

  const entityCount = views.entityCount | 0;
  const meshActive = views.meshActive;
  const meshVisible = views.meshVisible;
  const meshMask = views.meshLayerMask;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const fixtureCount = views.fixtureCount;
  const head = views.fixtureHead;
  const next = views.fixtureNext;
  const fxActive = views.fixtureActive;
  const vertCount = views.vertCount;
  const vx = views.vertexX;
  const vy = views.vertexY;
  const offsetX = views.offsetX;
  const offsetY = views.offsetY;
  const meshBits = views.meshBits | 0;
  const maxFx = views.maxFixtures | 0;
  const primaryShapeType = views.primaryShapeType;
  const primaryPolyCount = views.primaryPolyCount;
  const primaryPolyVertexX = views.primaryPolyVertexX;
  const primaryPolyVertexY = views.primaryPolyVertexY;
  const primaryWidth = views.primaryWidth;
  const primaryHeight = views.primaryHeight;
  const primaryRadius = views.primaryRadius;
  // Above 0 on an entity whose class lists VolumeShadowCaster: its MeshRenderer joins the volume layer with a volume.
  const volume = views.meshFloorScale || null;
  const outU32 = packOutU32(out, views);
  _instanceEntity = views.instanceEntity || null;
  views.layerHasVertexUv = 0;

  const bit = 1 << (layerId | 0);
  const depthDenom = maxOut + 1;
  let written = 0;
  let base = 0;

  for (let i = 0; i < entityCount; i++) {
    _packEntity = i;
    if (!meshActive[i] || !meshVisible[i]) continue;
    const mask = meshMask[i] | 0;
    const meshAt = explicitMeshOffset(i, views);
    const drawable = meshAt >= 0 || entityHasDrawableCollider(i, views);
    if (!(mask & meshBits)) {
      if (!_warnedMeshLayer && drawable && !(volume !== null && volume[i] > 0)) {
        _warnedMeshLayer = true;
        console.warn('WeedJS: MeshRenderer requires setLayer on a LAYER_KIND.MESH layer');
      }
      continue;
    }
    if (!(mask & bit)) continue;
    if (!drawable) {
      if (!_warnedNoDrawable) {
        _warnedNoDrawable = true;
        console.warn('WeedJS: MeshRenderer has no drawable collider (fixtures or primary box/circle/polygon)');
      }
      continue;
    }

    bindMeshPaint(i, views);
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const c = pose[2];
    const s = pose[3];
    const ox = offsetX ? offsetX[i] : 0;
    const oy = offsetY ? offsetY[i] : 0;
    const wx = pose[0] + c * ox - s * oy;
    const wy = pose[1] + s * ox + c * oy;

    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    FILL_PACKED[0] = ((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff);
    // The collider paths' pose (offset by the collider's); the mesh paths set their own below.
    FILL_F[FILL_POSE] = wx;
    FILL_F[FILL_POSE + 1] = wy;
    FILL_F[FILL_POSE + 2] = c;
    FILL_F[FILL_POSE + 3] = s;

    if (meshAt >= 0) {
      FILL_F[FILL_POSE] = pose[0];
      FILL_F[FILL_POSE + 1] = pose[1];
      if (views.meshHasUv && views.meshHasUv[i]) {
        views.layerHasVertexUv = 1;
        continue;
      }
      const vcount = views.meshVertCount ? (views.meshVertCount[i] | 0) : 0;
      const ixAt = views.meshIndexOffset ? (views.meshIndexOffset[i] | 0) : -1;
      const mx = views.meshVertexX;
      const my = views.meshVertexY;
      if (ixAt >= 0 && views.meshIndices && views.meshIndexCount) {
        const ic = views.meshIndexCount[i] | 0;
        const indices = views.meshIndices;
        const triN = (ic / 3) | 0;
        for (let t = 0; t < triN; t++) {
          const o = ixAt + t * 3;
          const ia = indices[o] | 0;
          const ib = indices[o + 1] | 0;
          const icx = indices[o + 2] | 0;
          if (ia < 0 || ib < 0 || icx < 0 || ia >= vcount || ib >= vcount || icx >= vcount) continue;
          FILL_F[0] = mx[meshAt + ia];
          FILL_F[1] = my[meshAt + ia];
          FILL_F[2] = mx[meshAt + ib];
          FILL_F[3] = my[meshAt + ib];
          FILL_F[4] = mx[meshAt + icx];
          FILL_F[5] = my[meshAt + icx];
          const nextW = writeFillTri(out, outU32, base, written, maxOut, depthDenom);
          if (nextW < 0) return written;
          written = nextW;
          base += COLLIDER_FILL_FLOATS;
        }
        continue;
      }
      if (vcount >= 3 && mx && my) {
        // An explicit mesh is drawn as given, with no outset.
        FILL_F[FILL_OUTSET] = 0;
        const fan = fanLocalVerts(out, outU32, base, written, maxOut, depthDenom, mx, my, meshAt, vcount);
        written = fan.written;
        base = fan.base;
        if (fan.full) return written;
      }
      continue;
    }

    if ((fixtureCount[i] | 0) >= 1 && head) {
      let cur = head[i];
      let guard = 0;
      while (cur !== INV && guard++ < maxFx) {
        if (!fxActive[cur]) {
          cur = next[cur];
          continue;
        }
        const n = vertCount[cur] | 0;
        if (n < 3 || n > MAX_POLYGON_VERTICES) {
          cur = next[cur];
          continue;
        }
        const fan = fanLocalVerts(out, outU32, base, written, maxOut, depthDenom, vx, vy, cur * MAX_POLYGON_VERTICES, n);
        written = fan.written;
        base = fan.base;
        if (fan.full) return written;
        cur = next[cur];
      }
      continue;
    }

    const st = primaryShapeType ? primaryShapeType[i] | 0 : -1;
    if (st === ShapeType.Polygon && primaryPolyCount && (primaryPolyCount[i] | 0) >= 3) {
      const n = primaryPolyCount[i] | 0;
      const fan = fanLocalVerts(
        out, outU32, base, written, maxOut, depthDenom,
        primaryPolyVertexX, primaryPolyVertexY, i * MAX_POLYGON_VERTICES, n,
      );
      written = fan.written;
      base = fan.base;
      if (fan.full) return written;
      continue;
    }

    if (st === ShapeType.Box && primaryWidth && primaryHeight) {
      const hw = primaryWidth[i] * 0.5;
      const hh = primaryHeight[i] * 0.5;
      if (hw > 0 && hh > 0) {
        // Corners 0, 1, 2, then 0, 2, 3.
        radialOutset(-hw, -hh, 0);
        radialOutset(hw, -hh, 2);
        radialOutset(hw, hh, 4);
        let nextW = writeFillTri(out, outU32, base, written, maxOut, depthDenom);
        if (nextW < 0) return written;
        written = nextW;
        base += COLLIDER_FILL_FLOATS;
        FILL_F[2] = FILL_F[4];
        FILL_F[3] = FILL_F[5];
        radialOutset(-hw, hh, 4);
        nextW = writeFillTri(out, outU32, base, written, maxOut, depthDenom);
        if (nextW < 0) return written;
        written = nextW;
        base += COLLIDER_FILL_FLOATS;
      }
      continue;
    }

    if (st === ShapeType.Circle && primaryRadius) {
      const r = primaryRadius[i];
      if (r > 0) {
        const n = MAX_POLYGON_VERTICES;
        const step = TWO_PI / n;
        const outset = FILL_F[FILL_OUTSET];
        const sr = r + (outset > 0 ? outset : 0);
        FILL_F[0] = sr;
        FILL_F[1] = 0;
        for (let t = 0; t < n - 2; t++) {
          const a1 = (t + 1) * step;
          const a2 = (t + 2) * step;
          FILL_F[2] = sr * Math.cos(a1);
          FILL_F[3] = sr * Math.sin(a1);
          FILL_F[4] = sr * Math.cos(a2);
          FILL_F[5] = sr * Math.sin(a2);
          const nextW = writeFillTri(out, outU32, base, written, maxOut, depthDenom);
          if (nextW < 0) return written;
          written = nextW;
          base += COLLIDER_FILL_FLOATS;
        }
      }
    }
  }

  _instanceEntity = null;
  return written;
}

/**
 * Rewrite pose/paint on already-packed local tris. Fixture topology must match.
 * @returns {number} instance count (same as `count`)
 */
export function packColliderFillPoseOnly(out, cap, count, entityOfInstance, views, stride) {
  const n = count | 0;
  if (!out || n <= 0 || !entityOfInstance) return 0;
  const step = (stride | 0) > 0 ? (stride | 0) : COLLIDER_FILL_FLOATS;
  const outU32 = packOutU32(out, views);
  const offsetX = views.offsetX;
  const offsetY = views.offsetY;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const depthDenom = (cap | 0) + 1;
  for (let k = 0; k < n; k++) {
    const i = entityOfInstance[k] | 0;
    bindMeshPaint(i, views);
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const c = pose[2];
    const s = pose[3];
    const explicit = explicitMeshOffset(i, views) >= 0;
    const ox = !explicit && offsetX ? offsetX[i] : 0;
    const oy = !explicit && offsetY ? offsetY[i] : 0;
    const base = k * step;
    out[base + 6] = pose[0] + c * ox - s * oy;
    out[base + 7] = pose[1] + s * ox + c * oy;
    out[base + 8] = c;
    out[base + 9] = s;
    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    outU32[base + 10] = ((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff);
    out[base + 11] = 1.0 - (k + 1) / depthDenom;
    out[base + 12] = _paint.texId;
    out[base + 13] = _paint.tix;
    out[base + 14] = _paint.tiy;
    out[base + 15] = _paint.tou;
    out[base + 16] = _paint.tov;
  }
  return n;
}

function writeUvTri(
  out, outU32, base, written, maxOut, depthDenom,
  x0, y0, x1, y1, x2, y2, wx, wy, c, s, packed,
  u0, v0, u1, v1, u2, v2,
) {
  if (written >= maxOut) return -1;
  out[base] = x0;
  out[base + 1] = y0;
  out[base + 2] = x1;
  out[base + 3] = y1;
  out[base + 4] = x2;
  out[base + 5] = y2;
  out[base + 6] = wx;
  out[base + 7] = wy;
  out[base + 8] = c;
  out[base + 9] = s;
  outU32[base + 10] = packed >>> 0;
  out[base + 11] = 1.0 - (written + 1) / depthDenom;
  out[base + 12] = _paint.texId;
  out[base + 13] = _paint.tix;
  out[base + 14] = _paint.tiy;
  out[base + 15] = _paint.tou;
  out[base + 16] = _paint.tov;
  out[base + 17] = _packEntity;
  out[base + 18] = u0;
  out[base + 19] = v0;
  out[base + 20] = u1;
  out[base + 21] = v1;
  out[base + 22] = u2;
  out[base + 23] = v2;
  if (_instanceEntity) _instanceEntity[written] = _packEntity;
  return written + 1;
}

/**
 * Per-vertex UV meshes on this MESH layer. Stride is MESH_UV_FILL_FLOATS.
 * Collider fill and tile-mode explicit meshes stay in packColliderFill.
 * E-453: MeshUvFillBatch draws packMeshUvVerts' vertex records; these rows, a triangle each, are what its tests compare
 * the indexed batch's triangles with.
 * @returns {number} instance count
 */
export function packMeshUvFill(out, cap, layerId, views) {
  const maxOut = cap | 0;
  if (!out || maxOut <= 0 || !views.meshHasUv || !views.meshVertexX) return 0;
  const entityCount = views.entityCount | 0;
  const meshActive = views.meshActive;
  const meshVisible = views.meshVisible;
  const meshMask = views.meshLayerMask;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const meshBits = views.meshBits | 0;
  const outU32 = packOutU32(out, views);
  _instanceEntity = views.instanceEntity || null;
  const bit = 1 << (layerId | 0);
  const depthDenom = maxOut + 1;
  const mx = views.meshVertexX;
  const my = views.meshVertexY;
  const mu = views.meshUvU;
  const mv = views.meshUvV;
  const indices = views.meshIndices;
  const floorScale = views.meshFloorScale || null;
  let written = 0;
  let base = 0;

  for (let i = 0; i < entityCount; i++) {
    _packEntity = i;
    if (!meshActive[i] || !meshVisible[i]) continue;
    if (!views.meshHasUv[i]) continue;
    const mask = meshMask[i] | 0;
    if (!(mask & bit) || !(mask & meshBits)) continue;
    const meshAt = explicitMeshOffset(i, views);
    if (meshAt < 0) continue;
    const vcount = views.meshVertCount ? (views.meshVertCount[i] | 0) : 0;
    if (vcount < 3 || !mu || !mv) continue;

    bindMeshPaint(i, views);
    // DX-VOLUME: a volume has no tiles, and its floor scale goes to the shader in the row's tile offset.
    if (floorScale !== null && floorScale[i] > 0) _paint.tou = floorScale[i];
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const rc = pose[2];
    const rs = pose[3];
    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    const packed = ((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff);
    const ixAt = views.meshIndexOffset ? (views.meshIndexOffset[i] | 0) : -1;

    if (ixAt >= 0 && indices && views.meshIndexCount) {
      const triN = ((views.meshIndexCount[i] | 0) / 3) | 0;
      for (let t = 0; t < triN; t++) {
        const o = ixAt + t * 3;
        const ia = indices[o] | 0;
        const ib = indices[o + 1] | 0;
        const icx = indices[o + 2] | 0;
        if (ia < 0 || ib < 0 || icx < 0 || ia >= vcount || ib >= vcount || icx >= vcount) continue;
        const a0 = meshAt + ia;
        const b0 = meshAt + ib;
        const c0 = meshAt + icx;
        const nextW = writeUvTri(
          out, outU32, base, written, maxOut, depthDenom,
          mx[a0], my[a0], mx[b0], my[b0], mx[c0], my[c0],
          pose[0], pose[1], rc, rs, packed,
          mu[a0], mv[a0], mu[b0], mv[b0], mu[c0], mv[c0],
        );
        if (nextW < 0) {
          _instanceEntity = null;
          return written;
        }
        written = nextW;
        base += MESH_UV_FILL_FLOATS;
      }
      continue;
    }
    const fans = vcount - 2;
    const a0 = meshAt;
    for (let t = 0; t < fans; t++) {
      const b0 = meshAt + t + 1;
      const c0 = meshAt + t + 2;
      const nextW = writeUvTri(
        out, outU32, base, written, maxOut, depthDenom,
        mx[a0], my[a0], mx[b0], my[b0], mx[c0], my[c0],
        pose[0], pose[1], rc, rs, packed,
        mu[a0], mv[a0], mu[b0], mv[b0], mu[c0], mv[c0],
      );
      if (nextW < 0) {
        _instanceEntity = null;
        return written;
      }
      written = nextW;
      base += MESH_UV_FILL_FLOATS;
    }
  }
  _instanceEntity = null;
  return written;
}

// E-453: a UV mesh's vertex record, as MeshUvFillBatch draws them: each mesh's vertices once and its triangles an index
// buffer of them, where a row (FILL_ROW) gave every triangle its 3 corners again (a house's vertex is in 3 to 6 of its
// triangles). The writers index with literals, as FILL_ROW's do (R13); meshUvVerts.test.js ties them to this table.
export const MESH_UV_VERT = Object.freeze({
  XY: 0, // the vertex: x, y
  UV: 2, // its u, v (DX-SUNMESH: u is its height)
  POS: 4, // its entity's pose when packed: x, y (the shader's when the pose table's has no rotation)
  ROT: 6, // cos, sin
  TINT_BITS: 8, // u32: alpha << 24 | rgb
  REACH: 9, // its entity's longest vertex, the same in each of them: the lamps' map cull (volumeShadowMap.js)
  TEX_ID: 10,
  BODY: 11, // its entity
  TILE_INV: 12, // tix, tiy
  TILE_OFF: 14, // tou, tov (DX-VOLUME: tou is a volume's floor scale)
});
export const MESH_UV_VERT_FLOATS = 16;
export const MESH_UV_VERT_STRIDE = MESH_UV_VERT_FLOATS * 4;

/** The indices the last packMeshUvVerts wrote. */
let _uvIndexCount = 0;

/** @returns {number} the indices the last packMeshUvVerts wrote into its target's `indices` */
export function packedMeshUvIndices() {
  return _uvIndexCount;
}

/**
 * E-453: the UV meshes of this MESH layer as MeshUvFillBatch draws them, each mesh's vertices once. The meshes, their
 * order and their triangles are packMeshUvFill's, and each vertex record (MESH_UV_VERT_FLOATS) carries what that row
 * carried for its corner: its x, y and u, v, its entity's pose, paint and entity (no depth: the layer's draw neither
 * tests nor writes it, N-119), and its entity's reach. Into `target`:
 * - verts / vertsU32: the records from 0, a mesh's vertices in its order; vertexEntity: each record's entity;
 * - indices: each triangle's 3 records, from 0, in packMeshUvFill's row order (a triangle with a corner past its mesh
 *   left out, as there);
 * - indexSpan: per entity, where its indices start and how many there are (the corner rewrite's: rewriteMeshUvVerts).
 *   An entity past its length gets none, and a rewrite of its mesh repacks.
 * A mesh whose vertices pass `capacity`, or a triangle whose indices pass `indexCapacity`, ends the pack, the mesh's
 * earlier triangles kept.
 * @param {{ verts: Float32Array, vertsU32: Uint32Array, capacity: number, vertexEntity: Uint32Array,
 *   indices: Uint32Array, indexCapacity: number, indexSpan: Uint32Array }} target
 * @param {number} layerId
 * @param {object} views
 * @returns {number} the vertex records written; packedMeshUvIndices() the indices
 */
export function packMeshUvVerts(target, layerId, views) {
  _uvIndexCount = 0;
  const maxVerts = target.capacity | 0;
  const maxIndices = target.indexCapacity | 0;
  if (maxVerts <= 0 || maxIndices < 3 || !views.meshHasUv || !views.meshVertexX) return 0;
  const out = target.verts;
  const outU32 = target.vertsU32;
  const vertexEntity = target.vertexEntity;
  const ix = target.indices;
  const span = target.indexSpan;
  const spanEntities = span.length >> 1;
  const entityCount = views.entityCount | 0;
  const meshActive = views.meshActive;
  const meshVisible = views.meshVisible;
  const meshMask = views.meshLayerMask;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const meshBits = views.meshBits | 0;
  const bit = 1 << (layerId | 0);
  const mx = views.meshVertexX;
  const my = views.meshVertexY;
  const mu = views.meshUvU;
  const mv = views.meshUvV;
  const indices = views.meshIndices;
  const floorScale = views.meshFloorScale || null;
  let written = 0;
  let at = 0;

  for (let i = 0; i < entityCount; i++) {
    if (!meshActive[i] || !meshVisible[i]) continue;
    if (!views.meshHasUv[i]) continue;
    const mask = meshMask[i] | 0;
    if (!(mask & bit) || !(mask & meshBits)) continue;
    const meshAt = explicitMeshOffset(i, views);
    if (meshAt < 0) continue;
    const vcount = views.meshVertCount ? (views.meshVertCount[i] | 0) : 0;
    if (vcount < 3 || !mu || !mv) continue;
    if (written + vcount > maxVerts) break;

    bindMeshPaint(i, views);
    // DX-VOLUME: a volume has no tiles, and its floor scale goes to the shader in the record's tile offset.
    if (floorScale !== null && floorScale[i] > 0) _paint.tou = floorScale[i];
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const px = pose[0];
    const py = pose[1];
    const rc = pose[2];
    const rs = pose[3];
    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    const packed = (((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff)) >>> 0;
    const texId = _paint.texId;
    const tix = _paint.tix;
    const tiy = _paint.tiy;
    const tou = _paint.tou;
    const tov = _paint.tov;
    // The reach: how far from the anchor its farthest vertex stands, before the pose turns it.
    let far = 0;
    for (let v = 0; v < vcount; v++) {
      const x = mx[meshAt + v];
      const y = my[meshAt + v];
      const d = x * x + y * y;
      if (d > far) far = d;
    }
    const reach = Math.sqrt(far);
    for (let v = 0; v < vcount; v++) {
      const src = meshAt + v;
      const o = (written + v) * 16;
      out[o] = mx[src];
      out[o + 1] = my[src];
      out[o + 2] = mu[src];
      out[o + 3] = mv[src];
      out[o + 4] = px;
      out[o + 5] = py;
      out[o + 6] = rc;
      out[o + 7] = rs;
      outU32[o + 8] = packed;
      out[o + 9] = reach;
      out[o + 10] = texId;
      out[o + 11] = i;
      out[o + 12] = tix;
      out[o + 13] = tiy;
      out[o + 14] = tou;
      out[o + 15] = tov;
      vertexEntity[written + v] = i;
    }

    const first = at;
    let full = false;
    const ixAt = views.meshIndexOffset ? (views.meshIndexOffset[i] | 0) : -1;
    if (ixAt >= 0 && indices && views.meshIndexCount) {
      const triN = ((views.meshIndexCount[i] | 0) / 3) | 0;
      for (let t = 0; t < triN; t++) {
        const o = ixAt + t * 3;
        const ia = indices[o] | 0;
        const ib = indices[o + 1] | 0;
        const icx = indices[o + 2] | 0;
        if (ia < 0 || ib < 0 || icx < 0 || ia >= vcount || ib >= vcount || icx >= vcount) continue;
        if (at + 3 > maxIndices) {
          full = true;
          break;
        }
        ix[at] = written + ia;
        ix[at + 1] = written + ib;
        ix[at + 2] = written + icx;
        at += 3;
      }
    } else {
      const fans = vcount - 2;
      for (let t = 0; t < fans; t++) {
        if (at + 3 > maxIndices) {
          full = true;
          break;
        }
        ix[at] = written;
        ix[at + 1] = written + t + 1;
        ix[at + 2] = written + t + 2;
        at += 3;
      }
    }
    if (i < spanEntities) {
      span[i * 2] = first;
      span[i * 2 + 1] = at - first;
    }
    written += vcount;
    if (full) break;
  }
  _uvIndexCount = at;
  return written;
}

/**
 * E-453: packColliderFillPoseOnly for the UV batch's vertex records: each record's pose and paint from its entity now,
 * as packMeshUvVerts writes them (the floor scale of a volume included), its vertex, UV, reach and entity as packed.
 * @param {{ verts: Float32Array, vertsU32: Uint32Array, vertexEntity: Uint32Array }} target
 * @param {number} count records packed
 * @param {object} views
 * @returns {number} count
 */
export function packMeshUvVertsPaint(target, count, views) {
  const n = count | 0;
  if (n <= 0) return 0;
  const out = target.verts;
  const outU32 = target.vertsU32;
  const vertexEntity = target.vertexEntity;
  const meshTint = views.meshTint;
  const meshAlpha = views.meshAlpha;
  const floorScale = views.meshFloorScale || null;
  let k = 0;
  while (k < n) {
    const i = vertexEntity[k] | 0;
    let end = k + 1;
    while (end < n && (vertexEntity[end] | 0) === i) end++;
    bindMeshPaint(i, views);
    if (floorScale !== null && floorScale[i] > 0) _paint.tou = floorScale[i];
    const pose = readMeshFillPose(i, views, meshFillPoseSource(i, views));
    const px = pose[0];
    const py = pose[1];
    const rc = pose[2];
    const rs = pose[3];
    let a = meshAlpha ? meshAlpha[i] : 1;
    if (a < 0) a = 0;
    else if (a > 1) a = 1;
    const a8 = (a * 255 + 0.5) | 0;
    const packed = (((a8 & 255) << 24) | ((meshTint[i] >>> 0) & 0xffffff)) >>> 0;
    const texId = _paint.texId;
    const tix = _paint.tix;
    const tiy = _paint.tiy;
    const tou = _paint.tou;
    const tov = _paint.tov;
    for (let v = k; v < end; v++) {
      const o = v * 16;
      out[o + 4] = px;
      out[o + 5] = py;
      out[o + 6] = rc;
      out[o + 7] = rs;
      outU32[o + 8] = packed;
      out[o + 10] = texId;
      out[o + 12] = tix;
      out[o + 13] = tiy;
      out[o + 14] = tou;
      out[o + 15] = tov;
    }
    k = end;
  }
  return n;
}

/**
 * N-303 CR-18: what ColliderFillBatch and MeshUvFillBatch share, all of it cold: the pose table's texture and its state,
 * the atlas and LUT bindings, the immediate buffer send, the mesh's draw state and the pose upload. Their rows, their
 * attributes and their per-entity packs stay their own.
 */
export class FillBatchBase {
  /** @param {{ updateBuffer: (buffer: object) => unknown }|null} bufferSystem the renderer's: see _send */
  constructor(bufferSystem) {
    this._bufferSystem = bufferSystem;
    this._poseSource = TextureSource.from({
      resource: new Float32Array(4),
      width: 1,
      height: 1,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this._poseSource.uploadMethodId = 'external';
    this.poseTable = new Float32Array(256 * 4);
    // uploadPoseTable's state, declared here: written first at the first upload, it reshaped the batch mid-run (N-32).
    this._poseGen = new Int32Array(0);
    this._poseStamp = 0;
    this._poseWidth = 0;
    this._poseHeight = 0;
    this._poseDirty = false;
    // DX-WORLD3D 1g: the tallest lift (screen px) the last upload wrote, which the sun map's margins take.
    this._poseTallestZ = 0;
    this.shader = null;
    this.mesh = null;
    // E-477 (_fitBuffer): whether the vertex Buffer's data is a view over the records in use (WebGL), and its length.
    this._fitGl = false;
    this._fitFloats = 0;
  }

  /**
   * The batch's mesh: its rows or triangles paint in order and layers by zIndex. Every layer numbers its depth from 0 in
   * one depth buffer: a test here let a lower layer's late rows beat a higher layer's first ones (N-119).
   */
  _makeMesh(geometry, shader, name) {
    this.shader = shader;
    const state = new State();
    state.blend = true;
    state.blendMode = 'normal';
    state.depthTest = false;
    state.depthMask = false;
    state.culling = false;
    this.mesh = new Mesh({ geometry, shader, state, label: name });
    this.mesh.blendMode = 'normal';
    this.mesh.visible = false;
    this.mesh.cullable = false;
  }

  setAtlasSource(source) {
    if (!source) return;
    this.shader.resources.uTexture = source;
    this.shader.resources.uSampler = source.style;
  }

  setLutSource(source) {
    if (source) this.shader.resources.uTexLut = source;
  }

  /**
   * Now, not at the next draw. WebGL's buffer system holds one range and sends it when the mesh binds, so a layer that
   * skips a draw would lose every range but the last, and with them the rows those ranges held.
   */
  _send() {
    if (this._bufferSystem) this._bufferSystem.updateBuffer(this.buffer);
  }

  /**
   * E-477, WebGL: the vertex Buffer's data becomes a view of this.data over at least `floats` (grown by half again, never
   * shrunk), so the GL buffer is as big as the records drawn, not the batch's capacity (every layer's is the renderer's
   * whole mesh budget). ANGLE (Direct3D 11) copies a STATIC buffer whole from its staging copy when it changed
   * (Buffer11::updateBufferStorage), so a layer that changed a few records a frame copied its capacity. The upload that
   * follows sends the view whole (bufferData) when it grew past the GL buffer.
   * @param {number} floats the floats the upload sends, from 0
   */
  _fitBuffer(floats) {
    if (!this._fitGl || floats <= this._fitFloats) return;
    const cap = this.data.length;
    const grown = Math.min(cap, Math.max(floats, this._fitFloats + (this._fitFloats >> 1)));
    this._fitFloats = grown;
    this.buffer.setDataWithSize(grown === cap ? this.data : this.data.subarray(0, grown), grown, false);
  }

  /**
   * One texel per body: xy in rg, rot cs in ba; then its lift (meshPoseTableRows). The fat VBO stays resident.
   * @param {object|null} [framePose] the layer's record after this frame's trackMeshFillPose: its poses, not sampled
   *   again (writeMeshPoseTable)
   * @returns {number} instance count left on the mesh
   */
  uploadPoseTable(instanceEntity, count, views, framePose = null) {
    const n = count | 0;
    if (n <= 0 || !instanceEntity) return 0;
    const entityCount = views.entityCount | 0;
    const width = 256;
    const height = meshPoseTableRows(entityCount);
    const poseRows = (height * 4 / 5) | 0;
    const need = width * height * 4;
    // A table of another height moves where the lifts start: a new one, so no lift is read from a pose's row.
    if (!this.poseTable || this.poseTable.length !== need) this.poseTable = new Float32Array(need);
    if (!this._poseGen || this._poseGen.length < entityCount) this._poseGen = new Int32Array(entityCount);
    const stamp = (this._poseStamp + 1) | 0 || 1;
    this._poseStamp = stamp;
    this._poseTallestZ = writeMeshPoseTable(
      this.poseTable, this._poseGen, stamp, instanceEntity, n, entityCount, views, framePose, poseRows * 1024,
    );
    this._poseWidth = width;
    this._poseHeight = height;
    this._poseDirty = true;
    this.mesh.visible = true;
    return n;
  }
}

export class ColliderFillBatch extends FillBatchBase {
  /**
   * @param {object} opts
   * @param {number} opts.capacity
   * @param {string} [opts.label]
   * @param {boolean} [opts.useWebGpu=true]
   * @param {object} opts.shaders
   * @param {import('../vendor/pixi.min.js').TextureSource} [opts.atlasSource]
   * @param {import('../vendor/pixi.min.js').TextureSource} [opts.lutSource]
   * @param {Float32Array|null} [opts.data] where the rows are written, capacity × COLLIDER_FILL_FLOATS: a region of
   *   the mesh memory (meshMemory.js, E-76 W11), where the corner kernel rewrites them; any other length, none
   * @param {{ updateBuffer: (buffer: object) => unknown }|null} [opts.bufferSystem] the renderer's: see _send
   */
  constructor({ capacity, label, useWebGpu = true, shaders = null, atlasSource = null, lutSource = null, data = null, bufferSystem = null }) {
    super(bufferSystem);
    this.capacity = Math.max(1, capacity | 0);
    const floats = this.capacity * COLLIDER_FILL_FLOATS;
    // What the Pixi Buffer uploads: always an array of its own. Uploading every frame from a view on shared
    // memory made every other worker slower in Chrome (E-123).
    this.data = new Float32Array(floats);
    this.dataU32 = new Uint32Array(this.data.buffer);
    // Where the packs and the corner rewrite write the rows: the mesh memory's region when there is one, and
    // upload copies the rows it sends from there; else this.data. Every writer writes here, because the
    // rewrite changes the corners of some rows and keeps the rest of what is there.
    const shared = data instanceof Float32Array && data.length === floats ? data : null;
    this.rows = shared || this.data;
    this.rowsU32 = shared ? new Uint32Array(shared.buffer, shared.byteOffset, shared.length) : this.dataU32;
    // E-477: STATIC on WebGL, as MeshUvFillBatch's (E-466). ANGLE (Direct3D 11) binds only a STATIC buffer directly, and
    // promotes a DYNAMIC one by the vertices its draws read (VertexDataManager::PromoteDynamicAttribs): 3 for these
    // instanced triangles, so it never did, and streamed every row at every draw, still rows too. The Buffer's data is a
    // view over the rows in use (_fitBuffer), since a STATIC buffer's change is copied whole; shrinkToFit off keeps a
    // shorter view from making a new buffer.
    this.buffer = new Buffer({
      data: this.data,
      usage: BufferUsage.VERTEX | BufferUsage.COPY_DST | (useWebGpu ? 0 : BufferUsage.STATIC),
      label: label || 'collider-fill',
      shrinkToFit: false,
    });
    this._fitGl = !useWebGpu;

    const stride = COLLIDER_FILL_STRIDE;
    const buf = this.buffer;
    // E-452: the row as COLLIDER_ROW_VEC4 vec4 and a vec2 in FILL_ROW's order (aRow0 floats 0-3, ..., aRow4 16-17), which
    // the shaders name field by field, and the corner from the vertex's index, as E-419 made MeshUvFillBatch read its rows:
    // one attribute a field (11, and aTri) is what the vertex stage paid for. The index buffer [0, 1, 2] gives an instance
    // its 3 vertices (N-228).
    const attributes = {};
    for (let k = 0; k < COLLIDER_ROW_VEC4; k++) {
      attributes[`aRow${k}`] = { buffer: buf, format: 'float32x4', stride, offset: k * 16, instance: true };
    }
    attributes[`aRow${COLLIDER_ROW_VEC4}`] = {
      buffer: buf,
      format: 'float32x2',
      stride,
      offset: COLLIDER_ROW_VEC4 * 16,
      instance: true,
    };
    // Uint32: 12 bytes (WebGPU makes no buffer whose size is not a multiple of 4; Uint16 [0, 1, 2] is 6).
    this.geometry = new Geometry({ attributes, indexBuffer: new Uint32Array([0, 1, 2]) });
    this.geometry.instanceCount = 0;

    const atlas = atlasSource || whiteAtlasSource();
    const lut = lutSource || dummyLutSource(useWebGpu);
    const resources = {
      uTexture: atlas,
      uSampler: atlas.style,
      uTexLut: lut,
      uPoseTable: this._poseSource,
    };

    const name = label || 'collider-fill';
    const program = useWebGpu
      ? { gpuProgram: colliderFillGpuProgram(GpuProgram, shaders?.colliderFill, name) }
      : { glProgram: glProgramFrom(GlProgram, shaders?.colliderFillVert, shaders?.colliderFillFrag, name) };
    this._makeMesh(this.geometry, new Shader({ ...program, resources }), name);
  }

  /**
   * @param {number} count packed instances already written into this.rows
   * @returns {number}
   */
  upload(count) {
    const n = count | 0;
    if (n <= 0) {
      this.geometry.instanceCount = 0;
      this.mesh.visible = false;
      return 0;
    }
    this.mesh.visible = true;
    // E-123: the rows this upload sends, out of the mesh memory into the Buffer's own array.
    if (this.rows !== this.data) this.data.set(this.rows.subarray(0, n * COLLIDER_FILL_FLOATS));
    this._fitBuffer(n * COLLIDER_FILL_FLOATS);
    this.buffer.update(n * COLLIDER_FILL_STRIDE);
    this._send();
    this.geometry.instanceCount = n;
    return n;
  }

  /**
   * Send only rows [first, past), which an upload(count) of the same layout already placed. Mesh edits touch a few rows
   * of a big layer: DX-MESHUPLOAD.
   * @param {number} first
   * @param {number} past
   */
  uploadRange(first, past) {
    const from = first * COLLIDER_FILL_FLOATS;
    if (this.rows !== this.data) this.data.set(this.rows.subarray(from, past * COLLIDER_FILL_FLOATS), from);
    this.buffer.update((past - first) * COLLIDER_FILL_STRIDE, first * COLLIDER_FILL_STRIDE);
    this._send();
  }
}
