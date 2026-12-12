// DX-FLOORNORMALS on a tiling or static layer: the picture that repeats, or the one big picture, brings `normalMap` or
// `heightMap` beside its texture, in a tilemap entry's forms. Its normal page (floorNormals.js pictureNormalPage: a
// TILING picture's Sobel wraps round its edges, so the relief repeats without seams), the checks and the load
// (floorPictureLoad.js), and the renderer's relief mesh over the layer's sprite (scenery.js _addPictureNormals).
import test from 'node:test';
import assert from 'node:assert/strict';

import { floorBringsMaps, floorMapsProblem, pictureNormalPage, tilesetNormalPage, transparentEdge } from '../../src/render/floorNormals.js';
import { decodeNormalByte } from '../reference/shaderReads.mjs';
import { layerBringsFloorMaps, layerFloorMapsProblem, loadFloorPictures } from '../../src/core/floorPictureLoad.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { PixiScenery } from '../../src/render/pixi/scenery.js';
import { Texture, TextureSource } from '../../src/vendor/pixi.min.js';
import { readEngineShader } from './engineShaderSources.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

/** A w × h RGBA picture filled by fn(x, y) → [r, g, b, a]. */
function picture(w, h, fn) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(fn(x, y), (y * w + x) * 4);
  return out;
}

const texel = (page, w, x, y) => [...page.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];

test('pictureNormalPage: a normalMap as it is where the picture is opaque; flat with alpha 0 elsewhere', () => {
  const color = picture(2, 1, (x) => [9, 9, 9, x === 0 ? 255 : 0]);
  const normalMap = picture(2, 1, () => [200, 60, 230, 255]);
  const page = pictureNormalPage({ color, normalMap, width: 2, height: 1 });
  assert.deepEqual([...page], [200, 60, 230, 255, 128, 128, 255, 0]);
  // With both maps, the normalMap's normals, as a tileset's.
  const heightMap = picture(2, 1, (x) => [x * 100, 0, 0, 255]);
  assert.deepEqual([...pictureNormalPage({ color, normalMap, heightMap, maxHeight: 255, width: 2, height: 1 })], [...page]);
});

// A triangle wave along x, period 8 (0 1 2 3 4 3 2 1), white = 255 px: a picture that repeats without a seam.
const WAVE = [0, 1, 2, 3, 4, 3, 2, 1];
const waveHeights = (w, h) => picture(w, h, (x) => [WAVE[x % 8], 0, 0, 255]);

test('pictureNormalPage: a repeating picture\'s heights wrap at its edges, a picture drawn once\'s do not', () => {
  const color = picture(8, 4, () => [0, 0, 0, 255]);
  const heightMap = waveHeights(8, 4);
  const wrapped = pictureNormalPage({ color, heightMap, maxHeight: 255, width: 8, height: 4, wrap: true });
  const once = pictureNormalPage({ color, heightMap, maxHeight: 255, width: 8, height: 4, wrap: false });
  // Column 0 is the wave's valley: flat across it when the picture repeats (its left neighbour is column 7, 1 px up).
  assert.equal(decodeNormalByte(texel(wrapped, 8, 0, 1)[0]), 0, 'the valley at the seam is flat');
  assert.ok(texel(once, 8, 0, 1)[0] < 128, 'drawn once, its edge reads itself: it rises to the right');
  // Column 7 falls towards column 0 across the seam: leaning right (+x), twice the slope it has drawn once.
  const fall = decodeNormalByte(texel(wrapped, 8, 7, 1)[0]);
  const fallOnce = decodeNormalByte(texel(once, 8, 7, 1)[0]);
  assert.ok(fall > fallOnce && fallOnce > 0, `falling to the right (${fall} vs ${fallOnce} at the edge)`);
});

test('pictureNormalPage: wrapped, the picture\'s normals are those of its middle copy among three side by side (no seam)', () => {
  const w = 8;
  const h = 5;
  // Heights along both axes, periodic in the picture: the wave in x plus a step pattern in y.
  const heightAt = (x, y) => WAVE[x % 8] * 3 + [0, 2, 5, 2, 0][y % 5];
  const one = picture(w, h, (x, y) => [heightAt(x, y), 0, 0, 255]);
  const page = pictureNormalPage({ color: picture(w, h, () => [0, 0, 0, 255]), heightMap: one, maxHeight: 255, width: w, height: h, wrap: true });
  const W = w * 3;
  const H = h * 3;
  const tiled = picture(W, H, (x, y) => [heightAt(x, y), 0, 0, 255]);
  const big = pictureNormalPage({ color: picture(W, H, () => [0, 0, 0, 255]), heightMap: tiled, maxHeight: 255, width: W, height: H });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) assert.deepEqual(texel(page, w, x, y), texel(big, W, x + w, y + h), `texel ${x}, ${y}`);
  }
});

test('pictureNormalPage: drawn once, its Sobel is a tileset\'s whose one tile is the whole picture', () => {
  const w = 6;
  const h = 4;
  const color = picture(w, h, (x, y) => [0, 0, 0, x === 4 && y === 2 ? 0 : 255]);
  const heightMap = picture(w, h, (x, y) => [(x * 37 + y * 91) % 200, 0, 0, 255]);
  const page = pictureNormalPage({ color, heightMap, maxHeight: 16, width: w, height: h });
  const tiles = tilesetNormalPage({ color, heightMap, maxHeight: 16, width: w, height: h, tileWidth: w, tileHeight: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x === 4 && y === 2) assert.deepEqual(texel(page, w, x, y), [128, 128, 255, 0], 'transparent: flat, alpha 0');
      else assert.deepEqual(texel(page, w, x, y), texel(tiles, w, x, y), `texel ${x}, ${y}`);
    }
  }
});

test('the checks: a tiling or static layer brings the maps beside an assets.textures picture, in a tilemap entry\'s forms', () => {
  const textures = { stones: '/img/stones.png' };
  const tiling = { kind: LAYER_KIND.TILING, texture: 'stones' };
  assert.equal(layerBringsFloorMaps(tiling), false);
  assert.equal(layerFloorMapsProblem('ground', tiling, textures), null, 'no maps: nothing to check');
  assert.equal(layerFloorMapsProblem('ground', { ...tiling, normalMap: '/img/stones_n.png' }, textures), null);
  assert.equal(layerFloorMapsProblem('ground', { ...tiling, heightMap: { png: '/img/h.png', maxHeight: 3 } }, textures), null);
  assert.equal(layerFloorMapsProblem('plaza', { kind: LAYER_KIND.STATIC, texture: 'stones', heightMap: '/img/h16.png' }, textures), null);
  assert.match(layerFloorMapsProblem('sky', { kind: LAYER_KIND.COVER, texture: 'stones', normalMap: 'n.png' }, textures),
    /layers\.sky brings normalMap or heightMap, which a layer of kind LAYER_KIND\.TILING or LAYER_KIND\.STATIC takes/);
  assert.match(layerFloorMapsProblem('town', { kind: LAYER_KIND.TILEMAP, tilemap: 't', normalMap: 'n.png' }, textures),
    /assets\.tilemaps entry/);
  assert.match(layerFloorMapsProblem('ground', { ...tiling, texture: 'missing', normalMap: 'n.png' }, textures),
    /layers\.ground .*assets\.textures entry .*"missing"/);
  assert.match(layerFloorMapsProblem('ground', { ...tiling, normalMap: 3 }, textures), /layers\.ground\.normalMap is the URL of a PNG twin of its picture/);
  assert.match(layerFloorMapsProblem('ground', { ...tiling, heightMap: { maxHeight: 2 } }, textures), /layers\.ground\.heightMap/);
  assert.match(layerFloorMapsProblem('ground', { ...tiling, heightMap: { png: 'h.png', maxHeight: 0 } }, textures),
    /layers\.ground\.heightMap \{ png, maxHeight \}: maxHeight is how many px white stands for/);
  assert.match(layerFloorMapsProblem('ground', { ...tiling, heightMap: { png: 'h.png', gray: 3 } }, textures),
    /layers\.ground\.heightMap \{ png, maxHeight \}: maxHeight is how many px white stands for/);
  // A tilemap's messages are as they were.
  assert.match(floorMapsProblem('assets.tilemaps.town', { normalMap: 3 }, 'tileset'), /assets\.tilemaps\.town\.normalMap is the URL of a PNG twin of its tileset/);
});

test('floorBringsMaps: a layer picture with a normal page turns the relief on; one whose maps failed does not', () => {
  assert.equal(floorBringsMaps({}, { layers: [] }, { ground: { texture: 'stones', source: {}, wrap: true } }), true);
  assert.equal(floorBringsMaps({}, { layers: [] }, { ground: { texture: 'stones', source: null, wrap: true } }), false);
  assert.equal(floorBringsMaps({}, { layers: [] }), false);
});

/** A fetch over a table of URL → bytes (404 for the rest), and the URLs asked. */
function fakeFetch(files) {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    if (!(url in files)) return new Response('missing', { status: 404, statusText: 'Not Found' });
    return new Response(new Uint8Array(files[url]));
  };
  return { fetch, asked };
}

/** A tilemap worker stand-in: answers 'pictureNormals' with a page the picture's size it is told. */
function fakeWorkers(jobs) {
  return async () => ({
    run: async (job, args) => {
      jobs.push({ job, name: args.name, wrap: args.wrap, maxHeight: args.maxHeight, normalMap: !!args.normalMap, heightMap: !!args.heightMap });
      return { width: 2, height: 2, data: new Uint8Array(16) };
    },
    takeMarks: () => [],
    release() {},
  });
}

test('loadFloorPictures: no layer with maps starts nothing; each one\'s page made in a worker, wrapped for TILING', async () => {
  const saved = globalThis.fetch;
  const { fetch, asked } = fakeFetch({ '/s.png': [1], '/s_n.png': [2], '/p.png': [3], '/p_h.png': [4] });
  globalThis.fetch = fetch;
  try {
    const jobs = [];
    let started = 0;
    const startWorker = async (script) => {
      started++;
      return fakeWorkers(jobs)(script);
    };
    const none = await loadFloorPictures({ grass: { kind: LAYER_KIND.TILING, texture: 's' } }, { s: '/s.png' }, { startWorker });
    assert.deepEqual(none.loaded, {});
    assert.equal(started, 0, 'no worker without maps');
    const layers = {
      ground: { kind: LAYER_KIND.TILING, texture: 's', normalMap: '/s_n.png' },
      plaza: { kind: LAYER_KIND.STATIC, texture: 'p', heightMap: { png: '/p_h.png', maxHeight: 6 } },
      sky: { kind: LAYER_KIND.COVER, texture: 'p' },
    };
    const { loaded } = await loadFloorPictures(layers, { s: '/s.png', p: '/p.png' }, { startWorker });
    assert.deepEqual(Object.keys(loaded).sort(), ['ground', 'plaza']);
    assert.equal(loaded.ground.texture, 's');
    assert.equal(loaded.ground.wrap, true);
    assert.equal(loaded.plaza.wrap, false);
    assert.equal(loaded.plaza.page.width, 2);
    assert.deepEqual(asked.sort(), ['/p.png', '/p_h.png', '/s.png', '/s_n.png']);
    const byName = Object.fromEntries(jobs.map((j) => [j.name, j]));
    assert.deepEqual(byName.ground, { job: 'pictureNormals', name: 'ground', wrap: true, maxHeight: 0, normalMap: true, heightMap: false });
    assert.deepEqual(byName.plaza, { job: 'pictureNormals', name: 'plaza', wrap: false, maxHeight: 6, normalMap: false, heightMap: true });
  } finally {
    globalThis.fetch = saved;
  }
});

test('loadFloorPictures: a map written wrong fails the scene first; one that does not load leaves its layer out', async () => {
  const saved = globalThis.fetch;
  const savedError = console.error;
  const { fetch, asked } = fakeFetch({ '/s.png': [1] });
  globalThis.fetch = fetch;
  const errors = [];
  console.error = (...args) => errors.push(args.map(String).join(' '));
  try {
    const startWorker = fakeWorkers([]);
    await assert.rejects(
      loadFloorPictures({ ground: { kind: LAYER_KIND.TILING, texture: 's', normalMap: 7 } }, { s: '/s.png' }, { startWorker }),
      /WeedJS: layers\.ground\.normalMap/,
    );
    assert.equal(asked.length, 0, 'nothing fetched');
    const { loaded } = await loadFloorPictures(
      { ground: { kind: LAYER_KIND.TILING, texture: 's', normalMap: '/gone.png' } }, { s: '/s.png' }, { startWorker },
    );
    assert.deepEqual(loaded.ground, { texture: 's', wrap: true, page: null });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /floor maps of layer "ground" \(the layer is left out\)/);
  } finally {
    globalThis.fetch = saved;
    console.error = savedError;
  }
});

/** A stand-in renderer for PixiScenery: its assets, world, floor normal pass and stage. */
function fakeRenderer({ useWebGpu = false, floorPictures = {}, floorOn = true } = {}) {
  const source = TextureSource.from({ resource: new Uint8Array(64 * 32 * 4), width: 64, height: 32, format: 'rgba8unorm' });
  const texture = new Texture({ source });
  const added = [];
  const removed = [];
  return {
    added,
    removed,
    worldWidth: 1000,
    worldHeight: 600,
    canvasWidth: 800,
    canvasHeight: 600,
    _useWebGpu: useWebGpu,
    _engineShaders: {
      floorPictureNormal: readEngineShader('floorPictureNormal.wgsl'),
      floorPictureNormalVert: readEngineShader('floorPictureNormal.vert.glsl'),
      floorPictureNormalFrag: readEngineShader('floorPictureNormal.frag.glsl'),
    },
    _layerRuntime: {},
    assets: { standaloneTexture: (name) => (name === 'missing' ? null : texture), floorPictures },
    lighting: {
      floorNormals: {
        on: floorOn,
        add: (layerId, object, follow) => {
          added.push({ layerId, object, follow });
          return true;
        },
        remove: (object) => removed.push(object),
      },
    },
    pixiApp: { stage: { addChild() {} } },
    _registerLayerDisplayObject() {},
    _syncLayerRefsFromRuntime() {},
  };
}

const page = (wrap) => TextureSource.from({
  resource: new Uint8Array(64 * 32 * 4), width: 64, height: 32, format: 'rgba8unorm', addressMode: wrap ? 'repeat' : 'clamp-to-edge',
});

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';

  test(`${backend}: a tiling layer's relief repeats with its picture and follows its sprite; it goes with the layer`, () => {
    const source = page(true);
    const w = fakeRenderer({ useWebGpu, floorPictures: { ground: { texture: 'stones', source, wrap: true } } });
    const scenery = new PixiScenery(w);
    scenery.createTiling(3, 'ground', 'stones', 2, 1, 1);
    assert.equal(w.added.length, 1);
    const { layerId, object, follow } = w.added[0];
    const entry = scenery.layers[3];
    assert.equal(layerId, 3);
    assert.equal(follow, entry.displayObject, 'placed as its colour sprite is (parallax, zoom)');
    assert.equal(entry.normalMesh, object);
    assert.deepEqual(Array.from(object.geometry.getBuffer('aPosition').data), [0, 0, 1000, 0, 1000, 600, 0, 600], 'the sprite\'s world rectangle');
    const uv = object.shader.resources.uniforms.uniforms.uUvMap;
    assert.deepEqual(Array.from(uv), [1 / 128, 1 / 64, -0, -0], 'a page texel per picture px times tileScale 2');
    assert.equal(object.shader.resources.uNormals, source);
    if (useWebGpu) assert.equal(object.shader.resources.uNormalsSampler, source.style, 'its sampler: the page\'s (repeat)');
    scenery.destroy(3);
    assert.deepEqual(w.removed, [object], 'off the floor normal target with its layer');
    assert.equal(scenery.layers[3], null);
  });

  test(`${backend}: a static layer's relief covers its picture once`, () => {
    const w = fakeRenderer({ useWebGpu, floorPictures: { plaza: { texture: 'plaza', source: page(false), wrap: false } } });
    const scenery = new PixiScenery(w);
    scenery.createStatic(4, 'plaza', 'plaza', 1, 1);
    assert.equal(w.added.length, 1);
    const { object } = w.added[0];
    assert.deepEqual(Array.from(object.geometry.getBuffer('aPosition').data), [0, 0, 64, 0, 64, 32, 0, 32], 'the picture\'s own size');
    assert.deepEqual(Array.from(object.shader.resources.uniforms.uniforms.uUvMap), [1 / 64, 1 / 32, 0, 0]);
  });
}

test('a layer shows another picture than its maps\' (no relief), its maps failed (left out), or no floor relief runs', () => {
  const ok = { ground: { texture: 'stones', source: page(true), wrap: true } };
  let w = fakeRenderer({ floorPictures: ok });
  let scenery = new PixiScenery(w);
  scenery.createTiling(3, 'ground', 'grass', 1, 1, 1);
  assert.ok(scenery.layers[3], 'the colour is drawn');
  assert.equal(w.added.length, 0, 'no relief: the maps are another picture\'s twins');

  w = fakeRenderer({ floorPictures: { ground: { texture: 'stones', source: null, wrap: true } } });
  scenery = new PixiScenery(w);
  scenery.createTiling(3, 'ground', 'stones', 1, 1, 1);
  assert.equal(scenery.layers[3], undefined, 'its maps did not load: the layer is left out');
  scenery.createTiling(3, 'ground', 'grass', 1, 1, 1);
  assert.ok(scenery.layers[3], 'another picture on it draws, without relief');

  w = fakeRenderer({ floorPictures: ok, floorOn: false });
  scenery = new PixiScenery(w);
  scenery.createStatic(3, 'ground', 'stones', 1, 1);
  assert.equal(w.added.length, 0, 'lighting off: no relief pass');
});

test('N-514: a picture whose edge is all transparent is named, so a tiling floor with maps asks for an opaque one', () => {
  const w = 4;
  const h = 3;
  const opaque = () => new Uint8Array(w * h * 4).fill(255);
  assert.equal(transparentEdge(opaque(), w, h), null);
  const clearAt = (px, x, y) => { px[(y * w + x) * 4 + 3] = 0; };
  let px = opaque();
  for (let x = 0; x < w; x++) clearAt(px, x, h - 1);
  assert.equal(transparentEdge(px, w, h), 'bottom');
  px = opaque();
  for (let y = 0; y < h; y++) clearAt(px, w - 1, y);
  assert.equal(transparentEdge(px, w, h), 'right');
  px = opaque();
  for (let y = 0; y < h - 1; y++) clearAt(px, 0, y);
  assert.equal(transparentEdge(px, w, h), null, 'one opaque texel keeps the column');
});
