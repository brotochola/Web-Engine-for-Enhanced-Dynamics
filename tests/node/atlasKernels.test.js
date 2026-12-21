// The life of the atlas's kernels (src/core/atlas/atlasKernels.js): made for a build, shared by the ones that run at the same
// time, their memories let go after the last, and made again for the next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { atlasKernel, atlasKernelsFrom, releaseAtlasKernels, takeAtlasKernels } from '../../src/core/atlas/atlasKernels.js';
import { buildBigAtlas } from '../../src/core/atlas/atlasBuild.js';
import { MaxRectsPacker } from '../../src/core/atlas/maxRectsPacker.js';

const engineWasm = await WebAssembly.compile(await readFile(new URL('../../src/wasm/engine.wasm', import.meta.url)));
const gone = (name) => assert.throws(() => atlasKernel(name), /kernel is not there/);

test('builds at the same time share the kernels; the last one to end lets them go', async () => {
  atlasKernelsFrom(engineWasm);
  gone('packer');
  await Promise.all([takeAtlasKernels(), takeAtlasKernels()]);
  const first = atlasKernel('packer');
  assert.notEqual(first.memory, atlasKernel('frameScan').memory, 'a memory each');
  assert.notEqual(atlasKernel('bake').memory, first.memory, 'a memory each');
  assert.notEqual(atlasKernel('bake').memory, atlasKernel('frameScan').memory, 'a memory each');
  releaseAtlasKernels();
  assert.equal(atlasKernel('packer'), first);
  releaseAtlasKernels();
  gone('packer');
  gone('frameScan');
  gone('bake');
});

test('a packer goes on in the next kernels from where it was', async () => {
  const packer = new MaxRectsPacker(100, 40);
  await takeAtlasKernels();
  assert.deepEqual(packer.insert(60, 40), { x: 0, y: 0, width: 60, height: 40 });
  releaseAtlasKernels();
  assert.throws(() => packer.insert(40, 40), /kernel is not there/);
  await takeAtlasKernels();
  assert.deepEqual(packer.insert(40, 40), { x: 60, y: 0, width: 40, height: 40 });
  assert.equal(packer.insert(1, 1), null);
  releaseAtlasKernels();
});

test('a build that fails lets them go too', async () => {
  await assert.rejects(buildBigAtlas({}, { builtins: [{ name: 'huge', image: null }] }));
  gone('packer');
});

test('with no module every build says so, and one works once there is a module', async () => {
  atlasKernelsFrom(Promise.resolve(null));
  await assert.rejects(Promise.all([takeAtlasKernels(), takeAtlasKernels()]), /needs engine\.wasm/);
  atlasKernelsFrom(async () => engineWasm);
  await takeAtlasKernels();
  assert.ok(atlasKernel('frameScan'));
  releaseAtlasKernels();
  gone('frameScan');
});
