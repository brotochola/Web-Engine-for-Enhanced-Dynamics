// F3 (BACKLOG_END_PLAN stage 6.6, what each Pixi patch family is worth): scripts/buildPixi.mjs --skip builds Pixi
// without a family, so a revision can be timed and weighed with it off. The committed bundle is the build with nothing
// skipped; a family skipped leaves its marks out of the bundle and every other family's in; the parts the engine needs
// in every build stay; a family that fixes a bug is refused.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const script = path.join(root, 'scripts', 'buildPixi.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-build-pixi-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Names each family's patches leave in the minified bundle (property names and strings survive minifying). */
const MARKS = {
  'pass-garbage': ['_weedStackEntries', '_weedDepths', '_weedRoot'],
  'draw-garbage': ['_weedPrevGeometry', '_weedPipeCache', '_weedPipeKey'],
  'parallel-links': ['weedLinkAhead', 'weedLinksRunning', 'weedMade', '_weedLinks'],
  'frame-encoder': ['weedFrame', 'weedUploaded', 'weedReset'],
  'dual-source': ['weed-multiply-add'],
  'webgpu-pass-garbage': ['weedDescriptor', 'weedBatchEpoch', 'weedEpoch', '_weedFormatIds'],
  'sent-range': ['weedSent'],
};
/** In every build: SST-7's pipelines ahead, N-470's buffer names (name@location), N-458's guard, N-299's mode. */
const KEPT = [
  'weedPipelineAhead', 'weedTwinPipelines', '}@${', 'no fragment shader compiles', 'stencilFront:{compare:"always",passOp:"replace"}',
];

/** The bundle built with `skip` left out. */
async function built(skip) {
  const out = path.join(dir, `${skip.replace(/,/g, '+') || 'all'}.js`);
  const argv = skip === '' ? [script, '--out', out] : [script, '--skip', skip, '--out', out];
  await run(process.execPath, argv, { cwd: root });
  return fs.readFileSync(out, 'utf8');
}

/** The minified bundle names `word` (as a property, a string or code). */
const has = (bundle, word) => bundle.includes(word);

test('the committed Pixi bundle is buildPixi.mjs output with no family skipped', async () => {
  const committed = fs.readFileSync(path.join(root, 'src', 'vendor', 'pixi.min.js'), 'utf8');
  const bundle = await built('');
  assert.ok(bundle === committed, 'src/vendor/pixi.min.js is not what scripts/buildPixi.mjs builds: run npm run build:pixi');
  for (const family of Object.keys(MARKS)) {
    for (const word of MARKS[family]) assert.ok(has(bundle, word), `${family}: ${word} in the full build`);
  }
  for (const word of KEPT) assert.ok(has(bundle, word), `${word} in the full build`);
});

test('each family skipped leaves its own patches out and every other one in', async () => {
  for (const family of Object.keys(MARKS)) {
    const bundle = await built(family);
    for (const word of MARKS[family]) assert.ok(!has(bundle, word), `--skip ${family}: ${word} left out`);
    for (const other of Object.keys(MARKS)) {
      if (other === family) continue;
      for (const word of MARKS[other]) assert.ok(has(bundle, word), `--skip ${family}: ${other}'s ${word} kept`);
    }
    for (const word of KEPT) assert.ok(has(bundle, word), `--skip ${family}: ${word} kept`);
  }
});

test('the frame encoder without E-485 resets the uniform batch dictionary at each render call of a frame', async () => {
  const bundle = await built('webgpu-pass-garbage');
  assert.ok(has(bundle, 'weedUpload()'), 'the frame path uploads what a call added');
  assert.match(bundle, /weedUpload\(\),this\._bindGroupHash=Object\.create\(null\)/, 'and forgets the call\'s bind groups');
});

test('every speed family skipped at once still builds, with what the engine needs', async () => {
  const bundle = await built(Object.keys(MARKS).join(','));
  for (const family of Object.keys(MARKS)) {
    for (const word of MARKS[family]) assert.ok(!has(bundle, word), `${family}: ${word} left out`);
  }
  for (const word of KEPT) assert.ok(has(bundle, word), `${word} kept`);
});

test('a family that fixes a bug, or a name that is no family, is refused', async () => {
  for (const [name, row] of [['lost-boot', 'N-458'], ['stencil-mark', 'N-299'], ['no-such-family', 'skippable']]) {
    await assert.rejects(
      run(process.execPath, [script, '--skip', name, '--out', path.join(dir, 'refused.js')], { cwd: root }),
      (error) => error.code === 2 && error.stderr.includes(row),
      `--skip ${name}`,
    );
  }
  assert.ok(!fs.existsSync(path.join(dir, 'refused.js')), 'nothing written');
});
