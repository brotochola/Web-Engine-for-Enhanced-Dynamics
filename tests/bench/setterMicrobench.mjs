#!/usr/bin/env node
/**
 * Kernel: GameObject's per-frame setters (N-170, N-215) as a game's tick calls them, on real columns, the command ring
 * unbound (no Box2D body). One op is a frame over `--n` walkers (4096 by default), each walker:
 *   - moving: x and y to new values, setVelocity to new values, setAnimationSpeed and alpha to the same values as
 *     the frame before (values float32 cannot hold: 0.3 x 0.00277 and 0.3, so only N-170's compare lets them out
 *     early);
 *   - same: every one of those to the value it already has (all early-outs);
 *   - walking (N-526): moving's x, y and velocity, and setAnimationSpeed to a speed that moves by more than 1/64 most
 *     frames, as littleCity's people set theirs from their speed every tick: each such call re-anchors the animation
 *     clock (animationClock.js clockRetimeRaw), which reads the sim clock, bound here and set once a frame as the main
 *     thread does;
 *   - axes (E-470): x and y, then vx, vy and angularVelocity one by one to new values, setAnimationSpeed to the same
 *     value as the frame before (its early-out);
 *   - axesSame (E-470): each of those to the value it already has.
 *   - rawPose (E-692): a static tickAll's walk by index, bunnyMark's: x and y read from their columns, moved by a step
 *     that alternates sign each frame, written back to the columns directly (the demos before E-692);
 *   - indexPose (E-692): the same walk written with Transform.setPosition(i, x, y);
 *   - moveBy (E-692): the same walk with Transform.moveBy(i, dx, dy), when this tree has it.
 * The checksum folds the columns and the dirty flags after a fixed number of frames.
 *
 *   node tests/bench/setterMicrobench.mjs [--n 4096] [--cases moving,axes] [--output path]
 *   node tests/bench/setterMicrobench.mjs --go src/core/gameObject.other.js
 * --go times the setters of another gameObject.js in this tree's src/core (a copy of another build, so its relative
 * imports are this tree's): two builds of the setters compare in alternating processes of one tree.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject as SrcGameObject } from '../../src/core/gameObject.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { checksumFloats, checksumInts, isCli, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

// E-533: an entity hands its class's component bits to the component cores; a tree from before has no entityTypes.js.
let bitsOfFlags = null;
let noteEntityType = null;
try {
  ({ bitsOfFlags, noteEntityType } = await import('../../src/core/entityTypes.js'));
} catch {
  bitsOfFlags = null;
}

/**
 * E-692: the walkers' entity type (0) as the engine registers a scene's class, here bunnyMark's (a sprite, no body): the
 * statics by index (Transform.setPosition) read a type's bits from its registration; an unregistered type looks its
 * class up at every call, which no scene does.
 */
class PoseWalker {
  static components = [SpriteRenderer];
}

const CHECK_FRAMES = 64;

/** Columns for n walkers, and n entities of `GameObject` over them (the way the engine's tests make one). */
export function setupSetters(GameObject, n) {
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Transform.rotation = new Float32Array(n);
  Transform.rotC = new Float32Array(n).fill(1);
  Transform.rotS = new Float32Array(n);
  Transform.entityType = new Uint8Array(n);
  RigidBody.vx = new Float32Array(n);
  RigidBody.vy = new Float32Array(n);
  RigidBody.angularVelocity = new Float32Array(n);
  SpriteRenderer.alpha = new Float32Array(n).fill(1);
  SpriteRenderer.scaleX = new Float32Array(n).fill(1);
  SpriteRenderer.scaleY = new Float32Array(n).fill(1);
  SpriteRenderer.animationSpeed = new Float32Array(n);
  SpriteRenderer.flip = new Uint8Array(n);
  SpriteRenderer.renderDirty = new Uint8Array(n);
  SpriteRenderer.keyedDirty = new Uint8Array(n);
  // DX-GPUANIM's clock: every walker animated, its anchor at 0.
  SpriteRenderer.isAnimated = new Uint8Array(n).fill(1);
  SpriteRenderer.animationStart = new Uint32Array(n);
  SpriteRenderer.animationRate = new Float32Array(n);
  SpriteRenderer.animationEndSeen = new Uint32Array(n);
  if (noteEntityType !== null) noteEntityType(0, PoseWalker);
  // E-692: the moved marks the pose methods set, where this tree has them; E-699: the turned marks the rotation's set.
  if (Transform._poseMoved !== undefined) Transform._poseMoved = new Uint8Array(n);
  if (Transform._poseTurned !== undefined) Transform._poseTurned = new Uint8Array(n);
  const has = { RigidBody: true, SpriteRenderer: true, MeshRenderer: false, adobeAnimComponent: false, Box2dBody: false };
  const entities = [];
  for (let i = 0; i < n; i++) {
    const go = Object.create(GameObject.prototype);
    go.index = i;
    go._hasComponents = has;
    if (bitsOfFlags !== null) go._componentBits = bitsOfFlags(has);
    entities.push(go);
  }
  return entities;
}

/**
 * N-237: the columns back to setupSetters' values, the same arrays kept. A second setupSetters binds new arrays to
 * Transform's, RigidBody's and SpriteRenderer's statics, which deoptimizes every setter compiled against the first ones
 * (code dependencies: the fields' constness), so the second case timed other code than the first.
 */
export function resetSetters() {
  for (const a of [Transform.x, Transform.y, Transform.rotation, Transform.rotS, Transform.entityType, RigidBody.vx,
    RigidBody.vy, RigidBody.angularVelocity, SpriteRenderer.animationSpeed, SpriteRenderer.flip, SpriteRenderer.renderDirty,
    SpriteRenderer.keyedDirty, SpriteRenderer.animationStart, SpriteRenderer.animationRate,
    SpriteRenderer.animationEndSeen]) a.fill(0);
  if (Transform._poseMoved !== undefined) Transform._poseMoved.fill(0);
  if (Transform._poseTurned !== undefined) Transform._poseTurned.fill(0);
  for (const a of [Transform.rotC, SpriteRenderer.alpha, SpriteRenderer.scaleX, SpriteRenderer.scaleY,
    SpriteRenderer.isAnimated]) a.fill(1);
}

/** walking's speed factors: consecutive frames of one walker step 5 entries, most of them more than 1/64 apart. */
const WALK_FACTORS = new Float64Array(64);
for (let k = 0; k < 64; k++) WALK_FACTORS[k] = 1 + 0.12 * Math.sin((k * 7 * 2 * Math.PI) / 64);

/** One frame of the `walking` case: moving's positions and velocities, each walker's speed new (N-526). */
function frameWalking(entities, f) {
  // The main thread moves the sim clock once a frame; every re-anchor in the frame reads it.
  Time._setSimNow(1000 + (f & 1023) * 16);
  const n = entities.length;
  const t = (f & 1023) * 0.37;
  for (let i = 0; i < n; i++) {
    const e = entities[i];
    e.x = i * 0.5 + t;
    e.y = i * 0.25 - t;
    e.setVelocity(t * 0.1, -t * 0.2);
    e.setAnimationSpeed((0.15 + (i % 7) * 0.02) * WALK_FACTORS[(f * 5 + i) & 63]);
  }
}

/** One frame of the `moving` case: frame f moves every walker; speed and alpha are set again to the same values. */
function frameMoving(entities, f) {
  const n = entities.length;
  const t = (f & 1023) * 0.37;
  for (let i = 0; i < n; i++) {
    const e = entities[i];
    e.x = i * 0.5 + t;
    e.y = i * 0.25 - t;
    e.setVelocity(t * 0.1, -t * 0.2);
    e.setAnimationSpeed(0.3 * 0.00277);
    e.alpha = 0.3;
  }
}

/** One frame of the `axes` case (E-470): the one-value body setters to new values, the speed to the same one. */
function frameAxes(entities, f) {
  const n = entities.length;
  const t = (f & 1023) * 0.37;
  for (let i = 0; i < n; i++) {
    const e = entities[i];
    e.x = i * 0.5 + t;
    e.y = i * 0.25 - t;
    e.vx = t * 0.1;
    e.vy = -t * 0.2;
    e.angularVelocity = t * 0.01;
    e.setAnimationSpeed(0.3 * 0.00277);
  }
}

/** One frame of the `axesSame` case (E-470): the same setters, each given the value it already holds. */
function frameAxesSame(entities) {
  const n = entities.length;
  for (let i = 0; i < n; i++) {
    const e = entities[i];
    e.x = i * 0.1;
    e.y = i * 0.3;
    e.vx = 0.7;
    e.vy = -0.3;
    e.angularVelocity = 0.3;
    e.setAnimationSpeed(0.3 * 0.00277);
  }
}

/** One frame of the `same` case: every setter given the value it already holds. */
function frameSame(entities) {
  const n = entities.length;
  for (let i = 0; i < n; i++) {
    const e = entities[i];
    e.x = i * 0.1;
    e.y = i * 0.3;
    e.setVelocity(0.7, -0.3);
    e.setAnimationSpeed(0.3 * 0.00277);
    e.alpha = 0.3;
  }
}

/** E-692: the step of a pose walk's frame f, its sign alternating so every frame moves every walker. */
function poseStep(f) {
  return (f & 1) === 0 ? 0.37 : -0.37;
}

/** One frame of the `rawPose` case: x and y read and written straight in their columns. */
function frameRawPose(n, f) {
  const xs = Transform.x;
  const ys = Transform.y;
  const d = poseStep(f);
  for (let i = 0; i < n; i++) {
    xs[i] = xs[i] + d;
    ys[i] = ys[i] - d;
  }
}

/** One frame of the `indexPose` case: the same walk through Transform.setPosition. */
function frameIndexPose(n, f) {
  const xs = Transform.x;
  const ys = Transform.y;
  const d = poseStep(f);
  for (let i = 0; i < n; i++) Transform.setPosition(i, xs[i] + d, ys[i] - d);
}

/** One frame of the `moveBy` case: the same walk through Transform.moveBy. */
function frameMoveBy(n, f) {
  const d = poseStep(f);
  for (let i = 0; i < n; i++) Transform.moveBy(i, d, -d);
}

function checksum(n) {
  let h = checksumFloats(Transform.x, n);
  h = Math.imul(h ^ checksumFloats(Transform.y, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(RigidBody.vx, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(RigidBody.vy, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(RigidBody.angularVelocity, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(SpriteRenderer.animationSpeed, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(SpriteRenderer.alpha, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumInts(SpriteRenderer.renderDirty, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumInts(SpriteRenderer.keyedDirty, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumInts(SpriteRenderer.animationStart, n), 16777619) >>> 0;
  h = Math.imul(h ^ checksumFloats(SpriteRenderer.animationRate, n), 16777619) >>> 0;
  return h >>> 0;
}

async function main() {
  const args = parseArgs();
  const n = Number(args.n ?? 4096);
  // This tree's GameObject imported statically, so the kernel bundles for d8 (runD8.mjs), which has no import.meta.dirname.
  const goFile = args.go ? path.resolve(String(args.go)) : 'src/core/gameObject.js';
  const { GameObject } = args.go ? await import(pathToFileURL(goFile).href) : { GameObject: SrcGameObject };
  const cases = {};
  const sums = {};
  // N-237: the columns are bound once; each case starts from them reset.
  const entities = setupSetters(GameObject, n);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  const frames = {
    moving: () => frameMoving(entities, f++),
    same: () => frameSame(entities),
    walking: () => frameWalking(entities, f++),
    axes: () => frameAxes(entities, f++),
    axesSame: () => frameAxesSame(entities),
    rawPose: () => frameRawPose(n, f++),
    indexPose: () => frameIndexPose(n, f++),
  };
  if (typeof Transform.moveBy === 'function') frames.moveBy = () => frameMoveBy(n, f++);
  let f = 0;
  const only = args.cases ? String(args.cases).split(',') : Object.keys(frames);
  for (const name of only) {
    resetSetters();
    Time._setSimNow(1000);
    f = 0;
    const one = frames[name];
    // The flags the first frames set, cleared once: the checksum counts what CHECK_FRAMES frames mark after that.
    one();
    SpriteRenderer.renderDirty.fill(0);
    SpriteRenderer.keyedDirty.fill(0);
    for (let k = 1; k < CHECK_FRAMES; k++) one();
    sums[name] = checksum(n);
    warmNormalCompile(one, 300);
    cases[name] = timeIt(`${name} (${n} walkers)`, one, { iterations: 50, warmup: 10 });
    cases[name].checksum = sums[name];
  }
  const report = {
    feature: 'gameobject-setters',
    functions: ['GameObject set x', 'set y', 'setVelocity', 'set vx', 'set vy', 'set angularVelocity', 'setAnimationSpeed', 'set alpha'],
    n,
    go: args.go ? path.relative(process.cwd(), goFile) : goFile,
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  else {
    const ops = {};
    for (const name of only) ops[name] = cases[name].opsPerSec;
    console.log(JSON.stringify({ n, go: report.go, ...ops, sums }));
  }
}

if (isCli(import.meta.url)) await main();
