// A Pixi worker's end of a decal save, for the saves' tests (DX-GPUDECALS): a handle the page's Decal.packSnapshot /
// applySnapshot talk to as to scene.workers.renderer, answered by the shipped onDecalSaveMessage over fake pages of
// tiles. Every message is cloned as postMessage clones it (a transfer list moves its buffers), and a reply comes back on
// a later turn of the loop, as a worker's would.

import { onDecalSaveMessage } from '../../src/render/pixi/decalSaveMessages.js';

/**
 * @param {{ tilePixelSize: number, tiles?: Map<number, Uint8Array>, mute?: boolean, readError?: string }} opts
 *   tiles: the floor's tiles by index (premultiplied RGBA8, tilePixelSize^2 * 4 bytes each); mute: never answers;
 *   readError: the pages' readback fails with this text
 */
export function fakeDecalRenderer({ tilePixelSize, tiles = new Map(), mute = false, readError = '' }) {
  const bytesPerTile = tilePixelSize * tilePixelSize * 4;
  const listeners = new Set();
  /** Every message the page posted, as the worker received it. */
  const received = [];
  /** Every reply the worker posted, as the page received it. */
  const replies = [];
  const state = { tiles, reads: 0, writes: 0 };

  const decalPages = {
    // The empty tiles (every alpha 0) are left out, as the pages' readTiles does.
    async readTiles() {
      state.reads++;
      if (readError) throw new Error(readError);
      const used = [...tiles.keys()].filter((i) => hasContent(tiles.get(i))).sort((a, b) => a - b);
      const bytes = new Uint8Array(used.length * bytesPerTile);
      used.forEach((i, k) => bytes.set(tiles.get(i), k * bytesPerTile));
      return { indices: Uint32Array.from(used), bytes };
    },
    async writeTiles(indices, bytes) {
      state.writes++;
      if (bytes.byteLength !== indices.length * bytesPerTile) throw new Error('the upload is not whole tiles');
      for (let k = 0; k < indices.length; k++) tiles.set(indices[k], bytes.slice(k * bytesPerTile, (k + 1) * bytesPerTile));
      return indices.length;
    },
  };
  const worker = {
    decalPages,
    self: {
      postMessage(message, transfer) {
        const data = transfer && transfer.length ? structuredClone(message, { transfer }) : structuredClone(message);
        replies.push(data);
        setImmediate(() => {
          for (const fn of [...listeners]) fn({ data });
        });
      },
    },
  };

  const port = {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(message, transfer) {
      const data = transfer && transfer.length ? structuredClone(message, { transfer }) : structuredClone(message);
      received.push(data);
      if (mute) return;
      setImmediate(() => {
        if (!onDecalSaveMessage(worker, data)) throw new Error(`not a decal save message: ${data.msg}`);
      });
    },
    get listenerCount() {
      return listeners.size;
    },
  };
  return { port, worker, state, received, replies, decalPages };
}

function hasContent(tile) {
  for (let i = 3; i < tile.length; i += 4) if (tile[i] !== 0) return true;
  return false;
}
