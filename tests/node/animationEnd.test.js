import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import {
  DEFAULT_ANIMATION_RATE,
  DEFAULT_ANIMATION_SPEED,
  SpriteRenderer,
  setAnimationAt,
  setAnimationLoopAt,
  setAnimationSpeedAt,
} from '../../src/components/spriteRenderer.js';
import { DirectionalSprite, FACING_FROM } from '../../src/components/directionalSprite.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { GameObject } from '../../src/core/gameObject.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { SETTER_ARGS } from '../../src/core/setterArgs.js';
import { HAS_DIRECTIONAL, HAS_SPRITE } from '../../src/core/entityTypes.js';

// DX 4.3: a play-once animation's end reaches the game as onAnimationEnd(name). DX-GPUANIM phases 2 and 3: a sprite's
// end and an Adobe clip's are the logic workers' (logicWorker.js _scanAnimationEnds), from their clocks, drawn or not.

const N = 8;

// The default speed (0.2 frames a 1/60 s) is 12 frames a second: a frame lasts 83.3 ms, 4 frames 333.3 ms.
const HURT = ['h0', 'h1', 'h2', 'h3'];
const ANIMS = {
  hurt: HURT,
  idle: ['i0', 'i1'],
  walk: ['w0', 'w1', 'w2', 'w3'],
  pose: ['p0'],
  slash_up: HURT, slash_left: HURT, slash_down: HURT, slash_right: HURT,
};

function bindComponents() {
  for (const C of [Transform, SpriteRenderer, AdobeAnimComponent, DirectionalSprite, LpcAnimComponent]) {
    C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  }
  Transform.entityType.fill(0);
  Transform.entityType[3] = 1; // type 1 does not listen
  DirectionalSprite._tables = [];
}

/** bigAtlas holds the frames and 'civil' is its proxy, as a scene registers them. */
function registerCivil() {
  SpriteSheetRegistry.clearForSceneUnload();
  const atlas = {};
  for (const [name, frames] of Object.entries(ANIMS)) atlas[`civil_${name}`] = frames.map((f) => `${name}_${f}`);
  SpriteSheetRegistry.register('bigAtlas', { animations: atlas });
  const names = Object.keys(ANIMS);
  const animations = {};
  const indexToName = {};
  names.forEach((name, k) => {
    animations[name] = { originalName: name, prefixedName: `civil_${name}`, index: k };
    indexToName[k] = name;
  });
  const directions = buildDirectionTable('civil', undefined, names, []);
  SpriteSheetRegistry.registerProxy('civil', { isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil_', animations, indexToName, directions });
  SpriteSheetRegistry.frameDimensions.set('civil', new Map());
  return SpriteSheetRegistry.getSpritesheetId('civil');
}

/** A sprite of sheet `sheetId`, as a spawn leaves it. */
function sprite(e, sheetId) {
  Transform.active[e] = 1;
  SpriteRenderer.active[e] = 1;
  SpriteRenderer.spritesheetId[e] = sheetId;
  SpriteRenderer.animationState[e] = 255;
  SpriteRenderer.isAnimated[e] = 1;
  SpriteRenderer.loop[e] = 1;
  SpriteRenderer.animationSpeed[e] = DEFAULT_ANIMATION_SPEED;
  SpriteRenderer.animationRate[e] = DEFAULT_ANIMATION_RATE;
  SpriteRenderer.animationStart[e] = 0;
  SpriteRenderer.animationEndSeen[e] = 0;
}

/** A logic worker of `workers` (its own copy) whose type 0 listens; what it heard, as 'entity:name'. */
async function logic(list, workerIndex = 0, workers = 1) {
  const w = cloneWorker(await loadWorker('logicWorker.js', 'logicWorker'));
  const heard = [];
  w.totalLogicWorkers = workers;
  w.workerIndex = workerIndex;
  w.animEndListenerByType = Uint8Array.of(1, 0);
  w.animEndTypes = [{ activeList: list, entityType: 0, decimated: null }];
  w.gameObjects = [];
  for (let e = 0; e < N; e++) w.gameObjects[e] = { onAnimationEnd: (name) => heard.push(`${e}:${name}`) };
  return { w, heard };
}

/** The sim clock at `ms`, then one scan. */
function scanAt(w, ms) {
  Time._setSimNow(ms);
  w._scanAnimationEnds(0);
}

function speed(e, value) {
  SETTER_ARGS[0] = value;
  setAnimationSpeedAt(e, HAS_SPRITE);
}

beforeEach(() => {
  bindComponents();
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
});

afterEach(() => {
  Time.unbind();
});

test('a play-once sprite animation ends on the logic worker, drawn or not, once a play', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  sprite(2, civil);
  const { w, heard } = await logic(Uint32Array.of(2, 1, 2));
  Time._setSimNow(1000);
  setAnimationAt(1, HAS_SPRITE, 'hurt', false);
  setAnimationAt(2, HAS_SPRITE, 'walk', true); // loops: never ends
  scanAt(w, 1300);
  assert.deepEqual(heard, [], 'its last frame shows from 1250 ms; the end is when that frame is over');
  scanAt(w, 1334);
  assert.deepEqual(heard, ['1:hurt'], 'nothing drew it: no pre-render ran');
  scanAt(w, 1500);
  scanAt(w, 9000);
  assert.deepEqual(heard, ['1:hurt'], 'the last frame is held, told once');
  // Another play: another end.
  Time._setSimNow(9000);
  setAnimationAt(1, HAS_SPRITE, 'idle', false);
  scanAt(w, 9100);
  assert.deepEqual(heard, ['1:hurt'], 'idle: 2 frames, 166.7 ms');
  scanAt(w, 9200);
  assert.deepEqual(heard, ['1:hurt', '1:idle']);
  // A one-frame animation ends when its frame is over, as a clip of Adobe's does; a frozen clock never does.
  Time._setSimNow(10000);
  setAnimationAt(1, HAS_SPRITE, 'pose', false);
  setAnimationAt(2, HAS_SPRITE, 'hurt', false);
  speed(2, 0);
  scanAt(w, 10080);
  assert.deepEqual(heard, ['1:hurt', '1:idle']);
  scanAt(w, 10084);
  scanAt(w, 20000);
  assert.deepEqual(heard, ['1:hurt', '1:idle', '1:pose']);
});

test('a speed change moves the end; an end already told stays told', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  const { w, heard } = await logic(Uint32Array.of(1, 1));
  Time._setSimNow(1000);
  setAnimationAt(1, HAS_SPRITE, 'hurt', false);
  Time._setSimNow(1100);
  speed(1, DEFAULT_ANIMATION_SPEED / 2); // the frame it shows stays; the rest at half the rate
  scanAt(w, 1400);
  assert.deepEqual(heard, [], 'at full speed it would have ended at 1333 ms');
  scanAt(w, 1610);
  assert.deepEqual(heard, ['1:hurt'], 'frame 1 from 1100 ms, then its 3 frames at 166.7 ms');
  Time._setSimNow(1700);
  speed(1, DEFAULT_ANIMATION_SPEED * 3);
  scanAt(w, 1800);
  assert.deepEqual(heard, ['1:hurt'], 'the same play: its anchor moved, its end does not come again');
});

test('a loop set to play once finishes the cycle it is in, then ends', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  sprite(2, civil);
  const { w, heard } = await logic(Uint32Array.of(2, 1, 2));
  Time._setSimNow(0);
  setAnimationAt(1, HAS_SPRITE, 'walk', true);
  setAnimationAt(2, HAS_SPRITE, 'walk', true);
  // 1100 ms: 13.2 frames run, frame 1 of the fourth cycle shows; frames 1 to 3, 250 ms, finish the cycle.
  Time._setSimNow(1100);
  setAnimationAt(1, HAS_SPRITE, 'walk', false);
  setAnimationLoopAt(2, HAS_SPRITE, false);
  scanAt(w, 1100);
  assert.deepEqual(heard, [], 'not at once');
  scanAt(w, 1300);
  assert.deepEqual(heard, []);
  scanAt(w, 1400);
  assert.deepEqual(heard.sort(), ['1:walk', '2:walk'], 'setAnimation and setAnimationLoop alike');
});

test('a DirectionalSprite hears the group it asked for; a turn keeps the play', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  DirectionalSprite.resetRow(1);
  DirectionalSprite.active[1] = 1;
  DirectionalSprite.facingFrom[1] = FACING_FROM.MANUAL;
  DirectionalSprite.facing[1] = 0;
  const { w, heard } = await logic(Uint32Array.of(1, 1));
  Time._setSimNow(500);
  setAnimationAt(1, HAS_SPRITE | HAS_DIRECTIONAL, 'slash', false);
  const right = SpriteRenderer.animationState[1];
  Time._setSimNow(700);
  DirectionalSprite.facing[1] = Math.PI;
  DirectionalSprite.resolve(1);
  assert.notEqual(SpriteRenderer.animationState[1], right, 'it turned');
  scanAt(w, 800);
  assert.deepEqual(heard, []);
  scanAt(w, 840);
  assert.deepEqual(heard, ['1:slash'], 'from its start at 500 ms, through the turn');
});

test('each entity is told by one worker: the block of the list it ticks in, or the worker it is forced onto', async () => {
  const civil = registerCivil();
  const list = Uint32Array.of(6, 0, 1, 2, 4, 5, 6);
  const workers = [];
  for (let k = 0; k < 2; k++) workers.push(await logic(list, k, 2));
  const realForced = GameObject.forceProcessOnLogicWorker;
  const realHas = GameObject.entityTypeHasForcedLogicWorker;
  try {
    Time._setSimNow(0);
    for (const e of [0, 1, 2, 4, 5, 6]) {
      sprite(e, civil);
      setAnimationAt(e, HAS_SPRITE, 'hurt', false);
    }
    // Worker 1's block: list entries 3..5 (entities 4, 5, 6).
    for (const { w } of workers) scanAt(w, 400);
    assert.deepEqual(workers[0].heard.sort(), ['0:hurt', '1:hurt', '2:hurt']);
    assert.deepEqual(workers[1].heard.sort(), ['4:hurt', '5:hurt', '6:hurt']);
    // Entity 5 forced onto worker 0, the others by list slot (slot % 2): entities 0 and 2 to worker 0, 1, 4 and 6 to 1.
    GameObject.forceProcessOnLogicWorker = Int16Array.from({ length: N }, (_, e) => (e === 5 ? 0 : -1));
    GameObject.entityTypeHasForcedLogicWorker = Uint8Array.of(1, 0);
    for (const { heard } of workers) heard.length = 0;
    Time._setSimNow(1000);
    for (const e of [0, 1, 2, 4, 5, 6]) setAnimationAt(e, HAS_SPRITE, e % 2 ? 'idle' : 'walk', false);
    for (const { w } of workers) scanAt(w, 1400);
    assert.deepEqual(workers[0].heard.sort(), ['0:walk', '2:walk', '5:idle']);
    assert.deepEqual(workers[1].heard.sort(), ['1:idle', '4:walk', '6:walk']);
  } finally {
    GameObject.forceProcessOnLogicWorker = realForced;
    GameObject.entityTypeHasForcedLogicWorker = realHas;
  }
});

test('a type that ticks every N frames hears its ends on the frames it ticks the entity', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  sprite(2, civil);
  const { w, heard } = await logic(Uint32Array.of(2, 1, 2));
  // Every 2 frames: entity 1 in bucket 0, entity 2 in bucket 1; frame 7 ticked bucket 1.
  w.animEndTypes[0].decimated = {
    tickInterval: 2, _bucketFrame: 7, _buckets: [Uint32Array.of(1), Uint32Array.of(2)], _bucketCounts: Int32Array.of(1, 1),
  };
  Time._setSimNow(0);
  setAnimationAt(1, HAS_SPRITE, 'hurt', false);
  setAnimationAt(2, HAS_SPRITE, 'hurt', false);
  Time._setSimNow(400);
  w._scanAnimationEnds(7);
  assert.deepEqual(heard, ['2:hurt']);
  w.animEndTypes[0].decimated._bucketFrame = 8;
  w._scanAnimationEnds(8);
  assert.deepEqual(heard, ['2:hurt', '1:hurt']);
});

test('a play is told once even when two workers see it (the lists moved it between their reads)', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  const a = await logic(Uint32Array.of(1, 1));
  const b = await logic(Uint32Array.of(1, 1));
  Time._setSimNow(0);
  setAnimationAt(1, HAS_SPRITE, 'hurt', false);
  scanAt(a.w, 400);
  scanAt(b.w, 400);
  assert.deepEqual([...a.heard, ...b.heard], ['1:hurt']);
  assert.equal(SpriteRenderer.animationEndSeen[1], SpriteRenderer.animationStart[1] + 1);
});

test('an inactive entity and a type without the hook are not told', async () => {
  const civil = registerCivil();
  sprite(1, civil);
  sprite(3, civil);
  const { w, heard } = await logic(Uint32Array.of(2, 1, 3));
  Time._setSimNow(0);
  setAnimationAt(1, HAS_SPRITE, 'hurt', false);
  setAnimationAt(3, HAS_SPRITE, 'hurt', false);
  Transform.active[1] = 0;
  scanAt(w, 400);
  assert.deepEqual(heard, [], 'entity 1 despawned; entity 3 is of type 1, which does not listen');
});

/** An Adobe asset 'hero': clip 'kick' of 10 frames at 10 fps (one second), 'stand' of 1 frame. */
function registerHero() {
  AdobeAnimRegistry.clearForSceneUnload();
  const clips = 2;
  const bounds = (v) => Float32Array.from({ length: clips }, () => v);
  AdobeAnimRegistry.register('hero', {
    clipNames: ['kick', 'stand'],
    clipNameToId: { kick: 0, stand: 1 },
    clipFrameCount: Uint16Array.of(10, 1),
    clipFrameRate: Float32Array.of(10, 10),
    clipBoundsMinX: bounds(-10), clipBoundsMinY: bounds(-20), clipBoundsMaxX: bounds(10), clipBoundsMaxY: bounds(5),
    clipBoundsHalfW: bounds(10), clipBoundsHalfH: bounds(12.5),
    assetBoundsMinX: -10, assetBoundsMinY: -20, assetBoundsMaxX: 10, assetBoundsMaxY: 5,
  });
}

/** A logic worker whose type 0 listens, scanning `list` for Adobe ends. */
async function adobeLogic(list) {
  const got = await logic(list);
  got.w.animEndTypes = [{ activeList: list, entityType: 0, decimated: null, adobe: true }];
  return got;
}

test('an Adobe clip played once ends on the logic worker from its clock, once a play; paused, it waits', async () => {
  registerHero();
  for (const i of [1, 2, 3]) {
    Transform.active[i] = 1;
    AdobeAnimComponent.active[i] = 1;
  }
  const { w, heard } = await adobeLogic(Uint32Array.of(3, 1, 2, 3));
  Time._setSimNow(1000);
  AdobeAnimComponent.setAsset(1, 'hero', 'kick', { loop: false });
  AdobeAnimComponent.setAsset(2, 'hero', 'kick'); // loops: never ends
  AdobeAnimComponent.setAsset(3, 'hero', 'kick', { loop: false }); // type 1: no hook
  scanAt(w, 1990);
  assert.deepEqual(heard, []);
  scanAt(w, 2010);
  assert.deepEqual(heard, ['1:kick'], 'a second: its 10 frames at 10 fps; nothing drew it');
  scanAt(w, 5000);
  assert.deepEqual(heard, ['1:kick'], 'its last frame held, told once');
  // Another play, paused half way: it ends a pause later.
  Time._setSimNow(5000);
  AdobeAnimComponent.play(1, 'kick', false);
  Time._setSimNow(5500);
  AdobeAnimComponent.pause(1);
  scanAt(w, 9000);
  assert.deepEqual(heard, ['1:kick'], 'paused at frame 6');
  Time._setSimNow(9000);
  AdobeAnimComponent.resume(1);
  scanAt(w, 9490);
  assert.deepEqual(heard, ['1:kick']);
  scanAt(w, 9510);
  assert.deepEqual(heard, ['1:kick', '1:kick'], 'the other half after the pause');
  // A playback rate change moves the end and never tells it again.
  Time._setSimNow(9600);
  AdobeAnimComponent.setPlaybackRate(1, 3);
  scanAt(w, 9700);
  assert.deepEqual(heard, ['1:kick', '1:kick']);
});

test('an Adobe clip of one frame ends after it; one without a frame rate never does', async () => {
  registerHero();
  Transform.active[1] = 1;
  AdobeAnimComponent.active[1] = 1;
  const { w, heard } = await adobeLogic(Uint32Array.of(1, 1));
  Time._setSimNow(0);
  AdobeAnimComponent.setAsset(1, 'hero', 'stand', { loop: false });
  scanAt(w, 90);
  assert.deepEqual(heard, []);
  scanAt(w, 110);
  assert.deepEqual(heard, ['1:stand'], 'its one frame lasts 100 ms');
  AdobeAnimRegistry.getAsset('hero').clipFrameRate[0] = 0;
  Time._setSimNow(200);
  AdobeAnimComponent.play(1, 'kick', false);
  assert.equal(AdobeAnimComponent.animationRate[1], 0, 'no frame rate: a frozen clock');
  scanAt(w, 99999);
  assert.deepEqual(heard, ['1:stand']);
});

test('the logic worker calls onAnimationEnd with the animation name', async () => {
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const heard = [];
  w.gameObjects = [null, { onAnimationEnd: (name) => heard.push(name) }];
  w.animEndListenerByType = Uint8Array.of(1, 0);
  Transform.active[1] = 1;
  SpriteRenderer.spritesheetId[1] = 3;
  const realName = SpriteSheetRegistry.getSpritesheetName;
  const realAnim = SpriteSheetRegistry.getAnimationName;
  SpriteSheetRegistry.getSpritesheetName = (id) => (id === 3 ? 'civil1' : null);
  SpriteSheetRegistry.getAnimationName = (sheet, i) => (sheet === 'civil1' && i === 7 ? 'hurt' : undefined);
  registerHero();
  AdobeAnimComponent.assetId[1] = AdobeAnimRegistry.getAssetId('hero');
  try {
    w._deliverAnimationEnd(1, 0, 7);
    w._deliverAnimationEnd(1, 1, 1);
  } finally {
    SpriteSheetRegistry.getSpritesheetName = realName;
    SpriteSheetRegistry.getAnimationName = realAnim;
  }
  assert.deepEqual(heard, ['hurt', 'stand'], 'a sprite animation by its sheet name, an Adobe clip by its clip name');
});

/**
 * DX-GPUANIM phase 5: a .lpc character 'mini' (document version 3): 'shoot' once, three steps (100, 50, 50 ms) firing
 * 'fire' and 'eject'; 'walk' looping from step 1, three steps of 100 ms ('start', then 'step' twice), facing down or left.
 */
function registerMini() {
  AdobeAnimRegistry.clearForSceneUnload();
  const walk = [{ f: 'a', t: 100, events: ['start'] }, { f: 'b', t: 100, events: ['step'] }, { f: 'c', t: 100, events: ['step'] }];
  return AdobeAnimRegistry.register('mini', lpcPieceAsset('mini', {
    format: 'lpc-extended', version: 3, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] }, c: { layers: [] } },
    actions: {
      shoot: { loop: false, ground: { down: [32, 62] }, directions: { down: [{ f: 'a', t: 100, events: ['fire'] }, { f: 'b', t: 50 }, { f: 'c', t: 50, events: ['eject'] }] } },
      walk: { loop: true, loopFrom: 1, ground: { down: [32, 62], left: [34, 62] }, directions: { down: walk, left: walk } },
    },
  }));
}

/** A logic worker whose type 0 listens to a .lpc character's ends and events: what it heard, 'entity:name'. */
async function lpcLogic(list) {
  const got = await logic(list);
  got.w.animEndTypes = [{ activeList: list, entityType: 0, decimated: null, adobe: false, lpc: true, end: true, events: true }];
  for (let e = 0; e < N; e++) {
    const obj = got.w.gameObjects[e];
    obj.onAnimationEvent = (name) => got.heard.push(`${e}:${name}!`);
  }
  return got;
}

test('a .lpc action played once: its steps\' events as its clock passes them, then its end by the action\'s name', async () => {
  registerMini();
  Transform.active[1] = 1;
  LpcAnimComponent.active[1] = 1;
  const { w, heard } = await lpcLogic(Uint32Array.of(1, 1));
  Time._setSimNow(1000);
  LpcAnimComponent.setAsset(1, 'mini', 'shoot');
  assert.equal(LpcAnimComponent.loop[1], 0, 'the action\'s own loop: once');
  scanAt(w, 1000);
  assert.deepEqual(heard, ['1:fire!'], 'its first step starts with the play');
  scanAt(w, 1149);
  assert.deepEqual(heard, ['1:fire!']);
  scanAt(w, 1150);
  assert.deepEqual(heard, ['1:fire!', '1:eject!'], 'the third step at 150 ms');
  scanAt(w, 1199);
  assert.deepEqual(heard, ['1:fire!', '1:eject!']);
  scanAt(w, 1200);
  assert.deepEqual(heard, ['1:fire!', '1:eject!', '1:shoot'], 'the end at its 200 ms, named by its action');
  scanAt(w, 5000);
  assert.equal(heard.length, 3, 'told once; its last step held');
  // Another play tells again from its first step.
  Time._setSimNow(5000);
  LpcAnimComponent.setAsset(1, 'mini', 'shoot');
  scanAt(w, 5300);
  assert.deepEqual(heard.slice(3), ['1:fire!', '1:eject!', '1:shoot']);
});

test('a looping .lpc action set to play once finishes the pass it is in, then ends', async () => {
  registerMini();
  Transform.active[1] = 1;
  LpcAnimComponent.active[1] = 1;
  const { w, heard } = await lpcLogic(Uint32Array.of(1, 1));
  const lpc = Object.create(LpcAnimComponent.prototype);
  Object.defineProperty(lpc, 'index', { value: 1 });
  Time._setSimNow(1000);
  LpcAnimComponent.setAsset(1, 'mini', 'walk');
  // Steps at 0, 100 and 200 ms, then 1 and 2 again each 200 ms: at 1150 ms, step 1 of the pass from 1100 to 1300.
  Time._setSimNow(2150);
  scanAt(w, 2150);
  heard.length = 0;
  assert.equal(lpc.currentFrame, 2, 'its second step, counted from 1');
  LpcAnimComponent.play(1, 'walk', false);
  assert.equal(lpc.currentFrame, 2, 'the step it shows stays');
  scanAt(w, 2150);
  scanAt(w, 2199);
  assert.deepEqual(heard, [], 'nothing told again, and no end yet');
  scanAt(w, 2250);
  assert.deepEqual(heard, ['1:step!'], 'step 2, from 2200 ms');
  scanAt(w, 2299);
  assert.equal(heard.length, 1);
  scanAt(w, 2301);
  scanAt(w, 9000);
  assert.deepEqual(heard, ['1:step!', '1:walk'], 'the pass over, its end once');
  Time._setSimNow(9000);
  assert.equal(lpc.currentFrame, 3, 'its last step held');
});

test('a looping .lpc action: the loop\'s steps again each pass, a turn and a speed change tell nothing twice', async () => {
  registerMini();
  Transform.active[2] = 1;
  LpcAnimComponent.active[2] = 1;
  const { w, heard } = await lpcLogic(Uint32Array.of(1, 2));
  Time._setSimNow(0);
  LpcAnimComponent.setAsset(2, 'mini', 'walk');
  scanAt(w, 0);
  scanAt(w, 100);
  scanAt(w, 250);
  assert.deepEqual(heard, ['2:start!', '2:step!', '2:step!'], 'the steps at 0, 100 and 200 ms');
  scanAt(w, 350);
  assert.deepEqual(heard.slice(3), ['2:step!'], 'the loop restarts at step 1 (300 ms); step 0 plays once');
  // A turn keeps the phase: step 2 of the loop at 400 ms, once.
  Time._setSimNow(350);
  LpcAnimComponent.setFacing(2, Math.PI);
  assert.equal(LpcAnimComponent.clipId[2], AdobeAnimRegistry.getAsset('mini').lpcActionClips[1 * 4 + 1]);
  scanAt(w, 400);
  assert.deepEqual(heard.slice(4), ['2:step!']);
  // Twice the speed from 400 ms: nothing told again, the next step 50 ms later (the loop's step 1 at 500 ms of the clock).
  Time._setSimNow(400);
  LpcAnimComponent.setPlaybackRate(2, 2);
  scanAt(w, 400);
  assert.equal(heard.length, 5, 'a re-anchor carries what was told');
  scanAt(w, 449);
  assert.equal(heard.length, 5);
  scanAt(w, 451);
  assert.deepEqual(heard.slice(5), ['2:step!']);
  // Paused, nothing; long after, the last passes' steps alone (at most two passes of two steps).
  LpcAnimComponent.setPlaybackRate(2, 1);
  Time._setSimNow(600);
  LpcAnimComponent.pause(2);
  scanAt(w, 5000);
  assert.equal(heard.length, 6, 'paused');
  Time._setSimNow(5000);
  LpcAnimComponent.resume(2);
  scanAt(w, 60000);
  const late = heard.length - 6;
  assert.ok(late >= 1 && late <= 4, `${late} events after a long gap`);
  assert.ok(heard.slice(6).every((h) => h === '2:step!'));
});
