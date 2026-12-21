import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { validatePhysicsConfig } from '../../src/util/utils.js';
import { BOX2D_MAX_WORKERS } from '../../src/util/configDefaults.js';
import { unknownConfigKeys, unknownConfigKeyText } from '../../src/util/configKeys.js';
import * as hostConfig from '../../src/box2d/physicsConfig.js';

// B27. a585e598 renamed physics.box2dWorkerCount to numberOfPhysicsWorkers with
// no alias: the old key was silently ignored (the bundle test page still set
// it, so its worker option did nothing). The physics host also passed the count
// to Box2D unclamped. It is now clamped to 1..B2_MAX_WORKERS. Each key has one
// spelling: box2dWorkerCount is not read, and the scene's key check names it.

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

// N-15. The physics host and utils.js had one validatePhysicsConfig each, and
// they had drifted. Both now use physicsConfig.js: the host imports it, and
// utils.js re-exports its validator.

test('the physics host clamps the worker count and reads only numberOfPhysicsWorkers', () => {
  const { physicsWorkerCount, BOX2D_MAX_WORKERS: hostMax } = hostConfig;
  assert.equal(hostMax, BOX2D_MAX_WORKERS, 'one B2_MAX_WORKERS');
  const base = { numberOfPhysicsWorkers: 4 };
  assert.equal(physicsWorkerCount({ numberOfPhysicsWorkers: 2 }, base), 2);
  assert.equal(physicsWorkerCount({ numberOfPhysicsWorkers: 99 }, base), BOX2D_MAX_WORKERS);
  assert.equal(physicsWorkerCount({ numberOfPhysicsWorkers: 0 }, base), 1);
  assert.equal(physicsWorkerCount({ numberOfPhysicsWorkers: 'x' }, base), 1);
  assert.equal(physicsWorkerCount({}, base), 4);

  const warn = console.warn;
  const warns = [];
  console.warn = (m) => warns.push(String(m));
  try {
    assert.equal(physicsWorkerCount({ box2dWorkerCount: 3 }, base), 4, 'box2dWorkerCount is not read: the base count');
    assert.equal(physicsWorkerCount({ numberOfPhysicsWorkers: 6, box2dWorkerCount: 3 }, base), 6);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warns, [], 'the host says nothing: the scene key check does');
});

test('the host and the main side share one validator and one set of defaults', async () => {
  const { PHYSICS_DEFAULTS } = await import('../../src/util/configDefaults.js');
  // Every simulation default the host uses is the one configDefaults documents.
  const flat = (o, p = '') =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  for (const [key, value] of flat(hostConfig.PHYSICS_SIM_DEFAULTS)) {
    assert.deepEqual(flat(PHYSICS_DEFAULTS).find(([k]) => k === key)?.[1], value, `PHYSICS_DEFAULTS.${key}`);
  }
  // The same input gives the same settings on both sides, clamps included.
  const input = { contactHertz: -5, gravity: { y: 980 }, contactRingCapacity: 10, hitEventThreshold: Number.NaN, liquidFun: { maxCount: 1e9 } };
  assert.deepEqual(hostConfig.validatePhysicsConfig(null, input), validatePhysicsConfig(null, input));
  const merged = validatePhysicsConfig(null, input);
  assert.equal(merged.contactHertz, 0);
  assert.deepEqual(merged.gravity, { x: 0, y: 980 });
  assert.equal(merged.contactRingCapacity, 256);
  assert.equal(merged.hitEventThreshold, 0);
  assert.equal(merged.sleeping, true);
  assert.equal(merged.liquidFun.maxCount, 65535);
  // A partial update keeps the other gravity axis (the host's copy zeroed it).
  assert.deepEqual(validatePhysicsConfig(merged, { gravity: { x: 5 } }).gravity, { x: 5, y: 980 });
});

// N-478. physics.contactRingCapacity defaults to 'auto': a Scene sizes it from its body pools before the physics
// worker starts. The validator alone (no scene) reads 'auto' as the old fixed 65 536; a number passes, at least 256.
test("the validator reads contactRingCapacity 'auto' as 65 536 without a scene and keeps a number", () => {
  for (const validate of [validatePhysicsConfig, hostConfig.validatePhysicsConfig]) {
    assert.equal(validate(null, {}).contactRingCapacity, 65536);
    assert.equal(validate(null, { contactRingCapacity: 'auto' }).contactRingCapacity, 65536);
    assert.equal(validate(null, { contactRingCapacity: 196608 }).contactRingCapacity, 196608);
    assert.equal(validate(null, { contactRingCapacity: 10 }).contactRingCapacity, 256);
    // A later partial update keeps the size the first one settled.
    const settled = validate(null, { contactRingCapacity: 40960 });
    assert.equal(validate(settled, { subStepCount: 8 }).contactRingCapacity, 40960);
  }
  assert.equal(hostConfig.defaultContactRingCapacity(41200, true), 196608);
  assert.equal(hostConfig.defaultContactRingCapacity(41200, false), 256);
});

test('box2dWorkerCount is not a key: the validator leaves the count alone and the key check names it', () => {
  const unset = validatePhysicsConfig(null, {}).numberOfPhysicsWorkers;
  assert.equal(validatePhysicsConfig(null, { box2dWorkerCount: 2 }).numberOfPhysicsWorkers, unset);
  assert.equal(validatePhysicsConfig(null, { numberOfPhysicsWorkers: 3, box2dWorkerCount: 2 }).numberOfPhysicsWorkers, 3);
  const found = unknownConfigKeys({ physics: { box2dWorkerCount: 2 } });
  assert.deepEqual(found.map((item) => item.path), ['physics.box2dWorkerCount']);
  const text = unknownConfigKeyText('Arena', found[0]);
  assert.match(text, /^Arena.config.physics.box2dWorkerCount is not a config key, so it does nothing./);
  assert.match(text, /numberOfPhysicsWorkers/);
});

test('the bundle smoke page sets the current key', () => {
  const page = readFileSync(join(root, 'scripts/bundle-test/smoke.html'), 'utf8');
  assert.ok(!/box2dWorkerCount/.test(page));
  assert.match(page, /numberOfPhysicsWorkers: box2dWorkers > 0 \? box2dWorkers : 4/);
});

// E-663. With no count from the game, Box2D gets half the logical CPUs, 1 to 4: two threads held more of Predator than
// four on a 2-core / 4-thread laptop and tied in the physics-bound scenes (R-3039, R-3040); four were best on 16 (R-2873).
test('an unset worker count is half the logical CPUs, 1 to 4', () => {
  const { defaultPhysicsWorkerCount, PHYSICS_SIM_DEFAULTS } = hostConfig;
  const byCpus = [0, 1, 2, 3, 4, 6, 8, 12, 16, 32].map((n) => [n, defaultPhysicsWorkerCount(n)]);
  assert.deepEqual(byCpus, [[0, 4], [1, 1], [2, 1], [3, 1], [4, 2], [6, 3], [8, 4], [12, 4], [16, 4], [32, 4]]);
  assert.equal(defaultPhysicsWorkerCount(undefined), 4, 'unknown');
  // This realm's default is its machine's, and the validator gives it to a config that sets none.
  const here = defaultPhysicsWorkerCount(globalThis.navigator ? globalThis.navigator.hardwareConcurrency : 0);
  assert.equal(PHYSICS_SIM_DEFAULTS.numberOfPhysicsWorkers, here);
  assert.equal(validatePhysicsConfig(null, {}).numberOfPhysicsWorkers, here);
  assert.equal(validatePhysicsConfig(null, { numberOfPhysicsWorkers: 3 }).numberOfPhysicsWorkers, 3, 'a set count stays');
});
