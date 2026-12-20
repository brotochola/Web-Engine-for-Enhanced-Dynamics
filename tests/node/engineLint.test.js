// The lint's errors on src/ (eslint.config.js: CLAUDE.md's engine code rules that a parse can check), in the suite that
// gates every commit, as CI's `npm run lint` checks the whole repository. And the config reaches the files it names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

import weed from '../../scripts/eslint/plugin.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const eslint = new ESLint({ cwd: root });

/** lintText's options for a file at `rel` in the repository (it need not exist). */
const at = (rel) => ({ filePath: path.join(root, rel) });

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

test('the config sends a config key the schema lacks, a lowp float table and an import copied in a cycle to the lint', async () => {
  const config = await eslint.lintText('export const f = (scene) => scene.config.physics.gravty;', at('src/core/planted.js'));
  assert.deepEqual(config[0].messages.map((m) => m.ruleId), ['weed/known-config-keys']);
  const table = await eslint.lintText('export const GLSL = `uniform sampler2D uTexLut;`;', at('src/render/planted.js'));
  assert.deepEqual(table[0].messages.map((m) => m.ruleId), ['weed/float-table-highp']);
  // A module that imports itself is a cycle of one.
  const alias = await eslint.lintText("import { Grid as GridImport } from './planted.js';\nconst Grid = GridImport;\nexport { Grid };", at('src/core/planted.js'));
  assert.deepEqual(alias[0].messages.map((m) => m.ruleId), ['weed/safe-import-alias']);
  const demo = await eslint.lintText('export const f = (scene) => scene.config.physics.gravty;', at('demos/planted.js'));
  assert.deepEqual(demo[0].messages, []);
});

test('the config sends a pose written by index to the lint in the engine, a demo and a stress scene, not in a unit test', async () => {
  const code = 'export function f(i) { const { Transform } = WEED; Transform.x[i] += 1; }';
  for (const file of ['src/core/planted.js', 'demos/plantedScene/planted.js', 'tests/bench/stressScenes/planted.js']) {
    const r = await eslint.lintText(code, at(file));
    assert.deepEqual(r[0].messages.map((m) => m.ruleId), ['weed/no-pose-column-write'], file);
  }
  const unit = await eslint.lintText(code, at('demos/tests/planted.test.js'));
  assert.deepEqual(unit[0].messages, []);
  // The engine's own writers mark the pose themselves.
  const engine = await eslint.lintText(code, at('src/core/tween.js'));
  assert.deepEqual(engine[0].messages.filter((m) => m.ruleId === 'weed/no-pose-column-write'), []);
});

test('weed/known-config-keys follows the schema down chains, variables and destructuring', async () => {
  const code = [
    'export function f(scene, data, n) {',
    '  const phys = scene.config.physics || {};',
    '  const { sun } = data.config.lighting;',
    '  const { gravity, nope } = scene.config?.physics ?? {};',
    '  return phys.liquidFun.maxcount + sun.dayCycle.enable + gravity.x + scene.config.renderer.backend',
    '    + scene.config.layers[n].zIndex + scene.config.layers.fx.blendmode + scene.config.audio.channels.sfx.volum',
    // The game's own: a node the schema leaves open, and a top-level key.
    '    + scene.config.wasm.anything + scene.config.myData.x;',
    '}',
  ].join('\n');
  const [result] = await eslint.lintText(code, at('src/core/planted.js'));
  assert.deepEqual(result.messages.map((m) => m.message.split(' ')[0]), [
    'config.physics.nope', 'config.physics.liquidFun.maxcount', 'config.lighting.sun.dayCycle.enable', 'config.layers.fx.blendmode',
    'config.audio.channels.sfx.volum',
  ]);
});

test('weed/safe-import-alias finds a cycle through other modules, and a let behind re-exports', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-alias-'));
  try {
    const files = {
      // a -> b -> c -> a: the bare import closes the cycle.
      'a.js': "import { B as BImport } from './b.js';\nconst B = BImport;\nexport const A = B;\n",
      'b.js': "import { C } from './c.js';\nexport const B = C;\n",
      'c.js': "import './a.js';\nexport const C = 3;\n",
      // L is a let one re-export away, K one `export *` away; M is a const.
      'd.js': "import { L as LImport, K, M as MImport } from './e.js';\nconst L = LImport;\nexport const K2 = K;\nconst M = MImport;\nexport { L, M };\n",
      'e.js': "export { L } from './f.js';\nexport * from './g.js';\nexport const M = 1;\n",
      'f.js': 'export let L = 1;\n',
      'g.js': 'let K = 1;\nexport { K };\n',
    };
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const lint = new ESLint({ cwd: dir, overrideConfigFile: true, overrideConfig: [{ files: ['**/*.js'], plugins: { weed }, rules: { 'weed/safe-import-alias': 'error' } }] });
    const found = (await lint.lintFiles(['a.js', 'd.js'])).flatMap((r) => r.messages.map((m) => `${path.basename(r.filePath)}:${m.line} ${m.messageId}`));
    assert.deepEqual(found, ['a.js:2 cycle', 'd.js:2 mutable', 'd.js:3 mutable']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the config sends a read the glow collector\'s loop should hoist, and a query impl\'s own wait, to the lint', async () => {
  const glow = [
    "import { SpriteRenderer } from '../components/spriteRenderer.js';",
    'export class PreRenderWorker {',
    '  _collectEntityGlowRows(lights) {',
    '    for (let li = 0; li < lights.length; li++) if (!this.skipCull && SpriteRenderer.boundsHalfW?.[lights[li]] > 0) this.collectRenderable(3, li);',
    '  }',
    '}',
  ].join('\n');
  const [hoist] = await eslint.lintText(glow, at('src/workers/preRenderWorker.js'));
  assert.deepEqual(hoist.messages.map((m) => `${m.ruleId} ${m.messageId}`), [
    'weed/hoisted-loop-reads field', 'weed/hoisted-loop-reads optional', 'weed/hoisted-loop-reads column',
  ]);
  const wait = 'function q(i32) { if (typeof Atomics.waitAsync !== \'function\') return; Atomics.wait(i32, 0, 0); }';
  const [impl] = await eslint.lintText(wait, at('src/box2d/box2dRayCast.js'));
  // The call, not the test for waitAsync before it.
  assert.deepEqual(impl.messages.map((m) => m.ruleId), ['no-restricted-syntax']);
  // The slot itself waits.
  const [slot] = await eslint.lintText(wait, at('src/box2d/box2dSyncSlot.js'));
  assert.deepEqual(slot.messages, []);
});

test('weed/hoisted-loop-reads lets a loop read what it writes, call methods, and read once in a for\'s init', async () => {
  const lint = (code) => new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [{ files: ['**/*.js'], plugins: { weed }, rules: { 'weed/hoisted-loop-reads': ['error', { methods: { W: ['walk', 'gone'] } }] } }] })
    .lintText(code, at('src/planted.js'));
  const code = [
    'const TABLE = { k: 1 };',
    'class W {',
    '  walk(n) {',
    '    for (let i = 0, end = this.count + TABLE.k; i < end; i++) {',
    '      this.rows++;',
    '      this.total += this.rows;',
    '      this.emit(i, Math.max(i, n));',
    '      const later = function () { return this.anything; };',
    '      while (this.limit > i) i++;',
    '      later();',
    '    }',
    '  }',
    '}',
  ].join('\n');
  const [result] = await lint(code);
  // this.limit is read by the inner loop and written by neither; 'gone' is not a method of W.
  assert.deepEqual(result.messages.map((m) => `${m.line} ${m.messageId}`), ['2 missing', '9 field']);
});
