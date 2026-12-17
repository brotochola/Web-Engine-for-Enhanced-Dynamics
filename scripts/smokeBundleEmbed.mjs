/**
 * Offline smoke: every dist artifact, wasm gzip, Box2D's glue and wasm in front of the physics worker, worker embed mode;
 * the file mode's folder when built.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import {
  BUNDLE_ARTIFACTS,
  FILE_MODE_ARTIFACTS,
  FILE_MODE_DIR,
  FILE_MODE_FOLDER_GLOBAL,
  WORKER_NAMES,
  rewriteWorkerCommonImportScripts,
  wasmAssetNames,
} from './buildBundle.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
// Box2D's glue (an ES module webpack never sees): the single-file bundle carries its text in front of the physics worker
// (buildBundle.js buildBox2dWorkerSource), the file mode puts the file beside it.
const box2dGlue = fs.readFileSync(path.join(root, 'src', 'box2d', 'box2dWasm.js'), 'utf8');
const embeddedGlue = `var __weedBox2dGlue = ${JSON.stringify(box2dGlue)};`;
// Engine WASM kernels (E-76 T5; test modules are not shipped): each must be embedded in every artifact as a gzipped data URL
// of its committed bytes (data:application/gzip;base64,…, which the worker inflates), in the artifact or inside a gzipped
// worker payload.
const kernelModules = JSON.parse(fs.readFileSync(path.join(root, 'wasm', 'modules.json'), 'utf8')).modules.filter((m) => !m.test).map((m) => ({
  name: m.name,
  output: m.output,
  bytes: fs.readFileSync(path.join(root, m.output)),
}));
const box2dWasmBytes = fs.readFileSync(path.join(root, 'src', 'box2d', 'box2dWasm.wasm'));

/** The inflated bytes of every gzipped data URL in `text`. */
function gzipDataUrls(text) {
  const out = [];
  for (const m of text.matchAll(/data:application\/gzip;base64,([A-Za-z0-9+/=]+)/g)) {
    try {
      out.push(zlib.gunzipSync(Buffer.from(m[1], 'base64')));
    } catch {
      // not a gzip payload
    }
  }
  return out;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** Box2D's wasm among the gunzipped payloads (the kernels are gzipped wasm too: matched by its committed bytes). */
function findWasm(payloads) {
  for (const buf of payloads) {
    if (buf.equals(box2dWasmBytes)) return buf;
  }
  // Compressed artifacts gzip the whole Box2dWorkerSource; wasm b64 lives inside that UTF-8.
  for (const buf of payloads) {
    if (buf[0] === 0x00) continue;
    const inner = buf.toString('utf8').match(/H4sI[A-Za-z0-9+/=]+/g) || [];
    for (const b64 of inner) {
      try {
        const g = zlib.gunzipSync(Buffer.from(b64, 'base64'));
        if (g.equals(box2dWasmBytes)) return g;
      } catch {
        // not wasm
      }
    }
  }
  return null;
}

function gunzipPayloads(s) {
  const matches = s.match(/H4sI[A-Za-z0-9+/=]+/g) || [];
  const out = [];
  for (const b64 of matches) {
    try {
      out.push(zlib.gunzipSync(Buffer.from(b64, 'base64')));
    } catch {
      // truncated / false-positive base64
    }
  }
  return out;
}

function checkRewriteSample() {
  const commonUrl = 'blob:http://localhost/fake-common';
  const samples = [
    '__webpack_require__.u=chunkId=>"workers/worker_common.min.js";' +
      '__webpack_require__.p=scriptUrl+"../";' +
      'importScripts(__webpack_require__.p+__webpack_require__.u(chunkId));',
    'i.u=t=>"workers/worker_common.min.js";' +
      'i.p=t+"../";' +
      'importScripts(i.p+i.u(e));',
  ];
  for (const sample of samples) {
    const code = rewriteWorkerCommonImportScripts(sample, commonUrl);
    assert(code.includes(JSON.stringify(commonUrl)), 'u() not rewritten to blob URL');
    assert(code.includes('.p=""'), 'publicPath not cleared');
    assert(!code.includes('workers/worker_common.min.js'), 'old common path still present');
  }
}

checkRewriteSample();

const missing = BUNDLE_ARTIFACTS.filter((name) => !fs.existsSync(path.join(dist, name)));
if (missing.length) {
  throw new Error(
    `Missing dist artifacts: ${missing.join(', ')}. Run pnpm make_bundle (or test:bundle:build).`,
  );
}

for (const name of BUNDLE_ARTIFACTS) {
  const filePath = path.join(dist, name);
  const s = fs.readFileSync(filePath, 'utf8');
  // N-172: every bundle gzips its workers inside.
  const compressed = true;

  assert(s.includes('BUNDLE_MODE'), `${name}: missing BUNDLE_MODE`);
  assert(s.includes('DecompressionStream'), `${name}: missing DecompressionStream`);
  assert(/H4sI/.test(s), `${name}: expected gzip magic in base64 (H4sI...)`);

  const payloads = gunzipPayloads(s);
  const wasm = findWasm(payloads);
  assert(wasm, `${name}: no gunzipped wasm (\\0asm) payload`);

  const utf8Payloads = payloads
    .filter((buf) => buf[0] !== 0x00)
    .map((buf) => buf.toString('utf8'));

  const kernelBytes = [s, ...utf8Payloads].flatMap(gzipDataUrls);
  for (const mod of kernelModules) {
    const embedded = kernelBytes.some((bytes) => bytes.equals(mod.bytes));
    assert(embedded, `${name}: kernel ${mod.name} (${mod.output}) is not embedded gzipped, or not its committed bytes`);
  }

  if (compressed) {
    assert(s.includes('EMBED_COMPRESSED'), `${name}: compressed bundle missing EMBED_COMPRESSED`);
    const physicsJs = utf8Payloads.find((text) => text.includes(embeddedGlue));
    assert(physicsJs, `${name}: no gunzipped payload carries src/box2d/box2dWasm.js as __weedBox2dGlue (the physics worker)`);
    assert(physicsJs.includes('var __weedBox2dWasm = "H4sI'), `${name}: the physics worker carries no gzipped Box2D wasm`);
    const workerJs = utf8Payloads.find(
      (text) =>
        text.includes('worker_common') ||
        text.includes('__webpack_require__') ||
        text.includes('AbstractWorker'),
    );
    assert(workerJs, `${name}: no gunzipped JS worker payload`);
  } else {
    assert(s.includes('__weedBox2dGlue'), `${name}: uncompressed, no Box2D glue in front of the physics worker`);
  }

  const rawBytes = Buffer.byteLength(s);
  const gzipBytes = zlib.gzipSync(s, { level: 9 }).length;
  console.log(
    `  ${name}: raw ${rawBytes} gzip ${gzipBytes} wasm ${wasm.length} bytes${compressed ? ' + gzip workers' : ' + raw workers'}`,
  );
}

// The file mode (SST-8, buildBundle.js --files), when built: each page bundle names its folder, which holds every
// worker, the shared chunk under the name the workers load it by, the wasm assets they name with the committed
// engine kernels' bytes, and the physics worker with Box2D's glue and wasm beside it.
const fileModeDir = path.join(dist, FILE_MODE_DIR);
let fileModeChecked = 0;
if (fs.existsSync(fileModeDir)) {
  for (const name of FILE_MODE_ARTIFACTS) {
    const s = fs.readFileSync(path.join(fileModeDir, name), 'utf8');
    assert(s.includes('BUNDLE_WORKER_FILES'), `files/${name}: missing BUNDLE_WORKER_FILES`);
    const folders = [...new Set([...s.matchAll(/"((?:debug|prod)-[0-9a-f]{10})\/workers\//g)].map((m) => m[1]))];
    assert(folders.length === 1, `files/${name}: names ${folders.length} worker folders (${folders.join(', ')})`);
    assert(folders[0].startsWith(name.includes('.prod.') ? 'prod-' : 'debug-'), `files/${name}: ${folders[0]} is the other build's`);
    const folder = path.join(fileModeDir, folders[0]);
    const named = [];
    for (const worker of [...WORKER_NAMES, 'worker_common']) {
      const file = path.join(folder, 'workers', `${worker}.min.js`);
      assert(fs.existsSync(file), `files/${folders[0]}: missing workers/${worker}.min.js`);
      const code = fs.readFileSync(file, 'utf8');
      if (worker !== 'worker_common' && code.includes('importScripts(')) {
        // Its public path from the starting blob's folder, its shared chunk by name from there (an asset worker is
        // one file and loads neither).
        assert(code.includes(`.p=self.${FILE_MODE_FOLDER_GLOBAL}||`), `files/${folders[0]}/workers/${worker}.min.js: public path not the folder's`);
        assert(code.includes('"workers/worker_common.min.js"'), `files/${folders[0]}/workers/${worker}.min.js: shared chunk renamed`);
      }
      named.push(...wasmAssetNames(code));
    }
    assert(named.length > 0, `files/${folders[0]}: no worker names a wasm asset`);
    const wasmFiles = [...new Set(named)].map((rel) => fs.readFileSync(path.join(folder, rel)));
    for (const mod of kernelModules) {
      assert(wasmFiles.some((bytes) => bytes.equals(mod.bytes)), `files/${folders[0]}: kernel ${mod.name} is not beside the workers`);
    }
    assert(fs.readFileSync(path.join(folder, 'box2d', 'box2dWasm.wasm')).equals(box2dWasmBytes), `files/${folders[0]}: box2dWasm.wasm differs`);
    assert(fs.readFileSync(path.join(folder, 'box2d', 'box2dWasm.js'), 'utf8') === box2dGlue, `files/${folders[0]}/box2d: box2dWasm.js differs`);
    const physicsJs = fs.readFileSync(path.join(folder, 'box2d', 'physicsWorker.js'), 'utf8');
    assert(!physicsJs.includes('__weedBox2dGlue =') && !physicsJs.includes('__weedBox2dWasm ='), `files/${folders[0]}/box2d: the glue or the wasm is embedded, not beside the worker`);
    console.log(`  files/${name}: raw ${Buffer.byteLength(s)} bytes, its workers in files/${folders[0]}/`);
    fileModeChecked++;
  }
}

console.log('smoke-bundle-embed OK');
console.log(`  file mode: ${fileModeChecked ? `${fileModeChecked} bundles` : 'not built (buildBundle.js --files)'}`);
console.log(`  artifacts: ${BUNDLE_ARTIFACTS.length}`);
console.log(`  kernels: ${kernelModules.map((m) => m.name).join(', ')}`);
