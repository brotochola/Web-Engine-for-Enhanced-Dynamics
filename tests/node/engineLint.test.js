// The lint's errors on src/ (eslint.config.js: CLAUDE.md's engine code rules that a parse can check), in the suite that
// gates every commit, as CI's `npm run lint` checks the whole repository. And the config reaches the files it names.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const eslint = new ESLint({ cwd: root });

/** The errors of a lint result, as `file:line rule: message`. */
const errorsOf = (results) =>
  results.flatMap((r) => r.messages.filter((m) => m.severity === 2).map((m) => `${path.relative(root, r.filePath)}:${m.line} ${m.ruleId}: ${m.message}`));

test('src/ passes the engine lint', async () => {
  const results = await eslint.lintFiles(['src']);
  assert.ok(results.length > 300, `the lint read src/ (${results.length} files)`);
  assert.deepEqual(errorsOf(results), []);
});

test('the config sends a worker field written on a frame path, and Math.hypot, to the lint', async () => {
  const worker = await eslint.lintText('export class W { constructor() {} update() { this.late = 1; } }', { filePath: path.join(root, 'src/workers/plantedWorker.js') });
  assert.deepEqual(worker[0].messages.map((m) => m.ruleId), ['weed/fields-in-constructor']);
  const pixi = await eslint.lintText('export class P { constructor() {} draw() { this.late = 1; } }', { filePath: path.join(root, 'src/render/pixi/planted.js') });
  assert.deepEqual(pixi[0].messages.map((m) => m.ruleId), ['weed/fields-in-constructor']);
  const hypot = await eslint.lintText('export const d = (x, y) => Math.hypot(x, y);', { filePath: path.join(root, 'src/core/planted.js') });
  assert.deepEqual(hypot[0].messages.map((m) => m.ruleId), ['no-restricted-properties']);
  // Outside src/, a game or a test may use either.
  const demo = await eslint.lintText('export const d = (x, y) => Math.hypot(x, y);', { filePath: path.join(root, 'demos/planted.js') });
  assert.deepEqual(demo[0].messages, []);
});
