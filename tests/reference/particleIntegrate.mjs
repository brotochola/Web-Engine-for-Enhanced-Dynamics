// A particle's motion, floor and over-life tweens stepped a frame at a time, in plain JavaScript: the rule the GPU
// particles' closed form (src/shaders/gpuParticle.*, tests/reference/gpuParticleEval.mjs) and the landings their decals
// are stamped by (src/util/gpuParticleLanding.js) are held to. Semi-implicit Euler on float32 columns; nothing in the
// engine runs it.

import { applyParticleEase, lerpRgb } from '../../src/util/particleTween.js';

/** Bits of `tweenMask`: the properties that go from one value to another over the particle's life. */
export const PARTICLE_TWEEN = Object.freeze({
  ALPHA: 1,
  SCALEX: 2,
  SCALEY: 4,
  TINT: 8,
  ROT: 16,
  /** They do not share one ease (`easeId`): `easeIds` holds each one's, 4 bits at PARTICLE_EASE_SHIFT. */
  MIXED_EASE: 32,
});

const COLUMNS = {
  active: Uint8Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array, // px above the floor, positive up
  vx: Float32Array, // px a frame
  vy: Float32Array,
  vz: Float32Array,
  gravity: Float32Array, // px/frame²: takes from vz, adds to a flat particle's vy
  lifespan: Uint16Array, // ms; 0 = for ever
  currentLife: Uint16Array, // whole ms: a step's fraction is cut
  flat: Uint8Array, // no height and no floor
  scaleX: Float32Array,
  scaleY: Float32Array,
  alpha: Float32Array,
  tint: Uint32Array,
  textureId: Uint16Array,
  rotC: Float32Array,
  rotS: Float32Array,
  // The floor.
  bounces: Uint8Array, // bounces left
  bounciness: Float32Array, // share of the falling speed a bounce keeps
  bounceFriction: Float32Array, // share of the ground speed a bounce keeps
  stayOnTheFloor: Uint8Array,
  despawnOnGroundContact: Uint8Array,
  fadeOnTheFloor: Uint16Array, // ms
  timeOnFloor: Uint16Array,
  initialAlpha: Float32Array, // its alpha as it landed
  // Over its life.
  tweenMask: Uint16Array,
  easeId: Uint8Array,
  easeIds: Uint32Array,
  alphaFrom: Float32Array,
  alphaTo: Float32Array,
  scaleXFrom: Float32Array,
  scaleXTo: Float32Array,
  scaleYFrom: Float32Array,
  scaleYTo: Float32Array,
  tintFrom: Uint32Array,
  tintTo: Uint32Array,
  rotFrom: Float32Array, // radians
  rotTo: Float32Array,
  hasAngularVel: Uint8Array,
  angularVelFrom: Float32Array, // radians a ms
  angularVelTo: Float32Array,
  animCount: Uint8Array,
  animMode: Uint8Array, // 1 = the frames once over its life
  animFrames: Uint16Array, // 8 a particle
};

/**
 * The columns of `count` particles, each alive, still, on the floor, upright, opaque, white and at scale 1.
 * @param {number} count
 */
export function createParticleColumns(count) {
  const pc = {};
  for (const [name, Type] of Object.entries(COLUMNS)) pc[name] = new Type(name === 'animFrames' ? count * 8 : count);
  for (const name of ['active', 'scaleX', 'scaleY', 'alpha', 'rotC']) pc[name].fill(1);
  pc.tint.fill(0xffffff);
  return pc;
}

const _result = { activeCount: 0, stampedCount: 0 };

/**
 * One frame of the particles `activeIndices` names: lifetime, tweens, gravity, ground contact, floor fade and despawn. One
 * that dies has active[i] = 0.
 *
 * @param {ReturnType<typeof createParticleColumns>} pc
 * @param {ArrayLike<number>} activeIndices
 * @param {number} count
 * @param {number} deltaTime ms
 * @param {number} dtRatio frames
 * @param {Uint16Array|Uint32Array|null} [particlesToStamp] takes the ones that landed to stay (stayOnTheFloor)
 * @returns {{ activeCount: number, stampedCount: number }}
 */
export function updateParticlePhysicsBuffers(pc, activeIndices, count, deltaTime, dtRatio, particlesToStamp = null) {
  const {
    active, x, y, z, vx, vy, vz, gravity, lifespan, currentLife, flat, scaleX, scaleY, alpha, tint, textureId, rotC, rotS,
    bounces, bounciness, bounceFriction, stayOnTheFloor, despawnOnGroundContact, fadeOnTheFloor, timeOnFloor, initialAlpha,
    tweenMask, easeId, easeIds, alphaFrom, alphaTo, scaleXFrom, scaleXTo, scaleYFrom, scaleYTo, tintFrom, tintTo,
    rotFrom, rotTo, hasAngularVel, angularVelFrom, angularVelTo, animCount, animMode, animFrames,
  } = pc;
  const flatList = [];
  const heightedList = [];

  let stampedCount = 0;

  for (let idx = 0; idx < count; idx++) {
    const i = activeIndices[idx];

    currentLife[i] += deltaTime;

    if (lifespan[i] > 0 && currentLife[i] >= lifespan[i]) {
      active[i] = 0;
      continue;
    }

    const mask = tweenMask[i];
    const spinning = hasAngularVel[i] !== 0;
    const cycling = animMode[i] !== 0;
    if (mask || spinning || cycling) {
      const lifeProgress = lifespan[i] > 0 ? currentLife[i] / lifespan[i] : 1;
      // One ease per tweened property (easeIds) when they differ; otherwise easeId eases them all.
      let eA, eSX, eSY, eT, eR, eV;
      if (mask & PARTICLE_TWEEN.MIXED_EASE) {
        const ids = easeIds[i];
        eA = mask & PARTICLE_TWEEN.ALPHA ? applyParticleEase(lifeProgress, ids & 15) : 0;
        eSX = mask & PARTICLE_TWEEN.SCALEX ? applyParticleEase(lifeProgress, (ids >>> 4) & 15) : 0;
        eSY = mask & PARTICLE_TWEEN.SCALEY ? applyParticleEase(lifeProgress, (ids >>> 8) & 15) : 0;
        eT = mask & PARTICLE_TWEEN.TINT ? applyParticleEase(lifeProgress, (ids >>> 12) & 15) : 0;
        eR = mask & PARTICLE_TWEEN.ROT ? applyParticleEase(lifeProgress, (ids >>> 16) & 15) : 0;
        eV = spinning ? applyParticleEase(lifeProgress, (ids >>> 20) & 15) : 0;
      } else {
        const eased =
          mask || spinning
            ? applyParticleEase(lifeProgress, easeId[i])
            : lifeProgress;
        eA = eSX = eSY = eT = eR = eV = eased;
      }

      if (mask & PARTICLE_TWEEN.ALPHA) {
        alpha[i] = alphaFrom[i] + (alphaTo[i] - alphaFrom[i]) * eA;
      }
      if (mask & PARTICLE_TWEEN.SCALEX) {
        scaleX[i] = scaleXFrom[i] + (scaleXTo[i] - scaleXFrom[i]) * eSX;
      }
      if (mask & PARTICLE_TWEEN.SCALEY) {
        scaleY[i] = scaleYFrom[i] + (scaleYTo[i] - scaleYFrom[i]) * eSY;
      }
      if (mask & PARTICLE_TWEEN.TINT) {
        tint[i] = lerpRgb(tintFrom[i], tintTo[i], eT);
      }

      let angle = rotFrom[i];
      if (mask & PARTICLE_TWEEN.ROT) {
        angle = rotFrom[i] + (rotTo[i] - rotFrom[i]) * eR;
      }
      if (spinning) {
        const av = angularVelFrom[i] + (angularVelTo[i] - angularVelFrom[i]) * eV;
        angle += av * currentLife[i];
      }
      if ((mask & PARTICLE_TWEEN.ROT) || spinning) {
        rotC[i] = Math.cos(angle);
        rotS[i] = Math.sin(angle);
      }

      if (animMode[i] === 1 && animCount[i] > 0) {
        const n = animCount[i];
        let fi = (lifeProgress * n) | 0;
        if (fi >= n) fi = n - 1;
        textureId[i] = animFrames[i * 8 + fi];
      }
    }

    if (flat[i]) {
      flatList.push(i);
    } else {
      heightedList.push(i);
    }
  }

  // Flat pass: XY + gravity on vy. No ground/floor/collision.
  for (const i of flatList) {
    vy[i] += gravity[i] * dtRatio;
    x[i] += vx[i] * dtRatio;
    y[i] += vy[i] * dtRatio;
  }

  // Heighted pass: gravity + air / ground (bounce) / floor fade / despawn. z and vz are Transform.z's (DX-WORLD3D 1e):
  // px of height, positive up; gravity takes from vz, the particle flies while z > 0 and falls while vz < 0.
  let heightedSurvivors = 0;
  for (const i of heightedList) {
    vz[i] -= gravity[i] * dtRatio;

    if (z[i] > 0) {
      x[i] += vx[i] * dtRatio;
      y[i] += vy[i] * dtRatio;
      z[i] += vz[i] * dtRatio;
      heightedSurvivors++;
      continue;
    }

    // Floor bounce: a falling particle with bounces left rebounds, unless the rebound is weaker than two
    // frames of gravity (0.05 px/frame when gravity is tiny); then it lands as it would without bounces.
    if (bounces[i] > 0 && vz[i] < 0) {
      const rebound = -vz[i] * bounciness[i];
      const minRebound = gravity[i] > 0.025 ? gravity[i] * 2 : 0.05;
      if (rebound > minRebound) {
        bounces[i]--;
        const keep = bounceFriction[i];
        vx[i] *= keep;
        vy[i] *= keep;
        vz[i] = rebound;
        x[i] += vx[i] * dtRatio;
        y[i] += vy[i] * dtRatio;
        z[i] = vz[i] * dtRatio;
        heightedSurvivors++;
        continue;
      }
      bounces[i] = 0;
    }

    // On ground
    z[i] = 0;
    vx[i] = 0;
    vy[i] = 0;
    vz[i] = 0;

    if (despawnOnGroundContact[i]) {
      active[i] = 0;
      continue;
    }

    if (stayOnTheFloor[i]) {
      active[i] = 0;
      if (particlesToStamp) particlesToStamp[stampedCount++] = i;
      continue;
    }

    if (fadeOnTheFloor[i] > 0) {
      if (timeOnFloor[i] === 0) {
        initialAlpha[i] = alpha[i];
      }

      timeOnFloor[i] += deltaTime;
      const fadeProgress = Math.min(timeOnFloor[i] / fadeOnTheFloor[i], 1);
      alpha[i] = initialAlpha[i] * (1 - fadeProgress);

      if (alpha[i] <= 0) {
        active[i] = 0;
        continue;
      }
    }

    heightedSurvivors++;
  }

  _result.activeCount = flatList.length + heightedSurvivors;
  _result.stampedCount = stampedCount;
  return _result;
}
