// The JS decoration sway the particle worker ran before decorationSway.wasm took every frame (E-76 W22; close-out
// group B): updateDecorationSway's loop, as it was in src/workers/particleWorker.js. The kernel's parity tests compare it with the worker's sway:
// updateDecorationSwayJs(worker, deltaTime) sways this frame's decorations on a particle worker as the JS did.
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import {
  IMPULSE_DONE,
  SWAY_ANGLE_PER_MS,
  SWAY_IMPULSE,
  SWAY_LOOP,
  SWAY_LOOP_SKEW,
  SWAY_OFF,
  SWAY_SKEW_C,
  advanceImpulsePhase,
} from '../../src/util/decorationSway.js';

export function updateDecorationSwayJs(w, deltaTime = 0) {
  if (!w.maxDecorations || w.maxDecorations === 0 || !DecorationComponent.active) return;

  const activeData = w._activeDecorationSnapshot;
  const activeCount = w._activeDecorationSnapshotCount;
  if (activeCount === 0) return;

  const active = DecorationComponent.active;
  const sway = DecorationComponent.sway;
  const swayAmplitude = DecorationComponent.swayAmplitude;
  const swayFrequency = DecorationComponent.swayFrequency;
  const swayPhase = DecorationComponent.swayPhase;
  const rotC = DecorationComponent.rotC;
  const rotS = DecorationComponent.rotS;
  const baseRotC = DecorationComponent.baseRotC;
  const baseRotS = DecorationComponent.baseRotS;

  const swayBaseAngle = w.accumulatedTime * SWAY_ANGLE_PER_MS;

  const parentEntityIndex = DecorationComponent.parentEntityIndex;
  const isItOnScreen = DecorationComponent.isItOnScreen;

  // OPTIMIZED: Iterate over the stable active snapshot instead of maxDecorations.
  for (let idx = 0; idx < activeCount; idx++) {
    const i = activeData[idx];
    if (!active[i]) continue;
    if (parentEntityIndex[i] !== w._noParent) continue;
    if (!isItOnScreen[i]) continue;

    const mode = sway[i];
    if (mode === SWAY_OFF) continue;
    const bc = baseRotC[i];
    const bs = baseRotS[i];
    let delta = 0;
    if (mode === SWAY_LOOP || mode === SWAY_LOOP_SKEW) {
      delta = Math.sin(swayBaseAngle * swayFrequency[i] + i * 0.1) * swayAmplitude[i];
      if (mode === SWAY_LOOP_SKEW) {
        rotC[i] = SWAY_SKEW_C;
        rotS[i] = delta;
        continue;
      }
    } else if (mode === SWAY_IMPULSE) {
      const nextPhase = advanceImpulsePhase(swayPhase[i], deltaTime, swayFrequency[i]);
      if (nextPhase === IMPULSE_DONE) {
        sway[i] = SWAY_OFF;
        swayPhase[i] = 0;
        rotC[i] = bc;
        rotS[i] = bs;
        continue;
      }
      swayPhase[i] = nextPhase;
      delta = Math.sin(nextPhase) * swayAmplitude[i];
    }
    if (delta !== 0) {
      const ad = delta < 0 ? -delta : delta;
      const dc = ad < 0.08 ? 1 : Math.cos(delta);
      const ds = ad < 0.08 ? delta : Math.sin(delta);
      rotC[i] = bc * dc - bs * ds;
      rotS[i] = bs * dc + bc * ds;
    } else {
      rotC[i] = bc;
      rotS[i] = bs;
    }
  }
}

