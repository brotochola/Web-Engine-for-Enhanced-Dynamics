// The atlas's WebAssembly kernels (E-604 the packer, E-605 the frame scan, WS-9 the bake's pixel loops) are in
// engine.wasm. The page compiles it once and sends the module to the atlas worker (assetWorkerClient.js): this file never
// names engine.wasm, which would put a second copy of it in the worker's bundle. A pack without a worker (the inspector,
// the bake) uses the page's own.
//
// Each kernel has an instance and a memory of its own (a sheet's pixels, a bin, a frame's maps), made for a build and let
// go after it.

/** An instance each: maxRectsPacker.js's bin, frameScan.js's sheet, bakeLoops.js's frame. */
const NAMES = ['packer', 'frameScan', 'bake'];
/** The most pages the kernels' memory import takes (wasm/modules.json maxMemoryPages). */
const MAX_PAGES = 32768;
const PAGE_BYTES = 65536;

/** @type {WebAssembly.Module | Promise<WebAssembly.Module | null> | (() => Promise<WebAssembly.Module | null>) | null} */
let source = null;
/** How many builds use them now. */
let users = 0;
/** @type {Promise<Record<string, AtlasKernel>> | null} */
let making = null;
/** @type {Record<string, AtlasKernel> | null} */
let kernels = null;

/** A kernel's exports on its memory, which grows. */
class AtlasKernel {
  /** @param {WebAssembly.Exports} exports @param {WebAssembly.Memory} memory */
  constructor(exports, memory) {
    this.exports = exports;
    this.memory = memory;
    /** Whose data the memory holds between calls (the packer whose bin it is), or null. */
    this.holds = null;
  }

  /** Its memory's buffer, at least `bytes` long: another one after it grew. */
  bufferOf(bytes) {
    const missing = bytes - this.memory.buffer.byteLength;
    if (missing > 0) this.memory.grow(Math.ceil(missing / PAGE_BYTES));
    return this.memory.buffer;
  }
}

async function makeKernels() {
  const module = await (typeof source === 'function' ? source() : source);
  if (!(module instanceof WebAssembly.Module)) throw new Error('The atlas needs engine.wasm, and this thread has none (it did not compile on the page)');
  return Object.fromEntries(await Promise.all(NAMES.map(async (name) => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: MAX_PAGES, shared: true });
    const { exports } = await WebAssembly.instantiate(module, { env: { memory } });
    return [name, new AtlasKernel(exports, memory)];
  })));
}

/** Says where this thread's kernels come from: engine.wasm's module, a promise of it, or what makes one when asked. */
export function atlasKernelsFrom(module) {
  source = module;
}

/** Makes this thread's kernels unless a build has them; each call is answered by one of releaseAtlasKernels. */
export async function takeAtlasKernels() {
  users++;
  making ??= makeKernels();
  try {
    kernels = await making;
  } catch (error) {
    releaseAtlasKernels();
    throw error;
  }
}

/** A build is done with them: after the last one their memories go. */
export function releaseAtlasKernels() {
  if (--users === 0) making = kernels = null;
}

/** @param {string} name one of NAMES */
export function atlasKernel(name) {
  if (kernels === null) throw new Error(`The atlas's ${name} kernel is not there (await takeAtlasKernels() first)`);
  return kernels[name];
}
