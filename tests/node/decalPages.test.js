/**
 * DX-GPUDECALS: the decal pages (src/render/pixi/decalPages.js) on the vendored Pixi, over a fake WebGL 2 and a fake
 * WebGPU device that keep their textures' texels: the pages' growth and the 2 048 limit, the words and the slots, a box
 * kept on one page, the margin, the cap, the page table sent, the tile draw's instances, the save's readback and the
 * load's upload, the stamp passes, and the release.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Container, DOMAdapter, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { withShaderChunks } from '../../src/render/shaderChunks.js';
import { DECAL_PAGE_MAX_PX, DecalPages, decalPageMaxSide } from '../../src/render/pixi/decalPages.js';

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
};

/** A Pixi worker as the pages see it: its decal settings, its container, its render calls (recorded). */
function fakeWorker({ tileSize = 64, resolution = 1, tilesX = 16, tilesY = 16, maxMegabytes = 0, webgpu = false, renderer = null } = {}) {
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
    pixiApp: renderer ? { renderer } : null,
    gpuLive: true,
    renders: [],
    released: [],
    _submitRender(opts) {
      if (!this.gpuLive) return false;
      const erase = opts.container.children.find((child) => child.zIndex === -1);
      this.renders.push({
        container: opts.container,
        target: opts.target,
        clear: opts.clear,
        erases: erase.visible ? erase.geometry.instanceCount : 0,
      });
      return true;
    },
    _releaseTextureBindGroups(texture) {
      this.released.push(texture);
    },
  };
}

/** WebGL 2 as the pages use it, its textures' texels kept (RGBA8 bytes, R32UI words), its objects counted. */
function fakeGlRenderer({ fenceDelay = 2 } = {}) {
  const C = {
    TEXTURE_2D: 0x0de1,
    TEXTURE_BINDING_2D: 0x8069,
    UNPACK_ALIGNMENT: 0x0cf5,
    PACK_ALIGNMENT: 0x0d05,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    R32UI: 0x8236,
    RED_INTEGER: 0x8d94,
    UNSIGNED_INT: 0x1405,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    READ_FRAMEBUFFER: 0x8ca8,
    READ_FRAMEBUFFER_BINDING: 0x8caa,
    COLOR_ATTACHMENT0: 0x8ce0,
    PIXEL_PACK_BUFFER: 0x88eb,
    PIXEL_PACK_BUFFER_BINDING: 0x88ed,
    STREAM_READ: 0x88e1,
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    SYNC_STATUS: 0x9114,
    SIGNALED: 0x9119,
    UNSIGNALED: 0x9118,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
  };
  const live = { framebuffers: 0, buffers: 0, syncs: 0 };
  const calls = [];
  const state = { texture: null, premultiply: true, flipY: false, readFb: null, pack: null, attached: null };
  const gl = {
    ...C,
    getParameter(p) {
      if (p === C.TEXTURE_BINDING_2D) return state.texture;
      if (p === C.UNPACK_PREMULTIPLY_ALPHA_WEBGL) return state.premultiply;
      if (p === C.UNPACK_FLIP_Y_WEBGL) return state.flipY;
      if (p === C.READ_FRAMEBUFFER_BINDING) return state.readFb;
      if (p === C.PIXEL_PACK_BUFFER_BINDING) return state.pack;
      if (p === C.MAX_COMBINED_TEXTURE_IMAGE_UNITS) return 32;
      return 0;
    },
    bindTexture(target, texture) {
      state.texture = texture;
    },
    pixelStorei(p, v) {
      if (p === C.UNPACK_PREMULTIPLY_ALPHA_WEBGL) state.premultiply = v;
      else if (p === C.UNPACK_FLIP_Y_WEBGL) state.flipY = v;
    },
    texParameteri() {},
    texImage2D(target, level, internal, w, h, border, format, type, data, offset) {
      calls.push({ fn: 'texImage2D', internal, w, h, format, type, offset });
      const t = state.texture;
      t.width = w;
      t.height = h;
      t.words = Uint32Array.from(data.subarray(offset, offset + w * h));
    },
    texSubImage2D(target, level, x, y, w, h, format, type, data, offset = 0) {
      calls.push({ fn: 'texSubImage2D', x, y, w, h, format, type, offset, premultiply: state.premultiply, flipY: state.flipY });
      const t = state.texture;
      for (let r = 0; r < h; r++) {
        if (format === C.RED_INTEGER) t.words.set(data.subarray(offset + r * w, offset + (r + 1) * w), (y + r) * t.width + x);
        else t.bytes.set(data.subarray(r * w * 4, (r + 1) * w * 4), ((y + r) * t.width + x) * 4);
      }
    },
    createFramebuffer() {
      live.framebuffers++;
      return { framebuffer: true };
    },
    deleteFramebuffer() {
      live.framebuffers--;
    },
    bindFramebuffer(target, fb) {
      state.readFb = fb;
    },
    framebufferTexture2D(target, attachment, textarget, texture) {
      state.attached = texture;
    },
    createBuffer() {
      live.buffers++;
      return { data: new Uint8Array(0) };
    },
    deleteBuffer() {
      live.buffers--;
    },
    bindBuffer(target, buffer) {
      state.pack = buffer;
    },
    bufferData(target, size) {
      state.pack.data = new Uint8Array(size);
    },
    readPixels(x, y, w, h, format, type, offset) {
      calls.push({ fn: 'readPixels', x, y, w, h });
      const t = state.attached;
      for (let r = 0; r < h; r++) {
        const from = ((y + r) * t.width + x) * 4;
        state.pack.data.set(t.bytes.subarray(from, from + w * 4), offset + r * w * 4);
      }
    },
    fenceSync() {
      live.syncs++;
      return { polls: 0 };
    },
    getSyncParameter(sync) {
      sync.polls++;
      return sync.polls > fenceDelay ? C.SIGNALED : C.UNSIGNALED;
    },
    deleteSync() {
      live.syncs--;
    },
    getBufferSubData(target, offset, dst) {
      dst.set(state.pack.data.subarray(offset, offset + dst.length));
    },
    flush() {
      calls.push({ fn: 'flush' });
    },
  };
  const glSources = new Map();
  const texture = {
    bind(source, unit) {
      calls.push({ fn: 'bind', source, unit });
    },
    getGlSource(source) {
      let g = glSources.get(source);
      if (g === undefined) {
        const w = source.pixelWidth;
        const h = source.pixelHeight;
        g = { texture: { width: w, height: h, bytes: new Uint8Array(w * h * 4), words: new Uint32Array(0) } };
        glSources.set(source, g);
      }
      return g;
    },
  };
  return { gl, texture, calls, live, state, glSources };
}

/** A WebGPU device as the pages use it: textures keep their texels, copies run at the submit, buffers map a moment later. */
function fakeGpuRenderer() {
  const live = { textures: 0, buffers: 0 };
  const writes = [];
  const submits = [];
  const makeTexture = (width, height, label) => {
    live.textures++;
    return {
      label,
      width,
      height,
      bytes: new Uint8Array(width * height * 4),
      destroyed: false,
      createView() {
        return { view: label };
      },
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        live.textures--;
      },
    };
  };
  const device = {
    createTexture({ size, label }) {
      return makeTexture(size.width, size.height, label);
    },
    createBuffer({ size, label }) {
      live.buffers++;
      const data = new Uint8Array(size);
      return {
        label,
        size,
        data,
        destroyed: false,
        mapAsync() {
          return new Promise((resolve) => setTimeout(resolve, 1));
        },
        getMappedRange() {
          return data.buffer;
        },
        unmap() {},
        destroy() {
          if (this.destroyed) return;
          this.destroyed = true;
          live.buffers--;
        },
      };
    },
    createCommandEncoder() {
      const ops = [];
      return {
        copyTextureToBuffer(src, dst, size) {
          ops.push({ src, dst, size });
        },
        finish() {
          return { ops };
        },
      };
    },
    queue: {
      writeTexture(dest, data, layout, size) {
        writes.push({ texture: dest.texture, origin: dest.origin, layout, size });
        const t = dest.texture;
        const ox = dest.origin?.x ?? 0;
        const oy = dest.origin?.y ?? 0;
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        for (let r = 0; r < size.height; r++) {
          const from = (layout.offset ?? 0) + r * layout.bytesPerRow;
          t.bytes.set(bytes.subarray(from, from + size.width * 4), ((oy + r) * t.width + ox) * 4);
        }
      },
      submit(commands) {
        submits.push(commands);
        for (const command of commands) {
          for (const { src, dst, size } of command.ops) {
            const t = src.texture;
            for (let r = 0; r < size.height; r++) {
              const from = r * t.width * 4;
              dst.buffer.data.set(t.bytes.subarray(from, from + size.width * 4), r * dst.bytesPerRow);
            }
          }
        }
      },
    },
  };
  const gpuSources = new Map();
  const texture = {
    _bindGroupHash: {},
    getGpuSource(source) {
      let t = gpuSources.get(source);
      if (t === undefined) {
        t = makeTexture(source.pixelWidth, source.pixelHeight, source.label);
        gpuSources.set(source, t);
      }
      return t;
    },
  };
  return { uid: 7, gpu: { device }, texture, bindGroup: { _hash: {}, _cacheId: 0 }, live, writes, submits, gpuSources };
}

/** The pages made over a fake worker. */
function makePages(opts = {}) {
  const worker = fakeWorker(opts);
  const pages = new DecalPages(worker);
  pages.create();
  return { worker, pages };
}

/** A word's slot corner in its page, texels. */
function slotCorner(pages, word) {
  const page = pages.pages[word >>> 16];
  const slot = (word & 0xffff) - 1;
  const col = slot % page.slotsPerSide;
  return [col * pages.tilePx, ((slot - col) / page.slotsPerSide) * pages.tilePx];
}

/** A tile's texels, premultiplied RGBA8, a pattern its seed makes (seed 0: every texel empty). */
function tileTexels(tilePx, seed) {
  const out = new Uint8Array(tilePx * tilePx * 4);
  if (seed === 0) return out;
  for (let i = 0; i < tilePx * tilePx; i++) {
    const alpha = (seed * 37 + i * 11) % 255 || 1;
    out[i * 4] = (seed * 13 + i) % (alpha + 1);
    out[i * 4 + 1] = (seed * 7 + i * 3) % (alpha + 1);
    out[i * 4 + 2] = (seed + i * 5) % (alpha + 1);
    out[i * 4 + 3] = alpha;
  }
  return out;
}

function joinTiles(tiles) {
  const out = new Uint8Array(tiles.reduce((n, t) => n + t.length, 0));
  let at = 0;
  for (const t of tiles) {
    out.set(t, at);
    at += t.length;
  }
  return out;
}

test('a page side holds the most slots of a power of two that fit 2 048 texels, 128 at most', () => {
  assert.equal(DECAL_PAGE_MAX_PX, 2048);
  assert.equal(decalPageMaxSide(8), 128);
  assert.equal(decalPageMaxSide(16), 128);
  assert.equal(decalPageMaxSide(64), 32);
  assert.equal(decalPageMaxSide(100), 16);
  assert.equal(decalPageMaxSide(256), 8);
  assert.equal(decalPageMaxSide(1500), 1);
  assert.equal(decalPageMaxSide(2048), 1);
});

test('pages grow 2, 4, 8, 16, 32 slots a side, then more of the largest; slot s sits at column s % n, row s / n', () => {
  const { worker, pages } = makePages({ tileSize: 64, tilesX: 64, tilesY: 64 });
  const sides = [];
  pages.onPageCreated((page) => sides.push(page.slotsPerSide));
  const words = [];
  for (let t = 0; t < 4 + 16 + 64 + 256 + 1024 + 1025; t++) words.push(pages.claimTile(t, -1));
  assert.deepEqual(sides, [2, 4, 8, 16, 32, 32, 32]);
  assert.deepEqual(
    pages.pages.map((p) => [p.index, p.slotsPerSide, p.sizePx]),
    [[0, 2, 128], [1, 4, 256], [2, 8, 512], [3, 16, 1024], [4, 32, 2048], [5, 32, 2048], [6, 32, 2048]]
  );
  // The words: page << 16 | slot + 1, the slots handed out in order.
  assert.deepEqual(words.slice(0, 6), [1, 2, 3, 4, (1 << 16) | 1, (1 << 16) | 2]);
  assert.equal(words[4 + 16 + 5], (2 << 16) | 6);
  for (let t = 0; t < words.length; t++) assert.equal(pages.tileWord[t], words[t]);
  // Page 2 (8 a side): slot 13 is column 5, row 1.
  assert.deepEqual(slotCorner(pages, (2 << 16) | 14), [5 * 64, 64]);
  assert.equal(pages.pages[0].renderTexture.source.format, 'rgba8unorm');
  assert.equal(pages.pages[0].renderTexture.source.alphaMode, 'premultiplied-alpha');
  assert.equal(pages.pages[0].renderTexture.width, 128);
  assert.deepEqual([...pages.pages[3].uPage], [3, 16, 64, 1024]);
  // Each page's tile draw is in the decal container; its stampRoot holds its erase draw.
  assert.equal(worker.decalTileContainer.children.length, 7);
  assert.equal(pages.pages[0].stampRoot.children.length, 1);
  assert.equal(pages.pageCount, 7);
  assert.equal(pages.tileCount, words.length);
  assert.equal(pages.megabytes, (128 ** 2 + 256 ** 2 + 512 ** 2 + 1024 ** 2 + 3 * 2048 ** 2) * 4 / (1 << 20));
});

test('a page is no bigger than the tiles still without a slot want; a tile already claimed keeps its word; off the grid is 0', () => {
  const { pages } = makePages({ tileSize: 64, tilesX: 3, tilesY: 2 });
  for (let t = 0; t < 6; t++) pages.claimTile(t, -1);
  // 6 tiles: 2 x 2, then not 4 x 4 for the 2 left: halved while its half holds them, 2 x 2.
  assert.deepEqual(pages.pages.map((p) => p.slotsPerSide), [2, 2]);
  assert.equal(pages.claimTile(4, -1), pages.tileWord[4]);
  assert.equal(pages.claimTile(6, -1), 0);
  assert.equal(pages.claimTile(-1, -1), 0);
  // Every tile has a slot: no page more, ever (the margin too).
  pages.afterPresent();
  assert.equal(pages.pages.length, 2);
});

test('a tile wider than 2 048 texels throws, naming decalsTileSize and decalsResolution; 2 048 is one slot a page', () => {
  const big = new DecalPages(fakeWorker({ tileSize: 600, resolution: 4 }));
  assert.throws(() => big.create(), /2400 texels wide \(particle\.decalsTileSize 600 × decalsResolution 4\)/);
  const { pages } = makePages({ tileSize: 1024, resolution: 2, tilesX: 4, tilesY: 4 });
  pages.claimTile(0, -1);
  pages.claimTile(1, -1);
  assert.deepEqual(pages.pages.map((p) => [p.slotsPerSide, p.sizePx]), [[1, 2048], [1, 2048]]);
  assert.equal(pages.tileWord[1], (1 << 16) | 1);
});

test('the hint page takes a tile while it has room; a box goes whole to one page, a page made for it when none has room', () => {
  const { pages } = makePages({ tileSize: 64, tilesX: 32, tilesY: 32 });
  pages.claimTile(0, -1); // page 0, 2 x 2
  for (let t = 1; t < 6; t++) pages.claimTile(t, -1); // page 0 full, page 1 (4 x 4) holds 2
  assert.equal(pages.tileWord[5] >>> 16, 1);
  // The hint, page 1, has room: the tile goes there though page 1 is the only one with room anyway.
  assert.equal(pages.claimTile(40, 1) >>> 16, 1);
  // A 4 x 4 box of new tiles (16) fits no page (page 1 has 13 free): page 2 (8 x 8) is made for it, and all go there.
  const page = pages.claimBox(Float32Array.of(10 * 64, 10 * 64, 14 * 64, 14 * 64), 0, 1, false);
  assert.equal(page, 2);
  for (let ty = 10; ty < 14; ty++) for (let tx = 10; tx < 14; tx++) assert.equal(pages.tileWord[tx + ty * 32] >>> 16, 2);
  // A box over tiles of page 2 and new ones: the new go to page 2, which holds the others.
  assert.equal(pages.claimBox(Float32Array.of(13 * 64 + 1, 13 * 64 + 1, 15 * 64 - 1, 15 * 64 - 1), 0, 1, false), 2);
  assert.equal(pages.tileWord[14 + 14 * 32] >>> 16, 2);
  // A box past the grid: its tiles in it only; wholly off: -1.
  assert.equal(pages.claimBox(Float32Array.of(-500, -500, -100, -100), 0, -1, false), -1);
  assert.equal(pages.claimBox(Float32Array.of(31 * 64 + 5, 0, 40 * 64, 10), 0, -1, false) >= 0, true);
  assert.notEqual(pages.tileWord[31], 0);
});

test('pins: claimBox with pin counts each tile once a call, releaseBox takes one off', () => {
  const { pages } = makePages({ tileSize: 64, tilesX: 8, tilesY: 8 });
  pages.claimBox(Float32Array.of(0, 0, 127, 63), 0, -1, true);
  pages.claimBox(Float32Array.of(64, 0, 127, 63), 0, -1, true);
  assert.deepEqual([...pages._pins.subarray(0, 3)], [1, 2, 0]);
  pages.releaseBox(Float32Array.of(0, 0, 127, 63), 0);
  assert.deepEqual([...pages._pins.subarray(0, 3)], [0, 1, 0]);
  pages.releaseBox(Float32Array.of(0, 0, 127, 63), 0);
  pages.releaseBox(Float32Array.of(0, 0, 127, 63), 0);
  assert.deepEqual([...pages._pins.subarray(0, 3)], [0, 0, 0]);
});

test('the margin: a page after the first present, and one more after a frame that took more slots than are left', () => {
  const { pages } = makePages({ tileSize: 64, tilesX: 64, tilesY: 64 });
  assert.equal(pages.pages.length, 0);
  pages.afterPresent();
  assert.equal(pages.pages.length, 1, 'fewer than 3 slots free: a page');
  assert.equal(pages.pagesMadeInFrame, 0);
  for (let t = 0; t < 60; t++) pages.claimTile(t, -1);
  // Pages 1 (4 x 4) and 2 (8 x 8) were made in the frame: 84 slots, 60 taken.
  assert.equal(pages.pages.length, 3);
  pages.afterPresent();
  assert.equal(pages.pagesMadeInFrame, 2);
  assert.equal(pages.pages.length, 4, '24 free, under the 60 one frame took: a page more');
  assert.equal(pages.freeSlots, 84 + 256 - 60);
  pages.afterPresent();
  assert.equal(pages.pages.length, 4, 'enough free now');
  assert.equal(pages.pagesMadeInFrame, 0);
});

test('the cap: a new tile takes the slot of the farthest tile out of view, not pinned, not used this frame; none: dropped, said once', () => {
  // 64 px tiles, 0.25 MB: four pages of 2 x 2 slots (64 KB each), 16 slots.
  const { pages } = makePages({ tileSize: 64, tilesX: 16, tilesY: 16, maxMegabytes: 0.25 });
  pages.cull(1, 0, 0, 0); // the view: tiles 0..4 x 0..4, its centre (128, 128)
  const row = 10;
  for (let tx = 0; tx < 16; tx++) pages.claimTile(tx + row * 16, -1);
  assert.deepEqual(pages.pages.map((p) => p.slotsPerSide), [2, 2, 2, 2]);
  assert.equal(pages.freeSlots, 0);
  pages.afterPresent();
  assert.equal(pages.pages.length, 4, 'no page past the cap');
  pages.claimBox(Float32Array.of(15 * 64 + 1, row * 64 + 1, 16 * 64 - 1, (row + 1) * 64 - 1), 0, -1, true); // (15, 10) pinned
  pages.claimTile(14 + row * 16, -1); // (14, 10) used this frame
  const victimWord = pages.tileWord[13 + row * 16];
  const fresh = 0 + 15 * 16;
  assert.equal(pages.claimTile(fresh, -1), victimWord, 'the farthest free tile, (13, 10), gave its slot');
  assert.equal(pages.tileWord[13 + row * 16], 0);
  const victimPage = pages.pages[victimWord >>> 16];
  assert.equal(victimPage.eraseCount, 1);
  assert.deepEqual([...victimPage.eraseInstances.subarray(0, 2)], slotCorner(pages, victimWord));
  assert.equal(victimPage.marked, true);
  assert.equal(pages.tileCount, 16);
  // Its erase is drawn first in the page's pass, then gone.
  pages.renderStamps();
  const pass = pages.worker.renders.find((r) => r.target === victimPage.renderTexture);
  assert.equal(pass.erases, 1);
  assert.equal(victimPage.eraseCount, 0);
  assert.equal(victimPage.eraseMesh.visible, false);
  pages.afterPresent();
  assert.equal(pages.tilesRecycled, 1);
  // Only tiles in view, pinned or used this frame left: a new tile is dropped, and the cap said once.
  const warn = console.warn;
  const said = [];
  console.warn = (text) => said.push(text);
  try {
    // In view: they take the slots of the farthest four, (14, 10), (0, 15), (12, 10) and (11, 10).
    for (let tx = 0; tx < 4; tx++) pages.claimTile(tx, -1);
    assert.deepEqual([14 + row * 16, 15 * 16, 12 + row * 16, 11 + row * 16].map((t) => pages.tileWord[t]), [0, 0, 0, 0]);
    pages.claimBox(Float32Array.of(0, row * 64 + 1, 11 * 64 - 1, (row + 1) * 64 - 1), 0, -1, true); // (0..10, 10) pinned, (15, 10) already
    pages.afterPresent();
    assert.equal(pages.claimTile(5 + 5 * 16, -1), 0);
    assert.equal(pages.claimTile(6 + 5 * 16, -1), 0);
  } finally {
    console.warn = warn;
  }
  assert.equal(said.length, 1);
  assert.match(said[0], /decalsMaxMegabytes \(0\.25 MB\)/);
  for (let tx = 0; tx < 4; tx++) assert.notEqual(pages.tileWord[tx], 0, 'the tiles in view keep their slots');
});

test('a tile in view given its slot this frame is drawn this frame: flush makes the tile draw again', () => {
  const { worker, pages } = makePages({ tileSize: 64, tilesX: 16, tilesY: 16 });
  pages.cull(1, 0, 0, 0);
  assert.equal(pages.tilesDrawn, 0);
  const word = pages.claimTile(1 + 2 * 16, -1);
  pages.claimTile(10 + 10 * 16, -1); // out of view
  const page = pages.pages[0];
  assert.equal(page.tileMesh.visible, false, 'not before the flush');
  pages.flush();
  assert.equal(page.tileCount, 1);
  assert.deepEqual([...page.tileInstances.subarray(0, 3)], [64, 128, (word & 0xffff) - 1]);
  assert.equal(page.tileGeometry.instanceCount, 1);
  assert.equal(page.tileMesh.visible, true);
  assert.equal(pages.tilesDrawn, 1);
  assert.equal(worker.decalTileContainer.children.includes(page.tileMesh), true);
  // The view moves onto the other tile: the draw follows.
  pages.cull(1, 600, 600, 0);
  assert.equal(page.tileCount, 1);
  assert.deepEqual([...page.tileInstances.subarray(0, 3)], [640, 640, 1]);
  // A turned view draws the tiles under its bounding box.
  pages.cull(1, 0, 0, Math.PI / 4);
  assert.deepEqual(Array.from(pages._view), [0, 0, 4, 4]);
});

test('WebGL: the page table goes up whole at the first flush, then only its changed rows, the unpack state kept', () => {
  const renderer = fakeGlRenderer();
  const { pages } = makePages({ tileSize: 64, tilesX: 8, tilesY: 6, renderer });
  pages.claimTile(3, -1);
  renderer.state.premultiply = true;
  pages.flush();
  const first = renderer.calls.filter((c) => c.fn === 'texImage2D');
  assert.equal(first.length, 1);
  assert.equal(first[0].internal, renderer.gl.R32UI);
  assert.equal(first[0].format, renderer.gl.RED_INTEGER);
  assert.deepEqual([first[0].w, first[0].h], [8, 6]);
  assert.equal(renderer.calls.find((c) => c.fn === 'bind').unit, 31, 'the top unit (integer textures)');
  const table = renderer.glSources.get(pages.pageTableSource).texture;
  assert.deepEqual([...table.words], [...pages.tileWord]);
  assert.equal(renderer.state.premultiply, true, 'Pixi keeps a copy of the unpack state: it is put back');
  renderer.calls.length = 0;
  pages.claimTile(2 + 4 * 8, -1);
  pages.claimTile(5 + 2 * 8, -1);
  pages.flush();
  const band = renderer.calls.filter((c) => c.fn === 'texSubImage2D');
  assert.equal(band.length, 1);
  assert.deepEqual([band[0].x, band[0].y, band[0].w, band[0].h, band[0].offset], [0, 2, 8, 3, 16]);
  assert.equal(band[0].premultiply, false);
  assert.deepEqual([...table.words], [...pages.tileWord]);
  renderer.calls.length = 0;
  pages.flush();
  assert.equal(renderer.calls.length, 0, 'nothing changed: nothing sent');
});

test('WebGPU: the page table is an r32uint texture pinned to its source, its changed rows written from their offset', async () => {
  const renderer = fakeGpuRenderer();
  const { pages } = makePages({ tileSize: 64, tilesX: 8, tilesY: 6, webgpu: true, renderer });
  // The programs parse on the vendored Pixi: the tile draw's resources in group 2.
  const groups = pages._tileProgram.gpuProgram.structsAndGroups.groups.filter((g) => g.group === 2);
  assert.deepEqual(groups.map((g) => [g.binding, g.name]), [[0, 'uTiles'], [1, 'uTilesSampler'], [2, 'uniforms']]);
  pages.claimTile(3, -1);
  pages.flush();
  const table = pages._tableGpuTexture;
  assert.equal(table.label, 'weed-decal-page-table');
  assert.deepEqual([table.width, table.height], [8, 6]);
  assert.equal(pages.pageTableSource._gpuData[renderer.uid].gpuTexture, table);
  assert.deepEqual([...new Uint32Array(table.bytes.buffer)], [...pages.tileWord]);
  renderer.writes.length = 0;
  pages.claimTile(2 + 3 * 8, -1);
  pages.claimTile(5 + 4 * 8, -1);
  pages.flush();
  assert.equal(renderer.writes.length, 1);
  const w = renderer.writes[0];
  assert.deepEqual([w.origin.y, w.layout.offset, w.layout.bytesPerRow, w.size.width, w.size.height], [3, 3 * 8 * 4, 32, 8, 2]);
  assert.deepEqual([...new Uint32Array(table.bytes.buffer)], [...pages.tileWord]);
  // The tile draw binds the page and its sampler.
  const page = pages.pages[0];
  assert.equal(page.tileShader.resources.uTiles, page.renderTexture.source);
  assert.equal(page.tileShader.resources.uTilesSampler, page.renderTexture.source.style);
  pages.destroy();
  assert.equal(table.destroyed, true);
});

test('renderStamps: each marked page renders its stampRoot into itself, cleared the first time only; the GPU away, it waits', () => {
  const { worker, pages } = makePages({ tileSize: 64, tilesX: 16, tilesY: 16 });
  for (let t = 0; t < 5; t++) pages.claimTile(t, -1);
  pages.mark(0);
  pages.mark(1);
  pages.mark(0);
  pages.renderStamps();
  assert.deepEqual(worker.renders.map((r) => [r.container, r.target, r.clear]), [
    [pages.pages[0].stampRoot, pages.pages[0].renderTexture, true],
    [pages.pages[1].stampRoot, pages.pages[1].renderTexture, true],
  ]);
  assert.equal(pages.pagesStamped, 0, 'counted at the present');
  pages.afterPresent();
  assert.equal(pages.pagesStamped, 2);
  worker.renders.length = 0;
  pages.mark(1);
  pages.renderStamps();
  assert.deepEqual(worker.renders.map((r) => [r.target, r.clear]), [[pages.pages[1].renderTexture, false]]);
  worker.renders.length = 0;
  worker.gpuLive = false;
  pages.mark(0);
  pages.renderStamps();
  assert.equal(pages.pages[0].marked, true);
  worker.gpuLive = true;
  pages.renderStamps();
  assert.deepEqual(worker.renders.map((r) => r.target), [pages.pages[0].renderTexture]);
  assert.equal(pages._renderOpts.container, null, 'the options hold no page after');
  assert.equal(pages._renderOpts.transform, null);
});

test('onPageCreated tells of the pages made and to come; offPageCreated stops it', () => {
  const { pages } = makePages({ tileSize: 64, tilesX: 16, tilesY: 16 });
  pages.claimTile(0, -1);
  const seen = [];
  const fn = (page) => seen.push(page.index);
  pages.onPageCreated(fn);
  assert.deepEqual(seen, [0]);
  for (let t = 1; t < 5; t++) pages.claimTile(t, -1);
  assert.deepEqual(seen, [0, 1]);
  pages.offPageCreated(fn);
  for (let t = 5; t < 30; t++) pages.claimTile(t, -1);
  assert.deepEqual(seen, [0, 1]);
});

/** A load's tiles: 40, 3, 10 and 7 (empty), each its own pattern. */
function loadTiles(tilePx) {
  const indices = Uint32Array.from([40, 3, 10, 7]);
  const tiles = [tileTexels(tilePx, 5), tileTexels(tilePx, 9), tileTexels(tilePx, 2), tileTexels(tilePx, 0)];
  return { indices, tiles, bytes: joinTiles(tiles) };
}

test('WebGL: a load writes its tiles into slots at once (before any page or frame); a save reads them back on its own timer', async () => {
  const renderer = fakeGlRenderer({ fenceDelay: 3 });
  const { worker, pages } = makePages({ tileSize: 8, tilesX: 8, tilesY: 8, renderer });
  const tilePx = 8;
  const { indices, tiles, bytes } = loadTiles(tilePx);
  renderer.state.premultiply = true;
  assert.equal(pages.writeTiles(indices, bytes.buffer), 4);
  const uploads = renderer.calls.filter((c) => c.fn === 'texSubImage2D' && c.format === renderer.gl.RGBA);
  assert.deepEqual(uploads.map((c) => [c.x, c.y, c.w, c.h]), [[0, 0, 8, 8], [8, 0, 8, 8], [0, 8, 8, 8], [8, 8, 8, 8]]);
  assert.equal(uploads[0].premultiply, false, 'premultiplied already: uploaded as is');
  assert.equal(renderer.state.premultiply, true);
  assert.equal(pages.pages[0].cleared, true, 'the first stamp pass keeps what the load wrote');
  // The tile draw shows them at the first frame.
  pages.cull(1, 0, 0, 0);
  assert.equal(pages.tilesDrawn, 4);
  // The save: frames paused, nobody calls poll; the fence is looked at on the pages' own timer.
  const read = await pages.readTiles();
  assert.deepEqual([...read.indices], [3, 10, 40]);
  assert.deepEqual(read.bytes, joinTiles([tiles[1], tiles[2], tiles[0]]));
  assert.equal(renderer.calls.filter((c) => c.fn === 'flush').length, 1, 'the commands sent at once');
  assert.deepEqual(renderer.live, { framebuffers: 1, buffers: 0, syncs: 0 });
  // Only the rows of used slots were read: page 0, 16 texels a side, all its 16 rows.
  assert.deepEqual(renderer.calls.filter((c) => c.fn === 'readPixels').map((c) => [c.w, c.h]), [[16, 16]]);
  // A second load over a new scene's pages gives the same floor back.
  const again = new DecalPages(fakeWorker({ tileSize: 8, tilesX: 8, tilesY: 8, renderer }));
  again.create();
  assert.equal(again.writeTiles(read.indices, read.bytes), 3);
  const back = await again.readTiles();
  assert.deepEqual(back, read);
  again.destroy();
  pages.destroy();
  assert.deepEqual(renderer.live, { framebuffers: 0, buffers: 0, syncs: 0 });
  assert.equal(worker.released.length, 1);
});

test('WebGPU: a load writes its tiles with writeTexture; a save copies the used rows (rows aligned to 256 bytes) and maps them', async () => {
  const renderer = fakeGpuRenderer();
  const { pages } = makePages({ tileSize: 8, tilesX: 8, tilesY: 8, webgpu: true, renderer });
  const { indices, tiles, bytes } = loadTiles(8);
  // Part of a bigger buffer, as a message's may be.
  const inside = new Uint8Array(bytes.length + 12);
  inside.set(bytes, 12);
  assert.equal(pages.writeTiles(indices, inside.subarray(12)), 4);
  const pageTexture = renderer.gpuSources.get(pages.pages[0].renderTexture.source);
  const uploads = renderer.writes.filter((w) => w.texture === pageTexture);
  assert.deepEqual(uploads.map((w) => [w.origin.x, w.origin.y, w.layout.bytesPerRow]), [[0, 0, 32], [8, 0, 32], [0, 8, 32], [8, 8, 32]]);
  // One more tile on a second page, read back too.
  const fifth = tileTexels(8, 11);
  pages.writeTiles([63], fifth);
  assert.equal(pages.tileWord[63] >>> 16, 1);
  const read = await pages.readTiles();
  assert.deepEqual([...read.indices], [3, 10, 40, 63]);
  assert.deepEqual(read.bytes, joinTiles([tiles[1], tiles[2], tiles[0], fifth]));
  assert.equal(renderer.submits.length, 1, 'its own submit');
  const copies = renderer.submits[0][0].ops;
  assert.deepEqual(copies.map((op) => [op.dst.bytesPerRow, op.size.width, op.size.height]), [[256, 16, 16], [256, 32, 8]]);
  assert.equal(renderer.live.buffers, 0, 'the read buffers destroyed');
  pages.destroy();
});

test('readTiles with no page, or no renderer, resolves empty; the release rejects a read still waiting and frees its objects', async () => {
  const renderer = fakeGlRenderer({ fenceDelay: 1000 });
  const { pages } = makePages({ tileSize: 8, tilesX: 4, tilesY: 4, renderer });
  const empty = await pages.readTiles();
  assert.deepEqual([empty.indices.length, empty.bytes.length], [0, 0]);
  pages.writeTiles([1], tileTexels(8, 3));
  const waiting = pages.readTiles();
  assert.equal(renderer.live.buffers, 1);
  pages.destroy();
  await assert.rejects(waiting, /released before their readback finished/);
  assert.deepEqual(renderer.live, { framebuffers: 0, buffers: 0, syncs: 0 });
  const none = new DecalPages(fakeWorker({ tileSize: 8 }));
  none.create();
  assert.deepEqual((await none.readTiles()).indices.length, 0);
  assert.equal(none.writeTiles([1], tileTexels(8, 3)), 0, 'no renderer: nothing restored');
});

test('destroy releases every page, draw, buffer and the table; it works without create, and create starts again from no page', () => {
  const renderer = fakeGlRenderer();
  const { worker, pages } = makePages({ tileSize: 64, tilesX: 16, tilesY: 16, renderer });
  for (let t = 0; t < 30; t++) pages.claimTile(t, -1);
  pages.flush();
  const made = pages.pages.slice();
  const sources = made.map((page) => page.renderTexture.source);
  const table = pages.pageTableSource;
  const quad = pages._quad;
  assert.equal(made.length, 3);
  pages.destroy();
  assert.equal(pages.pages.length, 0);
  assert.equal(worker.decalTileContainer.children.length, 0);
  for (const source of sources) assert.equal(source.destroyed, true);
  for (const page of made) {
    assert.equal(page.renderTexture.destroyed, true);
    assert.equal(page.tileBuffer.destroyed, true);
    assert.equal(page.eraseBuffer.destroyed, true);
    assert.equal(page.tileMesh.destroyed, true);
    assert.equal(page.eraseMesh.destroyed, true);
    assert.equal(page.stampRoot.destroyed, true);
  }
  assert.deepEqual(worker.released, made.map((p) => p.renderTexture), 'each page let go of its bind groups first');
  assert.equal(table.destroyed, true);
  assert.equal(quad.destroyed, true);
  assert.equal(pages.pageTableSource, null);
  assert.deepEqual([pages.pageCount, pages.tileCount, pages.megabytes, pages.freeSlots], [0, 0, 0, 0]);
  pages.destroy();
  new DecalPages(fakeWorker()).destroy();
  pages.create();
  assert.equal(pages.claimTile(7, -1), 1);
  assert.equal(pages.pages.length, 1);
  pages.flush();
  assert.equal(renderer.calls.filter((c) => c.fn === 'texImage2D').length, 2, 'the new table sent whole');
  pages.destroy();
});
