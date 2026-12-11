/**
 * Kernel (W15) in Chrome: the physics worker's publishPose and snapshotPrevPose, weedjsPost.js's own against
 * wasm/test/posePublish.c's walk over a bit a slot (chromeKernel.mjs imports this; posePublishWorker.js does the work, in a
 * worker, as the product's). Two reader workers read every published buffer whole before the next frame.
 *
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/posePublishKernel.mjs [--args '{"only":"boids"}'] [--output path]
 *   --args '{"check":1}': compares the published bits alone, nothing timed.
 */
export function run(args = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./posePublishWorker.js', import.meta.url));
    worker.onmessage = (e) => {
      worker.terminate();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    worker.onerror = (e) => reject(new Error(`${e.filename}:${e.lineno} ${e.message}`));
    worker.postMessage(args);
  });
}
