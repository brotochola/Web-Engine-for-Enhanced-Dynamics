// What lightingWorkerLimit.mjs works out by itself: the load at the limit from the runs around it, and the work of a load.
import assert from 'node:assert/strict';
import test from 'node:test';

import { loadAtLimit } from '../bench/lightingWorkerLimit.mjs';
import { lightingField, lightingLoad } from '../bench/stressScenes/lightingLimit/lightingLimitField.js';

test('the load at the limit is on the line, in logarithms, between a run under it and one over it', () => {
  assert.equal(loadAtLimit({ load: 100, median: 8 }, { load: 400, median: 32 }, 16), 200, 'a step that grows with the load');
  assert.equal(loadAtLimit({ load: 100, median: 4 }, { load: 200, median: 16 }, 16), 200, 'the run that is on the limit');
});

test('a load is counted by pairs in reach: no more shadows than a lamp keeps, none with the shadows off', () => {
  const field = {
    lampAt: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
    spriteAt: [{ x: 10, y: 0 }, { x: 0, y: 100 }, { x: 70, y: 70 }, { x: 80, y: 80 }, { x: 1000, y: 5 }],
    wallAt: [{ x: 50, y: 0 }, { x: 500, y: 0 }],
  };
  assert.deepEqual(lightingLoad(field, { reach: 100, perLamp: 15, shadows: 1 }), { shadows: 4, wallPairs: 1 });
  assert.deepEqual(lightingLoad(field, { reach: 100, perLamp: 2, shadows: 1 }), { shadows: 3, wallPairs: 1 });
  assert.deepEqual(lightingLoad(field, { reach: 100, perLamp: 15, shadows: 0 }), { shadows: 0, wallPairs: 1 });
});

test('the same load puts everything in the same place, and one kind does not move another', () => {
  const field = lightingField({ lamps: 7, sprites: 20, walls: 5 });
  assert.deepEqual(lightingField({ lamps: 7, sprites: 20, walls: 5 }), field);
  const more = lightingField({ lamps: 7, sprites: 40, walls: 9 });
  assert.deepEqual(more.spriteAt.slice(0, 20), field.spriteAt);
  assert.deepEqual(more.lampAt, field.lampAt);
});
