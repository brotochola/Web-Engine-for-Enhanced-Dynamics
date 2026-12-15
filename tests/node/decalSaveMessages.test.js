// DX-GPUDECALS: the Pixi worker's side of a save and a load of the floor's decals (render/pixi/decalSaveMessages.js):
// a readback and an upload asked by the page, answered with what the pages of tiles give.
import test from 'node:test';
import assert from 'node:assert/strict';

import { onDecalSaveMessage } from '../../src/render/pixi/decalSaveMessages.js';

/** A Pixi worker as the messages see it: its pages (or none) and the port its replies leave by. */
function fakeWorker(decalPages) {
  const posted = [];
  return {
    worker: { decalPages, self: { postMessage: (message, transfer) => posted.push({ message, transfer }) } },
    posted,
  };
}

const flush = () => new Promise((r) => setImmediate(r));

test('every other message is left alone, at once', () => {
  const { worker, posted } = fakeWorker({
    readTiles: () => assert.fail('not a readback'),
    writeTiles: () => assert.fail('not an upload'),
  });
  for (const msg of ['setLayerContent', 'resize', 'decalReadbackDone', 'decalUploadDone', 'decal', '']) {
    assert.equal(onDecalSaveMessage(worker, { msg }), false, msg);
  }
  assert.deepEqual(posted, []);
});

test('a readback replies with the tiles the pages read, their buffers moved, under the request\'s id', async () => {
  const indices = Uint32Array.of(3, 9);
  const bytes = new Uint8Array(8).fill(7);
  const { worker, posted } = fakeWorker({ readTiles: async () => ({ indices, bytes }) });
  assert.equal(onDecalSaveMessage(worker, { msg: 'decalReadback', id: 41 }), true);
  assert.equal(posted.length, 0, 'the reply comes when the pages have read');
  await flush();
  assert.equal(posted.length, 1);
  const { message, transfer } = posted[0];
  assert.equal(message.msg, 'decalReadbackDone');
  assert.equal(message.id, 41);
  assert.equal(message.error, undefined);
  assert.deepEqual([...message.indices], [3, 9]);
  assert.ok(message.bytes instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(message.bytes)], [...bytes]);
  assert.deepEqual(transfer, [message.indices.buffer, message.bytes], 'both buffers go with the message, none is copied');
  assert.equal(message.indices, indices, 'the pages\' own arrays when they cover their buffers');
});

test('a readback of views into larger buffers (or shared ones) sends copies of just the tiles', async () => {
  const backing = new Uint8Array(32).map((_, i) => i);
  const indices = new Uint32Array(new ArrayBuffer(16), 4, 1);
  indices[0] = 5;
  const { worker, posted } = fakeWorker({ readTiles: async () => ({ indices, bytes: backing.subarray(8, 16) }) });
  onDecalSaveMessage(worker, { msg: 'decalReadback', id: 1 });
  await flush();
  const { message, transfer } = posted[0];
  assert.deepEqual([...message.indices], [5]);
  assert.equal(message.indices.buffer.byteLength, 4);
  assert.deepEqual([...new Uint8Array(message.bytes)], [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(message.bytes.byteLength, 8);
  assert.equal(backing.buffer.byteLength, 32, 'the pages\' memory was not given away');
  assert.equal(transfer.length, 2);

  const shared = new Uint8Array(new SharedArrayBuffer(8)).fill(2);
  const second = fakeWorker({ readTiles: async () => ({ indices: Uint32Array.of(0), bytes: shared }) });
  onDecalSaveMessage(second.worker, { msg: 'decalReadback', id: 2 });
  await flush();
  assert.deepEqual([...new Uint8Array(second.posted[0].message.bytes)], [2, 2, 2, 2, 2, 2, 2, 2]);
  assert.ok(second.posted[0].message.bytes instanceof ArrayBuffer, 'a shared buffer cannot be moved: its copy is sent');
});

test('with decals off, no pages or an empty floor a readback is empty', async () => {
  for (const decalPages of [null, undefined, { readTiles: async () => ({ indices: new Uint32Array(0), bytes: new Uint8Array(0) }) }, { readTiles: async () => null }]) {
    const { worker, posted } = fakeWorker(decalPages);
    assert.equal(onDecalSaveMessage(worker, { msg: 'decalReadback', id: 9 }), true);
    await flush();
    assert.equal(posted.length, 1);
    const { message, transfer } = posted[0];
    assert.equal(message.msg, 'decalReadbackDone');
    assert.equal(message.id, 9);
    assert.equal(message.indices.length, 0);
    assert.equal(message.bytes.byteLength, 0);
    assert.equal(message.error, undefined);
    assert.deepEqual(transfer, []);
  }
});

test('a readback that fails replies with the error, and nothing else', async () => {
  const { worker, posted } = fakeWorker({
    readTiles: async () => {
      throw new Error('mapAsync failed');
    },
  });
  onDecalSaveMessage(worker, { msg: 'decalReadback', id: 5 });
  await flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].message.error, 'mapAsync failed');
  assert.equal(posted[0].message.id, 5);
  assert.equal(posted[0].message.indices.length, 0);

  // A pages object that throws at once (not as a rejection) is the same.
  const sync = fakeWorker({
    readTiles() {
      throw new Error('no context');
    },
  });
  onDecalSaveMessage(sync.worker, { msg: 'decalReadback', id: 6 });
  await flush();
  assert.equal(sync.posted[0].message.error, 'no context');
});

test('an upload hands the pages its tiles as bytes and replies with how many they restored', async () => {
  const calls = [];
  const { worker, posted } = fakeWorker({
    writeTiles: (indices, bytes) => {
      calls.push({ indices, bytes });
      return indices.length;
    },
  });
  const bytes = new Uint8Array(12).map((_, i) => i).buffer;
  assert.equal(onDecalSaveMessage(worker, { msg: 'decalUpload', id: 77, indices: Uint32Array.of(4, 8, 12), bytes }), true);
  await flush();
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0].indices], [4, 8, 12]);
  assert.ok(calls[0].bytes instanceof Uint8Array);
  assert.equal(calls[0].bytes.buffer, bytes, 'the sent buffer itself, no copy');
  assert.deepEqual(posted.map((p) => p.message), [{ msg: 'decalUploadDone', id: 77, restored: 3 }]);
});

test('an upload waits for pages whose writeTiles is async, and replies with what they restored', async () => {
  const { worker, posted } = fakeWorker({ writeTiles: async () => 2 });
  onDecalSaveMessage(worker, { msg: 'decalUpload', id: 3, indices: Uint32Array.of(1, 2, 3), bytes: new ArrayBuffer(3) });
  assert.equal(posted.length, 0);
  await flush();
  assert.equal(posted[0].message.restored, 2, 'the pages may restore fewer than they were sent');
});

test('an upload with decals off, no pages or no tiles restores none; one that fails replies with the error', async () => {
  for (const decalPages of [null, { writeTiles: () => assert.fail('nothing to write') }]) {
    const { worker, posted } = fakeWorker(decalPages);
    const indices = decalPages === null ? Uint32Array.of(1) : new Uint32Array(0);
    onDecalSaveMessage(worker, { msg: 'decalUpload', id: 8, indices, bytes: new ArrayBuffer(indices.length * 4) });
    await flush();
    assert.deepEqual(posted.map((p) => p.message), [{ msg: 'decalUploadDone', id: 8, restored: 0 }]);
  }
  const { worker, posted } = fakeWorker({
    writeTiles: () => {
      throw new Error('no slot left');
    },
  });
  onDecalSaveMessage(worker, { msg: 'decalUpload', id: 4, indices: Uint32Array.of(1), bytes: new ArrayBuffer(4) });
  await flush();
  assert.deepEqual(posted.map((p) => p.message), [{ msg: 'decalUploadDone', id: 4, restored: 0, error: 'no slot left' }]);
});
