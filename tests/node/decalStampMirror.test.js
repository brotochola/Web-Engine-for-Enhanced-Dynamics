// A mirrored stamp on the real particle worker: a particle drawn flipped (flipX, flipY) lands on the floor flipped, as it
// was drawn (it landed unflipped), and a stamp with a negative scale is its mirror image (an upright one stamped
// nothing, and said nothing). And one drawn with an alpha past 1 lands as the opaque picture it is drawn as.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { Decal } from '../../src/core/decal.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { createDecalMemory } from '../../src/util/decalMemory.js';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';

const TILE = 64;
const TEX = 8;
const ID = 3;

/** Four quarters, each its own colour: red | green over blue | white. */
function quarters() {
  const rgba = new Uint8ClampedArray(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const right = x >= TEX / 2;
      const low = y >= TEX / 2;
      rgba.set([!right && low ? 0 : right && !low ? 0 : 255, right ? 255 : 0, low ? 255 : 0, 255], (y * TEX + x) * 4);
    }
  }
  return rgba;
}

async function boot() {
  const textures = { [ID]: { width: TEX, height: TEX, rgba: quarters().buffer } };
  const m = createDecalMemory({ totalTiles: 4, tilePixelSize: TILE, textures });
  const ring = Decal.createStampRingSab();
  const worker = await loadWorker('particleWorker.js', 'particleWorker');
  await initWorker(worker, {
    config: {
      worldWidth: 2 * TILE,
      worldHeight: 2 * TILE,
      particle: { decals: true, decalsTileSize: TILE, decalsResolution: 1, decalsTilePixelSize: TILE },
    },
    globalEntityCount: 16,
    buffers: { decalStampRing: ring, decalsTilesRGBA: m.buffer },
    extra: {
      decals: {
        enabled: true, tileSize: TILE, tilePixelSize: TILE, resolution: 1, tilesX: 2, tilesY: 2, totalTiles: 4,
        tilesRGBA: m.buffer, tilesDirty: new SharedArrayBuffer(4), stampRing: ring, textures,
        memory: m.memory, memoryLayout: m.layout,
      },
    },
  });
  const tiles = new Uint8Array(m.buffer, 0, m.layout.tileBytes);
  const NAMES = { '255,0,0': 'R', '0,255,0': 'G', '0,0,255': 'B', '255,255,255': 'W', '0,0,0': '.' };
  return {
    worker,
    /** Every floor pixel, and the tiles wiped for the next stamp. */
    pixels() {
      worker.flushDecalStamps();
      const seen = tiles.slice();
      tiles.fill(0);
      return seen;
    },
    /** The stamp around (cx, cy) as a letter a quarter, in reading order, and the tiles wiped for the next one. */
    floor(cx, cy) {
      worker.flushDecalStamps();
      const at = (x, y) => {
        const tile = ((x / TILE) | 0) + ((y / TILE) | 0) * 2;
        const o = (tile * TILE * TILE + (y % TILE) * TILE + (x % TILE)) * 4;
        return NAMES[[tiles[o], tiles[o + 1], tiles[o + 2]].map((v) => (v > 250 ? 255 : v)).join()] ?? '?';
      };
      const seen = [[-2, -2], [2, -2], [-2, 2], [2, 2]].map(([dx, dy]) => at(cx + dx, cy + dy)).join('');
      tiles.fill(0);
      return seen;
    },
  };
}

/** The four mirror images, as [flipX, flipY, what lies on the floor]. */
const FLIPS = [[0, 0, 'RGBW'], [1, 0, 'GRWB'], [0, 1, 'BWRG'], [1, 1, 'WBGR']];

test('a stamp with a negative scale is the picture mirrored', async () => {
  const { worker, floor } = await boot();
  for (const [fx, fy, want] of FLIPS) {
    // In a tile and across four.
    for (const at of [32, TILE]) {
      worker.stampParticleToTile(at, at, 0xffffff, fx ? -1 : 1, fy ? -1 : 1, ID, 1, 0, 1, 0);
      assert.equal(floor(at, at), want, `scale ${fx ? -1 : 1}, ${fy ? -1 : 1} at ${at}`);
    }
  }
});

/** A pool of its own, and `land(look)`: a particle emitted at (32, 32) with that look, landed on the floor. */
function particlePool(worker) {
  const max = 8;
  ParticleComponent.initializeArrays(new SharedArrayBuffer(ParticleComponent.getBufferSize(max)), max);
  ParticleComponent.particleCount = max;
  ParticleEmitter.reset();
  ParticleEmitter.initialize(max);
  ParticleEmitter.initializeFreeList(new SharedArrayBuffer(max * 2), new SharedArrayBuffer(8));
  ParticleEmitter.resetFreeListInterleaved(1);
  return (look) => {
    ParticleEmitter.emit({ count: 1, x: 32, y: 32, z: 0, scale: 1, ...look });
    const i = ParticleComponent.active.indexOf(1);
    ParticleComponent.textureId[i] = ID;
    ParticleComponent.active[i] = 0;
    worker.particlesToStamp = Uint16Array.of(i);
    worker.particlesToStampCount = 1;
    worker.stampCollectedParticles();
  };
}

test('a particle drawn flipped lands flipped', async () => {
  const { worker, floor } = await boot();
  const land = particlePool(worker);
  for (const [flipX, flipY, want] of FLIPS) {
    land({ flipX: !!flipX, flipY: !!flipY });
    assert.equal(floor(32, 32), want, `flipX ${flipX}, flipY ${flipY}`);
  }
});

test('an alpha past 1 lands as the opaque picture it is drawn as', async () => {
  const { worker, pixels } = await boot();
  const land = particlePool(worker);
  const tint = 0x803020;
  for (const alpha of [1.5, 2, 40]) {
    land({ tint, alpha: 1 });
    const opaque = pixels();
    assert.ok(opaque.some((v) => v !== 0));
    land({ tint, alpha });
    assert.deepEqual(pixels(), opaque, `a particle of alpha ${alpha}`);
    worker.stampParticleToTile(32, 32, tint, 1, 1, ID, alpha, 0, 1, 0);
    assert.deepEqual(pixels(), opaque, `a stamp of alpha ${alpha}`);
  }
});
