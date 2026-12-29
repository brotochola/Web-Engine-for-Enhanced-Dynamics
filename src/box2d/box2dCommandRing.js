// Box2D command ring.
// The engine (the page and its workers) and the physics worker both import it.
// Writers: GameObject / logic / main (MPSC). Reader: weedjs_post drain pre-step (SPSC consumer).
// Units: px, px/s; facing as unit complex (rotC, rotS); angular vel rad/s.
//
// Sequence-slot MPSC: HDR_WRITE/HDR_READ are monotonic claim counters.
// Per-slot seq at base+0; payload at base+1..6; base+7 the life of the entity (bindCommandRing). Init seq[i]=i.
// Publish stores claim+1. The consumer frees slots by moving READ past them, every 32 commands and at its end, and writes
// nothing in them: the last lap's seq (claim+1-cap) is not the one it waits for.
// A writer never waits for its slot (F13): it claims count W only while W - READ < cap, so the slot's last command
// (W - cap) is behind READ. The consumer never waits either: it stops at the first slot not yet published and takes it
// on its next drain.
// N-484: the counters and sequences are Int32 and wrap past 2^31 - 1 (about 66 hours at Predator's 9 000 commands a
// second). The capacity is a power of two, so the slot (count & (cap - 1)) stays in order across the wrap, and every
// comparison of two counts goes through | 0.

import { onSceneReset } from '../util/sceneReset.js';
import { POSE_WORK, POSE_WORK_RING } from '../core/poseWork.js';

var BOX2D_CMD = Object.freeze({
  SET_TRANSFORM: 1, // entity, x, y, rotC, rotS
  SET_VELOCITY: 2, // entity, vx, vy (NaN: an axis the setter did not write, the body's)
  SET_ROT_CS: 3, // entity, rotC, rotS, angleToo (1: the setter did not write Transform.rotation)
  SET_ANGULAR_VELOCITY: 4, // entity, w
  SET_FIXED_ROTATION: 5, // entity, flag (0|1)
  EXPLODE: 6, // maskBits as entity, x, y, radius, impulsePerLength (falloff=0.5*radius)
  SET_SLEEP_THRESHOLD: 7, // entity, threshold
  CREATE_PARTICLE_SYSTEM: 8, // systemId, radius, maxCount, subSteps, strictContactCheck (0|1)
  CREATE_PARTICLE_GROUP_BOX: 9, // flags (entity slot), posX, posY, halfWidth, halfHeight
  CREATE_PARTICLE_GROUP_CIRCLE: 10, // systemId, posX, posY, radius, flags
  DESTROY_PARTICLE_GROUP: 11, // systemId, groupId
  DESTROY_PARTICLE_SYSTEM: 12, // systemId
  SET_LIQUIDFUN_EMIT: 13, // entity=textureId|(trackGroup<<16); spacing, strength, tintBits, viscousScale
  SET_LIQUIDFUN_LIFESPAN: 14, // lifetimeMinSec, lifetimeMaxSec, fadeToAlpha0 (0|1); next create consumes; 0,0 = no lifespan
  SET_LIQUIDFUN_SCALE: 15, // scaleMin, scaleMax, alphaMin, alphaMax (next create)
  SET_PARTICLE_TUNING: 16, // entity=phase 0|1|2|3; four floats per phase (see enqueueSetParticleTuning)
  SET_GROUP_VISCOUS_SCALE: 17, // entity=groupId, a=viscousScale
  JOIN_PARTICLE_GROUPS: 18, // entity=groupA, a=groupB
  SPLIT_PARTICLE_GROUP: 19, // entity=groupId
  PARTICLE_APPLY_FORCE: 20, // entity=index, a=fx, b=fy
  PARTICLE_APPLY_IMPULSE: 21, // entity=index, a=ix, b=iy
  GROUP_APPLY_FORCE: 22, // entity=groupId, a=fx, b=fy
  GROUP_APPLY_IMPULSE: 23, // entity=groupId, a=ix, b=iy
  CLEAR_LIQUIDFUN_PARTICLES: 24, // systemId — destroy groups + zombie rest; keep system
  SET_AWAKE: 25, // entity, flag (0|1) — b2Body_SetAwake
  SET_LIQUIDFUN_LIGHT: 26, // a=lightIntensity; next create consumes; 0 = not a light
  SET_LIQUIDFUN_LAYERS: 27, // entity=layerMask u16; next create consumes
  SET_PARTICLE_USER_DATA: 28, // entity=index; bits in i32 slot 3
  SET_PARTICLE_USER_DATA_RANGE: 29, // entity=first; last i32[3]; bits i32[4]
  SET_PARTICLE_COLOR: 30, // entity=index; rgba i32[3]
  SET_PARTICLE_COLOR_RANGE: 31, // entity=first; last i32[3]; rgba i32[4]
  SET_PARTICLE_FLAGS: 32, // entity=index; flags i32[3]
  SET_PARTICLE_VISCOUS_SCALE: 33, // entity=index, a=scale
  SET_PARTICLE_VISCOUS_SCALE_RANGE: 34, // entity=first, a=last, b=scale
  SET_GROUP_FLAGS: 35, // entity=groupId; flags i32[3]
  DESTROY_PARTICLE: 36, // entity=index
  CREATE_PARTICLE: 37, // entity=flags; x,y,vx,vy
  SET_LIQUIDFUN_PAYLOAD: 38, // entity=userData; color i32[3]; vx,vy,omega f32
  PARTICLE_APPLY_FORCE_RANGE: 39, // entity=first; last i32[3]; fx,fy
  PARTICLE_APPLY_IMPULSE_RANGE: 40, // entity=first; last i32[3]; ix,iy
  EXTRACT_PARTICLES: 41, // entity=groupId; count, groupFlags, trackGroup (SAB holds indices)
  SET_PARTICLE_USER_DATA_LIST: 42, // indices+add/set in liquidFunUserDataList SAB
  SET_RADIAL_GRAVITY: 43, // a=x, b=y, c=accel (px/s², 0 = off): pull every particle toward (x, y)
  APPLY_IMPULSE: 44, // entity, ix, iy, px, py (mass·px/s; NaN point = centre of mass); wakes
  APPLY_ANGULAR_IMPULSE: 45, // entity, impulse; wakes
  MOVE_KINEMATIC: 46, // entity, x, y, rotC, rotS: a kinematic body's target for the next step (DX-KINEMATIC)
  ADJUST_VELOCITY: 47, // entity, dvx, dvy, factor: the body's velocity, when physics takes it, times factor plus (dvx, dvy)
  FRAME_MARK: 48, // N-701: the start of a logic frame; i32[3] when it began (poseSlots.js poseTimeOf)
});

/** The commands for an entity's body (the others' entity word is a particle, a group, a system or a mask). */
var BODY_COMMANDS = new Uint8Array(64);
[
  BOX2D_CMD.SET_TRANSFORM,
  BOX2D_CMD.SET_VELOCITY,
  BOX2D_CMD.SET_ROT_CS,
  BOX2D_CMD.SET_ANGULAR_VELOCITY,
  BOX2D_CMD.SET_FIXED_ROTATION,
  BOX2D_CMD.SET_SLEEP_THRESHOLD,
  BOX2D_CMD.SET_AWAKE,
  BOX2D_CMD.APPLY_IMPULSE,
  BOX2D_CMD.APPLY_ANGULAR_IMPULSE,
  BOX2D_CMD.MOVE_KINEMATIC,
  BOX2D_CMD.ADJUST_VELOCITY,
].forEach(function (op) {
  BODY_COMMANDS[op] = 1;
});

var BOX2D_CMD_HEADER_I32 = 4;
var BOX2D_CMD_STRIDE_I32 = 8;
var BOX2D_CMD_DEFAULT_CAPACITY = 4096;

var HDR_WRITE = 0;
var HDR_READ = 1;
var HDR_CAP = 2;
var HDR_OVERFLOW = 3;

var ringI32 = null;
var ringF32 = null;
var capacity = 0;
/** Transform.life, once bound: a body command carries its entity's, as life * 2 + 1 (0: none was bound). */
var lives = new Int32Array(0);
/** When true, warn if enqueued (rotC,rotS) is not near unit length. */
var assertRotCSUnit = false;

function setAssertRotCSUnit(on) {
  assertRotCSUnit = !!on;
}

function checkRotCS(rotC, rotS) {
  if (!assertRotCSUnit) return;
  if (!isFinite(rotC) || !isFinite(rotS)) {
    console.warn('Box2dCommandRing: non-finite rotCS', rotC, rotS);
    return;
  }
  var n = rotC * rotC + rotS * rotS;
  if (n < 0.998 || n > 1.002) {
    console.warn('Box2dCommandRing: non-unit rotCS', rotC, rotS, 'normSq=', n);
  }
}

function createCommandRingSab(cmdCapacity) {
  var want = Math.max(64, (cmdCapacity == null ? BOX2D_CMD_DEFAULT_CAPACITY : cmdCapacity) | 0);
  var cap = 64;
  while (cap < want) cap *= 2;
  var bytes = (BOX2D_CMD_HEADER_I32 + cap * BOX2D_CMD_STRIDE_I32) * 4;
  var sab = new SharedArrayBuffer(bytes);
  var i32 = new Int32Array(sab);
  Atomics.store(i32, HDR_WRITE, 0);
  Atomics.store(i32, HDR_READ, 0);
  Atomics.store(i32, HDR_CAP, cap);
  Atomics.store(i32, HDR_OVERFLOW, 0);
  for (var i = 0; i < cap; i++) {
    i32[BOX2D_CMD_HEADER_I32 + i * BOX2D_CMD_STRIDE_I32] = i;
  }
  return sab;
}

/**
 * @param {SharedArrayBuffer|null} sab
 * @param {Int32Array} [entityLives] Transform.life: with it, physics drops what was asked for an entity that died
 *   since, when another one has its slot (its body would take the dead one's velocity, impulse or kinematic target).
 */
function bindCommandRing(sab, entityLives) {
  lives = sab && entityLives ? entityLives : new Int32Array(0);
  // N-666: a run claimed on the last ring is none of this one's.
  claimedSeq = 0;
  runSeq = 0;
  runLeft = 0;
  if (!sab) {
    ringI32 = null;
    ringF32 = null;
    capacity = 0;
    // N-666: unbound when the scene ends: its debug.assertRotCSUnit and its ring's overflow note go with it.
    assertRotCSUnit = false;
    overflowWarnedFor = null;
    POSE_WORK[POSE_WORK_RING] = 0;
    return;
  }
  ringI32 = new Int32Array(sab);
  ringF32 = new Float32Array(sab);
  capacity = Atomics.load(ringI32, HDR_CAP) | 0;
  // E-692: a pose write may have a body to tell (Transform.setPosition's plain path is off).
  POSE_WORK[POSE_WORK_RING] = capacity > 0 ? 1 : 0;
}

function isCommandRingBound() {
  return ringI32 != null && capacity > 0;
}

function enqueue(opcode, entity, a, b, c, d) {
  if (!ringI32) return false;
  var cap = capacity;
  for (;;) {
    var write = Atomics.load(ringI32, HDR_WRITE);
    var read = Atomics.load(ringI32, HDR_READ);
    if (((write - read) | 0) >= cap) {
      Atomics.add(ringI32, HDR_OVERFLOW, 1);
      return false;
    }
    if (Atomics.compareExchange(ringI32, HDR_WRITE, write, write + 1) !== write) {
      continue;
    }
    // The slot is free (its last lap's command is behind READ: see the header).
    var base = BOX2D_CMD_HEADER_I32 + (write & (cap - 1)) * BOX2D_CMD_STRIDE_I32;
    ringI32[base + 1] = opcode | 0;
    ringI32[base + 2] = entity | 0;
    ringF32[base + 3] = a;
    ringF32[base + 4] = b;
    ringF32[base + 5] = c;
    ringF32[base + 6] = d;
    ringI32[base + 7] = entity >= 0 && entity < lives.length ? (lives[entity] << 1) | 1 : 0;
    Atomics.store(ringI32, base, write + 1);
    return true;
  }
}

/** The sequence number of the slot a cold writer claimed last (claimSlot sets it; publishSlot publishes it + 1). */
var claimedSeq = 0;
/** The run claimCommandRun took: its next slot and how many are left. claimSlot gives them before any other. */
var runSeq = 0;
var runLeft = 0;

/**
 * Takes `n` slots in a row for the next `n` cold commands of this thread (claimSlot's). The commands of one emission
 * only mean something together: between them, another thread's would be read as part of it. A ring without room for
 * all of them takes none (false, the overflow counted): the caller writes exactly `n` commands after a true.
 * @param {number} n
 * @returns {boolean}
 */
function claimCommandRun(n) {
  if (!ringI32) return false;
  for (;;) {
    var write = Atomics.load(ringI32, HDR_WRITE);
    var read = Atomics.load(ringI32, HDR_READ);
    if (((write - read) | 0) + n > capacity) {
      Atomics.add(ringI32, HDR_OVERFLOW, n);
      return false;
    }
    if (Atomics.compareExchange(ringI32, HDR_WRITE, write, write + n) !== write) continue;
    runSeq = write;
    runLeft = n;
    return true;
  }
}

/**
 * CR-20: a ring slot for a cold writer: the index of its first word, or -1 when the ring is unbound or full (the
 * overflow counted). The writer fills words 1 to 6 and calls publishSlot(base). enqueue, the hot path, keeps its own
 * copy of this loop.
 * @returns {number}
 */
function claimSlot() {
  if (!ringI32) return -1;
  var cap = capacity;
  if (runLeft > 0) {
    runLeft--;
    claimedSeq = runSeq;
    runSeq = (runSeq + 1) | 0;
    return BOX2D_CMD_HEADER_I32 + (claimedSeq & (cap - 1)) * BOX2D_CMD_STRIDE_I32;
  }
  for (;;) {
    var write = Atomics.load(ringI32, HDR_WRITE);
    var read = Atomics.load(ringI32, HDR_READ);
    if (((write - read) | 0) >= cap) {
      Atomics.add(ringI32, HDR_OVERFLOW, 1);
      return -1;
    }
    if (Atomics.compareExchange(ringI32, HDR_WRITE, write, write + 1) !== write) {
      continue;
    }
    // The slot is free (its last lap's command is behind READ: see the header).
    var base = BOX2D_CMD_HEADER_I32 + (write & (cap - 1)) * BOX2D_CMD_STRIDE_I32;
    claimedSeq = write;
    return base;
  }
}

/** The slot claimSlot gave, filled: the consumer may take it. */
function publishSlot(base) {
  Atomics.store(ringI32, base, claimedSeq + 1);
}

/** enqueue for a cold command: through claimSlot, so a run of them stays together (claimCommandRun). */
function enqueueCold(opcode, entity, a, b, c, d) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = opcode | 0;
  ringI32[base + 2] = entity | 0;
  ringF32[base + 3] = a;
  ringF32[base + 4] = b;
  ringF32[base + 5] = c;
  ringF32[base + 6] = d;
  publishSlot(base);
  return true;
}

/** R-2869: NaN in x, y or rotC is an axis the setter did not write: physics keeps the body's (weedjsPost setTransform). */
function enqueueSetTransform(entity, x, y, rotC, rotS) {
  var c = rotC == null ? 1 : rotC;
  var s = rotS == null ? 0 : rotS;
  if (c === c) checkRotCS(c, s);
  return enqueue(BOX2D_CMD.SET_TRANSFORM, entity, x, y, c, s);
}

/** R-2869: NaN in vx or vy is an axis the setter did not write: physics keeps the body's (weedjsPost setVelocity). */
function enqueueSetVelocity(entity, vx, vy) {
  return enqueue(BOX2D_CMD.SET_VELOCITY, entity, vx, vy, 0, 0);
}

/**
 * addVelocity and scaleVelocity: a change to the body's velocity as physics takes the command (times factor, plus
 * (dvx, dvy)), not a velocity logic read from the columns a running step overwrites (R-2869).
 */
function enqueueAdjustVelocity(entity, dvx, dvy, factor) {
  return enqueue(BOX2D_CMD.ADJUST_VELOCITY, entity, dvx, dvy, factor, 0);
}

/**
 * @param {number} entity
 * @param {number} rotC cosθ
 * @param {number} rotS sinθ
 * @param {number} [angleToo] 1 when the setter wrote no angle (setRotationCS): physics writes Transform.rotation (N-747)
 */
function enqueueSetRotCS(entity, rotC, rotS, angleToo) {
  var c = rotC == null ? 1 : rotC;
  var s = rotS == null ? 0 : rotS;
  checkRotCS(c, s);
  return enqueue(BOX2D_CMD.SET_ROT_CS, entity, c, s, angleToo ? 1 : 0, 0);
}

function enqueueSetAngularVelocity(entity, w) {
  return enqueue(BOX2D_CMD.SET_ANGULAR_VELOCITY, entity, w, 0, 0, 0);
}

/**
 * One impulse through Box2D's own b2Body_ApplyLinearImpulse: several in one
 * frame add up, from any worker. No point (null / NaN) = centre of mass.
 */
function enqueueApplyImpulse(entity, ix, iy, px, py) {
  var x = px == null ? NaN : px;
  var y = py == null ? NaN : py;
  return enqueue(BOX2D_CMD.APPLY_IMPULSE, entity, ix, iy, x, y);
}

function enqueueApplyAngularImpulse(entity, impulse) {
  return enqueue(BOX2D_CMD.APPLY_ANGULAR_IMPULSE, entity, impulse, 0, 0, 0);
}

/**
 * DX-KINEMATIC: a kinematic body's target pose. Physics gives it the velocity that reaches the pose at the end of the
 * frame's steps (it pushes what is in its way) and stops it there; the last target of a frame wins.
 */
function enqueueMoveKinematic(entity, x, y, rotC, rotS) {
  var c = rotC == null ? 1 : rotC;
  var s = rotS == null ? 0 : rotS;
  checkRotCS(c, s);
  return enqueue(BOX2D_CMD.MOVE_KINEMATIC, entity, x, y, c, s);
}

function enqueueSetFixedRotation(entity, flag) {
  return enqueue(BOX2D_CMD.SET_FIXED_ROTATION, entity, flag ? 1 : 0, 0, 0, 0);
}

function enqueueExplode(maskBits, x, y, radius, impulsePerLength) {
  var impulse = impulsePerLength == null ? 0 : impulsePerLength;
  if (
    !isFinite(x) ||
    !isFinite(y) ||
    !isFinite(radius) ||
    !(radius > 0) ||
    !isFinite(impulse)
  ) {
    return false;
  }
  return enqueue(BOX2D_CMD.EXPLODE, maskBits | 0, x, y, radius, impulse);
}

function enqueueSetSleepThreshold(entity, threshold) {
  return enqueue(BOX2D_CMD.SET_SLEEP_THRESHOLD, entity, threshold, 0, 0, 0);
}

function enqueueSetAwake(entity, flag) {
  return enqueue(BOX2D_CMD.SET_AWAKE, entity, flag ? 1 : 0, 0, 0, 0);
}

function enqueueCreateParticleSystem(systemId, radius, maxCount, subSteps, strictContactCheck) {
  return enqueue(
    BOX2D_CMD.CREATE_PARTICLE_SYSTEM,
    systemId,
    radius,
    maxCount,
    subSteps > 0 ? subSteps : 1,
    strictContactCheck ? 1 : 0,
  );
}

function enqueueSetLiquidFunEmit(spacing, strength, tintBits, textureId, viscousScale, trackGroup, groupFlags) {
  var packed = (textureId | 0) & 0xffff;
  if (trackGroup) packed |= 1 << 16;
  packed |= ((groupFlags | 0) & 0xf) << 17;
  return enqueueCold(
    BOX2D_CMD.SET_LIQUIDFUN_EMIT,
    packed,
    spacing || 0,
    strength || 0,
    tintBits || 0,
    viscousScale != null && viscousScale > 0 ? viscousScale : 1,
  );
}

function enqueueSetLiquidFunLifespan(lifetimeMinSec, lifetimeMaxSec, fadeToAlpha0) {
  return enqueueCold(
    BOX2D_CMD.SET_LIQUIDFUN_LIFESPAN,
    0,
    lifetimeMinSec || 0,
    lifetimeMaxSec || 0,
    fadeToAlpha0 ? 1 : 0,
    0,
  );
}

function enqueueSetLiquidFunScale(scaleMin, scaleMax, alphaMin, alphaMax) {
  return enqueueCold(
    BOX2D_CMD.SET_LIQUIDFUN_SCALE,
    0,
    scaleMin,
    scaleMax,
    alphaMin,
    alphaMax,
  );
}

function enqueueSetLiquidFunLight(lightIntensity) {
  return enqueueCold(BOX2D_CMD.SET_LIQUIDFUN_LIGHT, 0, lightIntensity > 0 ? lightIntensity : 0, 0, 0, 0);
}

function enqueueSetLiquidFunLayers(mask) {
  return enqueueCold(BOX2D_CMD.SET_LIQUIDFUN_LAYERS, mask & 0xffff, 0, 0, 0, 0);
}

/** Apply system def coeffs. Four ring slots (phase 0/1/2/3). */
function enqueueSetParticleTuning(t) {
  var o = t || {};
  var ok = enqueue(
    BOX2D_CMD.SET_PARTICLE_TUNING,
    0,
    o.dampingStrength != null ? o.dampingStrength : 1,
    o.pressureStrength != null ? o.pressureStrength : 0.05,
    o.viscousStrength != null ? o.viscousStrength : 0.25,
    o.tensileStrength != null ? o.tensileStrength : 0.2,
  );
  ok =
    enqueue(
      BOX2D_CMD.SET_PARTICLE_TUNING,
      1,
      o.powderStrength != null ? o.powderStrength : 0.5,
      o.springStrength != null ? o.springStrength : 0.25,
      o.staticPressureStrength != null ? o.staticPressureStrength : 0.2,
      o.staticPressureRelaxation != null ? o.staticPressureRelaxation : 0.2,
    ) && ok;
  ok =
    enqueue(
      BOX2D_CMD.SET_PARTICLE_TUNING,
      2,
      o.staticPressureIterations != null ? o.staticPressureIterations : 8,
      0,
      0,
      0,
    ) && ok;
  ok =
    enqueue(
      BOX2D_CMD.SET_PARTICLE_TUNING,
      3,
      o.ejectionStrength != null ? o.ejectionStrength : 0.5,
      o.colorMixingStrength != null ? o.colorMixingStrength : 0.5,
      o.repulsiveStrength != null ? o.repulsiveStrength : 1,
      0,
    ) && ok;
  return ok;
}

function enqueueBits(opcode, entity, bits) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = opcode | 0;
  ringI32[base + 2] = entity | 0;
  ringI32[base + 3] = bits >>> 0;
  ringF32[base + 4] = 0;
  ringF32[base + 5] = 0;
  ringF32[base + 6] = 0;
  publishSlot(base);
  return true;
}

function enqueueRangeBits(opcode, first, last, bits) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = opcode | 0;
  ringI32[base + 2] = first | 0;
  ringI32[base + 3] = last | 0;
  ringI32[base + 4] = bits >>> 0;
  ringF32[base + 5] = 0;
  ringF32[base + 6] = 0;
  publishSlot(base);
  return true;
}

function enqueueSetParticleUserData(index, bits) {
  return enqueueBits(BOX2D_CMD.SET_PARTICLE_USER_DATA, index | 0, bits);
}

function enqueueSetParticleUserDataRange(first, last, bits) {
  return enqueueRangeBits(BOX2D_CMD.SET_PARTICLE_USER_DATA_RANGE, first | 0, last | 0, bits);
}

function enqueueSetParticleColor(index, rgba) {
  return enqueueBits(BOX2D_CMD.SET_PARTICLE_COLOR, index | 0, rgba);
}

function enqueueSetParticleColorRange(first, last, rgba) {
  return enqueueRangeBits(BOX2D_CMD.SET_PARTICLE_COLOR_RANGE, first | 0, last | 0, rgba);
}

function enqueueSetParticleFlags(index, flags) {
  return enqueueBits(BOX2D_CMD.SET_PARTICLE_FLAGS, index | 0, flags);
}

function enqueueSetParticleViscousScale(index, scale) {
  return enqueue(BOX2D_CMD.SET_PARTICLE_VISCOUS_SCALE, index | 0, scale > 0 ? scale : 1, 0, 0, 0);
}

function enqueueSetParticleViscousScaleRange(first, last, scale) {
  return enqueue(
    BOX2D_CMD.SET_PARTICLE_VISCOUS_SCALE_RANGE,
    first | 0,
    last | 0,
    scale > 0 ? scale : 1,
    0,
    0,
  );
}

function enqueueSetGroupFlags(groupId, flags) {
  return enqueueBits(BOX2D_CMD.SET_GROUP_FLAGS, groupId | 0, flags);
}

function enqueueDestroyParticle(index) {
  return enqueue(BOX2D_CMD.DESTROY_PARTICLE, index | 0, 0, 0, 0, 0);
}

function enqueueCreateParticle(x, y, vx, vy, flags) {
  return enqueueCold(BOX2D_CMD.CREATE_PARTICLE, flags || 0, x, y, vx || 0, vy || 0);
}

function enqueueSetLiquidFunPayload(userData, color, vx, vy, omega) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = BOX2D_CMD.SET_LIQUIDFUN_PAYLOAD;
  ringI32[base + 2] = userData >>> 0;
  ringI32[base + 3] = color >>> 0;
  ringF32[base + 4] = vx || 0;
  ringF32[base + 5] = vy || 0;
  ringF32[base + 6] = omega || 0;
  publishSlot(base);
  return true;
}

function enqueueParticleApplyForceRange(first, last, fx, fy) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = BOX2D_CMD.PARTICLE_APPLY_FORCE_RANGE;
  ringI32[base + 2] = first | 0;
  ringI32[base + 3] = last | 0;
  ringF32[base + 4] = fx;
  ringF32[base + 5] = fy;
  ringF32[base + 6] = 0;
  publishSlot(base);
  return true;
}

function enqueueParticleApplyImpulseRange(first, last, ix, iy) {
  var base = claimSlot();
  if (base < 0) return false;
  ringI32[base + 1] = BOX2D_CMD.PARTICLE_APPLY_IMPULSE_RANGE;
  ringI32[base + 2] = first | 0;
  ringI32[base + 3] = last | 0;
  ringF32[base + 4] = ix;
  ringF32[base + 5] = iy;
  ringF32[base + 6] = 0;
  publishSlot(base);
  return true;
}

function enqueueSetParticleUserDataList() {
  return enqueue(BOX2D_CMD.SET_PARTICLE_USER_DATA_LIST, 0, 0, 0, 0, 0);
}

function enqueueExtractParticles(groupId, count, groupFlags, trackGroup) {
  return enqueue(
    BOX2D_CMD.EXTRACT_PARTICLES,
    groupId | 0,
    count | 0,
    groupFlags >>> 0,
    trackGroup ? 1 : 0,
    0,
  );
}

function enqueueSetGroupViscousScale(groupId, scale) {
  return enqueue(BOX2D_CMD.SET_GROUP_VISCOUS_SCALE, groupId | 0, scale > 0 ? scale : 1, 0, 0, 0);
}

function enqueueJoinParticleGroups(groupA, groupB) {
  return enqueue(BOX2D_CMD.JOIN_PARTICLE_GROUPS, groupA | 0, groupB | 0, 0, 0, 0);
}

function enqueueSplitParticleGroup(groupId) {
  return enqueue(BOX2D_CMD.SPLIT_PARTICLE_GROUP, groupId | 0, 0, 0, 0, 0);
}

/** N-17: one setting, kept by the host until the next; accel 0 turns it off. */
function enqueueSetRadialGravity(x, y, accel) {
  var ok = typeof accel === 'number' && isFinite(accel);
  return enqueue(BOX2D_CMD.SET_RADIAL_GRAVITY, 0, +x || 0, +y || 0, ok ? accel : 0, 0);
}

function enqueueParticleApplyForce(index, fx, fy) {
  return enqueue(BOX2D_CMD.PARTICLE_APPLY_FORCE, index | 0, fx, fy, 0, 0);
}

function enqueueParticleApplyImpulse(index, ix, iy) {
  return enqueue(BOX2D_CMD.PARTICLE_APPLY_IMPULSE, index | 0, ix, iy, 0, 0);
}

function enqueueGroupApplyForce(groupId, fx, fy) {
  return enqueue(BOX2D_CMD.GROUP_APPLY_FORCE, groupId | 0, fx, fy, 0, 0);
}

function enqueueGroupApplyImpulse(groupId, ix, iy) {
  return enqueue(BOX2D_CMD.GROUP_APPLY_IMPULSE, groupId | 0, ix, iy, 0, 0);
}

function enqueueCreateParticleGroupBox(systemId, posX, posY, halfWidth, halfHeight, flags) {
  // Singleton particle system: entity slot carries flags (systemId unused).
  return enqueueCold(BOX2D_CMD.CREATE_PARTICLE_GROUP_BOX, flags || 0, posX, posY, halfWidth, halfHeight);
}

function enqueueCreateParticleGroupCircle(systemId, posX, posY, radius, flags) {
  return enqueueCold(BOX2D_CMD.CREATE_PARTICLE_GROUP_CIRCLE, systemId, posX, posY, radius, flags || 0);
}

function enqueueDestroyParticleGroup(systemId, groupId) {
  return enqueue(BOX2D_CMD.DESTROY_PARTICLE_GROUP, systemId, groupId, 0, 0, 0);
}

function enqueueDestroyParticleSystem(systemId) {
  return enqueue(BOX2D_CMD.DESTROY_PARTICLE_SYSTEM, systemId, 0, 0, 0, 0);
}

function enqueueClearLiquidFunParticles(systemId) {
  return enqueue(BOX2D_CMD.CLEAR_LIQUIDFUN_PARTICLES, systemId, 0, 0, 0, 0);
}

/** Commands dropped because the ring was full, since it was created. */
function readCommandRingOverflow(i32) {
  return i32 ? Atomics.load(i32, HDR_OVERFLOW) | 0 : 0;
}

// enqueue drops a command when the ring is full. Producers do not check the
// return, so the consumer says it once per ring.
var overflowWarnedFor = null;

function warnCommandRingOverflow(i32, cap) {
  if (overflowWarnedFor === i32) return;
  var dropped = Atomics.load(i32, HDR_OVERFLOW) | 0;
  if (dropped <= 0) return;
  overflowWarnedFor = i32;
  console.warn(
    'Box2dCommandRing: ring full, ' + dropped + ' command(s) dropped so far (capacity ' + cap +
      '). Raise physics.commandRingCapacity. Not repeated.'
  );
}

/**
 * What a body command carries for an entity in its life `life` (Transform.life), beside its opcode and its floats. Never 0,
 * the stamp of a command sent with no lives bound.
 * @param {number} life
 */
function lifeStamp(life) {
  return (life << 1) | 1;
}

/**
 * N-701: the start of a logic frame that began at `time` (poseSlots.js poseTimeOf), before any of its commands. Physics
 * passes a mark, and takes what follows it, only once that frame began half a frame or more before its own
 * (drainCommandRing's limit): a step takes every command of the logic frame of the refresh before, and none of the
 * frame running beside it, so a body moved by its pose setters every tick moves a tick a step. False on a full ring or
 * none bound.
 */
function enqueueFrameMark(time) {
  if (!ringI32) return false;
  return enqueueBits(BOX2D_CMD.FRAME_MARK, -1, time | 0);
}

/** The frame marks the last drain passed: no commands. */
var marksPassed = 0;

/**
 * @param {Int32Array} i32
 * @param {Float32Array} f32
 * @param {object} handlers a function for each command, by its name here
 * @param {number} [limit] N-701: a poseTimeOf time; the drain stops at the mark of a logic frame that began at it or
 *   after (the mark and what follows wait for the next drain). 0 (or none): every mark is passed.
 * @param {Int32Array} [bodyLives] N-744: the life each entity's body was made for. A body command (BODY_COMMANDS) sent in
 *   that life is handled, and so is every one with none given. Of any other handlers.takeBodyCommand(entity, stamp) says
 *   (stamp: its lifeStamp): 1 it is handled, 0 it is left out (its entity died since), -1 it waits for the next drain, and
 *   so does every command after it.
 * @returns {number} the commands taken (a frame mark is not one)
 */
function drainCommandRing(i32, f32, handlers, limit, bodyLives) {
  if (!i32 || !f32 || !handlers) return 0;
  var cap = i32[HDR_CAP] | 0;
  if (!(cap > 0)) return 0;
  warnCommandRingOverflow(i32, cap);
  marksPassed = 0;
  var from = Atomics.load(i32, HDR_READ);
  var to = takeCommands(i32, f32, handlers, limit, bodyLives, cap, from);
  // An empty ring is only looked at: READ is in the line where the writers take their counts.
  if (to !== from) Atomics.store(i32, HDR_READ, to);
  // The marks out of it: the count is what the drain changed (a paused frame whose ring held only marks has nothing to
  // publish).
  return ((to - from) | 0) - marksPassed;
}

/**
 * drainCommandRing's loop, alone in its function (N-735), from count `read` on. Returns the count of the first command
 * left. An Atomics call costs 7 to 10 ns: one a command, its seq. READ, which only this thread moves, is a local, stored
 * every 32 commands: the writers find room while a long drain runs.
 */
function takeCommands(i32, f32, handlers, limit, bodyLives, cap, read) {
  for (;;) {
    var base = BOX2D_CMD_HEADER_I32 + (read & (cap - 1)) * BOX2D_CMD_STRIDE_I32;
    if (Atomics.load(i32, base) !== ((read + 1) | 0)) break;
    var op = i32[base + 1] | 0;
    var entity = i32[base + 2] | 0;
    var aI = i32[base + 3] | 0;
    var bI = i32[base + 4] | 0;
    var a = f32[base + 3];
    var b = f32[base + 4];
    var c = f32[base + 5];
    var d = f32[base + 6];
    // N-701: a logic frame too new for this step: it and every command after it wait.
    if (op === BOX2D_CMD.FRAME_MARK && limit && ((aI - limit) << 2) >= 0) break;
    if (BODY_COMMANDS[op] === 1 && bodyLives) {
      var stamp = i32[base + 7] | 0;
      if (lifeStamp(bodyLives[entity]) !== stamp) {
        var taken = handlers.takeBodyCommand(entity, stamp);
        if (taken < 0) break;
        if (taken === 0) op = 0;
      }
    }
    switch (op) {
      case BOX2D_CMD.SET_TRANSFORM:
        if (handlers.setTransform) handlers.setTransform(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_VELOCITY:
        if (handlers.setVelocity) handlers.setVelocity(entity, a, b);
        break;
      case BOX2D_CMD.ADJUST_VELOCITY:
        if (handlers.adjustVelocity) handlers.adjustVelocity(entity, a, b, c);
        break;
      case BOX2D_CMD.SET_ROT_CS:
        if (handlers.setRotCS) handlers.setRotCS(entity, a, b, c);
        break;
      case BOX2D_CMD.SET_ANGULAR_VELOCITY:
        if (handlers.setAngularVelocity) handlers.setAngularVelocity(entity, a);
        break;
      case BOX2D_CMD.APPLY_IMPULSE:
        if (handlers.applyImpulse) handlers.applyImpulse(entity, a, b, c, d);
        break;
      case BOX2D_CMD.APPLY_ANGULAR_IMPULSE:
        if (handlers.applyAngularImpulse) handlers.applyAngularImpulse(entity, a);
        break;
      case BOX2D_CMD.MOVE_KINEMATIC:
        if (handlers.moveKinematic) handlers.moveKinematic(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_FIXED_ROTATION:
        if (handlers.setFixedRotation) handlers.setFixedRotation(entity, a);
        break;
      case BOX2D_CMD.EXPLODE:
        if (handlers.explode) handlers.explode(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_SLEEP_THRESHOLD:
        if (handlers.setSleepThreshold) handlers.setSleepThreshold(entity, a);
        break;
      case BOX2D_CMD.SET_AWAKE:
        if (handlers.setAwake) handlers.setAwake(entity, a);
        break;
      case BOX2D_CMD.CREATE_PARTICLE_SYSTEM:
        if (handlers.createParticleSystem) handlers.createParticleSystem(entity, a, b, c, d);
        break;
      case BOX2D_CMD.CREATE_PARTICLE_GROUP_BOX:
        if (handlers.createParticleGroupBox) handlers.createParticleGroupBox(entity, a, b, c, d);
        break;
      case BOX2D_CMD.CREATE_PARTICLE_GROUP_CIRCLE:
        if (handlers.createParticleGroupCircle) handlers.createParticleGroupCircle(entity, a, b, c, d);
        break;
      case BOX2D_CMD.DESTROY_PARTICLE_GROUP:
        if (handlers.destroyParticleGroup) handlers.destroyParticleGroup(entity, a);
        break;
      case BOX2D_CMD.DESTROY_PARTICLE_SYSTEM:
        if (handlers.destroyParticleSystem) handlers.destroyParticleSystem(entity);
        break;
      case BOX2D_CMD.CLEAR_LIQUIDFUN_PARTICLES:
        if (handlers.clearLiquidFunParticles) handlers.clearLiquidFunParticles(entity);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_EMIT:
        if (handlers.setLiquidFunEmit) handlers.setLiquidFunEmit(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_LIFESPAN:
        if (handlers.setLiquidFunLifespan) handlers.setLiquidFunLifespan(a, b, c);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_SCALE:
        if (handlers.setLiquidFunScale) handlers.setLiquidFunScale(a, b, c, d);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_LIGHT:
        if (handlers.setLiquidFunLight) handlers.setLiquidFunLight(a);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_LAYERS:
        if (handlers.setLiquidFunLayers) handlers.setLiquidFunLayers(entity);
        break;
      case BOX2D_CMD.SET_PARTICLE_TUNING:
        if (handlers.setParticleTuning) handlers.setParticleTuning(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_GROUP_VISCOUS_SCALE:
        if (handlers.setGroupViscousScale) handlers.setGroupViscousScale(entity, a);
        break;
      case BOX2D_CMD.JOIN_PARTICLE_GROUPS:
        if (handlers.joinParticleGroups) handlers.joinParticleGroups(entity, a);
        break;
      case BOX2D_CMD.SPLIT_PARTICLE_GROUP:
        if (handlers.splitParticleGroup) handlers.splitParticleGroup(entity);
        break;
      case BOX2D_CMD.PARTICLE_APPLY_FORCE:
        if (handlers.particleApplyForce) handlers.particleApplyForce(entity, a, b);
        break;
      case BOX2D_CMD.PARTICLE_APPLY_IMPULSE:
        if (handlers.particleApplyImpulse) handlers.particleApplyImpulse(entity, a, b);
        break;
      case BOX2D_CMD.GROUP_APPLY_FORCE:
        if (handlers.groupApplyForce) handlers.groupApplyForce(entity, a, b);
        break;
      case BOX2D_CMD.GROUP_APPLY_IMPULSE:
        if (handlers.groupApplyImpulse) handlers.groupApplyImpulse(entity, a, b);
        break;
      case BOX2D_CMD.SET_PARTICLE_USER_DATA:
        if (handlers.setParticleUserData) handlers.setParticleUserData(entity, aI >>> 0);
        break;
      case BOX2D_CMD.SET_PARTICLE_USER_DATA_RANGE:
        if (handlers.setParticleUserDataRange) handlers.setParticleUserDataRange(entity, aI, bI >>> 0);
        break;
      case BOX2D_CMD.SET_PARTICLE_COLOR:
        if (handlers.setParticleColor) handlers.setParticleColor(entity, aI >>> 0);
        break;
      case BOX2D_CMD.SET_PARTICLE_COLOR_RANGE:
        if (handlers.setParticleColorRange) handlers.setParticleColorRange(entity, aI, bI >>> 0);
        break;
      case BOX2D_CMD.SET_PARTICLE_FLAGS:
        if (handlers.setParticleFlags) handlers.setParticleFlags(entity, aI >>> 0);
        break;
      case BOX2D_CMD.SET_PARTICLE_VISCOUS_SCALE:
        if (handlers.setParticleViscousScale) handlers.setParticleViscousScale(entity, a);
        break;
      case BOX2D_CMD.SET_PARTICLE_VISCOUS_SCALE_RANGE:
        if (handlers.setParticleViscousScaleRange) handlers.setParticleViscousScaleRange(entity, a, b);
        break;
      case BOX2D_CMD.SET_GROUP_FLAGS:
        if (handlers.setGroupFlags) handlers.setGroupFlags(entity, aI >>> 0);
        break;
      case BOX2D_CMD.DESTROY_PARTICLE:
        if (handlers.destroyParticle) handlers.destroyParticle(entity);
        break;
      case BOX2D_CMD.CREATE_PARTICLE:
        if (handlers.createParticle) handlers.createParticle(entity, a, b, c, d);
        break;
      case BOX2D_CMD.SET_LIQUIDFUN_PAYLOAD:
        if (handlers.setLiquidFunPayload) handlers.setLiquidFunPayload(entity >>> 0, aI >>> 0, b, c, d);
        break;
      case BOX2D_CMD.PARTICLE_APPLY_FORCE_RANGE:
        if (handlers.particleApplyForceRange) handlers.particleApplyForceRange(entity, aI, b, c);
        break;
      case BOX2D_CMD.PARTICLE_APPLY_IMPULSE_RANGE:
        if (handlers.particleApplyImpulseRange) handlers.particleApplyImpulseRange(entity, aI, b, c);
        break;
      case BOX2D_CMD.EXTRACT_PARTICLES:
        if (handlers.extractParticles) handlers.extractParticles(entity, a, b, c);
        break;
      case BOX2D_CMD.SET_PARTICLE_USER_DATA_LIST:
        if (handlers.setParticleUserDataList) handlers.setParticleUserDataList();
        break;
      case BOX2D_CMD.SET_RADIAL_GRAVITY:
        if (handlers.setRadialGravity) handlers.setRadialGravity(a, b, c);
        break;
      case BOX2D_CMD.FRAME_MARK:
        // N-701: a logic frame's start, passed: not a command.
        marksPassed++;
        break;
      default:
        break;
    }
    read = (read + 1) | 0;
    if ((read & 31) === 0) Atomics.store(i32, HDR_READ, read);
  }
  return read;
}

export {
  BOX2D_CMD,
  BOX2D_CMD_HEADER_I32,
  BOX2D_CMD_STRIDE_I32,
  BOX2D_CMD_DEFAULT_CAPACITY,
  createCommandRingSab,
  bindCommandRing,
  isCommandRingBound,
  claimCommandRun,
  setAssertRotCSUnit,
  enqueueSetTransform,
  enqueueSetVelocity,
  enqueueAdjustVelocity,
  enqueueSetRotCS,
  enqueueSetAngularVelocity,
  enqueueApplyImpulse,
  enqueueApplyAngularImpulse,
  enqueueMoveKinematic,
  enqueueSetFixedRotation,
  enqueueExplode,
  enqueueSetSleepThreshold,
  enqueueSetAwake,
  enqueueCreateParticleSystem,
  enqueueSetLiquidFunEmit,
  enqueueSetLiquidFunLifespan,
  enqueueSetLiquidFunScale,
  enqueueSetLiquidFunLight,
  enqueueSetLiquidFunLayers,
  enqueueSetParticleTuning,
  enqueueSetGroupViscousScale,
  enqueueJoinParticleGroups,
  enqueueSplitParticleGroup,
  enqueueParticleApplyForce,
  enqueueSetRadialGravity,
  enqueueParticleApplyImpulse,
  enqueueGroupApplyForce,
  enqueueGroupApplyImpulse,
  enqueueCreateParticleGroupBox,
  enqueueCreateParticleGroupCircle,
  enqueueDestroyParticleGroup,
  enqueueDestroyParticleSystem,
  enqueueClearLiquidFunParticles,
  enqueueSetParticleUserData,
  enqueueSetParticleUserDataRange,
  enqueueSetParticleColor,
  enqueueSetParticleColorRange,
  enqueueSetParticleFlags,
  enqueueSetParticleViscousScale,
  enqueueSetParticleViscousScaleRange,
  enqueueSetGroupFlags,
  enqueueDestroyParticle,
  enqueueCreateParticle,
  enqueueSetLiquidFunPayload,
  enqueueParticleApplyForceRange,
  enqueueParticleApplyImpulseRange,
  enqueueExtractParticles,
  enqueueSetParticleUserDataList,
  drainCommandRing,
  readCommandRingOverflow,
  lifeStamp,
  enqueueFrameMark,
};

onSceneReset(() => bindCommandRing(null)); // it holds Transform.life
