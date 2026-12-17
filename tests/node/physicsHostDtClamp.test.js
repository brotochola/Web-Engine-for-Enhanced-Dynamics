import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// The physics host (physicsHost.js) starts in Node (tests/helpers/physicsHostInNode.mjs), but its frame
// loop steps only once Box2D's module is ready, which a Node test does not make: source-text assertions on
// its gameLoop (see renderQueueSortPaths.test.js).
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const physicsHost = readFileSync(join(root, 'src/box2d/physicsHost.js'), 'utf8');

test('physics_host gameLoop uses constant dt when fixedFps is set', () => {
  assert.match(
    physicsHost,
    /dt = 1 \/ state\.fixedFps/,
    'fixedFps must step with constant 1/fixedFps, not wall-clock dt',
  );
  assert.match(
    physicsHost,
    /var maxDt = 1 \/ 20;/,
    'variable-dt path still caps at 1/20 when fixedFps is off',
  );
  assert.doesNotMatch(
    physicsHost,
    /var maxDt = state\.fixedFps > 0 \? 1 \/ state\.fixedFps : 1 \/ 20;/,
    'fixedFps must not only cap wall dt; it must replace it',
  );
});
