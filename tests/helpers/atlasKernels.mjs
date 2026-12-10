// Node's atlas kernels: engine.wasm compiled from its file (a page gets it from compileEngineWasm), there once this module
// is imported and for good. A test that packs an atlas imports it. It compiles by itself: wasmKernel.js would file load marks, which
// the tests of the atlas's marks would find among theirs.
import { readFile } from 'node:fs/promises';
import { atlasKernelsFrom, takeAtlasKernels } from '../../src/core/atlas/atlasKernels.js';

atlasKernelsFrom(await WebAssembly.compile(await readFile(new URL('../../src/wasm/engine.wasm', import.meta.url))));
await takeAtlasKernels();
