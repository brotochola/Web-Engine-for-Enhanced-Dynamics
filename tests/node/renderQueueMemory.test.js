import test from 'node:test';
import assert from 'node:assert/strict';

import { computeBufferSize, createViews } from '../../src/render/renderQueueLayout.js';
import {
  computeGpuQueueBufferSize, createGpuQueueViews, gpuQueueCaps, GPU_KEYED_CASTER_FLOATS,
} from '../../src/render/gpuQueueLayout.js';
import { computeLightSlotBytes, createLightSlotViews } from '../../src/render/lightSlots.js';
import {
  LIGHT_PACK_RESULTS_BYTES, LIGHT_PACK_TABLE_SLOTS, createRenderQueueMemory, keyedPoseRecordCap, renderQueueMemoryBytes,
} from '../../src/util/renderQueueMemory.js';
import {
  GPU_KEYED_POSE_RECORD_WORDS, keyedExtraWords, keyedMarksBytes, keyedSunRegionBytes,
} from '../../src/render/gpuPackClient.js';
import { poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import {
  EMIT_TABLE_SLOTS, PAINTER_HIST_WORDS, PIXI_INSTANCE_FLOATS, STAMP_GRID_CELLS, STAMP_LIGHT_DOUBLES, STAMP_TABLE_SLOTS,
} from '../../src/util/wasmMemoryMap.js';
import { GPU_PACK_COLUMNS, PAINTER_SLOTS } from '../../src/wasm/kernelTables.js';

// E-76 W9: the render queue's and the GPU queue's buffers as regions of one shared memory. Every
// view a worker makes from the payload's (buffer, byte) pairs lies in its own region.

const MAX = 5000;

function setup() {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes);
  assert.ok(m, 'the memory is made');
  return { m, caps, queueBytes, gpuBytes };
}

function viewsRange(views) {
  let lo = Infinity;
  let hi = 0;
  for (const v of Object.values(views)) {
    if (!ArrayBuffer.isView(v) || v.byteLength === 0) continue;
    lo = Math.min(lo, v.byteOffset);
    hi = Math.max(hi, v.byteOffset + v.byteLength);
  }
  return [lo, hi];
}

test('the regions lie inside the memory, apart, and nothing starts at 0', () => {
  const { m, queueBytes, gpuBytes } = setup();
  const L = m.layout;
  const spans = [
    ['queueA', L.queueAByte, queueBytes],
    ['queueB', L.queueBByte, queueBytes],
    ['gpuA', L.gpuAByte, gpuBytes],
    ['gpuB', L.gpuBByte, gpuBytes],
    ['indices', L.indexByte, L.indexCap * 4],
    ['tables', L.tableByte, L.tableSlots * GPU_PACK_COLUMNS.length * 4],
    ['results', L.resultsByte, 16],
  ].sort((a, b) => a[1] - b[1]);
  assert.ok(spans[0][1] > 0, 'address 0 is the guard');
  for (let k = 0; k < spans.length; k++) {
    const [name, at, bytes] = spans[k];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (k > 0) assert.ok(at >= spans[k - 1][1] + spans[k - 1][2], `${name} overlaps ${spans[k - 1][0]}`);
  }
  assert.equal(L.indexCap, MAX);
});

test('each queue views its own region, and writing one leaves the others alone', () => {
  const { m, caps, queueBytes, gpuBytes } = setup();
  const L = m.layout;
  const qa = createViews(m.buffer, MAX, L.queueAByte);
  const qb = createViews(m.buffer, MAX, L.queueBByte);
  const ga = createGpuQueueViews(m.buffer, caps, L.gpuAByte);
  const gb = createGpuQueueViews(m.buffer, caps, L.gpuBByte);
  for (const [v, at, bytes, name] of [[qa, L.queueAByte, queueBytes, 'queueA'], [qb, L.queueBByte, queueBytes, 'queueB'], [ga, L.gpuAByte, gpuBytes, 'gpuA'], [gb, L.gpuBByte, gpuBytes, 'gpuB']]) {
    const [lo, hi] = viewsRange(v);
    assert.ok(lo >= at && hi <= at + bytes, `${name}'s views stay in [${at}, ${at + bytes}): ${lo}..${hi}`);
  }
  assert.equal(ga.byteLength, gpuBytes, 'the GPU queue reports its own length');
  qa.x.fill(1);
  qa.tint.fill(0xffffffff);
  ga.spritePose.fill(3);
  assert.equal(qb.x.reduce((s, x) => s + x, 0), 0, 'queue B untouched');
  assert.equal(gb.spritePose.reduce((s, x) => s + x, 0), 0, 'GPU queue B untouched');
  assert.equal(new Uint8Array(m.buffer, 0, L.queueAByte).reduce((s, x) => s + x, 0), 0, 'nothing before queue A');
});

test('with the emit spec, the component blocks and the emit state are regions apart from the queues', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const decorations = 700;
  const spriteBytes = SpriteRenderer.getBufferSize(entities);
  const decorationBytes = DecorationComponent.getBufferSize(decorations);
  const textureBytes = 4096;
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, { entities, spriteBytes, casterBytes: 0, decorationBytes, textureBytes });
  assert.ok(m?.layout.emit);
  const L = m.layout;
  const e = L.emit;
  assert.equal(e.entities, entities);
  assert.equal(e.shadowCasterByte, -1, 'no ShadowCaster block');
  const spans = [
    ['queueA', L.queueAByte, queueBytes],
    ['queueB', L.queueBByte, queueBytes],
    ['gpuA', L.gpuAByte, gpuBytes],
    ['gpuB', L.gpuBByte, gpuBytes],
    ['spriteRenderer', e.spriteRendererByte, spriteBytes],
    ['decorations', e.decorationByte, decorationBytes],
    ['frame', e.frameByte, entities * 2],
    ['lastTexture', e.lastTextureByte, entities * 2],
    ['collectorType', e.collectorTypeByte, MAX],
    ['collectorIndex', e.collectorIndexByte, MAX * 4],
    ['collectorY', e.collectorYByte, MAX * 4],
    // DX-ONEPATH decision 2: the texture tables, sized from the metadata (wasmMemoryMap.js emitTextureTablesLayout).
    ['textures', e.texturesByte, textureBytes],
    ['warns', e.warnsByte, MAX * 8],
    ['foreign', e.foreignByte, MAX * 4],
    ['results', e.resultsByte, 16],
    ['table', e.tableByte, EMIT_TABLE_SLOTS * 4],
    // W4c: the rows each queue buffer last held, both buffers back to back.
    ['persistType', e.persistTypeByte, 2 * MAX],
    ['persistEntity', e.persistEntityByte, 2 * MAX * 4],
    ['persistFrame', e.persistFrameByte, 2 * MAX * 2],
    ['persistAnim', e.persistAnimByte, 2 * MAX * 2],
  ].sort((a, b) => a[1] - b[1]);
  assert.equal(e.persistRows, MAX);
  for (let k = 0; k < spans.length; k++) {
    const [name, at, bytes] = spans[k];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (k > 0) assert.ok(at >= spans[k - 1][1] + spans[k - 1][2], `${name} overlaps ${spans[k - 1][0]}`);
  }
  // A component bound in its block writes only there.
  SpriteRenderer.initializeArrays(m.buffer, entities, e.spriteRendererByte);
  for (const v of Object.values(SpriteRenderer)) if (ArrayBuffer.isView(v)) v.fill(1);
  const all = new Uint8Array(m.buffer);
  let outside = 0;
  for (let i = 0; i < all.length; i++) {
    if (i >= e.spriteRendererByte && i < e.spriteRendererByte + spriteBytes) continue;
    outside += all[i];
  }
  assert.equal(outside, 0, 'nothing written outside the SpriteRenderer block');
});

// DX-ONEPATH decision 2 (B3's limit gone): the emit's texture tables are as big as the spec says, past the old 65 536
// animations and frames (lpcCrowd ?variety=70's 115 749 frames and more).
test('the emit\'s texture tables take the bytes the emit spec gives, with no cap', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 1000;
  const spec = { entities, spriteBytes: SpriteRenderer.getBufferSize(entities), casterBytes: 0, decorationBytes: 0 };
  const textureBytes = 200000 * 12;
  const e = createRenderQueueMemory(MAX, queueBytes, gpuBytes, { ...spec, textureBytes }).layout.emit;
  assert.equal(e.texturesBytes, textureBytes);
  assert.ok(e.texturesByte > e.warnsByte, 'after the other regions');
  const none = createRenderQueueMemory(MAX, queueBytes, gpuBytes, spec).layout.emit;
  assert.equal(none.texturesByte, -1, 'no bytes in the spec: placed later, in a block of their own');
  assert.equal(none.texturesBytes, -1);
});

test('without the emit spec the layout has no emit regions', () => {
  const { m } = setup();
  assert.equal(m.layout.emit, null);
});

// E-372: DirectionalSprite's block and pre-render's sun frames' region (the keyed caster scan reads both), laid past every
// other region, which keep their places.
test('with DirectionalSprite in the emit spec, its block and the sun frames\' region come after the others', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const emit = { entities, spriteBytes: SpriteRenderer.getBufferSize(entities), casterBytes: 0, decorationBytes: 0 };
  const directionalBytes = DirectionalSprite.getBufferSize(entities);
  // DX-ONEPATH decision 1: a light table for the stamp's lights and the pool's words, known before the memory is made.
  const withDs = { ...emit, directionalBytes, keyedSunLights: 20, keyedSunPoolWords: 5000 };
  const without = createRenderQueueMemory(MAX, queueBytes, gpuBytes, emit);
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, withDs);
  const L = m.layout;
  assert.equal(without.layout.keyedSunByte, -1, 'no sun frames\' region without DirectionalSprite');
  assert.equal(without.layout.emit.directionalSpriteByte, -1, 'no DirectionalSprite block');
  const same = (a, b, path) => {
    for (const [k, v] of Object.entries(a)) {
      if (k.startsWith('keyedSun') || k === 'directionalSpriteByte') continue;
      if (v && typeof v === 'object') same(v, b[k], `${path}.${k}`);
      else assert.equal(b[k], v, `${path}.${k} keeps its place`);
    }
  };
  same(without.layout, L, 'layout');
  const at = L.emit.directionalSpriteByte;
  const sun = L.keyedSunByte;
  const regionBytes = keyedSunRegionBytes(20, 5000);
  assert.equal(L.keyedSunLights, 20);
  assert.equal(L.keyedSunPoolWords, 5000);
  assert.equal(L.keyedSunPoolByte, sun + keyedSunRegionBytes(20), 'the pool at the region\'s end');
  assert.ok(at >= renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, emit) && at % 64 === 0, `the block past the others (${at})`);
  assert.ok(sun >= at + directionalBytes && sun % 64 === 0, `the sun frames' region past the block (${sun})`);
  assert.ok(sun + regionBytes <= m.buffer.byteLength, 'the region fits');
  assert.ok(renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, withDs) >= sun + regionBytes, 'and is counted');
  // DirectionalSprite bound in its block writes only there.
  DirectionalSprite.initializeArrays(m.buffer, entities, at);
  try {
    for (const v of Object.values(DirectionalSprite)) if (ArrayBuffer.isView(v)) v.fill(1);
    const all = new Uint8Array(m.buffer);
    let outside = 0;
    for (let i = 0; i < all.length; i++) {
      if (i >= at && i < at + directionalBytes) continue;
      outside += all[i];
    }
    assert.equal(outside, 0, 'nothing written outside the DirectionalSprite block');
  } finally {
    DirectionalSprite.clearArrays();
  }
  // In a given memory from its byte (Phase 4), shifted by it as every region.
  const base = 65536 * 2;
  const pages = Math.ceil((base + renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, withDs)) / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const placed = createRenderQueueMemory(MAX, queueBytes, gpuBytes, withDs, null, false, null, null, { memory, baseByte: base });
  assert.ok(placed, 'placed in a block that holds it');
  assert.equal(placed.layout.emit.directionalSpriteByte, at + base);
  assert.equal(placed.layout.keyedSunByte, sun + base);
  assert.equal(placed.layout.keyedSunPoolByte, sun + base + keyedSunRegionBytes(20));
  // Its words unknown (-1: Box2D's block, before the atlas), the region without the pool, placed later.
  const later = createRenderQueueMemory(MAX, queueBytes, gpuBytes, { ...withDs, keyedSunPoolWords: -1 });
  assert.equal(later.layout.keyedSunPoolWords, -1);
  assert.equal(later.layout.keyedSunPoolByte, -1);
  const out = renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, withDs)
    - renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, { ...withDs, keyedSunPoolWords: -1 });
  assert.ok(Math.abs(out - 5000 * 4) < 64, `the pool's words out of the region (${out} bytes, on a line)`);
});

test('with the stamp spec, the shadow stamp scratch and light table are regions apart from the rest', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true, shadows: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const stamp = { maxSun: MAX, maxPerEntity: 3, maxLights: 20 };
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, null, stamp);
  const L = m.layout;
  const s = L.stamp;
  assert.equal(L.emit, null);
  assert.equal(s.maxSun, MAX);
  assert.equal(s.maxPerEntity, 3);
  assert.equal(s.maxLights, 20);
  const spans = [
    ['queueA', L.queueAByte, queueBytes],
    ['queueB', L.queueBByte, queueBytes],
    ['gpuA', L.gpuAByte, gpuBytes],
    ['gpuB', L.gpuBByte, gpuBytes],
    ['tmpIdx', s.tmpIdxByte, MAX * 4],
    ['dist', s.distByte, MAX * 4],
    ['order', s.orderByte, MAX * 4],
    ['keep', s.keepByte, MAX * 4],
    ['gridCounts', s.gridCountsByte, STAMP_GRID_CELLS * 4],
    ['gridStarts', s.gridStartsByte, (STAMP_GRID_CELLS + 1) * 4],
    ['gridItems', s.gridItemsByte, MAX * 4],
    ['near', s.nearByte, MAX * 3 * 8],
    ['nearCount', s.nearCountByte, MAX],
    ['packedX', s.packedXByte, MAX * 4],
    ['packedY', s.packedYByte, MAX * 4],
    ['cellOf', s.cellOfByte, MAX * 4],
    ['dist64', s.dist64Byte, MAX * 8],
    ['lights', s.lightsByte, 20 * STAMP_LIGHT_DOUBLES * 8],
    ['table', s.tableByte, STAMP_TABLE_SLOTS * 4],
  ].sort((a, b) => a[1] - b[1]);
  for (let k = 0; k < spans.length; k++) {
    const [name, at, bytes] = spans[k];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (k > 0) assert.ok(at >= spans[k - 1][1] + spans[k - 1][2], `${name} overlaps ${spans[k - 1][0]}`);
  }
});

// LW-3: with the stamp spec's lightSlotBytes (a scene whose shadows are on), the light slots' state line and the two
// slots come after every other region, so the regions laid before them stay where they were without them; a slot's views
// stay in its region, and the state word starts at 0 (nothing published). LW-6: the lighting worker's column tables and
// results for the pack kernel come after the two slots, each on a line.
test('LW-3: with stamp.lightSlotBytes, the light slots\' state line and two slots come after every other region', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true, shadows: true, maxShadowCastingLights: 8 });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const stamp = { maxSun: caps.maxSun, maxPerEntity: 3, maxLights: 8 };
  const slotBytes = computeLightSlotBytes(caps);
  const emit = { entities: 3000, spriteBytes: SpriteRenderer.getBufferSize(3000), casterBytes: 0, decorationBytes: 0, pixiKeyed: true };
  const without = createRenderQueueMemory(MAX, queueBytes, gpuBytes, emit, stamp, true, null, { preRender: true, pixi: false });
  assert.equal(without.layout.lightSlots, null, 'no lightSlotBytes, no light slots');
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, emit, { ...stamp, lightSlotBytes: slotBytes }, true, null,
    { preRender: true, pixi: false });
  const L = m.layout;
  const S = L.lightSlots;
  assert.ok(S, 'the light slots');
  assert.equal(S.bytes, slotBytes);
  assert.equal(L.queueAByte, without.layout.queueAByte, 'nothing before them moves');
  assert.equal(L.gpuBByte, without.layout.gpuBByte);
  assert.equal(L.stamp.tableByte, without.layout.stamp.tableByte);
  assert.equal(L.pixiKeyExtraByte, without.layout.pixiKeyExtraByte);
  assert.equal(L.preRenderPainter.tableByte, without.layout.preRenderPainter.tableByte);
  assert.ok(S.stateByte >= renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, emit, stamp, true, null,
    { preRender: true, pixi: false }), 'past every other region');
  assert.equal(S.packTableSlots, LIGHT_PACK_TABLE_SLOTS);
  const tableBytes = S.packTableSlots * GPU_PACK_COLUMNS.length * 4;
  const spans = [['state', S.stateByte, 64], ['slotA', S.aByte, slotBytes], ['slotB', S.bByte, slotBytes],
    ['packTables', S.packTableByte, tableBytes], ['packResults', S.packResultsByte, LIGHT_PACK_RESULTS_BYTES]];
  for (let k = 0; k < spans.length; k++) {
    const [name, at, bytes] = spans[k];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (k > 0) assert.ok(at >= spans[k - 1][1] + spans[k - 1][2], `${name} overlaps ${spans[k - 1][0]}`);
  }
  assert.equal(renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, emit, { ...stamp, lightSlotBytes: slotBytes }, true, null,
    { preRender: true, pixi: false }), Math.ceil((S.packResultsByte + LIGHT_PACK_RESULTS_BYTES) / 64) * 64,
  'the block a scene reserves holds them (Box2D\'s, Phase 4)');
  for (const [at, name] of [[S.aByte, 'slotA'], [S.bByte, 'slotB']]) {
    const v = createLightSlotViews(m.buffer, caps, at);
    const [lo, hi] = viewsRange(v);
    assert.ok(lo >= at && hi <= at + slotBytes, `${name}'s views stay in [${at}, ${at + slotBytes}): ${lo}..${hi}`);
    assert.equal(v.sun.length, caps.maxSun * GPU_KEYED_CASTER_FLOATS);
    assert.equal(v.stampLightFade.length, caps.maxStampLights);
  }
  assert.equal(new Int32Array(m.buffer, S.stateByte, 16).reduce((s, x) => s + x, 0), 0, 'the state line starts empty');
});

test("with the painter spec, each sorting worker's painter state is a set of regions of its own (W10)", () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, null, null, false, null, { preRender: true, pixi: true });
  const L = m.layout;
  const spans = [
    ['queueA', L.queueAByte, queueBytes],
    ['queueB', L.queueBByte, queueBytes],
    ['gpuA', L.gpuAByte, gpuBytes],
    ['gpuB', L.gpuBByte, gpuBytes],
  ];
  const owners = [];
  for (const [owner, p] of [['preRender', L.preRenderPainter], ['pixi', L.pixiPainter]]) {
    assert.equal(p.rows, MAX, `${owner}: one row per queue row`);
    for (const slot of PAINTER_SLOTS) {
      const bytes = slot === 'slotMoved' ? MAX : slot === 'hist' ? PAINTER_HIST_WORDS * 4 : MAX * 4;
      spans.push([`${owner} ${slot}`, p[`${slot}Byte`], bytes]);
    }
    spans.push([`${owner} table`, p.tableByte, PAINTER_SLOTS.length * 4]);
    spans.push([`${owner} idxEntity`, p.idxEntityByte, MAX * 4]);
    spans.push([`${owner} idxGlow`, p.idxGlowByte, MAX * 4]);
    owners.push(p);
  }
  spans.sort((a, b) => a[1] - b[1]);
  for (let i = 0; i < spans.length; i++) {
    const [name, at, bytes] = spans[i];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (i > 0) assert.ok(at >= spans[i - 1][1] + spans[i - 1][2], `${name} overlaps ${spans[i - 1][0]}`);
  }
  const one = createRenderQueueMemory(MAX, queueBytes, gpuBytes, null, null, false, null, { preRender: false, pixi: true }).layout;
  assert.equal(one.preRenderPainter, null, 'only the worker that sorts gets a state');
  assert.ok(one.pixiPainter);
  const none = createRenderQueueMemory(MAX, queueBytes, gpuBytes).layout;
  assert.equal(none.preRenderPainter, null, 'no spec, no regions');
  assert.equal(none.pixiPainter, null);
  assert.equal(none.queueAByte, L.queueAByte, 'the painter regions come after the queues');
});

test("E-177: with emit.pixiKeyed, the keyed frames' resync header and Pixi's updates are regions of their own", () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const spriteBytes = SpriteRenderer.getBufferSize(entities);
  const spec = (pixiKeyed) => ({ entities, spriteBytes, casterBytes: 0, decorationBytes: 0, pixiKeyed });
  const plain = createRenderQueueMemory(MAX, queueBytes, gpuBytes, spec(false), null, true).layout;
  assert.equal(plain.pixiKeyRows, 0);
  assert.equal(plain.pixiKeyUpdatesByte, -1);
  assert.equal(plain.pixiKeyHeaderByte, -1);
  assert.equal(plain.pixiKeyHeldByte, -1);
  assert.equal(plain.emit.keyHeaderByte, -1);
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, spec(true), null, true);
  const L = m.layout;
  // The scene's entities, then a slot for each queue row, in whole texture rows of 1 024.
  assert.equal(L.pixiKeyBase, entities);
  assert.equal(L.pixiKeyRows, Math.ceil((entities + MAX) / 1024) * 1024);
  assert.equal(L.emit.keyHeaderByte, L.pixiKeyHeaderByte, 'pre-render and Pixi share the header');
  const spans = [
    ['queueA', L.queueAByte, queueBytes],
    ['queueB', L.queueBByte, queueBytes],
    ['pixiInstances', L.pixiInstanceByte, MAX * PIXI_INSTANCE_FLOATS * 4],
    ['pixiTables', L.pixiTableByte, L.pixiTableSlots * GPU_PACK_COLUMNS.length * 4],
    ['keyHeader', L.pixiKeyHeaderByte, 64],
    ['keyUpdates', L.pixiKeyUpdatesByte, MAX * 64],
    // E-492: the words the statics hold, a key's (48 bytes) for every key the texture has.
    ['keyHeld', L.pixiKeyHeldByte, L.pixiKeyRows * 48],
  ].sort((a, b) => a[1] - b[1]);
  for (let k = 0; k < spans.length; k++) {
    const [name, at, bytes] = spans[k];
    assert.equal(at % 64, 0, `${name} starts on a line`);
    assert.ok(at + bytes <= m.buffer.byteLength, `${name} fits`);
    if (k > 0) assert.ok(at >= spans[k - 1][1] + spans[k - 1][2], `${name} overlaps ${spans[k - 1][0]}`);
  }
  assert.equal(plain.pixiKeyMarksByte, -1);
});

// E-193: the keyed pack's marks (a bit a queue row) lie past every other region, so the regions laid after Pixi's (the
// painter states here, pre-render's collect blocks in a scene) stay where they were without them. E-361: then the held
// texture words (a u32 a key of the held words' keys), past the marks, zeroed (as the statics start). DX-ONEPATH: then the
// poses the GPU holds (four blocks of a pose block), the pose diff's records (a quad of rows each) and the keyed results.
test('E-193, E-361, DX-ONEPATH: the keyed pack\'s marks, its held texture words, then its pose regions come after every other region', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const emit = { entities, spriteBytes: SpriteRenderer.getBufferSize(entities), casterBytes: 0, decorationBytes: 0, pixiKeyed: true };
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, emit, null, true, null, { preRender: true, pixi: true });
  const L = m.layout;
  assert.equal(L.pixiKeyMarksByte % 64, 0, 'the marks start on a line');
  assert.ok(L.pixiKeyMarksByte + keyedMarksBytes(L.indexCap) <= m.buffer.byteLength, 'the marks fit');
  assert.ok(L.indexCap >= MAX, 'a bit for each queue row');
  const late = ['pixiKeyMarksByte', 'pixiKeyHeldTexByte', 'pixiKeyPosesByte', 'pixiKeyPoseRecordsByte', 'pixiKeyExtraByte'];
  const bytes = [];
  const walk = (o, at) => {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'number' && /Byte$/.test(k) && !late.includes(k) && v >= 0) bytes.push([`${at}${k}`, v]);
      else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) walk(v, `${at}${k}.`);
    }
  };
  walk(L, '');
  assert.ok(bytes.some(([k]) => k.startsWith('pixiPainter.')), 'the painter states are in the layout');
  for (const [k, v] of bytes) assert.ok(v < L.pixiKeyMarksByte, `${k} comes before the marks`);
  // E-361: the held texture words, past the marks, two words a key (DX-GPUANIM phase 4: words 6 and 4), zeroed, the
  // reserved bytes ending with them.
  const texAt = L.pixiKeyHeldTexByte;
  assert.ok(texAt >= L.pixiKeyMarksByte + keyedMarksBytes(L.indexCap), 'the held texture words come after the marks');
  assert.equal(texAt % 64, 0, 'on a line');
  assert.ok(new Uint32Array(m.buffer, texAt, 2 * L.pixiKeyRows).every((x) => x === 0), 'two zeros for each key');
  // DX-ONEPATH: past them the held poses (four blocks of the pose block, zeros as the GPU's start), the pose records (a
  // quad of the queue's rows each) and the keyed results, each on a line, the reserved bytes ending with the results.
  assert.equal(L.pixiKeyPoseBlock, poseBlockFloats(MAX));
  assert.ok(L.pixiKeyPosesByte >= texAt + L.pixiKeyRows * 8 && L.pixiKeyPosesByte % 64 === 0, 'the poses after them, on a line');
  assert.ok(new Float32Array(m.buffer, L.pixiKeyPosesByte, 4 * L.pixiKeyPoseBlock).every((x) => Object.is(x, 0)), 'zeros');
  assert.equal(L.pixiKeyPoseRecordCap, keyedPoseRecordCap(MAX));
  assert.equal(L.pixiKeyPoseRecordCap, Math.ceil(MAX / 4));
  assert.ok(L.pixiKeyPoseRecordsByte >= L.pixiKeyPosesByte + 16 * L.pixiKeyPoseBlock && L.pixiKeyPoseRecordsByte % 64 === 0);
  const recordsEnd = L.pixiKeyPoseRecordsByte + L.pixiKeyPoseRecordCap * GPU_KEYED_POSE_RECORD_WORDS * 4;
  assert.ok(L.pixiKeyExtraByte >= recordsEnd && L.pixiKeyExtraByte % 64 === 0);
  assert.equal(renderQueueMemoryBytes(MAX, queueBytes, gpuBytes, emit, null, true, null, { preRender: true, pixi: true }),
    Math.ceil((L.pixiKeyExtraByte + keyedExtraWords(L.pixiKeyRows) * 4) / 64) * 64, 'the reserved bytes end with the results');
  const unkeyed = createRenderQueueMemory(MAX, queueBytes, gpuBytes, { ...emit, pixiKeyed: false }, null, true).layout;
  assert.equal(unkeyed.pixiKeyHeldTexByte, -1, 'no keyed frames, none');
  assert.deepEqual([unkeyed.pixiKeyPosesByte, unkeyed.pixiKeyPoseRecordsByte, unkeyed.pixiKeyExtraByte], [-1, -1, -1]);
  assert.deepEqual([unkeyed.pixiKeyPoseBlock, unkeyed.pixiKeyPoseRecordCap], [0, 0]);
});

// E-188: with emit.keyedDecorations the decorations' slots follow the entities in the keyed texture (the slots of rows
// without a key after them). DX-GPUDECO: the decorations' copy draws them, so the emit lays out no records for them.
test('E-188: keyed decorations take the keys past the entities, and the emit no records', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const decorations = 2000;
  const spec = (keyedDecorations) => ({
    entities, spriteBytes: SpriteRenderer.getBufferSize(entities), casterBytes: 0,
    decorationBytes: DecorationComponent.getBufferSize(decorations), pixiKeyed: true, keyedDecorations,
  });
  const plain = createRenderQueueMemory(MAX, queueBytes, gpuBytes, spec(0), null, true).layout;
  assert.equal(plain.pixiKeyBase, entities);
  assert.equal(plain.emit.keyedDecorations, 0);
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, spec(decorations), null, true);
  const L = m.layout;
  assert.equal(L.pixiKeyBase, entities + decorations, 'the decorations\' slots past the entities');
  assert.equal(L.pixiKeyRows, Math.ceil((entities + decorations + MAX) / 1024) * 1024);
  assert.equal(L.emit.keyedDecorations, decorations);
  assert.equal(L.emit.decoKeyedByte, undefined, 'no decoration records');
  assert.equal(L.emit.decoChangeByte, undefined, 'no decoration change frames');
});

// E-194: with emit.keyedLiquidFun the LiquidFun particles' keys follow the keyed decorations (the slots of rows without
// a key after them), and their records are a region of their own.
test('E-194: keyed LiquidFun particles take the keys past the keyed decorations and a record each', () => {
  const caps = gpuQueueCaps(MAX, { enabled: true });
  const queueBytes = computeBufferSize(MAX);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const entities = 3000;
  const decorations = 2000;
  const particles = 5000;
  const m = createRenderQueueMemory(MAX, queueBytes, gpuBytes, {
    entities, spriteBytes: SpriteRenderer.getBufferSize(entities), casterBytes: 0,
    decorationBytes: DecorationComponent.getBufferSize(decorations), pixiKeyed: true, keyedDecorations: decorations,
    keyedLiquidFun: particles,
  }, null, true);
  const L = m.layout;
  assert.equal(L.pixiKeyBase, entities + decorations + particles, 'the particles\' keys past the decorations\'');
  assert.equal(L.pixiKeyRows, Math.ceil((entities + decorations + particles + MAX) / 1024) * 1024);
  assert.equal(L.emit.keyedLiquidFun, particles);
  const records = L.emit.lfKeyedByte;
  assert.ok(records > 0 && records % 64 === 0, 'the records start on a line');
  assert.ok(records + particles * 32 <= m.buffer.byteLength);
  assert.ok(new Uint32Array(m.buffer, records, particles * 8).every((x) => x === 0), 'stale from the start (epoch 0)');
});
