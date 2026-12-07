// SST-11: the tilemap worker, a short-lived module worker the page starts for each tilemap a scene declares
// (src/core/tileMapLoad.js), so a big Tiled JSON (Predator's is 1.5 MB, carScene's 16 MB) is parsed and its tile layers
// copied into their SharedArrayBuffer off the page's main thread. One job, the asset workers' protocol
// (src/core/assetWorkerClient.js):
//   { id, job: 'tilemap', bytes: ArrayBuffer, tilemapId, index, what, url }
//     → { id, ok: true, result: { sab, meta }, marks } or { id, ok: false, error, marks }
// DX-FLOORNORMALS, a second job for a tilemap that brings maps (floorNormals.js tilesetNormalPageFromBlobs):
//   { id, job: 'tilemapNormals', name, color: Blob, normalMap: Blob|null, heightMap: Blob|null, maxHeight, tileWidth, tileHeight }
//     → { id, ok: true, result: { width, height, data }, marks } (data's buffer transferred)
// and a third for a tiling or static layer whose config brings maps (floorNormals.js pictureNormalPageFromBlobs), the
// same answer:
//   { id, job: 'pictureNormals', name, color: Blob, normalMap: Blob|null, heightMap: Blob|null, maxHeight, wrap }

import { TileMap, tiledFromBytes } from '../core/tileMap.js';
import { loadMark, takeLoadMarks } from '../util/loadMarks.js';
import { pictureNormalPageFromBlobs, tilesetNormalPageFromBlobs } from '../render/floorNormals.js';

/**
 * Parse a tilemap's JSON and lay its tile layers out (TileMap.buffersFromTiled).
 * @param {{ bytes: ArrayBuffer, tilemapId: string, index: number, what: string, url: string }} msg
 * @returns {{ sab: SharedArrayBuffer, meta: object }}
 */
export function tilemapJob(msg) {
  const tiled = tiledFromBytes(msg.bytes, msg.what, msg.url);
  loadMark('tilemap parsed');
  const out = TileMap.buffersFromTiled(tiled, msg.tilemapId, msg.index | 0);
  loadMark('tilemap laid out');
  return out;
}

/**
 * DX-FLOORNORMALS: a tileset's normal page ('tilemapNormals') or a layer picture's ('pictureNormals'), its answer (a
 * promise: its pictures decode first).
 * @param {object} msg
 */
export async function runTilemapNormalsMessage(msg) {
  try {
    const result = msg.job === 'pictureNormals' ? await pictureNormalPageFromBlobs(msg) : await tilesetNormalPageFromBlobs(msg);
    loadMark('tilemap normals made');
    return { id: msg.id, ok: true, result, marks: takeLoadMarks() };
  } catch (error) {
    return { id: msg?.id, ok: false, error: { message: error?.message ?? String(error), stack: error?.stack ?? '' }, marks: takeLoadMarks() };
  }
}

/** Answer one message. */
export function runTilemapMessage(msg) {
  try {
    if (msg?.job !== 'tilemap') throw new Error(`tilemap worker: no job "${msg?.job}"`);
    return { id: msg.id, ok: true, result: tilemapJob(msg), marks: takeLoadMarks() };
  } catch (error) {
    return { id: msg?.id, ok: false, error: { message: error?.message ?? String(error), stack: error?.stack ?? '' }, marks: takeLoadMarks() };
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof WorkerGlobalScope !== 'undefined') {
  loadMark('tilemap worker modules');
  self.onmessage = (e) => {
    if (e.data?.job !== 'tilemapNormals' && e.data?.job !== 'pictureNormals') {
      self.postMessage(runTilemapMessage(e.data));
      return;
    }
    runTilemapNormalsMessage(e.data).then((answer) => self.postMessage(answer, answer.ok ? [answer.result.data.buffer] : []));
  };
}
