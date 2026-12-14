// DX-GUARDS E5, E6 (debug build): particle emits that do not do what they say. E5: a particle born at z 0 with no vz is on
// the floor, and stops on its first frame; a flat one has no floor, so the floor's keys do nothing. E6: animation or frame
// without what they need are ignored.
import test from 'node:test';
import assert from 'node:assert/strict';

import { checkEmit, setDevChecks } from '../../src/core/debug/devChecks.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { DEG, PX_S, PX_S2 } from '../helpers/particleUnits.mjs';

/** What the dev checks say of these emits, in order. */
function warningsOf(configs, on = true, lights = false) {
  const saved = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    resetWarnOnce();
    setDevChecks(on);
    for (const config of configs) checkEmit(config, lights);
  } finally {
    setDevChecks(true);
    console.warn = saved;
  }
  return lines;
}

const ON_THE_FLOOR = ' and no vz: its particles are on the floor, so they stop on their first frame. Give them a z or a vz ' +
  'above 0 (px of height), or flat: true for particles in the screen plane.';

test('E5: an emit that starts on the floor with a velocity along it is named, once', () => {
  assert.deepEqual(warningsOf([{ angleXY: 30 * DEG, speed: 3 * PX_S, gravity: 0.2 * PX_S2 }, { angleXY: 30 * DEG, speed: 3 * PX_S }]), [
    'WeedJS: ParticleEmitter: an emit has z unset (0)' + ON_THE_FLOOR,
  ]);
  assert.deepEqual(warningsOf([{ texture: 'spark', z: 0, vx: { min: -1 * PX_S, max: 1 * PX_S } }]), [
    'WeedJS: ParticleEmitter: an emit of spark has z 0 or less' + ON_THE_FLOOR,
  ]);
});

test('E5: one in the air, one that takes off, a still one on the floor and a flat one are silent', () => {
  assert.deepEqual(warningsOf([
    { z: { min: 10, max: 30 }, angleXY: 30 * DEG, speed: 3 * PX_S },
    { vz: 2 * PX_S, angleXY: 30 * DEG, speed: 3 * PX_S },
    { vz: { min: 0, max: 2 * PX_S }, vx: 1 * PX_S },
    { gravity: -0.1 * PX_S2, vx: 1 * PX_S },
    { z: 0, fadeOnTheFloor: 400 }, // a stain: meant
    { speed: 3 * PX_S }, // a speed with no direction: no velocity, nothing to stop
    { flat: true, angleXY: 30 * DEG, speed: 3 * PX_S },
  ]), []);
});

test('E5: the floor\'s keys on a flat emit are named', () => {
  assert.deepEqual(warningsOf([{ flat: true, texture: 'spark', z: 4, stayOnTheFloor: true, vy: 1 * PX_S }]), [
    'WeedJS: ParticleEmitter: an emit of spark is flat: true and sets z, stayOnTheFloor, which it ignores: flat particles ' +
      'have no height and no floor. Take flat out, or those keys.',
  ]);
});

test('a lightRadius in a scene whose particles do not light it is named', () => {
  const lit = [{ flat: true, texture: 'ember', lightRadius: { min: 0, max: 40 } }, { flat: true, lightRadius: 0 }];
  assert.deepEqual(warningsOf(lit), [
    "WeedJS: ParticleEmitter: an emit of ember sets lightRadius, and this scene's particles do not light it: set " +
      'lighting: { enabled: true, particleLights: true } in its config.',
  ]);
  assert.deepEqual(warningsOf(lit, true, true), [], 'where they do, silent');
});

test('off, nothing is said', () => {
  assert.deepEqual(warningsOf([{ vx: 3 * PX_S }, { flat: true, vz: 1 * PX_S }, { animation: 'walk' }], false), []);
});

test('E6: animation or frame without spritesheet, or a spritesheet without animation, is named', () => {
  assert.deepEqual(warningsOf([{ flat: true, animation: 'walk', frame: 1 }, { flat: true, spritesheet: 'hero', frame: 2 }]), [
    'WeedJS: ParticleEmitter: an emit sets animation without spritesheet, so it is ignored and the particles draw ' +
      "texture id 0. Add spritesheet: 'name'.",
    'WeedJS: ParticleEmitter: an emit of hero sets no animation, so the spritesheet and frame are ignored and the ' +
      "particles draw texture id 0. Add animation: 'name'.",
  ]);
  assert.deepEqual(warningsOf([
    { spritesheet: 'hero', animation: 'walk', frame: 0 },
    { spritesheet: 'hero', animation: 'walk', frame: [0, 1, 2] },
    { texture: 'spark' },
  ]), [], 'together they are silent');
});

test('a lifespan of 0 or less, or no number, is named once: its particles are over before they are drawn', () => {
  const NO_LIFE = (what, ms) => `WeedJS: ParticleEmitter: an emit${what} has a lifespan of ${ms} ms: its particles are over before they are drawn. ` +
    'Give it ms above 0, or Infinity for no end.';
  assert.deepEqual(warningsOf([{ lifespan: 0 }, { lifespan: 0 }]), [NO_LIFE('', 0)]);
  assert.deepEqual(warningsOf([{ texture: 'spark', lifespan: -5 }]), [NO_LIFE(' of spark', -5)]);
  assert.deepEqual(warningsOf([{ texture: 'a', lifespan: NaN }]), [NO_LIFE(' of a', NaN)]);
  assert.deepEqual(warningsOf([{ texture: 'b', lifespan: { min: -50, max: 0 } }]), [NO_LIFE(' of b', 0)], 'a range is named for its longest');
  assert.deepEqual(warningsOf([{ lifespan: 1 }, { lifespan: 70000 }, { lifespan: Infinity }, {}, { lifespan: { min: -100, max: 200 } }]), [], 'a life of any ms above 0, and none given');
  assert.deepEqual(warningsOf([{ lifespan: 0 }], false), [], 'off, nothing is said');
});

test('a list of 0 textures or of more than 8 is named once; a list of 1 to 8 is silent', () => {
  const names = (count) => Array.from({ length: count }, (_, k) => `frame${k}`);
  const LIST = (count, rest) => `WeedJS: ParticleEmitter: an emit's list of textures has ${count} names and takes 1 to 8: ${rest}`;
  assert.deepEqual(warningsOf([{ texture: [] }, { texture: [] }]), [LIST(0, 'its particles draw no picture of yours.')]);
  assert.deepEqual(warningsOf([{ texture: names(9) }, { texture: names(9) }]), [LIST(9, 'the ones past 8 are never drawn.')]);
  assert.deepEqual(warningsOf([{ texture: names(8) }, { texture: names(1) }, { texture: names(5) }]), [], '1 to 8 names');
  assert.deepEqual(warningsOf([{ texture: names(9), spritesheet: 'hero', animation: 'walk' }]), [], 'with a spritesheet the list is not read');
  assert.deepEqual(warningsOf([{ texture: [] }], false), [], 'off, nothing is said');
});
