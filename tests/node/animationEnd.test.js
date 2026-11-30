import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { Messages, MESSAGE_ANIMATION_END } from '../../src/core/messages.js';
import { drainMessages } from '../../src/util/messageRing.js';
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
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { GameObject } from '../../src/core/gameObject.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { SETTER_ARGS } from '../../src/core/setterArgs.js';
import { HAS_DIRECTIONAL, HAS_SPRITE } from '../../src/core/entityTypes.js';

// DX 4.3: a play-once animation's end reaches the game as onAnimationEnd(name). DX-GPUANIM phase 2: a sprite's end is
// the logic workers' (logicWorker.js _scanAnimationEnds), from its clock, drawn or not; an Adobe clip's is still
// pre-render's, through the message inboxes.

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
  for (const C of [Transform, SpriteRenderer, AdobeAnimComponent, DirectionalSprite]) {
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
  // A one-frame animation and a sprite without animation never end, nor a frozen clock.
  Time._setSimNow(10000);
  setAnimationAt(1, HAS_SPRITE, 'pose', false);
  setAnimationAt(2, HAS_SPRITE, 'hurt', false);
  speed(2, 0);
  scanAt(w, 20000);
  assert.deepEqual(heard, ['1:hurt', '1:idle']);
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

function sent() {
  const out = [];
  drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], (t, f, id, g, a, b) => out.push([t, id, a, b]));
  return out;
}

test('an Adobe clip played without loop reports its end once, only for listening types', async () => {
  const pr = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // The clocks through the JS the kernel replaced (tests/reference): this test mocks the registry's clip lengths,
  // which the kernel reads from its own tables. The end message and its type filter are pre-render's.
  installEmitJs(pr);
  pr._emitWasm = null;
  pr.globalEntityCount = N;
  pr._bindAnimationEndTypes([
    { entityType: 0, animationEnd: true },
    { entityType: 1, animationEnd: false },
  ]);
  const realCount = AdobeAnimRegistry.getClipFrameCount;
  const realRate = AdobeAnimRegistry.getClipFrameRate;
  AdobeAnimRegistry.getClipFrameCount = () => 10;
  AdobeAnimRegistry.getClipFrameRate = () => 10; // a one-second clip
  Messages.bind(Messages.createBuffers(1, 32, N), []);
  try {
    for (const i of [2, 3]) {
      AdobeAnimComponent.active[i] = 1;
      AdobeAnimComponent.playing[i] = 1;
      AdobeAnimComponent.playbackRate[i] = 1;
      AdobeAnimComponent.loop[i] = 0;
      AdobeAnimComponent.clipId[i] = 5;
    }
    pr._frameAdobeEntities = [2, 3];
    pr.advanceAdobeAnimations(600);
    assert.deepEqual(sent(), []);
    pr.advanceAdobeAnimations(600);
    pr.advanceAdobeAnimations(600);
    assert.deepEqual(sent(), [[2, MESSAGE_ANIMATION_END, 1, 5]], 'entity 3 is a type without the hook');
    assert.equal(AdobeAnimComponent.playing[2], 0);
  } finally {
    AdobeAnimRegistry.getClipFrameCount = realCount;
    AdobeAnimRegistry.getClipFrameRate = realRate;
    Messages.unbind();
  }
});

test('the logic worker calls onAnimationEnd with the animation name', async () => {
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const heard = [];
  w.gameObjects = [null, { onAnimationEnd: (name) => heard.push(name) }];
  w.animEndListenerByType = Uint8Array.of(1, 0);
  w.messageListenerByType = Uint8Array.of(0, 0);
  Transform.active[1] = 1;
  SpriteRenderer.spritesheetId[1] = 3;
  const realName = SpriteSheetRegistry.getSpritesheetName;
  const realAnim = SpriteSheetRegistry.getAnimationName;
  SpriteSheetRegistry.getSpritesheetName = (id) => (id === 3 ? 'civil1' : null);
  SpriteSheetRegistry.getAnimationName = (sheet, i) => (sheet === 'civil1' && i === 7 ? 'hurt' : undefined);
  Messages.bind(Messages.createBuffers(1, 32, N), []);
  try {
    Messages.sendSystem(1, MESSAGE_ANIMATION_END, 0, 7);
    drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], w._onMessageEvent);
  } finally {
    SpriteSheetRegistry.getSpritesheetName = realName;
    SpriteSheetRegistry.getAnimationName = realAnim;
    Messages.unbind();
  }
  assert.deepEqual(heard, ['hurt']);
});
