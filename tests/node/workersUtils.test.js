import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RENDERER_STATS,
  SPATIAL_STATS,
  PRE_RENDER_STATS,
  createStatsReader,
  createStatsWriter,
  createMultiWorkerStatsReaderArray,
  createMultiWorkerStatsWriter,
  getEntityHomeCellIndex,
} from '../../src/util/workersUtils.js';

test('single-worker stats readers share the same buffer layout', () => {
  const buffer = new SharedArrayBuffer(RENDERER_STATS.BUFFER_SIZE);
  const writer = createStatsWriter(buffer, RENDERER_STATS);
  const reader = createStatsReader(buffer, RENDERER_STATS);

  writer[RENDERER_STATS.FPS] = 144.5;
  writer[RENDERER_STATS.DRAW_CALLS] = 321;
  writer[RENDERER_STATS.MSG_MS] = 2.5;

  assert.equal(reader[RENDERER_STATS.FPS], 144.5);
  assert.equal(reader[RENDERER_STATS.DRAW_CALLS], 321);
  assert.equal(reader[RENDERER_STATS.MSG_MS], 2.5);
});

test('RENDERER_STATS peel load keys sit inside the stride', () => {
  // 16 and 17 are retired (the decal tile counters of the CPU path): no key claims them and nothing else moved into them.
  assert.equal(RENDERER_STATS.DECAL_TILES_DIRTY, undefined);
  assert.equal(RENDERER_STATS.DECAL_TILES_UPLOADED, undefined);
  assert.equal(RENDERER_STATS.SCENERY_COUNT, 18);
  assert.equal(RENDERER_STATS.MESH_FILL_INSTANCES, 19);
  assert.equal(RENDERER_STATS.MESH_RT_DRAWS, 20);
  assert.equal(RENDERER_STATS.SORT_MS, 21);
  assert.equal(RENDERER_STATS.QUEUE_MS, 22);
  assert.equal(RENDERER_STATS.PRESENT_MS, 23);
  assert.equal(RENDERER_STATS.GPU_CUSTOM_MS, 32);
  assert.equal(RENDERER_STATS.GPU_TIMER, 33);
  assert.equal(RENDERER_STATS.GPU_SORT_MS, 34);
  assert.equal(RENDERER_STATS.LAST_UPLOAD_MS, 35);
  assert.equal(RENDERER_STATS.NEW_QUEUE, 36);
  // E-01 took 37 (WAIT_MS) and 38 (IDLE_MS), so the stride moved 37 -> 39.
  assert.equal(RENDERER_STATS.WAIT_MS, 37);
  assert.equal(RENDERER_STATS.IDLE_MS, 38);
  // E-197 took 39 to 41 (INPUT_LAG_MS, INPUT_LAG_P95_MS, INPUT_LAG_N), so the stride moved 39 -> 42.
  assert.equal(RENDERER_STATS.INPUT_LAG_MS, 39);
  assert.equal(RENDERER_STATS.INPUT_LAG_N, 41);
  // DX-LIGHTTICK took 42 (LIGHT_FRAMES), so the stride moved 42 -> 43.
  assert.equal(RENDERER_STATS.LIGHT_FRAMES, 42);
  // DX-AUTOQUALITY took 43 (QUALITY_LEVEL), so the stride moved 43 -> 44.
  assert.equal(RENDERER_STATS.QUALITY_LEVEL, 43);
  // DX-GPUDECALS took 44 to 53 (the ten DECAL_* stats of the GPU floor), so the stride moved 44 -> 54.
  assert.equal(RENDERER_STATS.DECAL_STAMPS, 44);
  assert.equal(RENDERER_STATS.DECAL_LANDING_CANDIDATES, 45);
  assert.equal(RENDERER_STATS.DECAL_PAGES, 46);
  assert.equal(RENDERER_STATS.DECAL_PAGES_STAMPED, 47);
  assert.equal(RENDERER_STATS.DECAL_PAGES_IN_FRAME, 48);
  assert.equal(RENDERER_STATS.DECAL_TILES, 49);
  assert.equal(RENDERER_STATS.DECAL_TILES_DRAWN, 50);
  assert.equal(RENDERER_STATS.DECAL_TILES_RECYCLED, 51);
  assert.equal(RENDERER_STATS.DECAL_MB, 52);
  assert.equal(RENDERER_STATS.DECAL_STAMPS_DROPPED, 53);
  // LW-6 took 54 (LIGHT_ROWS_AGE) and 55 (MAPS_LATE), so the stride moved 54 -> 56.
  assert.equal(RENDERER_STATS.LIGHT_ROWS_AGE, 54);
  assert.equal(RENDERER_STATS.MAPS_LATE, 55);
  // LW-8 took 56 (LIGHT_MAP_FRAMES) and 57 (LIGHT_ROWS_OLD): the stride moved 56 -> 58.
  assert.equal(RENDERER_STATS.LIGHT_MAP_FRAMES, 56);
  assert.equal(RENDERER_STATS.LIGHT_ROWS_OLD, 57);
  assert.equal(RENDERER_STATS.STRIDE_FLOATS, 58);
  assert.equal(RENDERER_STATS.BUFFER_SIZE, 58 * 4);
  const buffer = new SharedArrayBuffer(RENDERER_STATS.BUFFER_SIZE);
  const writer = createStatsWriter(buffer, RENDERER_STATS);
  const reader = createStatsReader(buffer, RENDERER_STATS);
  writer[RENDERER_STATS.DECAL_STAMPS_DROPPED] = 48;
  writer[RENDERER_STATS.MESH_RT_DRAWS] = 1;
  assert.equal(reader[RENDERER_STATS.DECAL_STAMPS_DROPPED], 48);
  assert.equal(reader[RENDERER_STATS.MESH_RT_DRAWS], 1);
});

test('multi-worker stats views stay isolated by worker stride', () => {
  const workerCount = 2;
  const buffer = new SharedArrayBuffer(
    SPATIAL_STATS.BUFFER_SIZE_PER_WORKER * workerCount
  );
  const worker0 = createMultiWorkerStatsWriter(buffer, SPATIAL_STATS, 0);
  const worker1 = createMultiWorkerStatsWriter(buffer, SPATIAL_STATS, 1);
  const readers = createMultiWorkerStatsReaderArray(buffer, SPATIAL_STATS, workerCount);

  worker0[SPATIAL_STATS.FPS] = 61;
  worker0[SPATIAL_STATS.ENTITIES_PROCESSED] = 610;
  worker1[SPATIAL_STATS.FPS] = 119;
  worker1[SPATIAL_STATS.ENTITIES_PROCESSED] = 2380;

  assert.equal(readers[0][SPATIAL_STATS.FPS], 61);
  assert.equal(readers[0][SPATIAL_STATS.ENTITIES_PROCESSED], 610);
  assert.equal(readers[1][SPATIAL_STATS.FPS], 119);
  assert.equal(readers[1][SPATIAL_STATS.ENTITIES_PROCESSED], 2380);
});

test('getEntityHomeCellIndex returns -1 when out of bounds', () => {
  assert.equal(getEntityHomeCellIndex(10, 10, 0.1, 4, 4), 5);
  assert.equal(getEntityHomeCellIndex(-11, 10, 0.1, 4, 4), -1);
  assert.equal(getEntityHomeCellIndex(10, 999, 0.1, 4, 4), -1);
});

test('PRE_RENDER_STATS sprite pack sits past the old stride', () => {
  assert.equal(PRE_RENDER_STATS.ADOBE_MS, 15);
  assert.equal(PRE_RENDER_STATS.WAIT_MS, 16);
  assert.equal(PRE_RENDER_STATS.SPRITE_PACK_MS, 17);
  // E-01 took 18 (IDLE_MS), so the stride moved 18 -> 19. WAIT_MS stays at 16:
  // it is still 0 by construction for pre-render (its only sibling wait is the
  // backpressure skip, counted as SKIPPED_FRAMES), but it is now a documented
  // zero rather than an accidental one.
  assert.equal(PRE_RENDER_STATS.IDLE_MS, 18);
  // E-29 took 19 and 20 (VISIBLE_LIGHTS_MS, STAMP_LIGHTS_MS), so the stride moved
  // 19 -> 21. Appending rather than renumbering is the point: slots 0-18 keep their
  // indices, so a saved sitting's sub-timer still means what it meant when it was
  // recorded. `lightTimers.test.js` pins that explicitly.
  // LW-6 moved the light's timers to the lighting worker (LIGHTING_STATS): 13 (SHADOW_Q_MS) and 14 (VISIBILITY_MS) are
  // retired, no key claims them and nothing else moved into them; 19 and 20 went with the stride, which is 19 again.
  for (const key of ['SHADOW_Q_MS', 'VISIBILITY_MS', 'VISIBLE_LIGHTS_MS', 'STAMP_LIGHTS_MS']) {
    assert.equal(PRE_RENDER_STATS[key], undefined, key);
  }
  for (const slot of [13, 14]) assert.ok(!Object.values(PRE_RENDER_STATS).includes(slot), `slot ${slot} retired`);
  assert.equal(PRE_RENDER_STATS.STRIDE_FLOATS, 19);
  assert.equal(PRE_RENDER_STATS.BUFFER_SIZE, 19 * 4);
  assert.equal(PRE_RENDER_STATS.BUFFER_SIZE_PER_WORKER, 19 * 4);
});
