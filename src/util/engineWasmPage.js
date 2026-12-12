// SST-2: the page's one compile of engine.wasm, in a module of its own (SST-14): GameEngine.loadScene starts it while the
// scene module loads, and this file's few imports keep sceneWorkerBootstrap.js (page-only, about 50 KB and its graph) out
// of what a worker of a source build evaluates through the engine's index.
import { loadMark } from './loadMarks.js';
import { streamBytes } from './streamBytes.js';

/** SST-2: the page's one compile of engine.wasm (a Promise of the WebAssembly.Module, or of null), for every scene. */
let engineWasmCompile = null;
/** The module once that compile ended (null before, or when it could not be made): what a 'boot' message carries. */
let engineWasmModule = null;

/** The compiled module once its compile ended, else null: what a 'boot' message carries. */
export function engineWasmModuleNow() {
  return engineWasmModule;
}

async function inflateDataUrl(href) {
  const binary = atob(href.slice(href.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (!href.startsWith('data:application/gzip')) return bytes;
  return streamBytes(bytes, new DecompressionStream('gzip'));
}

/**
 * engine.wasm compiled from its file (source builds; the bundle's file mode, SST-8): streamed when the server says it
 * is wasm. By default the workers' engineWasmUrl (src/wasm/engine.js): source workers are served from /src
 * (createSceneWorkerFactory).
 */
async function compileEngineWasmFile(url = `${window.location.origin}/src/wasm/engine.wasm`) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`engine.wasm: HTTP ${response.status}`);
  const type = response.headers.get('content-type') || '';
  if (typeof WebAssembly.compileStreaming === 'function' && type.startsWith('application/wasm')) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

/**
 * SST-2: compile engine.wasm on the page, once a page (GameEngine.loadScene starts it): source builds and the bundle's
 * file mode stream it from its file (Chrome keeps the compiled code between visits), the single-file bundle inflates
 * the data URL it carries (WEED.EngineWasmUrl). Each worker gets the module with its 'boot' message (wasmKernel.js
 * useEngineWasmModule) instead of compiling its own. Resolves to null where it cannot (no page, an error): the workers
 * then compile their own.
 * @returns {Promise<WebAssembly.Module|null>}
 */
export function compileEngineWasm() {
  if (engineWasmCompile) return engineWasmCompile;
  if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') return Promise.resolve(null);
  loadMark('engine wasm');
  engineWasmCompile = (async () => {
    let module;
    if (window.WEED?.BUNDLE_MODE) {
      if (typeof window.WEED.ensureEmbeddedSources === 'function') await window.WEED.ensureEmbeddedSources();
      // The single-file bundle names it by the gzipped data URL its workers carry, the file mode by its file.
      const href = window.WEED.EngineWasmUrl;
      if (typeof href !== 'string') return null;
      module = href.startsWith('data:')
        ? await WebAssembly.compile(await inflateDataUrl(href))
        : await compileEngineWasmFile(href);
    } else {
      module = await compileEngineWasmFile();
    }
    // A kernel module imports the shared memory and nothing else (wasmKernel.js holds the workers to it).
    for (const imp of WebAssembly.Module.imports(module)) {
      if (imp.module !== 'env' || imp.name !== 'memory') return null;
    }
    return module;
  })().then(
    (module) => {
      engineWasmModule = module;
      loadMark('engine wasm compiled');
      return module;
    },
    (error) => {
      console.warn('WeedJS: engine.wasm could not be compiled on the page; each worker compiles its own.', error);
      return null;
    },
  );
  return engineWasmCompile;
}
