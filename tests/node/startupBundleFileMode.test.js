/**
 * SST-8, the bundle's file mode (scripts/buildBundle.js --files): the page's bundle starts its workers, Box2D and
 * engine.wasm from files in a folder beside it, so the browser can cache them and their compiled code, instead of
 * blobs made from strings on every visit. These run the build's real pieces: the folder writer on a stand-in for
 * webpack's worker output, the generated page entry in a vm with a fake Worker, and the physics worker's script as the
 * build writes it (physicsWorkerEntry.test.js runs that script's entry). The browser smoke
 * (scripts/smokeBundleBrowser.mjs) boots a scene on the built files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  ASSET_WORKER_NAMES,
  SCENE_WORKER_NAMES,
  WORKER_NAMES,
  buildBox2dWorkerSource,
  wasmAssetNames,
  weedFileModeUrl,
  writeFileModeBundleEntry,
  writeFileModeFolder,
} from '../../scripts/buildBundle.js';
import { createPhysicsWorker } from '../../src/util/sceneWorkerBootstrap.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BOX2D_DIR = path.join(root, 'src', 'box2d');

/**
 * What webpack's worker build writes (webpack.config.js), reduced to what the file mode depends on: each entry's
 * runtime takes its public path from its own URL (the folder + "../", minified as webpack writes it) and loads the
 * shared chunk with importScripts(p + u(id)); engine.js, in the shared chunk, names engine.wasm from p.
 */
const ENTRY_RUNTIME =
  'var i={g:self};' +
  '(()=>{var e;i.g.importScripts&&(e=i.g.location+"");' +
  'if(!e)throw new Error("Automatic publicPath is not supported in this browser");' +
  'e=e.replace(/^blob:/,"").replace(/#.*$/,"").replace(/\\?.*$/,"").replace(/\\/[^\\/]+$/,"/"),i.p=e+"../"})();' +
  'i.u=t=>"workers/worker_common.min.js";' +
  'importScripts(i.p+i.u(0));';

const FAKE_ENGINE_WASM = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);

function fakeWorkerBuild(dir, { wasmBytes = FAKE_ENGINE_WASM } = {}) {
  fs.mkdirSync(path.join(dir, 'workers'), { recursive: true });
  for (const name of SCENE_WORKER_NAMES) {
    fs.writeFileSync(path.join(dir, 'workers', `${name}.min.js`), `/*${name}*/${ENTRY_RUNTIME}`);
  }
  // An asset worker is one file with no chunk or asset to load: no public path at all.
  for (const name of ASSET_WORKER_NAMES) {
    fs.writeFileSync(path.join(dir, 'workers', `${name}.min.js`), `/*${name}*/self.onmessage=()=>{};`);
  }
  fs.writeFileSync(path.join(dir, 'workers', 'worker_common.min.js'), 'self.engineWasmUrl=new URL(i.p+"0a1b2c3d4e5f.wasm").href;');
  fs.writeFileSync(path.join(dir, '0a1b2c3d4e5f.wasm'), wasmBytes);
}

test('the wasm assets a webpack output names through its public path', () => {
  assert.deepEqual(wasmAssetNames('a=new URL(n.p+"ab12.wasm",n.b),b=new URL(n.p+"ab12.wasm",n.b);c=x.p + \'cd.wasm\''), [
    'ab12.wasm',
    'cd.wasm',
  ]);
  assert.deepEqual(wasmAssetNames('fetch("x.wasm")'), []);
});

test('the file mode folder: the worker build as webpack laid it out, Box2D beside it, named by its contents', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-file-mode-'));
  try {
    fakeWorkerBuild(tmp);
    const out = path.join(tmp, 'files');
    const first = writeFileModeFolder({ prod: true, box2dFileSource: '/* box2d */', workerBuildDir: tmp, outDir: out, engineWasmBytes: FAKE_ENGINE_WASM });
    assert.match(first.dirName, /^prod-[0-9a-f]{10}$/);
    assert.equal(first.box2dWorkerFile, `${first.dirName}/box2d/physicsWorker.js`);
    assert.deepEqual(Object.keys(first.workerFiles), WORKER_NAMES);

    for (const name of SCENE_WORKER_NAMES) {
      const code = fs.readFileSync(path.join(out, first.workerFiles[name]), 'utf8');
      assert.match(code, /\.p=self\.__weedWorkerFolder\|\|e\+"\.\.\/"/, name);
    }
    for (const name of ASSET_WORKER_NAMES) {
      assert.equal(fs.readFileSync(path.join(out, first.workerFiles[name]), 'utf8'), `/*${name}*/self.onmessage=()=>{};`);
    }
    const folder = path.join(out, first.dirName);
    // The physics worker as given, Box2D's glue and wasm beside it: the worker imports the glue from its own folder.
    assert.equal(fs.readFileSync(path.join(folder, 'box2d', 'physicsWorker.js'), 'utf8'), '/* box2d */');
    assert.ok(fs.readFileSync(path.join(folder, 'box2d', 'box2dWasm.js')).equals(fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.js'))));
    assert.ok(fs.readFileSync(path.join(folder, 'box2d', 'box2dWasm.wasm')).equals(fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.wasm'))));

    // The same files give the same folder; one changed byte, another (a host may cache the old one for good).
    const again = writeFileModeFolder({ prod: true, box2dFileSource: '/* box2d */', workerBuildDir: tmp, outDir: out, engineWasmBytes: FAKE_ENGINE_WASM });
    assert.equal(again.dirName, first.dirName);
    const changedWasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 1]);
    fakeWorkerBuild(tmp, { wasmBytes: changedWasm });
    const changed = writeFileModeFolder({ prod: true, box2dFileSource: '/* box2d */', workerBuildDir: tmp, outDir: out, engineWasmBytes: changedWasm });
    assert.notEqual(changed.dirName, first.dirName);
    const debug = writeFileModeFolder({ prod: false, box2dFileSource: '/* box2d */', workerBuildDir: tmp, outDir: out, engineWasmBytes: changedWasm });
    // The engine's module is told from the other wasm by its bytes; none of them, and the build stops.
    assert.equal(changed.engineWasmFile, `${changed.dirName}/0a1b2c3d4e5f.wasm`);
    assert.throws(
      () => writeFileModeFolder({ prod: true, box2dFileSource: '', workerBuildDir: tmp, outDir: out, engineWasmBytes: FAKE_ENGINE_WASM }),
      /no worker names engine.wasm/,
    );
    assert.match(debug.dirName, /^debug-/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a file URL resolves from the bundle folder, and a folder on another origin says what to use instead', () => {
  const folder = 'https://game.test/dist/files/';
  assert.equal(
    weedFileModeUrl('prod-abc/workers/logicWorker.min.js', folder, 'https://game.test'),
    'https://game.test/dist/files/prod-abc/workers/logicWorker.min.js',
  );
  assert.equal(weedFileModeUrl('prod-abc/box2d/physicsWorker.js', 'https://cdn.test/x/', ''), 'https://cdn.test/x/prod-abc/box2d/physicsWorker.js');
  assert.throws(
    () => weedFileModeUrl('prod-abc/workers/logicWorker.min.js', 'https://cdn.test/x/', 'https://game.test'),
    /only from the page's own origin \(https:\/\/game\.test\).*single-file bundle/,
  );
});

/**
 * The generated page entry (the part buildBundle.js writes; webpack adds the engine and the public path), run in a
 * vm: the two lines that import the engine become a stand-in, __webpack_public_path__ is the bundle's folder.
 */
function runFileModeEntry({ bundleFolderUrl, pageOrigin, folder = 'prod-abc' }) {
  const entry = writeFileModeBundleEntry({
    workerFiles: Object.fromEntries(WORKER_NAMES.map((n) => [n, `${folder}/workers/${n}.min.js`])),
    box2dWorkerFile: `${folder}/box2d/physicsWorker.js`,
    engineWasmFile: `${folder}/0a1b2c3d4e5f.wasm`,
    audioWorkletSource: '/* worklet */',
    debugUICSS: '',
    engineShaders: { '/src/shaders/a.frag': 'void main(){}' },
    prod: true,
  });
  const lines = entry.split('\n');
  const swap = (from, to) => {
    const i = lines.indexOf(from);
    assert.ok(i >= 0, `the entry has no line ${from}`);
    lines[i] = to;
  };
  swap("import WEED_BASE from './index.js';", 'const WEED_BASE = { GameEngine: function GameEngine() {}, params: { a: 1 } };');
  swap("export * from './index.js';", '');
  swap('export default WEED;', 'globalThis.exported = WEED;');
  const created = [];
  const blobs = new Map();
  class PageURL extends URL {
    static createObjectURL(blob) {
      const url = `blob:${pageOrigin}/${blobs.size}`;
      blobs.set(url, blob.text);
      return url;
    }
  }
  const context = vm.createContext({
    __webpack_public_path__: bundleFolderUrl,
    location: { origin: pageOrigin },
    window: {},
    URL: PageURL,
    Blob: class {
      constructor(parts, options) {
        this.text = parts.join('');
        this.type = options?.type;
      }
    },
    Worker: class {
      constructor(url, options) {
        this.url = url;
        created.push({ url, options, script: blobs.get(url) ?? null });
      }

      terminate() {}
    },
  });
  vm.runInContext(lines.join('\n'), context);
  return { WEED: context.exported, window: context.window, created };
}

/**
 * A classic worker as the browser runs it: `scriptText` evaluated with self.location at `workerUrl`; importScripts
 * reads the files a static server would serve from `servedDir` at `servedUrl` and evaluates them in the same global.
 */
function runClassicWorker({ scriptText, workerUrl, servedUrl, servedDir }) {
  const imported = [];
  const context = vm.createContext({ location: { href: workerUrl, toString: () => workerUrl }, URL });
  context.self = context;
  context.importScripts = (...urls) => {
    for (const url of urls) {
      imported.push(url);
      assert.ok(url.startsWith(servedUrl), `importScripts(${url}) is outside the bundle folder`);
      const file = path.join(servedDir, ...url.slice(servedUrl.length).split('/'));
      vm.runInContext(fs.readFileSync(file, 'utf8'), context);
    }
  };
  vm.runInContext(scriptText, context);
  return { imported, context };
}

test('a file mode worker, started from its blob or from its own URL, loads its shared chunk and wasm from its folder', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-file-mode-'));
  try {
    fakeWorkerBuild(tmp);
    const out = path.join(tmp, 'files');
    const folder = writeFileModeFolder({ prod: true, box2dFileSource: '', workerBuildDir: tmp, outDir: out, engineWasmBytes: FAKE_ENGINE_WASM });
    const servedUrl = 'https://game.test/dist/files/';
    const { WEED, created } = runFileModeEntry({
      bundleFolderUrl: servedUrl,
      pageOrigin: 'https://game.test',
      folder: folder.dirName,
    });
    const workerFile = `${servedUrl}${folder.dirName}/workers/logicWorker.min.js`;
    const folderUrl = `${servedUrl}${folder.dirName}/`;

    WEED.createWorker('logicWorker');
    const [{ url: starterUrl, script, options }] = created;
    assert.match(starterUrl, /^blob:/);
    assert.equal(options, undefined); // classic, as webpack's worker build (importScripts) needs
    // Its own URL a blob, as the single-file bundle's workers: the engine evaluates game scripts from their text.
    const fromBlob = runClassicWorker({ scriptText: script, workerUrl: starterUrl, servedUrl, servedDir: out });
    assert.deepEqual(fromBlob.imported, [workerFile, `${folderUrl}workers/worker_common.min.js`]);
    assert.equal(fromBlob.context.engineWasmUrl, `${folderUrl}0a1b2c3d4e5f.wasm`);
    // The page compiles the same file (SST-2), so the module it posts is the one the workers name.
    assert.equal(WEED.EngineWasmUrl, fromBlob.context.engineWasmUrl);
    assert.ok(fs.existsSync(path.join(out, folder.dirName, '0a1b2c3d4e5f.wasm')));

    // The same file started from its own URL finds the same folder.
    const direct = runClassicWorker({
      scriptText: fs.readFileSync(path.join(out, folder.workerFiles.logicWorker), 'utf8'),
      workerUrl: workerFile,
      servedUrl,
      servedDir: out,
    });
    assert.equal(direct.context.engineWasmUrl, `${folderUrl}0a1b2c3d4e5f.wasm`);

    // One starter a worker name: the spatial workers share theirs.
    WEED.createWorker('spatialWorker');
    WEED.createWorker('spatialWorker');
    assert.equal(created[1].url, created[2].url);
    assert.notEqual(created[1].url, created[0].url);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the file mode entry starts each engine worker on its file beside the bundle', async () => {
  const { WEED, window, created } = runFileModeEntry({
    bundleFolderUrl: 'https://game.test/dist/files/',
    pageOrigin: 'https://game.test',
  });
  assert.equal(window.WEED, WEED);
  assert.equal(WEED.BUNDLE_MODE, true);
  assert.equal(WEED.BUNDLE_WORKER_FILES, true);
  assert.equal(WEED.params.a, 1);
  await WEED.ensureEmbeddedSources();
  assert.equal(WEED.AudioWorkletSource, '/* worklet */');
  assert.equal(WEED.EngineShaders['/src/shaders/a.frag'], 'void main(){}');
  // sceneWorkerBootstrap takes the bundle's path when WEED.WorkerSources is set.
  assert.equal(WEED.WorkerSources.logicWorker, 'https://game.test/dist/files/prod-abc/workers/logicWorker.min.js');
  for (const name of WORKER_NAMES) WEED.createWorker(name);
  assert.deepEqual(
    created.map((c) => c.script),
    WORKER_NAMES.map(
      (n) => 'self.__weedWorkerFolder="https://game.test/dist/files/prod-abc/";'
        + `importScripts("https://game.test/dist/files/prod-abc/workers/${n}.min.js");`,
    ),
  );
  assert.throws(() => WEED.createWorker('nope'), /Unknown worker: nope/);
  assert.equal(WEED.getBox2dWorkerUrl(), 'https://game.test/dist/files/prod-abc/box2d/physicsWorker.js');
  assert.equal(WEED.EngineWasmUrl, 'https://game.test/dist/files/prod-abc/0a1b2c3d4e5f.wasm');
});

test('the file mode entry loaded from another origin evaluates, and stops only when it starts a worker', () => {
  const { WEED, created } = runFileModeEntry({ bundleFolderUrl: 'https://cdn.test/npm/x/dist/files/', pageOrigin: 'https://game.test' });
  assert.ok(WEED.WorkerSources.spatialWorker.startsWith('https://cdn.test/'));
  assert.throws(() => WEED.createWorker('spatialWorker'), /page's own origin/);
  assert.throws(() => WEED.getBox2dWorkerUrl(), /page's own origin/);
  assert.equal(created.length, 0);
});

test("the scene's asset workers (atlas, tilemap) start from the file mode bundle, as the page asks for them", async () => {
  const { startAssetWorker } = await import('../../src/core/assetWorkerClient.js');
  const { WEED, created } = runFileModeEntry({ bundleFolderUrl: 'https://game.test/dist/files/', pageOrigin: 'https://game.test' });
  const hadWindow = 'window' in globalThis;
  const originalWindow = globalThis.window;
  const hadOffscreen = 'OffscreenCanvas' in globalThis;
  const hadWorker = 'Worker' in globalThis;
  globalThis.window = { WEED };
  if (!hadOffscreen) globalThis.OffscreenCanvas = class {};
  if (!hadWorker) globalThis.Worker = class {}; // startAssetWorker asks whether the page has workers at all
  try {
    for (const name of ASSET_WORKER_NAMES) {
      const worker = await startAssetWorker(name);
      assert.ok(worker, name);
      worker.close();
    }
  } finally {
    if (hadWindow) globalThis.window = originalWindow;
    else delete globalThis.window;
    if (!hadOffscreen) delete globalThis.OffscreenCanvas;
    if (!hadWorker) delete globalThis.Worker;
  }
  assert.deepEqual(
    created.map((c) => c.script.match(/importScripts\("([^"]+)"\)/)[1]),
    ASSET_WORKER_NAMES.map((n) => `https://game.test/dist/files/prod-abc/workers/${n}.min.js`),
  );
});

test("the engine's physics worker starts on the file mode's physics worker file (classic, webpack's), its memory size in its name", () => {
  const { WEED } = runFileModeEntry({ bundleFolderUrl: 'https://game.test/dist/files/', pageOrigin: 'https://game.test' });
  const OriginalWorker = globalThis.Worker;
  const hadWindow = 'window' in globalThis;
  const originalWindow = globalThis.window;
  const created = [];
  globalThis.Worker = class {
    constructor(url, options) {
      created.push({ url, options });
    }
  };
  globalThis.window = { WEED };
  try {
    createPhysicsWorker(true, '?v=1', { wasmMemoryMB: 64 });
  } finally {
    globalThis.Worker = OriginalWorker;
    if (hadWindow) globalThis.window = originalWindow;
    else delete globalThis.window;
  }
  assert.deepEqual(created, [
    { url: 'https://game.test/dist/files/prod-abc/box2d/physicsWorker.js', options: { name: 'physics pages=1024 mb=64' } },
  ]);
});

/** A pass folder as webpack.config.js writes it, with only the physics worker's build in it. */
function fakePhysicsPass(dir, workerCode) {
  fs.mkdirSync(path.join(dir, 'workers'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workers', 'physicsWorker.min.js'), workerCode);
  return dir;
}

const PHYSICS_WORKER_CODE = '/*physicsWorker*/self.onmessage=()=>{};';

test('the file mode physics worker is webpack\'s build as it is: the glue and its wasm come from beside it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-physics-pass-'));
  try {
    assert.equal(buildBox2dWorkerSource({ passDir: fakePhysicsPass(tmp, PHYSICS_WORKER_CODE), embedWasm: false }), PHYSICS_WORKER_CODE);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the single-file physics worker carries the glue\'s text and the gzipped wasm in front of webpack\'s build', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-physics-pass-'));
  const log = console.log;
  console.log = () => {};
  let source;
  try {
    source = buildBox2dWorkerSource({ passDir: fakePhysicsPass(tmp, PHYSICS_WORKER_CODE) });
  } finally {
    console.log = log;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.ok(source.endsWith(`\n${PHYSICS_WORKER_CODE}`), 'the worker\'s code comes last, whole');
  // What the worker's entry reads (self.__weedBox2dGlue, self.__weedBox2dWasm): run in a worker scope, they are its globals.
  const scope = vm.createContext({ self: null, onmessage: null });
  scope.self = scope;
  vm.runInContext(source, scope);
  assert.equal(scope.__weedBox2dGlue, fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.js'), 'utf8'));
  assert.ok(zlib.gunzipSync(Buffer.from(scope.__weedBox2dWasm, 'base64')).equals(fs.readFileSync(path.join(BOX2D_DIR, 'box2dWasm.wasm'))));
  assert.equal(typeof scope.onmessage, 'function', 'and the worker\'s code ran after them');
});

test('a pass folder without the physics worker\'s build stops the bundle', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-physics-pass-'));
  try {
    assert.throws(() => buildBox2dWorkerSource({ passDir: tmp, embedWasm: false }), /physicsWorker\.min\.js/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// LW-5: the bundle starts a scene's workers by name, so every kind the bootstrap makes is a webpack entry and a bundle
// worker; the lighting worker, which only a scene with lighting.shadows or lighting.walls starts, too.
test('the build makes a file of every scene worker, the lighting worker too', async () => {
  const { default: [workers] } = await import('../../webpack.config.js');
  assert.ok(SCENE_WORKER_NAMES.includes('lightingWorker'));
  for (const name of SCENE_WORKER_NAMES) assert.ok(`workers/${name}` in workers.entry, `workers/${name} is a webpack entry`);
});
