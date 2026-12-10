// The particle integrate and active/visible list builds in JavaScript: src/util/particleIntegrate.js as the particle
// worker ran it until particleIntegrate.wasm and particleLists.wasm (E-79, E-80) became its only integrate and list
// build. Kept as the parity reference the kernels are tested against (WASM_HYPOTHESES L12), and the subject of the
// integrate's semantic tests; the engine does not use it (tests/reference/particleWorkerJs.mjs puts it on a worker).

import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CAMERA_TYPES } from '../../src/util/configDefaults.js';
import {
  PARTICLE_TWEEN,
  applyParticleEase,
  lerpRgb,
} from '../../src/util/particleTween.js';

// P4: reused across calls (single-threaded per worker module instance, same
// non-reentrancy assumption as ParticleEmitter's other hot-path scratches).
// Sized to the particle index type range (Uint16 free-list links). A pool past
// 65 535 slots (E-129) passes lists of its own (particleClassifyLists).
const _flatScratch = new Uint16Array(65536);
const _heightedScratch = new Uint16Array(65536);
const _physicsResult = { activeCount: 0, stampedCount: 0 };
const _listResult = { activeCount: 0, visibleCount: 0 };

/**
 * Advance physics for the currently active particle list: lifetime, gravity, ground
 * contact, floor fade/despawn. Despawns particles back to ParticleEmitter's free list
 * in place (component.active[i] = 0 + ParticleEmitter.returnToPool(i)), except
 * stayOnTheFloor stamps: those indices stay allocated until the caller reads SoA
 * and returnToPool's them (else logic can reuse the slot mid-stamp).
 *
 * @param {typeof ParticleComponent} pc
 * @param {Uint16Array} activeIndices
 * @param {number} count
 * @param {number} deltaTime
 * @param {number} dtRatio
 * @param {boolean} decalsEnabled
 * @param {Uint16Array|null} particlesToStamp
 * @param {Uint16Array|Uint32Array} [flatList] the classify scratch: the module's 16-bit lists unless given
 *   (particleClassifyLists gives 32-bit ones for a pool past 65 535 slots)
 * @param {Uint16Array|Uint32Array} [heightedList]
 * @returns {{ activeCount: number, stampedCount: number }}
 */
export function updateParticlePhysicsBuffers(
  pc,
  activeIndices,
  count,
  deltaTime,
  dtRatio,
  decalsEnabled,
  particlesToStamp,
  flatList = _flatScratch,
  heightedList = _heightedScratch,
) {
  const {
    active,
    x,
    y,
    z,
    vx,
    vy,
    vz,
    lifespan,
    currentLife,
    gravity,
    alpha,
    fadeOnTheFloor,
    timeOnFloor,
    initialAlpha,
    stayOnTheFloor,
    despawnOnGroundContact,
    bounces,
    bounciness,
    bounceFriction,
    flat,
    tweenMask,
    easeId,
    easeIds,
    alphaFrom,
    alphaTo,
    scaleX,
    scaleY,
    scaleXFrom,
    scaleXTo,
    scaleYFrom,
    scaleYTo,
    tint,
    baseTint,
    tintFrom,
    tintTo,
    rotC,
    rotS,
    rotFrom,
    rotTo,
    angularVelFrom,
    angularVelTo,
    hasAngularVel,
    animCount,
    animMode,
    animFrames,
    textureId,
  } = pc;

  let stampedCount = 0;
  const skipRenderOnly = !!(pc.renderOnlyLive && Atomics.load(pc.renderOnlyLive, 0) > 0);

  // P4: classify once (shared lifetime/tween work), then run two tight,
  // single-purpose passes instead of branching on flat[i] every iteration.
  let flatCount = 0;
  let heightedCount = 0;

  for (let idx = 0; idx < count; idx++) {
    const i = activeIndices[idx];

    currentLife[i] += deltaTime;

    if (lifespan[i] > 0 && currentLife[i] >= lifespan[i]) {
      active[i] = 0;
      ParticleEmitter.returnToPool(i);
      continue;
    }

    // Opt-in: a compute layer owns motion and the sprite. CPU still ages the slot.
    if (skipRenderOnly && pc.renderOnly[i]) continue;

    const mask = tweenMask ? tweenMask[i] : 0;
    const spinning = !!(hasAngularVel && hasAngularVel[i]);
    const cycling = !!(animMode && animMode[i]);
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
            ? applyParticleEase(lifeProgress, easeId ? easeId[i] : 0)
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
        const c = lerpRgb(tintFrom[i], tintTo[i], eT);
        tint[i] = c;
        baseTint[i] = c;
      }

      // rotFrom/rotTo/angularVel* are radians (converted at spawn).
      let angle = rotFrom ? rotFrom[i] : 0;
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

      if (cycling && animMode[i] === 1 && animCount && animCount[i] > 0) {
        const n = animCount[i];
        let fi = (lifeProgress * n) | 0;
        if (fi >= n) fi = n - 1;
        textureId[i] = animFrames[i * 8 + fi];
      }
    }

    if (flat[i]) {
      flatList[flatCount++] = i;
    } else {
      heightedList[heightedCount++] = i;
    }
  }

  // Flat pass: XY + gravity on vy. No ground/floor/collision.
  for (let k = 0; k < flatCount; k++) {
    const i = flatList[k];
    vy[i] += gravity[i] * dtRatio;
    x[i] += vx[i] * dtRatio;
    y[i] += vy[i] * dtRatio;
  }

  // Heighted pass: gravity + air / ground (bounce) / floor fade / despawn. z and vz are Transform.z's (DX-WORLD3D 1e):
  // px of height, positive up; gravity takes from vz, the particle flies while z > 0 and falls while vz < 0.
  let heightedSurvivors = 0;
  for (let k = 0; k < heightedCount; k++) {
    const i = heightedList[k];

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
    if (bounces && bounces[i] > 0 && vz[i] < 0) {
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
      ParticleEmitter.returnToPool(i);
      continue;
    }

    if (stayOnTheFloor[i]) {
      active[i] = 0;
      if (decalsEnabled && particlesToStamp) {
        particlesToStamp[stampedCount++] = i;
        // Hold slot until caller stamps SoA — logic must not acquire this index yet.
      } else {
        ParticleEmitter.returnToPool(i);
      }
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
        ParticleEmitter.returnToPool(i);
        continue;
      }
    }

    heightedSurvivors++;
  }

  _physicsResult.activeCount = flatCount + heightedSurvivors;
  _physicsResult.stampedCount = stampedCount;
  return _physicsResult;
}

/**
 * E-129: updateParticlePhysicsBuffers' classify lists for a pool of `maxParticles` slots: the module's
 * 16-bit lists up to 65 535 (what it takes when none are given), else 32-bit lists of the pool's size.
 * @param {number} maxParticles
 * @returns {[Uint16Array, Uint16Array] | [Uint32Array, Uint32Array]} the flat and heighted lists
 */
export function particleClassifyLists(maxParticles) {
  const n = maxParticles | 0;
  if (n <= 65535) return [_flatScratch, _heightedScratch];
  return [new Uint32Array(n), new Uint32Array(n)];
}

/**
 * Build the active particle index list only (no camera / visibility test).
 * Mirrors the "camera not ready" fallback branch of buildActiveAndVisibleListBuffers.
 *
 * @param {Object} p
 * @param {number} p.maxParticles
 * @param {Uint8Array} p.active
 * @param {Uint16Array} p.localIndices - Output: local active index buffer
 * @param {Int32Array|null} [p.activeData] - Optional SAB [count, idx0, idx1, ...]
 * @param {number} p.expectedActive - Free-list-derived upper bound (early exit)
 * @returns {number} activeCount
 */
export function buildActiveListBuffers(maxParticles, active, localIndices, activeData, expectedActive) {
  let count = 0;
  let i = 0;

  for (; i + 3 < maxParticles && count < expectedActive; i += 4) {
    if (active[i]) {
      localIndices[count] = i;
      if (activeData) activeData[1 + count] = i;
      count++;
      if (count >= expectedActive) break;
    }
    if (active[i + 1]) {
      localIndices[count] = i + 1;
      if (activeData) activeData[1 + count] = i + 1;
      count++;
      if (count >= expectedActive) break;
    }
    if (active[i + 2]) {
      localIndices[count] = i + 2;
      if (activeData) activeData[1 + count] = i + 2;
      count++;
      if (count >= expectedActive) break;
    }
    if (active[i + 3]) {
      localIndices[count] = i + 3;
      if (activeData) activeData[1 + count] = i + 3;
      count++;
    }
  }

  for (; i < maxParticles && count < expectedActive; i++) {
    if (active[i]) {
      localIndices[count] = i;
      if (activeData) activeData[1 + count] = i;
      count++;
    }
  }

  if (activeData) activeData[0] = count;
  return count;
}

/**
 * Fused active-list + screen-visibility build (camera-ready path). Camera bounds must
 * already be resolved to scalar screen-space min/max (see utils.calculateCameraScreenBounds).
 *
 * @param {typeof ParticleComponent} pc
 * @param {number} maxParticles
 * @param {Uint16Array} localIndices
 * @param {Int32Array|null} activeData
 * @param {Int32Array|null} visibleData
 * @param {number} expectedActive
 * @param {{ zoom: number, cameraOffsetX: number, cameraOffsetY: number, minX: number, maxX: number, minY: number, maxY: number }} cameraBounds
 * @returns {{ activeCount: number, visibleCount: number }}
 */
export function buildActiveAndVisibleListBuffers(
  pc,
  maxParticles,
  localIndices,
  activeData,
  visibleData,
  expectedActive,
  cameraBounds,
  heightScaleY,
) {
  const active = pc.active;
  const x = pc.x;
  const y = pc.y;
  const z = pc.z;
  const { flat, viewMode } = pc;
  // A flat particle, and a zenithal one (its height is its scale), are drawn at their floor point.
  const rise = (k) => (flat[k] || viewMode[k] === CAMERA_TYPES.ZENITHAL ? 0 : z[k]);
  const isItOnScreen = pc.isItOnScreen;
  const camZoom = cameraBounds.zoom;
  const lift = heightScaleY * camZoom;
  const camOffX = cameraBounds.cameraOffsetX;
  const camOffY = cameraBounds.cameraOffsetY;
  const camMinX = cameraBounds.minX;
  const camMaxX = cameraBounds.maxX;
  const camMinY = cameraBounds.minY;
  const camMaxY = cameraBounds.maxY;
  let activeCount = 0;
  let visibleCount = 0;
  let i = 0;

  for (; i + 3 < maxParticles && activeCount < expectedActive; i += 4) {
    if (active[i]) {
      localIndices[activeCount] = i;
      if (activeData) activeData[1 + activeCount] = i;
      activeCount++;

      const screenX = x[i] * camZoom - camOffX;
      const screenY = y[i] * camZoom - camOffY - rise(i) * lift;
      const onScreen = screenX > camMinX && screenX < camMaxX && screenY > camMinY && screenY < camMaxY;
      if (onScreen) {
        isItOnScreen[i] = 1;
        if (visibleData) visibleData[1 + visibleCount] = i;
        visibleCount++;
      } else {
        isItOnScreen[i] = 0;
      }
      if (activeCount >= expectedActive) break;
    }

    if (active[i + 1]) {
      localIndices[activeCount] = i + 1;
      if (activeData) activeData[1 + activeCount] = i + 1;
      activeCount++;

      const screenX = x[i + 1] * camZoom - camOffX;
      const screenY = y[i + 1] * camZoom - camOffY - rise(i + 1) * lift;
      const onScreen = screenX > camMinX && screenX < camMaxX && screenY > camMinY && screenY < camMaxY;
      if (onScreen) {
        isItOnScreen[i + 1] = 1;
        if (visibleData) visibleData[1 + visibleCount] = i + 1;
        visibleCount++;
      } else {
        isItOnScreen[i + 1] = 0;
      }
      if (activeCount >= expectedActive) break;
    }

    if (active[i + 2]) {
      localIndices[activeCount] = i + 2;
      if (activeData) activeData[1 + activeCount] = i + 2;
      activeCount++;

      const screenX = x[i + 2] * camZoom - camOffX;
      const screenY = y[i + 2] * camZoom - camOffY - rise(i + 2) * lift;
      const onScreen = screenX > camMinX && screenX < camMaxX && screenY > camMinY && screenY < camMaxY;
      if (onScreen) {
        isItOnScreen[i + 2] = 1;
        if (visibleData) visibleData[1 + visibleCount] = i + 2;
        visibleCount++;
      } else {
        isItOnScreen[i + 2] = 0;
      }
      if (activeCount >= expectedActive) break;
    }

    if (active[i + 3]) {
      localIndices[activeCount] = i + 3;
      if (activeData) activeData[1 + activeCount] = i + 3;
      activeCount++;

      const screenX = x[i + 3] * camZoom - camOffX;
      const screenY = y[i + 3] * camZoom - camOffY - rise(i + 3) * lift;
      const onScreen = screenX > camMinX && screenX < camMaxX && screenY > camMinY && screenY < camMaxY;
      if (onScreen) {
        isItOnScreen[i + 3] = 1;
        if (visibleData) visibleData[1 + visibleCount] = i + 3;
        visibleCount++;
      } else {
        isItOnScreen[i + 3] = 0;
      }
    }
  }

  for (; i < maxParticles && activeCount < expectedActive; i++) {
    if (!active[i]) continue;

    localIndices[activeCount] = i;
    if (activeData) activeData[1 + activeCount] = i;
    activeCount++;

    const screenX = x[i] * camZoom - camOffX;
    const screenY = y[i] * camZoom - camOffY - rise(i) * lift;
    const onScreen = screenX > camMinX && screenX < camMaxX && screenY > camMinY && screenY < camMaxY;

    if (onScreen) {
      isItOnScreen[i] = 1;
      if (visibleData) visibleData[1 + visibleCount] = i;
      visibleCount++;
    } else {
      isItOnScreen[i] = 0;
    }
  }

  if (activeData) activeData[0] = activeCount;
  if (visibleData) visibleData[0] = visibleCount;

  _listResult.activeCount = activeCount;
  _listResult.visibleCount = visibleCount;
  return _listResult;
}

/**
 * buildActiveAndVisibleListBuffers for a turned camera (review E-51b). The box
 * in cameraBounds is the one around the turned view, about twice the view at
 * 45° on 16:9, and every particle in it was drawn. Here each particle turns into
 * view space (u = c·dx − s·dy, v = s·dx + c·dy about the canvas centre, as
 * viewWorldToScreen draws it) and is tested against the view plus the same
 * margin. Its own loop, so rotation 0 runs the one above. visibleData may hold
 * one index past its count.
 */
export function buildActiveAndVisibleListBuffersTurned(
  pc,
  maxParticles,
  localIndices,
  activeData,
  visibleData,
  expectedActive,
  cameraBounds,
  rotation,
  canvasWidth,
  canvasHeight,
  cullingRatio,
  heightScaleY,
) {
  const active = pc.active;
  const x = pc.x;
  const y = pc.y;
  const z = pc.z;
  const { flat, viewMode } = pc;
  // A flat particle, and a zenithal one (its height is its scale), are drawn at their floor point.
  const rise = (k) => (flat[k] || viewMode[k] === CAMERA_TYPES.ZENITHAL ? 0 : z[k]);
  const isItOnScreen = pc.isItOnScreen;
  const camZoom = cameraBounds.zoom;
  const lift = heightScaleY * camZoom;
  const camOffX = cameraBounds.cameraOffsetX;
  const camOffY = cameraBounds.cameraOffsetY;
  const rc = Math.cos(rotation);
  const rs = Math.sin(rotation);
  const halfCw = canvasWidth * 0.5;
  const halfCh = canvasHeight * 0.5;
  const marginScale = camZoom < 1 ? camZoom : 1;
  const limW = halfCw + canvasWidth * cullingRatio * marginScale;
  const limH = halfCh + canvasHeight * cullingRatio * marginScale;
  let activeCount = 0;
  let visibleCount = 0;

  for (let i = 0; i < maxParticles && activeCount < expectedActive; i++) {
    if (!active[i]) continue;

    localIndices[activeCount] = i;
    if (activeData) activeData[1 + activeCount] = i;
    activeCount++;

    const dx = x[i] * camZoom - camOffX - halfCw;
    const dy = y[i] * camZoom - camOffY - halfCh;
    const u = rc * dx - rs * dy;
    const v = rs * dx + rc * dy - rise(i) * lift;
    // Branchless: a turned view's box mixes on- and off-screen particles, and
    // the branch mispredicted (kernel 616 -> 438 µs on 65k). The index always
    // goes to the next slot and stays only if the particle counts.
    const onScreen = (u > -limW) & (u < limW) & (v > -limH) & (v < limH);
    isItOnScreen[i] = onScreen;
    if (visibleData) visibleData[1 + visibleCount] = i;
    visibleCount += onScreen;
  }

  if (activeData) activeData[0] = activeCount;
  if (visibleData) visibleData[0] = visibleCount;

  _listResult.activeCount = activeCount;
  _listResult.visibleCount = visibleCount;
  return _listResult;
}
