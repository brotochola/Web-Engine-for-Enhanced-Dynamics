/**
 * DX-GPUDECALS: the ring's stamps drawn into the decal pages (src/render/pixi/decalStamps.js) on the vendored Pixi:
 * the instances of upright, turned and mirrored stamps over one, two and four tiles and at the world's edge, the vertex
 * shader's corners against wasm/decalStamp.c's mapping, the instances' growth, stamps dropped at the cap, the atlas
 * rebound, the release, and a drain that allocates nothing per stamp.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import inspector from 'node:inspector/promises';

import { Container, DOMAdapter, TextureSource, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { Decal } from '../../src/core/decal.js';
import { withShaderChunks } from '../../src/render/shaderChunks.js';
import { DecalPages } from '../../src/render/pixi/decalPages.js';
import { DECAL_STAMP_FLOATS, DecalStampPass } from '../../src/render/pixi/decalStamps.js';
import { enqueueStamp } from '../helpers/enqueueStamp.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};
DOMAdapter.set(WebWorkerAdapter);

const shaderText = (file) => withShaderChunks(readFileSync(new URL(`../../src/shaders/${file}`, import.meta.url), 'utf8'));
const SHADERS = {
  decalTile: shaderText('decalTile.wgsl'),
  decalTileVert: shaderText('decalTile.vert.glsl'),
  decalTileFrag: shaderText('decalTile.frag.glsl'),
  decalStamp: shaderText('decalStamp.wgsl'),
  decalStampFragWgsl: shaderText('decalStampFrag.wgsl'),
  decalStampVert: shaderText('decalStamp.vert.glsl'),
  decalStampFrag: shaderText('decalStamp.frag.glsl'),
};

/**
 * An atlas's tables (atlasTables.js's names): frames 0 (16 x 8 at 0, 0 of page 0), 1 (8 x 8 at 16, 0 of page 1) and 2
 * (empty); animation 0 starts on frame 1, animation 1 on frame 2. Stamp ids: 0 frame 1, 1 none, 2 + f frame f.
 */
function fakeAtlas(rect = [0, 0, 16, 8, 16, 0, 8, 8, 0, 0, 0, 0]) {
  return {
    animationCount: 2,
    frameCount: 3,
    rect: Float32Array.from(rect),
    page: Uint8Array.from([0, 1, 0]),
    animationStart: Uint32Array.from([0, 1]),
    textureFrame: Uint32Array.from([1, 2]),
    size: { w: 64, h: 32 },
    framesIn: () => 1,
  };
}

function fakeWorker({ tileSize = 64, resolution = 1, tilesX = 16, tilesY = 16, maxMegabytes = 0, webgpu = false } = {}) {
  const atlasSource = new TextureSource({ width: 64, height: 32, label: 'atlas' });
  return {
    _useWebGpu: webgpu,
    _engineShaders: SHADERS,
    decalsEnabled: true,
    decalsTileSize: tileSize,
    decalsResolution: resolution,
    decalsTilePixelSize: Math.round(tileSize * resolution),
    decalsTilesX: tilesX,
    decalsTilesY: tilesY,
    decalsTotalTiles: tilesX * tilesY,
    decalsMaxMegabytes: maxMegabytes,
    decalTileContainer: new Container(),
    canvasWidth: 256,
    canvasHeight: 256,
    pixiApp: null,
    assets: { atlas: fakeAtlas(), resolveAtlasSource: () => atlasSource },
    atlasSource,
    _submitRender: () => true,
    _releaseTextureBindGroups() {},
  };
}

/** Pages and their stamp pass over a fresh ring. */
function makePass(opts = {}) {
  const worker = fakeWorker(opts);
  const pages = new DecalPages(worker);
  const stamps = new DecalStampPass(worker, pages);
  pages.create();
  stamps.create();
  Decal.bindStampRing(Decal.createStampRingSab(opts.ring ?? 256));
  return { worker, pages, stamps };
}

/** Instance k of page p, as 16 numbers. */
function instance(stamps, p, k) {
  const f = stamps._perPage[p].instances;
  return Array.from(f.subarray(k * DECAL_STAMP_FLOATS, (k + 1) * DECAL_STAMP_FLOATS));
}

/** The instances this frame, each with the tile its slot holds. */
function instancesByTile(pages, stamps) {
  const out = new Map();
  for (let p = 0; p < pages.pages.length; p++) {
    const ps = stamps._perPage[p];
    for (let k = 0; k < ps.count; k++) {
      const f = instance(stamps, p, k);
      const side = pages.pages[p].slotsPerSide;
      const slot = (f[7] / pages.tilePx) * side + f[6] / pages.tilePx;
      const tile = pages.tileWord.findIndex((w) => w === ((p << 16) | (slot + 1)));
      out.set(tile, f);
    }
  }
  return out;
}

const close = (a, b, what) => assert.ok(Math.abs(a - b) < 2e-3, `${what}: ${a} vs ${b}`);

test('an upright stamp in one tile: one instance in its slot, the frame\'s uv, page, tint, alpha and mode', () => {
  const { pages, stamps } = makePass();
  enqueueStamp(100, 40, 2, 1, 1, 0xff8040, 0.5, 0);
  stamps.drain();
  assert.equal(pages.tileWord[1], 1, 'tile (1, 0) took slot 0 of page 0');
  const ps = stamps._perPage[0];
  assert.equal(ps.count, 1);
  assert.deepEqual(instance(stamps, 0, 0), [36, 40, 8, 4, 1, 0, 0, 0, 0, 0, 0.25, 0.25, 0, 0xff8040, 0.5, 0]);
  assert.equal(ps.geometry.instanceCount, 1);
  assert.equal(ps.mesh.visible, true);
  assert.equal(ps.mesh.parent, pages.pages[0].stampRoot);
  assert.equal(ps.mesh.zIndex, 1, 'after the erases (-1) and the landings (0)');
  assert.equal(pages.pages[0].marked, true);
  assert.equal(stamps.stampsDrawn, 1);
  // An animation's id stamps its first frame (8 x 8 at 16, 0 of atlas page 1); multiply is mode 1; alpha over 1 is 1.
  enqueueStamp(30, 30, 0, 2, 2, 0x123456, 3, 1);
  stamps.drain();
  assert.deepEqual(instance(stamps, 0, 0).slice(0, 4), [30 + 64, 30, 8, 8], 'slot 1 of page 0 (64, 0), last frame\'s gone');
  assert.deepEqual(instance(stamps, 0, 0).slice(8), [0.25, 0, 0.375, 0.25, 1, 0x123456, 1, 1]);
});

test('stamps of no picture, no size, no alpha or off the world draw nothing', () => {
  const { pages, stamps } = makePass();
  enqueueStamp(100, 40, 1, 1, 1, 0xffffff, 1, 0); // animation 1: an empty frame
  enqueueStamp(100, 40, 4, 1, 1, 0xffffff, 1, 0); // frame 2: empty
  enqueueStamp(100, 40, 99, 1, 1, 0xffffff, 1, 0); // no such id
  enqueueStamp(100, 40, 2, 0, 1, 0xffffff, 1, 0);
  enqueueStamp(100, 40, 2, 1, 1, 0xffffff, 0, 0);
  enqueueStamp(-100, 40, 2, 1, 1, 0xffffff, 1, 0);
  enqueueStamp(100, 16 * 64 + 10, 2, 1, 1, 0xffffff, 1, 0);
  stamps.drain();
  assert.equal(pages.tileCount, 0);
  assert.equal(stamps.stampsDrawn, 0);
  assert.equal(pages.pages.length, 0);
});

test('a stamp over a tile edge draws in both tiles\' slots, each placed from its own tile\'s corner', () => {
  const { pages, stamps } = makePass();
  enqueueStamp(64, 40, 2, 1, 1, 0xffffff, 1, 0);
  stamps.drain();
  const byTile = instancesByTile(pages, stamps);
  assert.deepEqual([...byTile.keys()].sort((a, b) => a - b), [0, 1]);
  assert.deepEqual(byTile.get(0).slice(0, 2), [0 + 64, 40], 'tile 0 in slot 0: centre on its right edge');
  assert.deepEqual(byTile.get(1).slice(0, 2), [64 + 0, 40], 'tile 1 in slot 1 (64, 0): centre on its left edge');
  assert.equal(stamps.stampsDrawn, 1);
});

test('a turned stamp over a tile corner reaches four tiles; a mirrored one keeps its sign; the world\'s edge clips the tiles', () => {
  const { pages, stamps } = makePass();
  // A quarter turn: 16 x 8 stands 8 x 16, so (64, 70) reaches tiles x 0..1 and y 0..1.
  enqueueStamp(64, 70, 2, 1, 1, 0xffffff, 1, 0, 0, 1);
  stamps.drain();
  assert.deepEqual([...instancesByTile(pages, stamps).keys()].sort((a, b) => a - b), [0, 1, 16, 17]);
  const { pages: pages2, stamps: stamps2 } = makePass();
  enqueueStamp(200, 200, 2, -1, 1, 0xffffff, 1, 0);
  stamps2.drain();
  assert.deepEqual(instance(stamps2, 0, 0).slice(2, 4), [-8, 4]);
  // At the world's corner: only its tile.
  const { pages: pages3, stamps: stamps3 } = makePass();
  enqueueStamp(16 * 64 - 2, 16 * 64 - 2, 2, 1, 1, 0xffffff, 1, 0);
  stamps3.drain();
  assert.deepEqual([...instancesByTile(pages3, stamps3).keys()], [255]);
  assert.equal(pages2.tileCount, 1);
});

test('the vertex shader\'s corners land where wasm/decalStamp.c read the frame: turned, scaled, mirrored, at resolution 2', () => {
  const { pages, stamps, worker } = makePass({ tileSize: 32, resolution: 2 });
  const angle = (30 * Math.PI) / 180;
  const [x, y, scaleX, scaleY] = [70.25, 45.5, 1.5, -0.75];
  enqueueStamp(x, y, 2, scaleX, scaleY, 0xffffff, 1, 0, Math.cos(angle), Math.sin(angle));
  stamps.drain();
  const byTile = instancesByTile(pages, stamps);
  assert.ok(byTile.size >= 2, 'it reaches more than one tile');
  const [rx, ry, w, h] = Array.from(worker.assets.atlas.rect.subarray(0, 4));
  const size = pages.tileSize;
  const res = pages.resolution;
  for (const [tile, f] of byTile) {
    const tx = tile % pages.tilesX;
    const ty = (tile - tx) / pages.tilesX;
    const c = f[4];
    const s = f[5];
    for (const [qx, qy] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.25, 0.75]]) {
      // decalStamp.vert.glsl, in page texels.
      const lx = (qx * 2 - 1) * f[2];
      const ly = (qy * 2 - 1) * f[3];
      const px = f[0] + lx * c - ly * s;
      const py = f[1] + lx * s + ly * c;
      // The same texel in the world: the tile's corner plus its place in the slot.
      const wx = tx * size + (px - f[6]) / res;
      const wy = ty * size + (py - f[7]) / res;
      // The kernel: a world offset d from the centre read the frame at u = (c dx + s dy) / scaleX + w / 2, likewise v.
      const dx = wx - Math.fround(x);
      const dy = wy - Math.fround(y);
      close((c * dx + s * dy) / Math.fround(scaleX) + w / 2, qx * w, `u at (${qx}, ${qy})`);
      close((c * dy - s * dx) / Math.fround(scaleY) + h / 2, qy * h, `v at (${qx}, ${qy})`);
      // And the shader's uv for that corner is that texel of the atlas.
      close(f[8] + qx * (f[10] - f[8]), (rx + qx * w) / 64, 'atlas u');
      close(f[9] + qy * (f[11] - f[9]), (ry + qy * h) / 32, 'atlas v');
    }
  }
});

test('a page\'s instances double as a frame needs; the buffer takes the new array', () => {
  const { stamps } = makePass({ ring: 512 });
  for (let k = 0; k < 150; k++) enqueueStamp(10 + (k % 40), 20, 2, 1, 1, 0xffffff, 1, 0);
  stamps.drain();
  const ps = stamps._perPage[0];
  assert.equal(ps.count, 150);
  assert.equal(ps.instances.length, 256 * DECAL_STAMP_FLOATS);
  assert.equal(ps.buffer.data, ps.instances);
  assert.equal(ps.geometry.instanceCount, 150);
  assert.deepEqual(instance(stamps, 0, 149).slice(0, 2), [10 + (149 % 40), 20]);
  // A frame without stamps: the mesh hidden, nothing drawn.
  stamps.drain();
  assert.equal(ps.count, 0);
  assert.equal(ps.geometry.instanceCount, 0);
  assert.equal(ps.mesh.visible, false);
});

test('at the cap, a stamp on a new tile with no slot to take is dropped and counted; its other tiles still draw', () => {
  // 64 px tiles, 64 KB: one page of 2 x 2 slots; the view covers the 4 x 4 world.
  const { pages, stamps } = makePass({ tilesX: 4, tilesY: 4, maxMegabytes: 0.0625 });
  pages.cull(1, 0, 0, 0);
  const warn = console.warn;
  let said = 0;
  console.warn = () => said++;
  try {
    for (let t = 0; t < 4; t++) enqueueStamp(t * 64 + 32, 32, 2, 1, 1, 0xffffff, 1, 0);
    stamps.drain();
    pages.afterPresent();
    assert.equal(pages.tileCount, 4);
    enqueueStamp(64, 96, 2, 1, 1, 0xffffff, 1, 0); // tiles 4 and 5: no slot for either
    enqueueStamp(64, 64, 2, 1, 1, 0xffffff, 1, 0); // tiles 0, 1 (slots) and 4, 5 (none)
    stamps.drain();
  } finally {
    console.warn = warn;
  }
  assert.equal(stamps.stampsDropped, 2);
  assert.equal(stamps.stampsDrawn, 1);
  assert.equal(stamps._perPage[0].count, 2);
  assert.equal(said, 1);
});

test('setTextures rebinds every page\'s stamp mesh to the new atlas and reads the frames from its tables', () => {
  const { worker, pages, stamps } = makePass({ webgpu: true });
  const groups = stamps._program.gpuProgram.structsAndGroups.groups.filter((g) => g.group === 2);
  assert.deepEqual(groups.map((g) => [g.binding, g.name]), [[0, 'uTexture'], [1, 'uSampler'], [2, 'uniforms']]);
  for (let t = 0; t < 6; t++) pages.claimTile(t, -1);
  assert.equal(stamps._perPage.length, 2);
  assert.equal(stamps._perPage[1].shader.resources.uTexture, worker.atlasSource);
  const next = new TextureSource({ width: 128, height: 64, label: 'atlas 2' });
  worker.assets.atlas = fakeAtlas([0, 32, 32, 16, 0, 0, 8, 8, 0, 0, 0, 0]);
  worker.assets.atlas.size = { w: 128, h: 64 };
  stamps.setTextures(next, null);
  for (const ps of stamps._perPage) {
    assert.equal(ps.shader.resources.uTexture, next);
    assert.equal(ps.shader.resources.uSampler, next.style);
  }
  enqueueStamp(100, 40, 2, 1, 1, 0xffffff, 1, 0); // tile 1, on page 0
  stamps.drain();
  assert.deepEqual(instance(stamps, 0, 0).slice(2, 4), [16, 8], 'the new frame\'s size');
  assert.deepEqual(instance(stamps, 0, 0).slice(8, 12), [0, 0.5, 0.25, 0.75]);
  // A page made later binds it too.
  for (let t = 6; t < 30; t++) pages.claimTile(t, -1);
  assert.equal(stamps._perPage[2].shader.resources.uTexture, next);
});

test('destroy releases every page\'s stamp mesh and buffers, stops hearing of new pages, and works without create', () => {
  const { pages, stamps } = makePass();
  for (let t = 0; t < 5; t++) pages.claimTile(t, -1);
  const made = stamps._perPage.slice();
  const quad = stamps._quad;
  stamps.destroy();
  for (const ps of made) {
    assert.equal(ps.mesh.destroyed, true);
    assert.equal(ps.buffer.destroyed, true);
    assert.equal(ps.mesh.parent, null);
  }
  assert.equal(quad.destroyed, true);
  assert.equal(stamps._perPage.length, 0);
  for (let t = 5; t < 30; t++) pages.claimTile(t, -1);
  assert.equal(stamps._perPage.length, 0, 'no mesh for a page made after');
  enqueueStamp(100, 40, 2, 1, 1, 0xffffff, 1, 0);
  stamps.drain();
  pages.destroy();
  const never = new DecalStampPass(fakeWorker(), new DecalPages(fakeWorker()));
  never.destroy();
  never.drain();
});

/**
 * The bytes the engine allocated a stamp over 300 frames of 200 stamps over tiles with slots, run as the Pixi worker's
 * frame runs them (the drain, the flush, the stamp passes, the present), counted in the functions of `files`.
 */
async function bytesPerStamp(files) {
  const { pages, stamps } = makePass({ ring: 512 });
  const STAMPS = 200;
  const frame = () => {
    for (let k = 0; k < STAMPS; k++) enqueueStamp(20 + (k % 7) * 60, 30 + (k % 5) * 50, 2 + (k & 1), 1.5, 1.5, 0xff00ff, 0.75, k & 1, 0.8, 0.6);
    stamps.drain();
    pages.flush();
    pages.renderStamps();
    pages.afterPresent();
  };
  for (let k = 0; k < 400; k++) frame();
  const session = new inspector.Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const FRAMES = 300;
  for (let k = 0; k < FRAMES; k++) frame();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  let bytes = 0;
  const walk = (node) => {
    const url = node.callFrame.url.replace(/\\/g, '/');
    if (node.selfSize > 0 && files.some((f) => url.includes(f))) bytes += node.selfSize;
    for (const child of node.children || []) walk(child);
  };
  walk(profile.head);
  assert.equal(stamps.stampsDrawn, STAMPS);
  return bytes / (FRAMES * STAMPS);
}

test('the stamp pass and the pages allocate nothing a stamp, nor a frame, once optimized', async () => {
  const perStamp = await bytesPerStamp(['/src/render/pixi/decalStamps.js', '/src/render/pixi/decalPages.js']);
  assert.ok(perStamp < 0.1, `${perStamp.toFixed(2)} bytes a stamp in decalStamps.js and decalPages.js`);
});

test(
  "the ring's drain allocates nothing a stamp once optimized",
  {
    todo:
      "Decal.drainStampRing (decal.js) hands a stamp's seven doubles to its callback as arguments: when the frame inlines " +
      'the drain and has no budget left for the callback, each is boxed (81 bytes a stamp here). A STAMP_OUT array, as ' +
      'STAMP_IN is on the way in, with only integers crossing the call, made it 0.',
  },
  async () => {
    const perStamp = await bytesPerStamp(['/src/core/decal.js']);
    assert.ok(perStamp < 0.1, `${perStamp.toFixed(2)} bytes a stamp in decal.js`);
  }
);
