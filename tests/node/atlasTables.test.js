// E-602: the atlas's tables (src/core/atlas/atlasTables.js) from the packer's json and back (atlasJson.js), by name and by
// number, and N-567: the file that holds them and the characters' (atlasFile.js, src/util/typedTree.js).
import test from 'node:test';
import assert from 'node:assert/strict';

import { atlasJsonOf } from '../../src/core/atlas/atlasJson.js';
import { ATLAS_FILE_VERSION, decodeAtlasFile, encodeAtlasFile } from '../../src/core/atlas/atlasFile.js';
import { AtlasTables } from '../../src/core/atlas/atlasTables.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { sharePieceTables } from '../../src/core/pieceTables.js';
import { FOOTPRINT_TEXELS, FRAME_GLOW, FRAME_SOFT } from '../../src/render/frameBase.js';
import { LATHE_PROFILE_FLOATS } from '../../src/render/latheProfile.js';
import { decodeTree, encodeTree, shareTree, treeFileVersion } from '../../src/util/typedTree.js';
import { atlasTablesOf } from '../helpers/atlas.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

/** A frame's whole json entry, as the packer writes it. */
const entry = (x, y, w, h, extra = {}) => ({
  frame: { x, y, w, h }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w, h }, sourceSize: { w, h }, ...extra,
});

/** The packer's json of an atlas with one of each thing a frame and a sheet may say. The sheets' names share their start. */
function packedJson() {
  return {
    frames: {
      _empty: entry(0, 0, 1, 1, { base: { texels: 0, solidTexels: 0 } }),
      rock: entry(2, 0, 20, 10, { base: { cx: 10, rx: 4, ry: 2.5, texels: 1, solidTexels: 90, solidRect: [1, 1, 9, 10] } }),
      _lightHalo: entry(0, 12, 8, 8, { unshaded: true, base: { texels: FRAME_SOFT | FRAME_GLOW, solidTexels: 0 } }),
      car_0: entry(30, 0, 12, 8, {
        trimmed: true, spriteSourceSize: { x: 2, y: 3, w: 12, h: 8 }, sourceSize: { w: 16, h: 16 }, maps: { x: 40, y: 6, heights: true },
        base: { contact: 7.5, heightPerRow: 0.25, artFloor: 0.5, card: true, texels: 0, solidTexels: 96, solidRect: [0, 0, 12, 8] },
        footprint: [[-4, -2], [4, -2], [4, 2], [-4, 2]],
      }),
      car_1: entry(30, 10, 12, 8, { maps: { x: 60, y: 6, relief: true }, base: { contact: 7.5, heightPerRow: -1, card: true, mapless: true } }),
      car_red_0: entry(4, 4, 6, 6, { page: 1 }),
      hero_head: entry(10, 4, 5, 5, { page: 1, lathe: Array.from({ length: LATHE_PROFILE_FLOATS }, (_, k) => k / 2) }),
    },
    animations: {
      _empty: ['_empty'], rock: ['rock'], car_none: [], car_drive: ['car_0', 'car_1'], car_red_drive: ['car_red_0'], _lightHalo: ['_lightHalo'], hero_head: ['hero_head'],
    },
    meta: {
      format: 'RGBA8888', size: { w: 64, h: 32 }, pages: [{ w: 64, h: 32 }, { w: 32, h: 32 }], scale: 1,
      proxySheets: {
        car: {
          isProxy: true, targetSheet: 'bigAtlas', prefix: 'car_',
          animations: { none: { index: 0, prefixedName: 'car_none' }, drive: { index: 1, prefixedName: 'car_drive' } },
          indexToName: { 0: 'none', 1: 'drive' }, directionsSpec: { drive: { count: 8 } }, artCamera: { floorScaleY: 0.5, heightScaleY: 0.8 },
        },
        car_red: { isProxy: true, targetSheet: 'bigAtlas', prefix: 'car_red_', animations: { drive: { index: 0, prefixedName: 'car_red_drive' } }, indexToName: { 0: 'drive' } },
        hero: { isProxy: true, targetSheet: 'bigAtlas', prefix: 'hero_', animations: { head: { index: 0, prefixedName: 'hero_head' } }, indexToName: { 0: 'head' }, pieces: true },
      },
      individualTextures: ['rock'], maps: true, mapsSize: { w: 80, h: 20 }, mapsFormat: 'normalOnly', unshaded: true,
    },
  };
}

test('an atlas as tables and told by name, and back: every frame, animation and sheet as it was', () => {
  const json = packedJson();
  const atlas = atlasTablesOf(json);
  assert.deepEqual(atlasJsonOf(atlas), json);
  assert.deepEqual(atlasTablesOf(atlasJsonOf(atlas)).data, atlas.data, 'and the tables again');
  const { buffer } = atlas.rect;
  assert.ok(buffer instanceof SharedArrayBuffer);
  for (const value of Object.values(atlas.data)) if (ArrayBuffer.isView(value)) assert.equal(value.buffer, buffer, 'every column in one shared buffer');
});

test('names: a sheet\'s animation by its own name and by the atlas\'s, and what is not there', () => {
  const atlas = atlasTablesOf(packedJson());
  const car = atlas.sheetOf('car');
  const red = atlas.sheetOf('car_red');
  assert.deepEqual([atlas.indexIn(car, 'none'), atlas.indexIn(car, 'drive'), atlas.indexIn(car, 'fly')], [0, 1, -1]);
  assert.equal(atlas.globalOf(car, 1), atlas.animationOf('car_drive'));
  assert.equal(atlas.nameIn(car, 1), 'drive');
  // Two sheets whose names share their start: each name is its own sheet's.
  assert.equal(atlas.animationOf('car_red_drive'), atlas.globalOf(red, 0));
  assert.equal(atlas.fullAnimationName(atlas.globalOf(red, 0)), 'car_red_drive');
  assert.equal(atlas.frameOf('car_red_0'), atlas.textureFrame[atlas.animationStart[atlas.animationOf('car_red_drive')]]);
  for (const [g, sheet, index] of [[atlas.animationOf('car_drive'), car, 1], [atlas.animationOf('car_none'), car, 0]]) {
    assert.deepEqual([atlas.animationSheet[g], atlas.indexInItsSheet(g)], [sheet, index]);
  }
  assert.deepEqual([atlas.sheetOf('bus'), atlas.animationOf('car_fly'), atlas.animationOf('nope'), atlas.frameOf('car_9')], [0, -1, -1, -1]);
  assert.equal(atlas.globalOf(car, 2), -1, 'past the sheet\'s animations');
  assert.deepEqual(atlas.ownAnimations(), { _empty: 0, rock: 1, _lightHalo: 5 });
  assert.equal(atlas.framesIn(atlas.animationOf('car_none')), 0);
  assert.equal(atlas.firstFrameSize(atlas.animationOf('car_none')), null);
  assert.deepEqual(atlas.firstFrameSize(atlas.animationOf('car_drive')), { w: 16, h: 16 }, 'before its trim');
});

test('a footprint\'s row holds its corners, and only a frame with one has a row', () => {
  const atlas = atlasTablesOf(packedJson());
  assert.equal(atlas.footprintRowOf(atlas.frameOf('car_0')), 0);
  assert.equal(atlas.footprintRowOf(atlas.frameOf('rock')), -1);
  assert.equal(atlas.footprintRows.length, FOOTPRINT_TEXELS * 4);
});

/** The gzipped file and the tables read back from it. */
async function throughFile(content) {
  const bytes = await encodeAtlasFile(content);
  return { bytes, read: await decodeAtlasFile(bytes.buffer, 'bigAtlas.bin') };
}

test('N-567: the atlas\'s file gives the tables and the characters back, the arrays they share once', async () => {
  const atlas = atlasTablesOf(packedJson());
  const doc = await lpcFixtureDoc();
  // As a scene holds them (pieceAssets.js): without the names that only the making of their sheets reads.
  const characters = Object.fromEntries(['a', 'b', 'c'].map((name) => {
    const { pieceSpriteNames, rectSprites, partSprites, frameNames, ...asset } = lpcPieceAsset(name, doc);
    return [name, asset];
  }));
  sharePieceTables(Object.values(characters));
  characters.b.pieceTextureId[0] = 7;
  const one = await encodeAtlasFile({ atlas, characters: { a: characters.a } });
  const { bytes, read } = await throughFile({ atlas, characters, images: ['bigAtlas.webp', 'bigAtlas-1.webp'], maps: 'bigAtlas_maps.png', declared: 'abc' });
  assert.ok(read.atlas instanceof AtlasTables);
  assert.deepEqual(read.atlas.data, atlas.data);
  assert.deepEqual(read.characters, characters);
  assert.deepEqual([read.images, read.maps, read.declared], [['bigAtlas.webp', 'bigAtlas-1.webp'], 'bigAtlas_maps.png', 'abc']);
  assert.equal(read.characters.a.places, read.characters.c.places, 'what the characters share is one array');
  assert.equal(read.characters.a.places.buffer, read.atlas.rect.buffer, 'in one buffer');
  assert.notEqual(read.characters.a.pieceTextureId, read.characters.b.pieceTextureId);
  assert.ok(bytes.length < 1.3 * one.length, `three characters of one generator: ${bytes.length} bytes against one's ${one.length}`);
  assert.equal(atlas.frameOf('rock'), 1, 'the atlas written is as it was');
});

test('a file of another version, or no atlas file at all, says what it is and how to bake it again', async () => {
  const { bytes } = await throughFile({ atlas: atlasTablesOf(packedJson()), characters: {} });
  new DataView(bytes.buffer).setUint32(4, 999, true);
  await assert.rejects(decodeAtlasFile(bytes.buffer, '/b.bin'), new RegExp(`/b\\.bin is a baked atlas of version 999; this engine reads version ${ATLAS_FILE_VERSION}\\. Bake it again`));
  await assert.rejects(decodeAtlasFile(new TextEncoder().encode('<!doctype html>').buffer, '/b.bin'), /\/b\.bin is no baked atlas/);
});

test('a tree of typed arrays: every kind of value, an array held twice once, through shared memory and through bytes', async () => {
  const twice = Float32Array.of(1.5, -2);
  const list = ['walk', 'run'];
  const make = () => ({
    numbers: { a: 1, b: -0.5, none: null, yes: true, text: 'ñandú' },
    bytes: Uint8Array.of(1, 2, 3), shorts: Int16Array.of(-5), words: Uint32Array.of(4000000000), doubles: Float64Array.of(Math.PI), empty: new Float32Array(0),
    children: [{ at: twice, list }, { at: twice, list }],
  });
  const tree = shareTree(make());
  assert.deepEqual(tree, make());
  assert.equal(tree.children[0].at, tree.children[1].at);
  assert.equal(tree.bytes.buffer, tree.doubles.buffer);
  const bytes = await encodeTree('TEST', 3, tree);
  assert.equal(treeFileVersion('TEST', bytes), 3);
  assert.equal(treeFileVersion('OTHR', bytes), null);
  assert.equal(treeFileVersion('TEST', bytes.subarray(0, 4)), null);
  const read = await decodeTree(bytes);
  assert.deepEqual(read, make());
  assert.equal(read.children[0].at, read.children[1].at);
  assert.equal(read.children[0].list, read.children[1].list);
  assert.ok(read.bytes.buffer instanceof SharedArrayBuffer);
});
