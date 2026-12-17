// The physics worker's entry. Box2D's glue (box2dWasm.js) is an ES module that webpack never sees: it is imported by
// URL, natively, at once and beside the host's own code (physicsHost.js and what it imports), so the glue's fetch does
// not wait for the host's. From source this file runs as a module worker and the glue sits beside it; in the file mode
// (buildBundle.js --files) webpack's copy of this file runs as a classic worker, the glue and its wasm beside it; in
// the single-file bundle the bundle puts the glue's text and the gzipped wasm in front of this script
// (__weedBox2dGlue, __weedBox2dWasm), and the glue runs from a blob of its text. Box2D's pthreads start from the glue's
// own URL (the fork's wasm/weed_post.js) and run the glue alone, never this file.
//
// Messages that come before the host is in are held and handed to it in order.

const marks = ['worker origin', performance.timeOrigin, 'entry evaluated', performance.timeOrigin + performance.now()];
const held = [];
function hold(event) {
  held.push(event);
}
self.addEventListener('message', hold);

/** The glue's default export (createBox2dModule), imported from its text (the bundle) or from beside this script. */
function importBox2dGlue() {
  const text = self.__weedBox2dGlue;
  const url = typeof text === 'string'
    ? URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
    : new URL(`box2dWasm.js${self.location.search}`, self.location.href).href;
  return import(/* webpackIgnore: true */ url).then((glue) => glue.default);
}

/** The Module's settings the bundle needs: its wasm comes from the gzipped bytes in front of this script. */
function moduleSettings() {
  const gzipB64 = self.__weedBox2dWasm;
  if (typeof gzipB64 !== 'string') return {};
  return {
    instantiateWasm(imports, receiveInstance) {
      const binary = atob(gzipB64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      new Response(stream)
        .arrayBuffer()
        .then((wasm) => WebAssembly.instantiate(wasm, imports))
        .then((result) => receiveInstance(result.instance, result.module))
        // The scene shows it as the worker's error.
        .catch((error) => setTimeout(() => {
          throw error;
        }));
      return {};
    },
  };
}

const box2dFactory = importBox2dGlue();
import('./physicsHost.js').then(({ startPhysicsHost }) => {
  marks.push('host imported', performance.timeOrigin + performance.now());
  startPhysicsHost(box2dFactory, moduleSettings(), marks);
  self.removeEventListener('message', hold);
  for (const event of held) {
    self.dispatchEvent(new MessageEvent('message', { data: event.data, ports: [...event.ports] }));
  }
  held.length = 0;
});
