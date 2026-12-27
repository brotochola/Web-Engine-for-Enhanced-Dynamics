/**
 * A worker's kind as today's tools name it, read from what a revision wrote: a bench report, a trace, frame clock
 * samples, a saved measure. The misc worker was the particle worker until v0.20 (its kind and frame clock slot
 * 'particle', its file particleWorker.js, its global self.particleWorker): a side measured on such a revision pairs with
 * today's under 'misc'.
 */
const OLD_KINDS = Object.freeze({ particle: 'misc' });

/** `kind` as today's revision names it (the same string for every kind that was not renamed). */
export function workerKind(kind) {
  return Object.hasOwn(OLD_KINDS, kind) ? OLD_KINDS[kind] : kind;
}

/**
 * The file each worker the engine starts begins at, and its kind. workerKinds.test.js holds this against src/: a new
 * worker that is not here would be read as another one.
 */
export const KIND_OF_ENTRY = Object.freeze({
  '/src/workers/logicWorker.js': 'logic',
  '/src/workers/spatialWorker.js': 'spatial',
  '/src/workers/preRenderWorker.js': 'preRender',
  '/src/workers/lightingWorker.js': 'lighting',
  '/src/workers/pixiWorker.js': 'pixi',
  '/src/workers/miscWorker.js': 'misc',
  '/src/workers/particleWorker.js': 'misc',
  '/src/workers/customWorkerHost.js': 'custom',
  '/src/workers/tilemapWorker.js': 'tilemap',
  '/src/workers/atlasWorker.js': 'atlas',
  '/src/box2d/physicsWorker.js': 'physics',
  // Box2D's own threads, and physics in a revision before its module worker.
  '/src/box2d/box2dWasm.js': 'physics',
  '/src/box2d/physicsHost.js': 'physics',
  '/src/box2d/weedjsPost.js': 'physics',
});

/** The kind of the worker that loaded `urls` (paths from the server's root), by its entry file; null when none of them is one. */
export function kindOfUrls(urls) {
  for (const url of urls) if (Object.hasOwn(KIND_OF_ENTRY, url)) return KIND_OF_ENTRY[url];
  return null;
}
