// SST-5: the atlas worker, a short-lived module worker the page starts while a scene loads (src/core/assetWorkerClient.js)
// so the atlas's pixel work leaves the page's main thread. It answers one message a job:
//   { id, job, ...args } → { id, early } (none or more), then { id, ok: true, result, marks, background } or
//   { id, ok: false, error, marks }
// where `marks` are its SST-0 load marks (the page files them under the worker 'atlas'), and `background` says it still
// works for that job after answering (SST-6: the atlas cache's write), then posts { id, backgroundDone: true, marks }.
// Before its jobs comes { engineWasm }: engine.wasm, compiled on the page, for the atlas's kernels (atlasKernels.js).
// Its imports stay few (no utils.js, no GameObject): a module worker evaluates its whole graph before its first message.

import { decalTextureBuffers, decalTexturesOfImages } from '../core/atlas/atlasFrames.js';
import { atlasKernelsFrom } from '../core/atlas/atlasKernels.js';
import { packAtlas } from '../core/atlas/atlasPackJob.js';
import { AtlasTables } from '../core/atlas/atlasTables.js';
import { loadMark, takeLoadMarks } from '../util/loadMarks.js';

const makeCanvas = (w, h) => new OffscreenCanvas(w, h);

/**
 * The jobs, by name. Each takes the message and returns { result, transfer, background? }; `early` posts what it knows
 * before it is done.
 * @type {Record<string, (msg: object, early: (value: object) => void) => Promise<{ result: object, transfer: Transferable[],
 *   background?: Promise<void> | null }>>}
 */
const JOBS = {
  /**
   * A baked atlas's decal textures, read from its pictures.
   * msg: { images: Blob[], atlas: object (AtlasTables' data) }
   */
  async decals(msg) {
    const images = await Promise.all(msg.images.map((image) => createImageBitmap(image)));
    const result = decalTexturesOfImages(images, new AtlasTables(msg.atlas), makeCanvas);
    for (const image of images) image.close();
    loadMark('atlas worker read');
    return { result, transfer: decalTextureBuffers(result) };
  },

  /**
   * A scene's atlas: from the atlas cache (SST-6), else its characters compiled and its sources fetched, decoded, packed and
   * drawn here (SST-5 steps 1-2), the decal textures read from it, the renderer's bitmaps made; a miss writes its cache
   * entry after answering. Early: the piece characters' tables.
   * msg: atlasPackJob.js packAtlas's, every URL absolute, the built-ins as ImageBitmaps
   */
  async pack(msg, early) {
    const { sources, options, builtins, cache } = msg;
    const { result, background } = await packAtlas({ sources, options, builtins, cache, makeCanvas }, early);
    for (const b of builtins) b.image.close?.();
    loadMark('atlas worker bitmaps');
    const transfer = [...result.imageBitmaps];
    if (result.mapsBitmap) transfer.push(result.mapsBitmap);
    if (result.decals) transfer.push(...decalTextureBuffers(result.decals));
    return { result: { ...result, atlas: result.atlas.data }, transfer, background };
  },
};

/**
 * Run one job message: what the worker posts back, what it transfers, and the work it goes on with after (null when
 * none).
 * @param {object} msg
 * @param {(message: object) => void} [post] posts a message before the last one
 * @returns {Promise<{ message: object, transfer: Transferable[], background: Promise<void> | null }>}
 */
export async function runAtlasJob(msg, post = () => {}) {
  const job = JOBS[msg?.job];
  try {
    if (!job) throw new Error(`atlas worker: no job "${msg?.job}"`);
    const { result, transfer, background = null } = await job(msg, (early) => post({ id: msg.id, early }));
    return { message: { id: msg.id, ok: true, result, marks: takeLoadMarks(), background: background !== null }, transfer, background };
  } catch (error) {
    return {
      message: { id: msg?.id, ok: false, error: { message: error?.message ?? String(error), stack: error?.stack ?? '' }, marks: takeLoadMarks() },
      transfer: [],
      background: null,
    };
  }
}

// In a worker: answer each message. Node's tests import this module and call runAtlasJob themselves.
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof WorkerGlobalScope !== 'undefined') {
  loadMark('atlas worker modules');
  // Jobs posted while the module loaded wait in the worker's queue until this is set. A module that fails to load fires
  // the Worker's error event on the page instead, which then does the job itself.
  let takeEngineWasm;
  atlasKernelsFrom(new Promise((resolve) => { takeEngineWasm = resolve; }));
  self.onmessage = async (e) => {
    if (e.data.engineWasm !== undefined) {
      takeEngineWasm(e.data.engineWasm);
      return;
    }
    const { message, transfer, background } = await runAtlasJob(e.data, (early) => self.postMessage(early));
    self.postMessage(message, transfer);
    if (background) {
      await background;
      self.postMessage({ id: message.id, backgroundDone: true, marks: takeLoadMarks() });
    }
  };
}
