// getAnimationFrame and isAnimation (the owner's of 2026-12-06), on the entity and on SpriteRenderer by index. Since
// DX-GPUANIM nobody writes a frame: the frame drawn comes from the animation clock (src/util/animationClock.js) and the
// columns animationStart, animationRate and loop, so getAnimationFrame reads it from them by the emit's rule. Checked here
// on real columns through the real setters, against the frame worked out from the time, the start and the rate at
// several times: looping, played once past its end, frozen (speed 0), after a speed change, a DirectionalSprite through a
// turn, a texture, a still of a longer animation (N-490: setSprite(sheet, animation, k), frozen on k whatever its speed
// until setSpritesheet or setAnimation plays it again). isAnimation(name) says what getAnimationName() === name says, on
// every kind of sprite, with the registry as the page installs it and as a logic worker does. The debug inspector names
// that frame (its "Frame <name>" section, which read the dead animationFrame column before). tests/node/animationFrameEmit.test.js checks the frame
// against pre-render's emit and the GPU record.
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import {
  DEFAULT_ANIMATION_RATE,
  DEFAULT_ANIMATION_SPEED,
  SPRITE_STILL,
  SpriteRenderer,
  resetSpriteLookups,
} from '../../src/components/spriteRenderer.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { SpriteSheetRegistry, SPRITE_STATE_NONE } from '../../src/core/spriteSheetRegistry.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { clockNow, clockRate } from '../../src/util/animationClock.js';

const N = 64;

class Prop extends GameObject {
  static components = [SpriteRenderer];
}
class Clip extends GameObject {
  static components = [LpcAnimComponent];
}
class Bare extends GameObject {
  static components = [];
}
class Walker extends GameObject {
  static components = [DirectionalSprite]; // SpriteRenderer comes with it (requires)
}
const CLASSES = [Prop, Clip, Bare, Walker];

const DIRECTIONS = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];

/**
 * An atlas as atlasBuild.js lays it out: textures (one-frame animations of their own name), then each spritesheet's
 * animations prefixed with its name (`civil1_walk_down`), its frames `civil1_walk_down_0` …
 */
function atlasJson() {
  const animations = {};
  const frames = {};
  const proxySheets = {};
  const frame = (name) => {
    frames[name] = { frame: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 } };
  };
  const texture = (name) => {
    animations[name] = [name];
    frame(name);
  };
  const sheet = (name, anims) => {
    const proxy = { isProxy: true, targetSheet: 'bigAtlas', prefix: `${name}_`, animations: {}, indexToName: {} };
    Object.entries(anims).forEach(([anim, count], k) => {
      const prefixedName = `${name}_${anim}`;
      animations[prefixedName] = Array.from({ length: count }, (_, f) => `${prefixedName}_${f}`);
      for (const f of animations[prefixedName]) frame(f);
      proxy.animations[anim] = { originalName: anim, prefixedName, index: k };
      proxy.indexToName[k] = anim;
    });
    proxySheets[name] = proxy;
  };
  texture('rock1');
  sheet('civil1', { walk_down: 6, hurt: 4, portrait: 1 });
  sheet('civil2', { walk_down: 5, hurt: 3 });
  sheet('walker', Object.fromEntries(DIRECTIONS.map((n) => [n, 4])));
  return { animations, frames, meta: { proxySheets } };
}

/** The registry as Scene._installBigAtlas leaves it on the page: bigAtlas, then its proxies (the walker with directions). */
function installOnPage() {
  const json = atlasJson();
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(json.meta.proxySheets)) {
    const copy = { ...proxy };
    if (name === 'walker') copy.directions = buildDirectionTable('walker', undefined, DIRECTIONS);
    SpriteSheetRegistry.registerProxy(name, copy);
  }
  DirectionalSprite._tables = [];
}

/** The registry as a logic worker makes it from its init message (logicWorker.js): deserialize, then the proxies. */
function installOnLogicWorker() {
  const metadata = structuredClone(SpriteSheetRegistry.serialize());
  const proxies = {};
  for (const [name, sheet] of SpriteSheetRegistry.spritesheets) if (sheet.isProxy) proxies[name] = structuredClone(sheet);
  SpriteSheetRegistry.deserialize(metadata);
  for (const [name, proxy] of Object.entries(proxies)) SpriteSheetRegistry.registerProxy(name, proxy);
  resetSpriteLookups();
  DirectionalSprite._tables = [];
}

const typeOf = new Map();
let nextRow = 0;

before(() => {
  for (const C of [Transform, SpriteRenderer, LpcAnimComponent, DirectionalSprite]) {
    C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  }
  for (const k of ['x', 'y', 'rotation', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  CLASSES.forEach((C, k) => {
    typeOf.set(C, k + 1);
    GameObject._assignComponentClassMap(C);
    GameObject.classByType[k + 1] = C;
    noteEntityType(k + 1, C);
  });
});

beforeEach(() => {
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  installOnPage();
});

afterEach(() => {
  Time.unbind();
});

/** The sim clock at `ms`, stopped: every read gives it. */
function clockAt(ms) {
  Time._setSimNow(ms);
  assert.equal(clockNow(), ms);
}

/** A new entity of class C, its row as a spawn leaves it (gameObject.js): no sprite, the default speed, looping. */
function spawn(C) {
  const i = nextRow++;
  assert.ok(i < N, 'rows enough');
  Transform.entityType[i] = typeOf.get(C);
  SpriteRenderer.active[i] = C === Prop || C === Walker ? 1 : 0;
  SpriteRenderer.spritesheetId[i] = 0;
  SpriteRenderer.animationState[i] = SPRITE_STATE_NONE;
  SpriteRenderer.isAnimated[i] = 0;
  SpriteRenderer.loop[i] = 1;
  SpriteRenderer.scaleX[i] = 1;
  SpriteRenderer.scaleY[i] = 1;
  SpriteRenderer.animationSpeed[i] = DEFAULT_ANIMATION_SPEED;
  SpriteRenderer.animationRate[i] = DEFAULT_ANIMATION_RATE;
  SpriteRenderer.animationStart[i] = clockNow();
  SpriteRenderer.animationEndSeen[i] = 0;
  if (C === Walker) DirectionalSprite.resetRow(i);
  return new C(i, {}, null, { page: true });
}

/** The frame entity e draws, the entity's and the static's checked equal. */
function frameOf(e) {
  const byEntity = e.getAnimationFrame();
  assert.equal(SpriteRenderer.getAnimationFrame(e.index), byEntity, 'SpriteRenderer.getAnimationFrame says what the entity says');
  return byEntity;
}

/**
 * The frame an animation of `frames` frames shows at `now`, worked out here from the time it started and its rate (frames
 * a ms, an f16 as the GPU record holds it): the frames run, a float32 product truncated, wrapped or held on the last.
 */
function expectedFrame(now, start, rate, frames, loop) {
  const run = Math.trunc(Math.fround((now - start) * rate));
  return loop ? run % frames : Math.min(run, frames - 1);
}

const TIMES = [0, 16, 83, 84, 250, 499, 1000, 1337, 4000, 12345];

test('a looping animation: the frame the clock shows, at every time, by the entity and by the static', () => {
  clockAt(1000);
  const e = spawn(Prop);
  e.setSpritesheet('civil1');
  e.setAnimation('walk_down');
  const rate = clockRate(DEFAULT_ANIMATION_SPEED);
  const seen = new Set();
  for (const dt of TIMES) {
    clockAt(1000 + dt);
    const frame = frameOf(e);
    assert.equal(frame, expectedFrame(1000 + dt, 1000, rate, 6, true), `${dt} ms in`);
    seen.add(frame);
  }
  assert.ok(seen.size >= 4, `the frames go round (${[...seen]})`);
});

test('played once: the frames up to its last, then its last for good', () => {
  clockAt(10000);
  const e = spawn(Prop);
  e.setSpritesheet('civil1');
  e.setAnimation('hurt', false);
  const rate = clockRate(DEFAULT_ANIMATION_SPEED);
  for (const dt of TIMES) {
    clockAt(10000 + dt);
    assert.equal(frameOf(e), expectedFrame(10000 + dt, 10000, rate, 4, false), `${dt} ms in`);
  }
  clockAt(10000 + 60000);
  assert.equal(frameOf(e), 3, 'a minute on: its last frame');
  // A loop played once from now finishes the cycle it is in, then holds its last frame.
  const w = spawn(Prop);
  clockAt(20000);
  w.setSpritesheet('civil1');
  w.setAnimation('walk_down');
  clockAt(20000 + 1337);
  const before = frameOf(w);
  w.setAnimationLoop(false);
  const at = frameOf(w);
  assert.ok(at === before || at === before + 1, `the frame it showed stays (${before} -> ${at})`);
  clockAt(20000 + 1337 + 60000);
  assert.equal(frameOf(w), 5, 'then its last');
});

test('speed 0 freezes the frame; a speed again goes on from it; a speed change re-anchors where it is', () => {
  clockAt(3000);
  const e = spawn(Prop);
  e.setSpritesheet('civil1');
  e.setAnimation('walk_down');
  clockAt(3000 + 1337);
  const frozen = frameOf(e);
  e.setAnimationSpeed(0);
  for (const dt of TIMES) {
    clockAt(3000 + 1337 + dt);
    assert.equal(frameOf(e), frozen, `${dt} ms frozen`);
  }
  // Twice the default: from the frame it was frozen on (or the next), then on at the new rate.
  const resumeAt = 3000 + 1337 + 12345;
  e.setAnimationSpeed(DEFAULT_ANIMATION_SPEED * 2);
  const resumed = frameOf(e);
  assert.ok(resumed === frozen || resumed === (frozen + 1) % 6, `resumed at ${frozen}: ${resumed}`);
  const start = SpriteRenderer.animationStart[e.index];
  const rate = clockRate(DEFAULT_ANIMATION_SPEED * 2);
  assert.equal(SpriteRenderer.animationRate[e.index], rate);
  for (const dt of TIMES) {
    clockAt(resumeAt + dt);
    assert.equal(frameOf(e), expectedFrame(resumeAt + dt, start, rate, 6, true), `${dt} ms after the speed change`);
  }
  // Half the speed now: the frame shown stays (or the next), then it runs at half.
  const slowAt = resumeAt + 4000;
  clockAt(slowAt);
  const fast = frameOf(e);
  e.setAnimationSpeed(DEFAULT_ANIMATION_SPEED / 2);
  const slow = frameOf(e);
  assert.ok(slow === fast || slow === (fast + 1) % 6, `slowed at ${fast}: ${slow}`);
  const slowStart = SpriteRenderer.animationStart[e.index];
  for (const dt of TIMES) {
    clockAt(slowAt + dt);
    assert.equal(frameOf(e), expectedFrame(slowAt + dt, slowStart, clockRate(DEFAULT_ANIMATION_SPEED / 2), 6, true));
  }
});

test('a static sprite reads 0; a DirectionalSprite, the frame of the direction it draws, through a turn', () => {
  clockAt(500);
  const rock = spawn(Prop);
  rock.setSprite('rock1');
  const portrait = spawn(Prop);
  portrait.setSprite('civil1', 'portrait');
  for (const dt of TIMES) {
    clockAt(500 + dt);
    assert.equal(frameOf(rock), 0, 'a texture');
    assert.equal(frameOf(portrait), 0, 'a one-frame animation');
  }
  clockAt(700);
  const w = spawn(Walker);
  w.setSpritesheet('walker');
  w.directionalSprite.facing = Math.PI; // facing left
  w.setAnimation('walk');
  assert.equal(w.getAnimationName(), 'walk_left');
  const rate = clockRate(DEFAULT_ANIMATION_SPEED);
  for (const dt of TIMES.slice(0, 6)) {
    clockAt(700 + dt);
    assert.equal(frameOf(w), expectedFrame(700 + dt, 700, rate, 4, true), `${dt} ms walking left`);
  }
  // A turn keeps the walk's clock: the frame goes on in the new direction's animation.
  clockAt(700 + 1000);
  w.directionalSprite.facing = 0;
  assert.equal(w.getAnimationName(), 'walk_right');
  for (const dt of TIMES) {
    clockAt(700 + 1000 + dt);
    assert.equal(frameOf(w), expectedFrame(700 + 1000 + dt, 700, rate, 4, true), `${dt} ms after the turn`);
  }
});

test('N-490: a still of a longer animation keeps its frame whatever the clock and its speed; a restart plays it again', () => {
  clockAt(30000);
  const e = spawn(Prop);
  e.setSpritesheet('civil1');
  e.setAnimation('walk_down');
  clockAt(30000 + 1337);
  e.setSprite('civil1', 'hurt', -1);
  assert.equal(SpriteRenderer.isAnimated[e.index], SPRITE_STILL);
  assert.deepEqual([e.getSpritesheetName(), e.getAnimationName()], ['civil1', 'hurt']);
  for (const dt of TIMES) {
    clockAt(30000 + 1337 + dt);
    assert.equal(frameOf(e), 3, `${dt} ms on: the last hurt frame`);
  }
  // Its speed is the one it plays at later, not a clock now; nor does a loop flag move it.
  e.setAnimationSpeed(DEFAULT_ANIMATION_SPEED * 2.5);
  e.setAnimationLoop(false);
  e.setAnimationLoop(true);
  clockAt(30000 + 99999);
  assert.equal(frameOf(e), 3, 'a speed and a loop flag later: the same frame');
  assert.equal(SpriteRenderer.animationRate[e.index], 0, 'frozen');
  // Another frame of the same animation, by its atlas name.
  e.setSprite('civil1_hurt_1');
  assert.equal(frameOf(e), 1);
  // setSpritesheet and setAnimation play again, from frame 0 at the speed it was given.
  const t1 = 30000 + 99999;
  e.setSpritesheet('civil1');
  e.setAnimation('walk_down');
  assert.equal(SpriteRenderer.isAnimated[e.index], 1);
  const rate = clockRate(DEFAULT_ANIMATION_SPEED * 2.5);
  assert.equal(SpriteRenderer.animationRate[e.index], rate);
  for (const dt of TIMES) {
    clockAt(t1 + dt);
    assert.equal(frameOf(e), expectedFrame(t1 + dt, t1, rate, 6, true), `${dt} ms playing again`);
  }
  // A still, then a texture, then a sheet: it plays at its speed, not frozen.
  e.setSprite('civil1', 'walk_down', 4);
  e.setSprite('rock1');
  assert.equal(SpriteRenderer.isAnimated[e.index], 0);
  const t2 = t1 + 50000;
  clockAt(t2);
  e.setSpritesheet('civil2');
  e.setAnimation('walk_down');
  clockAt(t2 + 1000);
  assert.equal(frameOf(e), expectedFrame(t2 + 1000, t2, rate, 5, true), 'a second in, at its speed');
});

test('setAnimation after a sprite of one frame plays, as after a still of a longer animation', () => {
  clockAt(40000);
  const e = spawn(Prop);
  e.setSprite('civil1', 'portrait');
  assert.equal(SpriteRenderer.isAnimated[e.index], 0);
  // The sprite's sheet is bigAtlas, whose animations carry their sheet's name.
  e.setAnimation('civil1_walk_down');
  const rate = clockRate(DEFAULT_ANIMATION_SPEED);
  for (const dt of TIMES) {
    clockAt(40000 + dt);
    assert.equal(frameOf(e), expectedFrame(40000 + dt, 40000, rate, 6, true), `${dt} ms`);
  }
});

test('N-490: setSprite refuses a frame the animation does not have, and the sprite stays', () => {
  clockAt(100);
  const e = spawn(Prop);
  e.setSprite('civil1', 'walk_down', 2);
  const errors = [];
  const error = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    e.setSprite('civil1', 'hurt', 4);
    e.setSprite('civil1', 'hurt', -5);
    e.setSprite('civil1', 'hurt', 1.5);
    e.setSprite('civil1', 'nope', 0);
    e.setSprite('civil1_hurt_9');
  } finally {
    console.error = error;
  }
  assert.equal(errors.length, 5, errors.join('\n'));
  assert.match(errors[0], /frameIndex=4: the animation has 4 frames/);
  assert.match(errors[3], /no such animation in bigAtlas/);
  assert.match(errors[4], /"civil1_hurt_9" not found in bigAtlas/);
  assert.deepEqual([e.getAnimationName(), frameOf(e)], ['walk_down', 2], 'the sprite it had');
});

test('-1 without a sprite or an animation', () => {
  clockAt(100);
  assert.equal(frameOf(spawn(Prop)), -1, 'spawned, before setSprite or setSpritesheet');
  const sheetOnly = spawn(Prop);
  sheetOnly.setSpritesheet('civil1');
  assert.equal(frameOf(sheetOnly), -1, 'a spritesheet and no animation yet');
  assert.equal(frameOf(spawn(Clip)), -1, 'an .lpc clip: no sprite of its own');
  const bare = spawn(Bare);
  assert.equal(bare.getAnimationFrame(), -1, 'no components');
  assert.equal(bare.isAnimation('walk_down'), false);
});

test('isAnimation(name) says what getAnimationName() === name says, for every kind of sprite, page and logic worker', () => {
  clockAt(100);
  const entities = [];
  const add = (C, set) => {
    const e = spawn(C);
    set(e);
    entities.push(e);
  };
  add(Prop, () => {}); // no sprite
  add(Prop, (e) => e.setSpritesheet('civil1')); // a sheet, no animation
  add(Prop, (e) => { e.setSpritesheet('civil1'); e.setAnimation('walk_down'); });
  add(Prop, (e) => { e.setSpritesheet('civil2'); e.setAnimation('hurt', false); });
  add(Prop, (e) => e.setSprite('rock1'));
  add(Prop, (e) => e.setSprite('civil1', 'portrait'));
  add(Prop, (e) => e.setSprite('civil1_walk_down')); // bigAtlas's animation, named as civil1's
  add(Prop, (e) => e.setSprite('civil2_walk_down')); // the same short name, another sheet's: both bigAtlas
  add(Walker, (e) => { e.setSpritesheet('walker'); e.directionalSprite.facing = Math.PI; e.setAnimation('walk'); });
  add(Bare, () => {});
  add(Clip, () => {});
  const names = ['walk_down', 'hurt', 'portrait', 'rock1', 'walk_left', 'walk', 'walk_right', 'civil1_walk_down', '', 'nope'];
  const check = (label) => {
    let matched = 0;
    for (const e of entities) {
      for (const name of names) {
        const want = e.getAnimationName() === name;
        assert.equal(e.isAnimation(name), want, `${label}: entity ${e.index} (${e.getAnimationName()}) isAnimation('${name}')`);
        assert.equal(SpriteRenderer.isAnimation(e.index, name), want, `${label}: entity ${e.index} by index`);
        if (want) matched++;
      }
    }
    assert.equal(matched, 7, `${label}: the names that match`);
  };
  check('page');
  // A turn: the direction's name now.
  const walker = entities[8];
  walker.directionalSprite.facing = 0;
  assert.equal(walker.isAnimation('walk_right'), true);
  assert.equal(walker.isAnimation('walk_left'), false);
  walker.directionalSprite.facing = Math.PI;
  installOnLogicWorker();
  check('logic worker');
});

test("the debug inspector names the frame on screen (getAnimationFrame's): an animation as it plays, a still, a texture", async () => {
  const { ToolManager } = await import('../../src/core/debug/tools/toolManager.js');
  /** A DOM element as far as the inspector's section builds one. */
  class El {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.className = '';
      this.textContent = '';
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
  }
  const savedDocument = globalThis.document;
  globalThis.document = { createElement: (tag) => new El(tag) };
  const json = atlasJson();
  try {
    /** The frame the inspector's "Frame <name>" section names for entity e, or null without one. */
    const inspected = (e) => {
      const container = new El('div');
      const tools = Object.create(ToolManager.prototype);
      tools.debugUI = { scene: { bigAtlasJson: json } };
      tools._inspectorComponentsContainer = container;
      tools._addFrameMapsSection(e.index);
      if (container.children.length === 0) return null;
      return container.children[0].children[0].textContent.replace(/^Frame /, '');
    };
    clockAt(2000);
    const walking = spawn(Prop);
    walking.setSpritesheet('civil1');
    walking.setAnimation('walk_down');
    const still = spawn(Prop);
    still.setSprite('civil1', 'hurt', -1);
    const rock = spawn(Prop);
    rock.setSprite('rock1');
    const seen = new Set();
    for (const dt of TIMES) {
      clockAt(2000 + dt);
      const frame = frameOf(walking);
      assert.equal(inspected(walking), `civil1_walk_down_${frame}`, `${dt} ms in: the walk's frame`);
      seen.add(frame);
      assert.equal(inspected(still), 'civil1_hurt_3', `${dt} ms in: the still's frame`);
      assert.equal(inspected(rock), 'rock1', `${dt} ms in: a texture is its own frame`);
    }
    assert.ok(seen.size >= 4, `the inspector followed the walk (${[...seen]})`);
    assert.equal(inspected(spawn(Prop)), null, 'no sprite, no frame');
  } finally {
    globalThis.document = savedDocument;
  }
});
