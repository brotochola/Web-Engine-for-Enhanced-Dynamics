/**
 * N-180: Sun.angle, Sun.elevation and the shadow terms' setters move the shadows (SHADOW_DIR_X/Y, the length ratio the
 * renderers read), not only setTimeOfDay. Read through the SAB as a worker does.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { Sun } from '../../src/core/sun.js';
import { SUN_DEFAULTS } from '../../src/util/configDefaults.js';

function boot(hour = 10) {
  const sab = new SharedArrayBuffer(Sun.BYTE_LENGTH);
  Sun.initializeStaged(sab);
  Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true });
  Sun.setTimeOfDay(hour);
  Sun.publish();
  const f32 = new Float32Array(sab);
  return {
    dirX: () => f32[Sun.F32.SHADOW_DIR_X],
    dirY: () => f32[Sun.F32.SHADOW_DIR_Y],
    ratio: () => f32[Sun.F32.SHADOW_LENGTH_RATIO],
  };
}

beforeEach(() => Sun.unbind());
afterEach(() => Sun.unbind());

test('Sun.angle turns the shadows: their direction is the sun bearing turned half a turn and by the offset', () => {
  const w = boot();
  for (const angle of [0, Math.PI / 4, Math.PI / 2, 3.5, 5.5]) {
    Sun.angle = angle;
    Sun.publish();
    const t = angle + Sun.shadowAngleOffset;
    assert.ok(Math.abs(w.dirX() + Math.cos(t)) < 1e-5, `dir x at ${angle}`);
    assert.ok(Math.abs(w.dirY() + Math.sin(t)) < 1e-5, `dir y at ${angle}`);
  }
});

test('a day as long as the real one keeps the clock at any frame rate, and goes on from an hour the scene sets', () => {
  for (const hz of [60, 144, 240]) {
    for (const start of [6, 17, 23.95]) {
      Sun.unbind();
      boot(start);
      for (let i = 0; i < hz * 600; i++) Sun.advanceTime(1000 / hz, 1, 1440);
      const moved = (Sun.hour - start + 24) % 24;
      assert.ok(Math.abs(moved * 60 - 10) < 0.01, `${hz} Hz from ${start}: ten minutes moved the hour ${moved * 60} minutes`);
    }
  }
  Sun.hour = 8;
  Sun.advanceTime(60000, 1, 1440);
  assert.ok(Math.abs(Sun.hour - (8 + 1 / 60)) < 1e-5, 'the hour written by the scene');
});

test('Sun.elevation and shadowMaxLengthRatio set the shadows\' length: 1 / tan(elevation), no longer than the cap', () => {
  const w = boot();
  Sun.shadowMaxLengthRatio = 1.5;
  Sun.elevation = 0;
  Sun.publish();
  assert.ok(Math.abs(w.ratio() - 1.5) < 1e-6, 'the horizon: the cap');
  Sun.elevation = Math.PI / 2;
  Sun.publish();
  assert.ok(Math.abs(w.ratio()) < 1e-6, 'overhead: none');
  Sun.elevation = Math.PI / 4;
  Sun.publish();
  assert.ok(Math.abs(w.ratio() - 1) < 1e-6);
  Sun.elevation = Math.PI / 6;
  Sun.publish();
  assert.ok(Math.abs(w.ratio() - 1.5) < 1e-6, 'cot 30° = 1.73, capped');
  Sun.shadowMaxLengthRatio = 2;
  Sun.publish();
  assert.ok(Math.abs(w.ratio() - Math.sqrt(3)) < 1e-6, 'the cap\'s setter recomputes it');
});

test('Sun.shadowAngleOffset is in radians: π is half a turn, π/2 a quarter turn, any number', () => {
  const w = boot();
  assert.equal(SUN_DEFAULTS.shadowAngleOffset, Math.PI, 'the default is the southern path');
  assert.equal(Sun.shadowAngleOffset, Math.fround(Math.PI));
  Sun.angle = Math.PI / 2;
  const shadows = (offset) => {
    Sun.shadowAngleOffset = offset;
    Sun.publish();
    return [w.dirX(), w.dirY()];
  };
  const bearing = Math.PI / 2;
  // Shadow direction = -(cos, sin) of the sun's bearing turned by the offset: what an offset of 0 and of π radians gave.
  const [x0, y0] = shadows(0);
  assert.ok(Math.abs(x0 + Math.cos(bearing)) < 1e-5 && Math.abs(y0 + Math.sin(bearing)) < 1e-5, '0: the sun on the camera side');
  const [x180, y180] = shadows(Math.PI);
  assert.ok(Math.abs(x180 + Math.cos(bearing + Math.PI)) < 1e-5 && Math.abs(y180 + Math.sin(bearing + Math.PI)) < 1e-5, 'π: half a turn');
  assert.ok(Math.abs(x180 + x0) < 1e-5 && Math.abs(y180 + y0) < 1e-5, 'a half turn flips the shadows');
  const [x90, y90] = shadows(Math.PI / 2);
  // A quarter turn of the offset turns the shadows a quarter turn: (x, y) -> (-y, x).
  assert.ok(Math.abs(x90 + y0) < 1e-5 && Math.abs(y90 - x0) < 1e-5, 'π/2: a quarter turn');
  const [x450, y450] = shadows(Math.PI / 2 + Math.PI * 2);
  assert.ok(Math.abs(x450 - x90) < 1e-5 && Math.abs(y450 - y90) < 1e-5, 'continuous: any number, a full turn more is the same');
});

test('setTimeOfDay still derives the same shadows as before (angle, elevation, then one update)', () => {
  const w = boot(15);
  const angle = ((15 / 24 - 0.25) * Math.PI * 2 + Math.PI * 2) % (Math.PI * 2);
  const t = angle + Sun.shadowAngleOffset;
  assert.ok(Math.abs(Sun.angle - angle) < 1e-4);
  assert.ok(Math.abs(w.dirX() + Math.cos(t)) < 1e-5);
  assert.ok(Math.abs(w.dirY() + Math.sin(t)) < 1e-5);
});
