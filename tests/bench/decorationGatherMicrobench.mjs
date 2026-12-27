#!/usr/bin/env node
/**
 * E-728: the decorations in view gathered from their chunks (src/render/decorationChunks.js), a frame at a time, as the renderer does
 * for each sprite-queue layer: the slots marked since the last frame filed again, then the view's gathered. A field of `--tufts`
 * tufts over decorationReachStressScene's world, and what a larger decoration somewhere costs it:
 *   pan.grass    the camera goes round a circle (1 920 x 1 080 at zoom 1 with its cull margin, 27 px a frame), grass alone
 *   pan.glow     the same with one decoration of 300 px reach hanging from an entity (a lamp's glow), as games have
 *   pan.corner   the same with one of 2 000 px in the world's corner
 *   pan.view     the same with that one's edge in the picture
 *   still        a camera that holds still over pan.corner's field, nothing changes
 *   churn        a still camera, 64 tufts taken out and 64 put in a frame, anywhere in the world
 *   edge         a still camera, the same in the view alone
 *   grow         a still camera, the 2 000 px one a new size every frame
 *   mark         a still camera, 4 096 tufts marked a frame that file where they were (their sway changed)
 *   load         every slot filed at once (a field planted, a new GPU): a call, not a frame
 *   spawn        Decoration.spawnMany of 100 000 (its columns, its lists): a call
 * Prints the median, least and most of `--reps` samples (µs a frame, ms a call; a sample of a panning case is a whole turn), and
 * how many a frame gathers. Its lists are held against the field after timing: a decoration that shows is in them.
 *
 *   node tests/bench/decorationGatherMicrobench.mjs [--tufts 300000] [--reps 15] [--only pan,load] [--output path]
 */
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DecorationChunks } from '../../src/render/decorationChunks.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { mulberry32, parseArgs, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const TUFTS = Number(args.tufts ?? 300000);
const REPS = Number(args.reps ?? 15);
const only = args.only === undefined ? null : String(args.only).split(',');
const D = DecorationComponent;
const WORLD = { w: 18540, h: 8550 };
const VIEW = { w: 1920 * 1.2, h: 1080 * 1.2 };
const ORBIT = 600;
const TURN_FRAMES = 140;
const CHURN = 64;
const MARKED = 4096;
const SPAWNED = 100000;
const SLOTS = TUFTS + SPAWNED + 64;
/** Room for every list here, on the engine that pads the view with the pool's largest reach too. */
const ROOM = 131072;
const GRASS_PX = [[28, 28], [13, 11], [15, 16], [20, 22], [24, 26], [30, 32], [34, 38], [37, 41]];
const GLOW = { texture: 'ball', scaleX: 30, scaleY: 30, anchorX: 0.5, anchorY: 0.5 };
const HUGE = { texture: 'ball', scaleX: 2000 / 14, scaleY: 2000 / 14, anchorX: 0.5, anchorY: 0.5 };

const out = new Uint32Array(ROOM);
const outKeys = new Float32Array(ROOM);

/** A planted field: its pool, the renderer's copy (which takes the marks) and its chunks, everything filed. */
function plant({ glow = false, corner = false, view = false } = {}) {
  installAtlas({
    animations: { ball: 1, ...Object.fromEntries(GRASS_PX.map((_, k) => [`grass${k}`, 1])) },
    frames: { ball: { w: 14, h: 14 }, ...Object.fromEntries(GRASS_PX.map(([w, h], k) => [`grass${k}`, { w, h }])) },
  });
  buildPoolScene({ decorations: SLOTS, entities: 16, maxAttached: 4, world: [WORLD.w, WORLD.h] });
  const rng = mulberry32(0x728);
  for (let k = 0; k < GRASS_PX.length; k++) {
    const count = Math.floor((TUFTS * (k + 1)) / GRASS_PX.length) - Math.floor((TUFTS * k) / GRASS_PX.length);
    const x = new Float32Array(count).map(() => rng() * WORLD.w);
    const y = new Float32Array(count).map(() => rng() * WORLD.h);
    const scale = new Float32Array(count).map(() => 0.8 + rng() * 0.4);
    Decoration.spawnMany({ count, x, y, scaleX: scale, scaleY: scale, texture: `grass${k}`, anchorX: 0.5, anchorY: 1 });
  }
  if (glow) Decoration.spawn({ ...GLOW, parent: 3 });
  let huge = -1;
  if (corner) huge = Decoration.spawn({ ...HUGE, x: 1000, y: 1000 });
  if (view) huge = Decoration.spawn({ ...HUGE, x: WORLD.w / 2 - 1260, y: WORLD.h / 2 });
  const field = { copy: new DecorationCopy(SLOTS, 16), chunks: new DecorationChunks(SLOTS, WORLD.w, WORLD.h), huge, rng, box: null, turn: 0, gathered: 0 };
  takeMarks(field);
  return field;
}

/** The slots marked since the last frame, filed again. */
function takeMarks(field) {
  field.copy.takeMarks(0);
  field.chunks.update(field.copy.changed, field.copy.changedCount, DecorationChunks.worldOwned);
}

/** The view around a point, gathered. An engine that has one reach for the whole pool has its caller grow the view by it. */
function gather(field, cx, cy) {
  const pad = DecorationPool.maxReach?.() ?? 0;
  const halfW = VIEW.w / 2 + pad;
  const halfH = VIEW.h / 2 + pad;
  field.gathered = field.chunks.gather(cx - halfW, cy - halfH, cx + halfW, cy + halfH, out, outKeys);
}

function pan(field) {
  field.turn += (2 * Math.PI) / TURN_FRAMES;
  field.at = [WORLD.w / 2 + Math.cos(field.turn) * ORBIT, WORLD.h / 2 + Math.sin(field.turn) * ORBIT];
  gather(field, field.at[0], field.at[1]);
}

function still(field) {
  field.at = [WORLD.w / 2, WORLD.h / 2];
  gather(field, field.at[0], field.at[1]);
}

/** The tufts in the box around the world's middle. */
function tuftsIn(field, halfW, halfH) {
  const slots = [];
  for (let i = 0; i < SLOTS; i++) {
    if (D.active[i] !== 0 && i !== field.huge && Math.abs(D.x[i] - WORLD.w / 2) < halfW && Math.abs(D.y[i] - WORLD.h / 2) < halfH) slots.push(i);
  }
  if (slots.length < CHURN) throw new Error(`${slots.length} tufts in the box: too few to take ${CHURN} out a frame`);
  return slots;
}

/** CHURN of the box's tufts despawned and as many spawned in it. */
function churn(field, halfW, halfH) {
  const { rng } = field;
  field.box ??= tuftsIn(field, halfW, halfH);
  const { box } = field;
  for (let k = 0; k < CHURN; k++) {
    const at = Math.floor(rng() * box.length);
    Decoration.despawn(box[at]);
    box[at] = box[box.length - 1];
    box.pop();
  }
  for (let k = 0; k < CHURN; k++) {
    const scale = 0.8 + rng() * 0.4;
    box.push(Decoration.spawn({
      x: WORLD.w / 2 + (rng() * 2 - 1) * halfW, y: WORLD.h / 2 + (rng() * 2 - 1) * halfH, scaleX: scale, scaleY: scale,
      texture: `grass${Math.floor(rng() * GRASS_PX.length)}`,
    }));
  }
}

/** Decorations whose picture touches the view, and how many of them the last list misses. */
function count(field) {
  const [cx, cy] = field.at;
  const listed = new Uint8Array(SLOTS);
  for (let k = 0; k < field.gathered; k++) listed[out[k]] = 1;
  let shown = 0;
  let lost = 0;
  for (let i = 0; i < SLOTS; i++) {
    if (!DecorationChunks.worldOwned(i)) continue;
    const [w, h] = D.textureId[i] === D.textureId[field.huge] && field.huge >= 0 ? [14, 14] : GRASS_PX[D.textureId[i] - 1] ?? [14, 14];
    const x0 = D.x[i] - D.anchorX[i] * w * D.scaleX[i];
    const y0 = D.y[i] - D.anchorY[i] * h * D.scaleY[i];
    if (x0 >= cx + VIEW.w / 2 || x0 + w * D.scaleX[i] <= cx - VIEW.w / 2 || y0 >= cy + VIEW.h / 2 || y0 + h * D.scaleY[i] <= cy - VIEW.h / 2) continue;
    shown++;
    if (listed[i] === 0) lost++;
  }
  return { shown, lost };
}

const results = [];
const f = (v) => v.toFixed(v < 10 ? 2 : 1);

/** `run` timed: REPS samples of `frames` calls each after two to warm up; `scale` turns ms a call into the unit printed. */
function sample(name, unit, scale, frames, run, prepare = null) {
  const times = [];
  for (let r = -2; r < REPS; r++) {
    let ms = 0;
    for (let k = 0; k < frames; k++) {
      if (prepare !== null) prepare();
      const t0 = performance.now();
      run();
      ms += performance.now() - t0;
    }
    if (r >= 0) times.push((ms / frames) * scale);
  }
  times.sort((a, b) => a - b);
  return { name, unit, median: times[times.length >> 1], min: times[0], max: times[times.length - 1] };
}

function show(result, field = null) {
  let text = `${result.name.padEnd(12)} ${f(result.median).padStart(8)} ${result.unit.padEnd(10)} (${f(result.min)}-${f(result.max)})`;
  if (field !== null) {
    const { shown, lost } = count(field);
    Object.assign(result, { gathered: field.gathered, shown, lost });
    text += `  gathered ${field.gathered}, ${shown} show`;
    if (lost > 0) throw new Error(`${result.name}: ${lost} decorations that show were not gathered`);
  }
  results.push(result);
  console.log(text);
}

const wanted = (name) => only === null || only.some((prefix) => name.startsWith(prefix));
const US = 1000;

console.log(`${TUFTS} tufts, ${ROOM} rows of room`);
for (const [name, field] of [['pan.grass', {}], ['pan.glow', { glow: true }], ['pan.corner', { corner: true }], ['pan.view', { view: true }]]) {
  if (!wanted(name)) continue;
  const it = plant(field);
  show(sample(name, 'us a frame', US, TURN_FRAMES, () => pan(it)), it);
}
/** The still cases: `change` before each frame, not timed; its marks taken and the view gathered, timed. */
const STILL = {
  still: [200, () => {}],
  churn: [50, (field) => churn(field, WORLD.w / 2, WORLD.h / 2)],
  edge: [50, (field) => churn(field, VIEW.w / 2, VIEW.h / 2)],
  grow: [200, (field) => Decoration.setScale(field.huge, (HUGE.scaleX * (100 + (field.turn++ % 25))) / 100)],
  mark: [50, (field) => {
    field.box ??= tuftsIn(field, WORLD.w / 2, WORLD.h / 2);
    const amplitude = 0.02 + (field.turn++ % 50) * 0.001;
    for (let k = 0; k < MARKED; k++) Decoration.setSwayAmplitude(field.box[Math.floor(field.rng() * field.box.length)], amplitude);
  }],
};
for (const [name, [frames, change]] of Object.entries(STILL)) {
  if (!wanted(name)) continue;
  const it = plant({ corner: true });
  still(it);
  let copied = 0;
  // The marks go through the renderer's copy, whose rows are not what is timed here.
  const prepare = () => {
    change(it);
    copied = it.copy.takeMarks(0);
  };
  show(sample(name, 'us a frame', US, frames, () => {
    it.chunks.update(it.copy.changed, copied, DecorationChunks.worldOwned);
    still(it);
  }, prepare), it);
}
if (wanted('load')) {
  const it = plant({ corner: true });
  const all = Uint32Array.from({ length: SLOTS }, (_, i) => i);
  show(sample('load', 'ms a call', 1, 1, () => it.chunks.update(all, SLOTS, DecorationChunks.worldOwned), () => {
    it.chunks = new DecorationChunks(SLOTS, WORLD.w, WORLD.h);
  }));
  show(sample('load.same', 'ms a call', 1, 1, () => it.chunks.update(all, SLOTS, DecorationChunks.worldOwned)));
}
if (wanted('spawn')) {
  plant();
  const ids = new Int32Array(SPAWNED);
  const x = new Float32Array(SPAWNED).fill(100);
  const batch = { x, y: x, texture: 'grass3', out: ids };
  let planted = false;
  show(sample('spawn', 'ms a call', 1, 1, () => {
    Decoration.spawnMany(batch);
    planted = true;
  }, () => {
    if (planted) Decoration.despawnMany(ids);
  }));
}
if (args.output) writeReport(String(args.output), { feature: 'decoration-gather', tufts: TUFTS, reps: REPS, results });
