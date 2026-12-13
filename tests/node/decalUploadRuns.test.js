import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../bench/benchMath.js';
import { copyPremultiplyRgba } from '../reference/decalPremultiply.mjs';
import { growDecalTileRect } from '../../src/util/decalTileRects.js';

// E-270: Pixi's dirty decal tiles go up in runs: tiles claimed one after another whose layers follow one another share a
// call. Every claimed tile's layer must end up with its premultiplied texels, whatever order the tiles were stamped in.
// E-202b: a tile whose changed part is under half of it sends that part alone, at its place in the layer.

const PX = 16;
const TILE_BYTES = PX * PX * 4;

/** A PixiDecalTiles over a real decal memory, its chunks plain layer arrays a fake GL (or WebGPU queue) writes into. */
async function makeTiles({ totalTiles, layersPerChunk, runCap, maxUploads = 0, webgpu = false }) {
  const { createDecalMemory } = await import('../../src/util/decalMemory.js');
  const { bindDecalPremultiply } = await import('../../src/render/decalPremultiplyClient.js');
  const { PixiDecalTiles } = await import('../../src/render/pixi/decalTiles.js');
  const m = createDecalMemory({ totalTiles, tilePixelSize: PX, textures: null });
  const calls = [];
  let bound = null;
  /** The w x h x layers box at (x, y, layer) of the source's layers from `data`, rows one after another. */
  const write = (source, layer, layers, data, x = 0, y = 0, w = PX, h = PX) => {
    calls.push({ source, layer, layers, x, y, w, h });
    assert.ok(layer >= 0 && layers >= 1 && layer + layers <= layersPerChunk, `layers ${layer}..${layer + layers}`);
    assert.ok(x >= 0 && y >= 0 && w >= 1 && h >= 1 && x + w <= PX && y + h <= PX, `box ${x}, ${y}, ${w} x ${h}`);
    for (let i = 0; i < layers; i++) {
      const dst = (source.layers[layer + i] ??= new Uint8Array(TILE_BYTES));
      for (let r = 0; r < h; r++) {
        const from = (i * h + r) * w * 4;
        dst.set(data.subarray(from, from + w * 4), ((y + r) * PX + x) * 4);
      }
    }
  };
  const gl = {
    TEXTURE_2D_ARRAY: 1, TEXTURE_BINDING_2D_ARRAY: 2, RGBA: 3, UNSIGNED_BYTE: 4, UNPACK_ALIGNMENT: 5,
    UNPACK_FLIP_Y_WEBGL: 6, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 7,
    getParameter: () => null,
    bindTexture: (target, t) => { bound = t; },
    pixelStorei() {},
    texSubImage3D(target, level, x, y, z, w, h, d, format, type, data) {
      assert.deepEqual([target, level, format, type], [1, 0, 3, 4]);
      assert.ok(d === 1 || (x === 0 && y === 0 && w === PX && h === PX), 'layers go up whole');
      write(bound, z, d, data, x, y, w, h);
    },
  };
  const device = {
    queue: {
      writeTexture({ texture, origin }, data, { bytesPerRow, rowsPerImage }, size) {
        assert.deepEqual([bytesPerRow, rowsPerImage], [size.width * 4, size.height]);
        assert.ok(size.depthOrArrayLayers === 1 || (size.width === PX && size.height === PX), 'layers go up whole');
        write(texture, origin.z, size.depthOrArrayLayers, data, origin.x, origin.y, size.width, size.height);
      },
    },
  };
  const renderer = {
    uid: 0,
    gl: webgpu ? null : gl,
    gpu: webgpu ? { device } : null,
    texture: { bind() {}, getGlSource: (source) => ({ texture: source }) },
  };
  const dirty = new Uint8Array(new SharedArrayBuffer((totalTiles + 3) & ~3));
  const rects = new Int32Array(new SharedArrayBuffer(totalTiles * 4));
  const worker = {
    decalsEnabled: true,
    decalsTilePixelSize: PX,
    decalsTotalTiles: totalTiles,
    maxDecalTileUploadsPerFrame: maxUploads,
    decalsTilesDirty: dirty,
    decalsTilesRect: rects,
    _decalDirtyWords: new Uint32Array(dirty.buffer, 0, totalTiles >> 2),
    _decalPremultiply: await bindDecalPremultiply(m.memory, m.layout),
    _useWebGpu: webgpu,
    pixiApp: { renderer },
    _decalTilesDirtyThisFrame: 0,
    _decalTilesUploadedThisFrame: 0,
  };
  const tiles = new PixiDecalTiles(worker);
  tiles.stamped = new Uint8Array(totalTiles);
  tiles.tileSlot = new Int32Array(totalTiles).fill(-1);
  tiles.layersPerChunk = layersPerChunk;
  tiles.runCap = runCap;
  tiles.run = new Uint8ClampedArray(runCap * TILE_BYTES);
  tiles.part = new Uint8ClampedArray(TILE_BYTES);
  tiles._makeChunk = () => {
    const source = { layers: [], update() {}, _gpuData: null };
    source._gpuData = [{ gpuTexture: source }];
    tiles.chunks.push({ source, used: 0 });
  };
  const texels = new Uint8ClampedArray(m.buffer, 0, totalTiles * TILE_BYTES);
  /** Tile t's pixels in [x0, x1) x [y0, y1) (the whole tile by default) made random, its rectangle grown, its flag set. */
  const stamp = (t, rng, x0 = 0, y0 = 0, x1 = PX, y1 = PX) => {
    for (let y = y0; y < y1; y++) {
      for (let i = t * TILE_BYTES + (y * PX + x0) * 4; i < t * TILE_BYTES + (y * PX + x1) * 4; i++) {
        texels[i] = (i & 3) === 3 ? [0, 255, (rng() * 256) | 0][(rng() * 3) | 0] : (rng() * 256) | 0;
      }
    }
    growDecalTileRect(rects, t, (255 - x0) | ((255 - y0) << 8) | ((x1 - 1) << 16) | ((y1 - 1) << 24));
    dirty[t] = 1;
  };
  const check = (t, what) => {
    const slot = tiles.tileSlot[t];
    assert.ok(slot >= 0, `${what}: tile ${t} has a layer`);
    const want = new Uint8ClampedArray(TILE_BYTES);
    copyPremultiplyRgba(want, Uint8ClampedArray.from(texels.subarray(t * TILE_BYTES, (t + 1) * TILE_BYTES)));
    const got = tiles.chunks[(slot / layersPerChunk) | 0].source.layers[slot % layersPerChunk];
    assert.deepEqual(Buffer.from(got), Buffer.from(want), `${what}: tile ${t}`);
  };
  return { tiles, worker, calls, stamp, check, dirty, rects };
}

for (const webgpu of [false, true]) {
  const name = webgpu ? 'WebGPU' : 'WebGL';

  test(`E-270 (${name}): a scan over tiles stamped in order is one upload a run, chunk by chunk`, async () => {
    const { tiles, worker, calls, stamp, check } = await makeTiles({ totalTiles: 40, layersPerChunk: 16, runCap: 8, webgpu });
    const rng = mulberry32(0x270);
    for (let t = 0; t < 40; t++) stamp(t, rng);
    tiles.update();
    assert.equal(worker._decalTilesUploadedThisFrame, 40);
    assert.deepEqual(calls.map((c) => [c.layer, c.layers]), [[0, 8], [8, 8], [0, 8], [8, 8], [0, 8]], 'runs of 8, none across a chunk of 16');
    for (let t = 0; t < 40; t++) check(t, 'in order');
    // A gap ends the run; the tiles keep their layers.
    calls.length = 0;
    for (const t of [2, 3, 4, 7, 8]) stamp(t, rng);
    tiles.update();
    assert.deepEqual(calls.map((c) => [c.layer, c.layers]), [[2, 3], [7, 2]]);
    for (const t of [2, 3, 4, 7, 8]) check(t, 'after a gap');
    calls.length = 0;
    tiles.update();
    assert.equal(calls.length, 0, 'nothing dirty, nothing sent');
  });

  test(`E-270 (${name}): tiles stamped in any order, a few at a time, each in its own layer`, async () => {
    const rng = mulberry32(0x2700);
    for (const [layersPerChunk, runCap, maxUploads] of [[16, 8, 0], [5, 3, 7], [64, 1, 11], [64, 64, 0]]) {
      const { tiles, worker, stamp, check, dirty } = await makeTiles({ totalTiles: 50, layersPerChunk, runCap, maxUploads, webgpu });
      for (let frame = 0; frame < 60; frame++) {
        const n = 1 + ((rng() * 20) | 0);
        for (let i = 0; i < n; i++) stamp((rng() * 50) | 0, rng);
        const before = Uint8Array.from(dirty);
        tiles.update();
        for (let t = 0; t < 50; t++) if (before[t] === 1 && dirty[t] === 0) check(t, `${layersPerChunk}/${runCap}/${maxUploads}, frame ${frame}`);
        assert.ok(worker._decalTilesUploadedThisFrame <= (maxUploads || 50));
        assert.equal(tiles.runTiles, 0, 'no tile waits for the next frame');
      }
    }
  });

  test(`E-202b (${name}): a part under half the tile goes up alone, at its place; half or more goes up whole`, async () => {
    const { tiles, calls, stamp, check, dirty, rects } = await makeTiles({ totalTiles: 4, layersPerChunk: 4, runCap: 4, webgpu });
    const rng = mulberry32(0x202b);
    for (let t = 0; t < 4; t++) stamp(t, rng);
    tiles.update();
    calls.length = 0;
    stamp(1, rng, 3, 5, 9, 8); // 6 x 3 of 16 x 16
    stamp(2, rng, 0, 0, 16, 8); // half: whole
    tiles.update();
    assert.deepEqual(calls.map((c) => [c.layer, c.layers, c.x, c.y, c.w, c.h]), [[1, 1, 3, 5, 6, 3], [2, 1, 0, 0, 16, 16]]);
    check(1, 'a part');
    check(2, 'half');
    // Two stamps before a claim: their union.
    calls.length = 0;
    stamp(3, rng, 1, 1, 3, 3);
    stamp(3, rng, 6, 2, 8, 9);
    tiles.update();
    assert.deepEqual(calls.map((c) => [c.x, c.y, c.w, c.h]), [[1, 1, 7, 8]]);
    check(3, 'a union');
    // A flag whose part an earlier claim took: nothing goes up.
    calls.length = 0;
    dirty[0] = 1;
    tiles.update();
    assert.equal(calls.length, 0);
    assert.equal(dirty[0], 0);
    assert.equal(rects[0], 0);
  });

  test(`E-202b (${name}): parts of random tiles, a few uploads a frame, every claimed layer as its tile`, async () => {
    const rng = mulberry32(0x202b0);
    for (const [layersPerChunk, runCap, maxUploads] of [[16, 8, 0], [5, 3, 7], [64, 64, 3]]) {
      const { tiles, stamp, check, dirty } = await makeTiles({ totalTiles: 30, layersPerChunk, runCap, maxUploads, webgpu });
      for (let frame = 0; frame < 80; frame++) {
        const n = 1 + ((rng() * 12) | 0);
        for (let i = 0; i < n; i++) {
          const x0 = (rng() * PX) | 0;
          const y0 = (rng() * PX) | 0;
          stamp((rng() * 30) | 0, rng, x0, y0, x0 + 1 + ((rng() * (PX - x0)) | 0), y0 + 1 + ((rng() * (PX - y0)) | 0));
        }
        const before = Uint8Array.from(dirty);
        tiles.update();
        for (let t = 0; t < 30; t++) if (before[t] === 1 && dirty[t] === 0) check(t, `${layersPerChunk}/${runCap}/${maxUploads}, frame ${frame}`);
      }
    }
  });
}

test('E-270: an upload takes 256 KB of tiles, at least one, at most a chunk', async () => {
  const { decalRunTiles } = await import('../../src/render/pixi/decalTiles.js');
  assert.equal(decalRunTiles(16, 2048), 256);
  assert.equal(decalRunTiles(16, 100), 100);
  assert.equal(decalRunTiles(128, 128), 4);
  assert.equal(decalRunTiles(512, 8), 1);
});
