// E-601: the piece tables (src/core/pieceTables.js): a character's layers without repeats, the scene's characters sharing what
// is equal between them in one SharedArrayBuffer, and what they draw unchanged by it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PLACE_FLOATS, PieceLayers, PlaceTable, sharePieceTables } from '../../src/core/pieceTables.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import { emitAdobeTablesBytes } from '../../src/workers/preRenderEmitClient.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { layerOf, pieceTablesOf } from '../helpers/pieceLayers.mjs';

/** Every layer each step of an asset draws. */
function drawn(asset) {
  return Array.from(asset.framePieceStart, (first, s) =>
    Array.from({ length: asset.framePieceCount[s] }, (_, j) => layerOf(asset, first + j)));
}

test('a placement is kept once, and -0 is 0', () => {
  const table = new PlaceTable();
  const places = Array.from({ length: 2000 }, (_, i) => [i % 700, -(i % 5) / 3, 1, 0, 1, 1, 1]);
  const at = places.map((p) => table.indexOf(...p));
  assert.equal(table.count, new Set(places.map(String)).size);
  const floats = table.floats();
  assert.equal(floats.length, table.count * PLACE_FLOATS);
  places.forEach((p, i) => assert.deepEqual([...floats.subarray(at[i] * PLACE_FLOATS, (at[i] + 1) * PLACE_FLOATS)], p.map((v) => Math.fround(v) + 0)));
  assert.equal(table.indexOf(0, 0, 1, 0, 1, 1, 1), table.indexOf(-0, -0, 1, -0, 1, 1, 1));
});

test('a run of layers like an earlier one is dropped: a held frame costs nothing', () => {
  const layers = new PieceLayers();
  const frame = (shift) => {
    const start = layers.count;
    for (let k = 0; k < 3; k++) layers.add(layers.pieceOf(`part${k}`, 0.5, 0.5), k + shift, 0, 1, 0, 1, 1, 1);
    return layers.closeRun(start);
  };
  assert.deepEqual([frame(0), frame(1), frame(0), frame(1), frame(2)], [0, 3, 0, 3, 6]);
  assert.equal(layers.count, 9);
  assert.deepEqual(layers.tables().pieceSpriteNames, ['part0', 'part1', 'part2']);
});

test('the same picture about two anchors is two pieces', () => {
  const t = pieceTablesOf(3, (p) => ({ texture: 7, anchorX: p === 2 ? 0.25 : 0.5 }));
  assert.deepEqual([...t.layerPiece], [0, 0, 1]);
  assert.deepEqual([...t.pieceAnchor], [0.5, 0.5, 0.25, 0.5]);
});

test('characters of one generator: every array in one shared buffer, the equal ones once, the same layers drawn', async () => {
  const doc = await lpcFixtureDoc();
  const before = ['a', 'b', 'c'].map((name) => drawn(lpcPieceAsset(name, doc)));
  const assets = ['a', 'b', 'c'].map((name) => lpcPieceAsset(name, doc));
  // One of them places a layer where the others do not.
  assets[1].places = assets[1].places.slice();
  assets[1].places[0] += 1000;
  before[1] = drawn(assets[1]);

  sharePieceTables(assets);
  const { buffer } = assets[0].places;
  assert.ok(buffer instanceof SharedArrayBuffer);
  for (const asset of assets) {
    for (const view of Object.values(asset)) if (ArrayBuffer.isView(view)) assert.equal(view.buffer, buffer);
  }
  assert.deepEqual(assets.map(drawn), before);
  for (const field of ['places', 'layerPiece', 'clipTiming', 'lut', 'stepTime', 'framePoints', 'clipNames', 'clipNameToId']) {
    assert.equal(assets[0][field], assets[2][field], field);
    assert.equal(assets[0][field], assets[1][field], field);
  }
  assert.notEqual(assets[0].pieceTextureId, assets[2].pieceTextureId, 'their pictures are their own');
  assets[0].pieceTextureId[0] = 5;
  assert.equal(assets[2].pieceTextureId[0], 0);
});

test('a worker gets references: a clone of the registry keeps the one buffer and the shared arrays', async () => {
  const doc = await lpcFixtureDoc();
  const compiled = { a: lpcPieceAsset('a', doc), b: lpcPieceAsset('b', doc) };
  sharePieceTables(Object.values(compiled));
  AdobeAnimRegistry.clearForSceneUnload();
  for (const [name, asset] of Object.entries(compiled)) AdobeAnimRegistry.register(name, asset);
  const { assets } = structuredClone(AdobeAnimRegistry.serialize());
  assert.equal(assets.a.lut, assets.b.lut);
  const a = compiled.a.framePieceStart;
  a[0] += 1;
  assert.equal(assets.a.framePieceStart[0], a[0], 'the same memory');
  a[0] -= 1;
  // What is equal is laid once in the emit's tables and the clip table too.
  const apart = [lpcPieceAsset('a', doc), lpcPieceAsset('b', doc)];
  const each = emitAdobeTablesBytes([apart[0]]);
  assert.equal(emitAdobeTablesBytes(apart), 2 * each);
  assert.ok(emitAdobeTablesBytes([assets.a, assets.b]) < 1.2 * each);
  assert.ok(packAnimClips([], [], null, [null, assets.a, assets.b]).data.length < packAnimClips([], [], null, [null, ...apart]).data.length);
  AdobeAnimRegistry.clearForSceneUnload();
});

test('no characters: nothing to share', () => assert.doesNotThrow(() => sharePieceTables([])));
