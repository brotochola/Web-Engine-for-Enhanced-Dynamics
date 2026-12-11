import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import {
  tickDecorationSwayBuffers,
  checksumRot,
  SWAY_LOOP,
  NO_PARENT,
} from '../bench/decorationSwayKernel.mjs';

function assertApprox(actual, expected, eps, msg) {
  assert.ok(Math.abs(actual - expected) <= eps, msg || `${actual} vs ${expected}`);
}

test('decoration sway scan matches compact snapshot checksum', () => {
  const pool = 64;
  const liveCount = 6;
  const sab = new SharedArrayBuffer(DecorationComponent.getBufferSize(pool));
  DecorationComponent.initializeArrays(sab, pool);
  DecorationComponent.active.fill(0);
  DecorationComponent.parentEntityIndex.fill(NO_PARENT);
  DecorationComponent.baseRotC.fill(1);
  DecorationComponent.baseRotS.fill(0);
  DecorationComponent.rotC.fill(1);
  DecorationComponent.rotS.fill(0);
  const snapshot = new Uint16Array(liveCount);
  const slots = [2, 9, 17, 33, 40, 61];
  for (let n = 0; n < slots.length; n++) {
    const i = slots[n];
    snapshot[n] = i;
    DecorationComponent.active[i] = 1;
    DecorationComponent.sway[i] = SWAY_LOOP;
    DecorationComponent.swayAmplitude[i] = 0.05;
    DecorationComponent.swayFrequency[i] = 1.2;
  }
  const soa = {
    active: DecorationComponent.active,
    sway: DecorationComponent.sway,
    swayAmplitude: DecorationComponent.swayAmplitude,
    swayFrequency: DecorationComponent.swayFrequency,
    swayPhase: DecorationComponent.swayPhase,
    rotC: DecorationComponent.rotC,
    rotS: DecorationComponent.rotS,
    baseRotC: DecorationComponent.baseRotC,
    baseRotS: DecorationComponent.baseRotS,
    parentEntityIndex: DecorationComponent.parentEntityIndex,
  };
  const opts = {
    maxDecorations: pool,
    snapshot,
    snapshotCount: liveCount,
    accumulatedTimeMs: 1000,
    deltaTime: 16.6667,
  };
  const rotC0 = DecorationComponent.rotC.slice();
  const rotS0 = DecorationComponent.rotS.slice();
  tickDecorationSwayBuffers('scan', soa, opts);
  const scanSum = checksumRot(snapshot, liveCount, DecorationComponent.rotC, DecorationComponent.rotS);
  DecorationComponent.rotC.set(rotC0);
  DecorationComponent.rotS.set(rotS0);
  tickDecorationSwayBuffers('snapshot', soa, opts);
  assertApprox(
    checksumRot(snapshot, liveCount, DecorationComponent.rotC, DecorationComponent.rotS),
    scanSum,
    1e-6,
    'sway checksum'
  );
});
