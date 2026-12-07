/**
 * SST-2's page compiles engine.wasm once and posts the module to the workers; in the single-file bundle it reads
 * the module from WEED.EngineWasmUrl: the gzipped data URL the build inlined into the workers' common code, read
 * from there (no second copy in the bundle). The generated page entry runs here in a vm, raw and compressed.
 * DX-BUNDLE: the entry runs worker_common and the page chunk from its own text as it is evaluated, so the URL is
 * there at once.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import zlib from 'node:zlib';

import { WORKER_NAMES, engineWasmDataUrlSpan, writeBundleEntry } from '../../scripts/buildBundle.js';

const engineBytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 2, 3]);
const otherBytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 9]);
const dataUrl = (bytes) => `data:application/gzip;base64,${zlib.gzipSync(bytes).toString('base64')}`;
// Two modules named in the shared chunk as the build writes them (inlineWorkerWasmAssets): the engine's is found by its bytes.
const workerCommon =
  `var a=new URL(${JSON.stringify(dataUrl(otherBytes))},"about:blank");` +
  `var e=new URL(${JSON.stringify(dataUrl(engineBytes))},"about:blank");`;
// The page entry's chunk leaves its exports in __weedPage (webpack.config.js's library).
const pageChunk = 'var __weedPage={default:{fromPage:a.protocol},named:1};';

test("engine.wasm's data URL is found in the shared chunk by its bytes", () => {
  const span = engineWasmDataUrlSpan(workerCommon, engineBytes);
  assert.equal(workerCommon.slice(span.at, span.at + span.length), dataUrl(engineBytes));
  assert.throws(() => engineWasmDataUrlSpan('var x=1;', engineBytes), /not in the workers' common code/);
});

function runEntry({ compressed }) {
  const entry = writeBundleEntry({
    workers: Object.fromEntries(WORKER_NAMES.map((n) => [n, `/*${n}*/`])),
    workerCommon,
    pageChunk,
    pageExports: ['default', 'named'],
    engineWasmSpan: engineWasmDataUrlSpan(workerCommon, engineBytes),
    box2dWorkerSource: '/* box2d */',
    audioWorkletSource: '/* worklet */',
    debugUICSS: '',
    engineShaders: {},
    compressed,
    prod: true,
  });
  const lines = entry.split('\n');
  const swap = (match, to) => {
    const i = lines.findIndex(match);
    assert.ok(i >= 0, `the entry has no line ${match}`);
    lines[i] = to;
  };
  // A vm script has no export statements: the named exports' line goes, the default becomes a global.
  swap((line) => line.startsWith('export { '), '');
  swap((line) => line === 'export default WEED;', 'globalThis.exported = WEED;');
  const context = vm.createContext({ atob, Blob, Response, DecompressionStream, TextDecoder, Uint8Array, URL });
  vm.runInContext(lines.join('\n'), context);
  return context.exported;
}

test('the single-file bundle names engine.wasm by the data URL its workers carry', () => {
  const WEED = runEntry({ compressed: false });
  assert.equal(WEED.EngineWasmUrl, dataUrl(engineBytes));
  assert.ok(WEED.WorkerCommonSource.includes(WEED.EngineWasmUrl));
  assert.equal(WEED.fromPage, 'data:', "the page chunk ran after worker_common, and WEED holds its default export's keys");
});

test('the compressed bundle names it as soon as it is evaluated, before the workers are inflated', async () => {
  const WEED = runEntry({ compressed: true });
  assert.equal(WEED.EngineWasmUrl, dataUrl(engineBytes));
  assert.equal(WEED.fromPage, 'data:');
  await WEED.ensureEmbeddedSources();
  assert.equal(WEED.EngineWasmUrl, dataUrl(engineBytes));
  assert.ok(zlib.gunzipSync(Buffer.from(WEED.EngineWasmUrl.split(',')[1], 'base64')).equals(engineBytes));
});
