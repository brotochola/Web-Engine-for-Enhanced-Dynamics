// F10 (owner, 2026-12-14): a game changes a decoration only through Decoration's setters, world-owned or attached, and
// every write marks what it must. Each public setter, the statics by pool id and the facade's, is found on the class (a
// setter added later is held to the rule too: the test fails until it has a value here):
// - on a world-owned decoration it writes the slot and marks it, and the renderer's copy (decorationCopy.js) takes the
//   slot and agrees with its columns the next frame;
// - on an attached one it writes the slot (but the world-only moves, which leave it) and marks it too (DX-GPUDECO: the
//   GPU draws every decoration from its copy row; what an attached slot's row holds is the copy's, tested with it);
// - an alpha or a tint marks the slot's tint word (DecorationMarks.takeTints), not its row: the copy takes nothing;
// - called again with the value the slot holds, a setter marks nothing (a car's lights set every frame), but those whose
//   write does more than its columns (MARKS_AGAIN);
// - the statics a car's lights call every frame (setAlpha, setLocalPosition) allocate nothing, on either kind.
//
// The allocation count is V8's sampling heap profiler (a sample every 32 bytes on average, collected objects included)
// over calls made once the code that calls them is optimized (as a game's frames are), as in
// collectVisibleLightsAlloc.test.js; the setters inline into that code, so its samples count too. It is optimized
// before the count, not by a warm-up: a loop that tiered up during the count would install its code there (about 10 KB
// once), which the count would take for the setters'.
import test from 'node:test';
import assert from 'node:assert/strict';
import inspector from 'node:inspector/promises';
import v8 from 'node:v8';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationMarks } from '../../src/core/decorationMarks.js';
import { decorationNoParent } from '../../src/core/decorationPool.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { DECO_COPY, DECO_COPY_WORDS } from '../../src/render/decorationGpuSway.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { decorationRow } from '../helpers/decorationPoolWorld.mjs';

const D = DecorationComponent;
const SLOTS = 64;

/** A static setter's arguments after the pool id, and the spawn it starts from when the default would not change. */
const STATIC_CASES = {
  setPosition: { args: [300, 400] },
  setX: { args: [310] },
  setY: { args: [410] },
  setScaleX: { args: [2] },
  setScaleY: { args: [2.5] },
  setScale: { args: [3, 1.5] },
  setAlpha: { args: [0.5] },
  setTint: { args: [0xff0000] },
  setLocalX: { args: [7] },
  setLocalY: { args: [8] },
  setLocalPosition: { args: [9, 10] },
  setAnchorX: { args: [0.2] },
  setAnchorY: { args: [0.3] },
  setInnerZ: { args: [3] },
  setFaceNormal: { args: [0, 1, 0] },
  setFaceHeight: { args: [12] },
  setTextureId: { args: [1] },
  setOffsetX: { args: [4] },
  setOffsetY: { args: [5] },
  setSortOffsetY: { args: [6] },
  setSkew: { args: [0.1, 0.2] },
  setSkewX: { args: [0.3] },
  setSkewY: { args: [0.4] },
  setSway: { args: [false], spawn: { sway: true } },
  setSwayAmplitude: { args: [0.2] },
  setSwayFrequency: { args: [3] },
  impulseSway: { args: [0.3, 1] },
  setRotation: { args: [0.5] },
  setBaseRotation: { args: [0.6] },
  setBaseRotCS: { args: [0, 1] },
};

/** A facade property's value, and its spawn when the default would not change. */
const FACADE_PROPERTY_CASES = {
  x: { value: 50 },
  y: { value: 60 },
  scaleX: { value: 1.5 },
  scaleY: { value: 1.75 },
  alpha: { value: 0.25 },
  tint: { value: 0x00ff00 },
  localX: { value: 3 },
  localY: { value: 4 },
  anchorX: { value: 0.1 },
  anchorY: { value: 0.9 },
  innerZ: { value: 2 },
  faceHeight: { value: 20 },
  textureId: { value: 1 },
  offsetX: { value: 2 },
  offsetY: { value: 3 },
  sortOffsetY: { value: 2 },
  skewX: { value: 0.1 },
  skewY: { value: 0.2 },
  sway: { value: false, spawn: { sway: true } },
  swayAmplitude: { value: 0.05 },
  swayFrequency: { value: 2 },
  rotation: { value: 1 },
  baseRotation: { value: 1.25 },
};

/** A facade method's arguments. */
const FACADE_METHOD_CASES = {
  setPosition: { args: [70, 80] },
  setFaceNormal: { args: [1, 0, 0] },
  setSkew: { args: [0.1, 0] },
  impulseSway: { args: [0.3, 1] },
  setBaseRotCS: { args: [0, 1] },
};

/** What moves a world-owned decoration only (an attached one hangs from its parent: these leave it). */
const WORLD_ONLY = new Set(['static setPosition', 'static setX', 'static setY', 'facade x', 'facade y', 'facade setPosition']);

/** What changes a decoration's tint word alone (its alpha, its tint): the tint marks take it, not the copy. */
const TINT_ONLY = new Set(['static setAlpha', 'static setTint', 'facade alpha', 'facade tint']);

/**
 * What marks again with the value the slot holds: a move (the spatial hash's), a shear (it sets the facing and the sway
 * too), a sway switched or kicked, a face's normal.
 */
const MARKS_AGAIN = new Set([
  'static setPosition', 'static setX', 'static setY', 'facade x', 'facade y', 'facade setPosition',
  'static setSkew', 'static setSkewX', 'static setSkewY', 'facade skewX', 'facade skewY', 'facade setSkew',
  'static setSway', 'facade sway', 'static impulseSway', 'facade impulseSway', 'static setFaceNormal', 'facade setFaceNormal',
]);

const isSetterName = (k) => /^set[A-Z]/.test(k) || k === 'impulseSway';

/** Every public setter of Decoration: [label, its case, call(id)]. */
function publicSetters() {
  const out = [];
  for (const k of Object.getOwnPropertyNames(Decoration)) {
    if (typeof Decoration[k] !== 'function' || !isSetterName(k)) continue;
    const c = STATIC_CASES[k];
    assert.ok(c, `static Decoration.${k} has no case here: give it one`);
    out.push([`static ${k}`, c, (id) => Decoration[k](id, ...c.args)]);
  }
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(Decoration.prototype))) {
    if (k.startsWith('_')) continue;
    if (d.set) {
      const c = FACADE_PROPERTY_CASES[k];
      assert.ok(c, `the facade's ${k} setter has no case here: give it one`);
      out.push([`facade ${k}`, c, (id) => { Decoration.get(id)[k] = c.value; }]);
    } else if (typeof d.value === 'function' && isSetterName(k)) {
      const c = FACADE_METHOD_CASES[k];
      assert.ok(c, `the facade's ${k}() has no case here: give it one`);
      out.push([`facade ${k}`, c, (id) => Decoration.get(id)[k](...c.args)]);
    }
  }
  return out;
}

/** The slots the renderer's copy takes this frame, in order. */
function taken(copy) {
  copy.takeMarks(1000);
  return Array.from(copy.changed.subarray(0, copy.changedCount)).sort((a, b) => a - b);
}

const TINTS = new Uint32Array(SLOTS);

/** The slots whose tint word alone was marked since the last call (the renderer's draw takes these). */
function tinted() {
  return Array.from(TINTS.subarray(0, DecorationMarks.takeTints(TINTS))).sort((a, b) => a - b);
}

/** What one setter call marked: [the copy's slots, the tint marks' slots]. */
function marked(copy) {
  return [taken(copy), tinted()];
}

/** What a setter that wrote slot `id` marks: its tint word alone, or its row. */
function marksOf(label, id) {
  return TINT_ONLY.has(label) ? [[], [id]] : [[id], []];
}

/** A world-owned slot's copy row as the renderer would draw it, held to its columns (a free slot's is empty). */
function assertCopyRow(copy, i, label) {
  const at = copy.rowAt(i);
  assert.equal(D.parentEntityIndex[i], decorationNoParent(), `${label}: a world-owned slot`);
  if (D.active[i] === 0) {
    for (let k = 0; k < DECO_COPY_WORDS; k++) assert.equal(copy.u[at + k], 0, `${label}: empty row`);
    return;
  }
  assert.equal(copy.f[at + DECO_COPY.X], Math.fround(D.x[i] + D.offsetX[i]), `${label}: x`);
  assert.equal(copy.f[at + DECO_COPY.Y], Math.fround(D.y[i] + D.offsetY[i]), `${label}: y`);
  assert.equal(copy.f[at + DECO_COPY.C], D.baseRotC[i], `${label}: facing's cos`);
  assert.equal(copy.f[at + DECO_COPY.S], D.baseRotS[i], `${label}: facing's sin`);
  assert.equal(copy.f[at + DECO_COPY.AMP], D.swayAmplitude[i], `${label}: sway amplitude`);
  assert.equal(copy.u[at + DECO_COPY.FLAGS] & 3, D.sway[i], `${label}: sway mode`);
}

test('every public setter writes a world-owned decoration and marks it: the renderer\'s copy takes it', () => {
  buildPoolScene({ decorations: SLOTS, maxAttached: 4, world: [2000, 2000] });
  const copy = new DecorationCopy(SLOTS, null);
  taken(copy);
  const setters = publicSetters();
  assert.ok(setters.length >= 50, `found ${setters.length} setters`);
  for (const [label, c, set] of setters) {
    const id = Decoration.spawn({ x: 100, y: 200, ...c.spawn });
    assert.deepEqual(marked(copy), [[id], []], `${label}: the spawn is marked`);
    const before = decorationRow(id);
    set(id);
    assert.notDeepEqual(decorationRow(id), before, `${label}: wrote the decoration`);
    assert.deepEqual(marked(copy), marksOf(label, id), `${label}: marked, the copy or the tint marks take it`);
    assertCopyRow(copy, id, label);
    set(id);
    if (!MARKS_AGAIN.has(label)) assert.deepEqual(marked(copy), [[], []], `${label} again, the same value: nothing`);
    Decoration.despawn(id);
    marked(copy);
  }
});

test('every public setter writes an attached decoration and marks it: the renderer\'s copy takes it', () => {
  buildPoolScene({ decorations: SLOTS, maxAttached: 4, world: [2000, 2000] });
  const copy = new DecorationCopy(SLOTS, null);
  taken(copy);
  for (const [label, c, set] of publicSetters()) {
    const id = Decoration.spawn({ parent: 3, localX: 1, localY: 2, ...c.spawn });
    assert.deepEqual(marked(copy), [[id], []], `${label}: the spawn is marked`);
    const before = decorationRow(id);
    set(id);
    if (WORLD_ONLY.has(label)) assert.deepEqual(decorationRow(id), before, `${label}: a world-only move leaves it`);
    else assert.notDeepEqual(decorationRow(id), before, `${label}: wrote the decoration`);
    // A world-only move writes nothing; a setter that writes marks.
    assert.deepEqual(marked(copy), WORLD_ONLY.has(label) ? [[], []] : marksOf(label, id), `${label}: marked`);
    set(id);
    if (!MARKS_AGAIN.has(label)) assert.deepEqual(marked(copy), [[], []], `${label} again, the same value: nothing`);
    Decoration.despawn(id);
    assert.deepEqual(taken(copy), [id], `${label}: its despawn is marked`);
    tinted();
  }
});

/**
 * Bytes V8's sampling profiler saw allocated, while `run` ran, in src/ or in a frame of the function `frameName` and
 * below it (an optimized frame holds the setters TurboFan inlined into it: what they allocate is sampled there).
 */
async function bytesDuring(run, frameName) {
  const session = new inspector.Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  run();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  let bytes = 0;
  const sites = [];
  const walk = (node, below) => {
    const inside = below || node.callFrame.functionName === frameName || node.callFrame.url.includes('/src/');
    if (inside && node.selfSize > 0) {
      bytes += node.selfSize;
      sites.push(`${node.callFrame.functionName} ${node.callFrame.url}:${node.callFrame.lineNumber} (${node.selfSize} B)`);
    }
    for (const child of node.children || []) walk(child, inside);
  };
  walk(profile.head, false);
  return { bytes, sites };
}

/** `frames` frames of a car's lights: each decoration faded and placed through the statics by pool id, every frame. */
function lightsFrames(ids, frames) {
  for (let k = 0; k < frames; k++) {
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j];
      Decoration.setAlpha(id, 0.5 + (k & 7) * 0.0625);
      Decoration.setLocalPosition(id, (k & 15) * 0.5, -(k & 15) * 0.25);
    }
  }
}

test('setAlpha and setLocalPosition, a frame\'s calls, allocate nothing on world-owned or attached decorations', async () => {
  buildPoolScene({ decorations: SLOTS, maxAttached: 4, world: [2000, 2000] });
  const ids = new Int32Array(16);
  for (let j = 0; j < 8; j++) ids[j] = Decoration.spawn({ x: 100 + j, y: 200 });
  for (let j = 8; j < 16; j++) ids[j] = Decoration.spawn({ parent: j, localX: 0, localY: 0 });
  // Compiled whole before the count: a loop that tiered up during it would install its code there (OSR, a few KB once).
  lightsFrames(ids, 2000);
  v8.setFlagsFromString('--allow-natives-syntax');
  // Node 22's V8 marks the warm-up hot and compiles it in the background: the request below is then a no-op until that
  // job lands, so the count waits for it (FinalizeOptimization) and calls once more before it reads the status.
  const optimizeNow = new Function(
    'f', 'ids',
    '%PrepareFunctionForOptimization(f); f(ids, 16); %OptimizeFunctionOnNextCall(f); f(ids, 16); '
      + '%FinalizeOptimization(); f(ids, 16); return %GetOptimizationStatus(f);',
  );
  assert.ok((optimizeNow(lightsFrames, ids) & 64) !== 0, 'TurboFan compiled the frames');
  const { bytes, sites } = await bytesDuring(() => lightsFrames(ids, 20000), 'lightsFrames');
  assert.equal(bytes, 0, `allocated: ${sites.join(', ')}`);
  assert.equal(D.alpha[ids[15]], 0.5 + (19999 & 7) * 0.0625);
  assert.equal(D.localX[ids[15]], (19999 & 15) * 0.5);
});
