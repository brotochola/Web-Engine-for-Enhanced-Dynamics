/**
 * DX-GPUDECALS: the Pixi worker's side of a save and a load of the floor's decals (Decal.packSnapshot / applySnapshot on
 * the page). The tiles live on the GPU only, in the pages of tiles (decalPages.js), so the page asks this worker for
 * them:
 *
 *   page -> { msg: 'decalReadback', id }
 *   worker -> { msg: 'decalReadbackDone', id, indices: Uint32Array, bytes: ArrayBuffer, error? }
 *
 * `indices` names the tiles read (tx + ty * tilesX) and `bytes` holds them back to back, premultiplied RGBA8, tilePx^2 * 4
 * bytes each, the empty tiles (every alpha 0) left out; both are moved, not copied.
 *
 *   page -> { msg: 'decalUpload', id, indices: Uint32Array, bytes: ArrayBuffer }
 *   worker -> { msg: 'decalUploadDone', id, restored, error? }
 *
 * The tiles are given slots in the pages and uploaded before this worker's next drain of the stamp ring and its next
 * draw. With decals off, or no pages, a readback is empty and an upload restores none.
 *
 * What it needs of `worker.decalPages` (DecalPages): `readTiles()`, resolving { indices: Uint32Array, bytes: Uint8Array },
 * and `writeTiles(indices, bytes)`, returning (or resolving) the number of tiles it restored. A save and a load happen with
 * the worker paused (the page stops every worker around them), so neither may wait for a frame of this worker's.
 */

/**
 * The view's own buffer when a message can move it as it is (the view covers all of an ArrayBuffer that is not shared),
 * else a view of a copy that can be moved.
 * @template {Uint8Array|Uint32Array} T
 * @param {T} view
 * @returns {T}
 */
function movable(view) {
  const buffer = view.buffer;
  if (buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === buffer.byteLength) return view;
  return /** @type {T} */ (view.slice());
}

/** @param {unknown} err */
function messageOf(err) {
  return String(err instanceof Error ? err.message : err);
}

/**
 * The page asked for the floor's tiles: read them back from the pages and reply. Never throws: a failure is the reply's
 * `error`, which the page's save turns into a warning and a save without decals.
 * @param {{ decalPages?: { readTiles(): Promise<{ indices: Uint32Array, bytes: Uint8Array }> }|null, self: { postMessage(message: object, transfer?: Transferable[]): void } }} worker
 * @param {number|undefined} id
 */
async function readBack(worker, id) {
  let reply;
  let transfer = [];
  try {
    const pages = worker.decalPages;
    const read = pages ? await pages.readTiles() : null;
    if (read && read.indices.length > 0) {
      const indices = movable(read.indices);
      const bytes = movable(read.bytes);
      reply = { msg: 'decalReadbackDone', id, indices, bytes: bytes.buffer };
      transfer = [indices.buffer, bytes.buffer];
    } else {
      reply = { msg: 'decalReadbackDone', id, indices: new Uint32Array(0), bytes: new ArrayBuffer(0) };
    }
  } catch (err) {
    reply = { msg: 'decalReadbackDone', id, indices: new Uint32Array(0), bytes: new ArrayBuffer(0), error: messageOf(err) };
    transfer = [];
  }
  worker.self.postMessage(reply, transfer);
}

/**
 * The page sent tiles of a save to put on the floor: give them slots in the pages, upload them, and reply.
 * @param {{ decalPages?: { writeTiles(indices: Uint32Array, bytes: Uint8Array): number|Promise<number> }|null, self: { postMessage(message: object, transfer?: Transferable[]): void } }} worker
 * @param {{ id: number, indices: Uint32Array, bytes: ArrayBuffer|Uint8Array }} data
 */
async function upload(worker, data) {
  const reply = { msg: 'decalUploadDone', id: data.id, restored: 0 };
  try {
    const pages = worker.decalPages;
    const indices = data.indices;
    if (pages && indices && indices.length > 0) {
      const bytes = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes);
      reply.restored = (await pages.writeTiles(indices, bytes)) | 0;
    }
  } catch (err) {
    reply.restored = 0;
    reply.error = messageOf(err);
  }
  worker.self.postMessage(reply);
}

/**
 * Called first by the Pixi worker's handleCustomMessage for every message the page sends it.
 * @param {any} worker the Pixi worker (its decalPages, and self to reply with)
 * @param {{ msg: string, id?: number }} data
 * @returns {boolean} true when the message was a decal save message and is handled here (its reply comes later)
 */
export function onDecalSaveMessage(worker, data) {
  const msg = data.msg;
  if (msg === 'decalReadback') {
    readBack(worker, data.id);
    return true;
  }
  if (msg === 'decalUpload') {
    upload(worker, data);
    return true;
  }
  return false;
}
