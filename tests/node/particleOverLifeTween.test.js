import test from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { updateParticlePhysicsBuffers } from '../reference/particleIntegrate.mjs';
import { PARTICLE_EASE } from '../../src/util/configDefaults.js';

function setupPool(max) {
  const previous = {};
  for (const key of Object.keys(ParticleComponent.ARRAY_SCHEMA)) {
    previous[key] = ParticleComponent[key];
  }
  previous.particleCount = ParticleComponent.particleCount;

  const buffer = new SharedArrayBuffer(ParticleComponent.getBufferSize(max));
  ParticleComponent.initializeArrays(buffer, max);
  ParticleComponent.particleCount = max;

  ParticleEmitter.reset();
  ParticleEmitter.initialize(max);
  ParticleEmitter.initializeFreeList(
    new SharedArrayBuffer(max * Uint16Array.BYTES_PER_ELEMENT),
    new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT)
  );
  ParticleEmitter.resetFreeListInterleaved(1);

  return () => {
    ParticleEmitter.reset();
    for (const [key, value] of Object.entries(previous)) {
      ParticleComponent[key] = value;
    }
  };
}

test('alpha/scale from→to lerp at mid-life', () => {
  const cleanup = setupPool(4);
  try {
    const n = ParticleEmitter.emitFlat({
      count: 1,
      x: 0,
      y: 0,
      texture: '_whiteCircle',
      lifespan: 1000,
      gravity: 0,
      alpha: { from: 1, to: 0 },
      scale: { from: 2, to: 0 },
    });
    assert.equal(n, 1);

    let i = -1;
    for (let k = 0; k < 4; k++) {
      if (ParticleComponent.active[k]) {
        i = k;
        break;
      }
    }
    assert.ok(i >= 0);
    assert.equal(ParticleComponent.alpha[i], 1);
    assert.equal(ParticleComponent.scaleX[i], 2);
    assert.equal(ParticleComponent.easeId[i], PARTICLE_EASE.LERP);

    updateParticlePhysicsBuffers(
      ParticleComponent,
      new Uint16Array([i]),
      1,
      500,
      1,
      false,
      null,
    );

    assert.ok(Math.abs(ParticleComponent.alpha[i] - 0.5) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.scaleX[i] - 1) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.scaleY[i] - 1) < 1e-5);
  } finally {
    cleanup();
  }
});

test('rotation from→to lerp stores radians and hits 90° at mid-life', () => {
  const cleanup = setupPool(4);
  try {
    const n = ParticleEmitter.emitFlat({
      count: 1,
      x: 0,
      y: 0,
      texture: '_whiteCircle',
      lifespan: 1000,
      gravity: 0,
      rotation: { from: 0, to: 180 },
    });
    assert.equal(n, 1);

    let i = -1;
    for (let k = 0; k < 4; k++) {
      if (ParticleComponent.active[k]) {
        i = k;
        break;
      }
    }
    assert.ok(i >= 0);
    assert.ok(Math.abs(ParticleComponent.rotFrom[i]) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.rotTo[i] - Math.PI) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.rotC[i] - 1) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.rotS[i]) < 1e-5);

    updateParticlePhysicsBuffers(
      ParticleComponent,
      new Uint16Array([i]),
      1,
      500,
      1,
      false,
      null,
    );

    assert.ok(Math.abs(ParticleComponent.rotC[i]) < 1e-5);
    assert.ok(Math.abs(ParticleComponent.rotS[i] - 1) < 1e-5);
  } finally {
    cleanup();
  }
});

test('emitAlongLine places count samples between the endpoints', () => {
  const cleanup = setupPool(16);
  try {
    const n = ParticleEmitter.emitAlongLine({
      x0: 0,
      y0: 0,
      x1: 100,
      y1: 0,
      count: 4,
      texture: '_whiteCircle',
      lifespan: 1000,
      gravity: 0,
    });
    assert.equal(n, 4);
    const xs = [];
    for (let k = 0; k < 16; k++) {
      if (ParticleComponent.active[k]) xs.push(ParticleComponent.x[k]);
    }
    xs.sort((a, b) => a - b);
    assert.equal(xs.length, 4);
    assert.ok(xs[0] > 0 && xs[3] < 100);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] > xs[i - 1]);
  } finally {
    cleanup();
  }
});

test('emitAlongLine with a count of 0 emits nothing, and its with* overrides go with it', () => {
  const cleanup = setupPool(16);
  try {
    const line = { x0: 0, y0: 0, x1: 100, y1: 0, texture: '_whiteCircle', lifespan: 1000, scale: 2, gravity: 0 };
    assert.equal(ParticleEmitter.withScaleFactor(3).emitAlongLine({ ...line, count: 0 }), 0);
    assert.equal(ParticleComponent.active.indexOf(1), -1);
    assert.equal(ParticleEmitter.emitAlongLine({ ...line, count: 1 }), 1);
    assert.equal(ParticleComponent.scaleX[ParticleComponent.active.indexOf(1)], 2, 'the factor went with the empty line');
  } finally {
    cleanup();
  }
});
