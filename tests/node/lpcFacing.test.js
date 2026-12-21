// DX-LPCFACING FC-2: a .lpc character faces on the facing core, as a DirectionalSprite does. setAsset starts it facing
// the camera; facing, lookAt and facingFrom turn it, keeping its action's phase; the logic worker's pass after the ticks
// resolves it and tells onDirectionChanged; a class lists LpcAnimComponent or DirectionalSprite, never both.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GameObject } from '../../src/core/gameObject.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { collectComponents } from '../../src/util/utils.js';
import { warnMissingListenerTags } from '../../src/util/listenerTags.js';

const N = 4;
/** LPC_DIRECTIONS' order: the index lpcActionClips takes. */
const UP = 0;
const LEFT = 1;
const DOWN = 2;
const RIGHT = 3;

/** 'quad': 'walk' looping in the four directions, two steps of 100 ms; 'hurt' once, drawn facing down only. */
function registerQuad() {
  AdobeAnimRegistry.clearForSceneUnload();
  const steps = [{ f: 'a', t: 100 }, { f: 'b', t: 100 }];
  const at = [32, 62];
  AdobeAnimRegistry.register('quad', lpcPieceAsset('quad', {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] } },
    actions: {
      walk: { loop: true, ground: { up: at, left: at, down: at, right: at }, directions: { up: steps, left: steps, down: steps, right: steps } },
      hurt: { loop: false, ground: { down: at }, directions: { down: steps } },
    },
  }));
}

/** The clip of `action` facing `d` (an LPC_DIRECTIONS index), -1 where the action lacks it. */
function clip(action, d) {
  const asset = AdobeAnimRegistry.getAsset('quad');
  return asset.lpcActionClips[asset.lpcActionIndex[action] * 4 + d];
}

beforeEach(() => {
  for (const C of [Transform, LpcAnimComponent]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  // The pose lives in its own buffer in a scene.
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerQuad();
  for (let i = 0; i < N; i++) {
    Transform.active[i] = 1;
    LpcAnimComponent.active[i] = 1;
    Transform.x[i] = 100;
    Transform.y[i] = 100;
  }
});

test('setAsset faces the camera; facing and lookAt turn it, the action\'s phase kept', () => {
  const lpc = new LpcAnimComponent(1);
  LpcAnimComponent.setAsset(1, 'quad', 'walk');
  assert.equal(lpc.direction, 'down', 'facing the camera');
  assert.equal(lpc.facing, Math.fround(Math.PI / 2), 'south, as the float column holds it');
  assert.equal(lpc.facingFrom, 'manual');
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', DOWN));
  const start = LpcAnimComponent.animationStart[1];
  Time._setSimNow(1150);
  lpc.facing = Math.PI;
  assert.equal(lpc.direction, 'left');
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', LEFT));
  assert.equal(LpcAnimComponent.animationStart[1], start, 'a turn keeps the clock: the same step of the walk');
  lpc.lookAt(140, 101);
  assert.equal(lpc.direction, 'right');
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', RIGHT));
  LpcAnimComponent.lookAt(1, 99, 20);
  assert.equal(LpcAnimComponent.directionName(1), 'up');
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', UP));
  LpcAnimComponent.setFacing(1, Number.NaN);
  assert.equal(lpc.direction, 'up', 'NaN changes nothing');
  // Within the margin of a border it keeps the direction it draws (up's border with right is at -π/4).
  lpc.facing = -Math.PI / 4 + 0.05;
  assert.equal(lpc.direction, 'up');
  lpc.turnMargin = 0;
  assert.equal(lpc.direction, 'right', 'turnMargin 0 turns at the border, at once (no pass resolves a manual facing)');
  // The pass after the ticks leaves a manual facing as its setters drew it.
  assert.equal(LpcAnimComponent.resolve(1), LpcAnimComponent.directionIndex[1]);
  assert.equal(lpc.direction, 'right');
  assert.throws(() => {
    lpc.direction = 'left';
  }, TypeError, 'direction is read-only: the facing says it');
});

test('play() plays in the direction it faces; a direction the action lacks keeps the clip it draws', () => {
  LpcAnimComponent.setAsset(1, 'quad', 'walk');
  LpcAnimComponent.play(1, 'hurt');
  assert.equal(LpcAnimComponent.clipId[1], clip('hurt', DOWN));
  assert.equal(LpcAnimComponent.loop[1], 0, 'the action\'s own loop');
  LpcAnimComponent.setFacing(1, Math.PI);
  assert.equal(clip('hurt', LEFT), -1);
  assert.equal(LpcAnimComponent.clipId[1], clip('hurt', DOWN), 'hurt has no left: its down goes on');
  assert.equal(LpcAnimComponent.directionName(1), 'left', 'the direction it faces, for the next action');
  LpcAnimComponent.play(1, 'walk', false);
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', LEFT));
  assert.equal(LpcAnimComponent.loop[1], 0, 'loop as play says');
});

test('facingFrom \'velocity\': its pose\'s step turns it at the resolve; a step too small keeps it', () => {
  const lpc = new LpcAnimComponent(2);
  LpcAnimComponent.setAsset(2, 'quad', 'walk');
  lpc.facingFrom = 'velocity';
  assert.equal(lpc.facingFrom, 'velocity');
  Transform.x[2] += 3;
  LpcAnimComponent.resolve(2);
  assert.equal(lpc.direction, 'right');
  Transform.y[2] -= 3;
  LpcAnimComponent.resolve(2);
  assert.equal(lpc.direction, 'up');
  Transform.x[2] -= 0.01;
  LpcAnimComponent.resolve(2);
  assert.equal(lpc.direction, 'up', 'under the least step: the facing it had');
  assert.throws(() => {
    lpc.facingFrom = 'mouse';
  }, /LpcAnimComponent\.facingFrom: 'mouse' is not one of manual, velocity, rotation/);
  // No character (asset id 0): no direction, whatever its source.
  LpcAnimComponent.setFacingFrom(3, 'velocity');
  Transform.x[3] += 3;
  assert.equal(LpcAnimComponent.resolve(3), 65535, 'no character: no direction');
  assert.equal(LpcAnimComponent.directionName(3), null);
});

test('the logic worker\'s pass resolves a .lpc type after the ticks and tells the entity once per change', async () => {
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  for (let i = 0; i < 2; i++) {
    LpcAnimComponent.setAsset(i, 'quad', 'walk');
    LpcAnimComponent.setFacingFrom(i, 'velocity');
  }
  const heard = [];
  const fake = {
    directionalTypes: [{ activeList: new Int32Array([2, 0, 1]), entityType: 0, component: LpcAnimComponent, hook: true, decimated: null }],
    totalLogicWorkers: 1,
    workerIndex: 0,
    gameObjects: [0, 1].map((i) => ({ onDirectionChanged: (d) => heard.push([i, d]) })),
    _directionChanged: logic._directionChanged,
    _resolveBucketDirections: logic._resolveBucketDirections,
    _resolveForcedDirections: logic._resolveForcedDirections,
    _resolveListDirections: logic._resolveListDirections,
    // WS-1: no scan kernel (the JavaScript loops).
    _facingScan: null,
    _facingScanTables: new Int32Array([-1, -1]),
    _entityThrew: () => assert.fail('threw'),
    staticHooks: createStaticHookTables(256),
    _entityClassByType: [],
  };
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[0, 'down'], [1, 'down']], 'the first direction drawn is heard too');
  heard.length = 0;
  Transform.x[1] -= 2;
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[1, 'left']]);
  assert.equal(LpcAnimComponent.clipId[1], clip('walk', LEFT));
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[1, 'left']], 'nothing new, nothing heard');
});

test('a class that lists LpcAnimComponent and DirectionalSprite is refused at its definition', () => {
  class Both extends GameObject {
    static components = [LpcAnimComponent, DirectionalSprite];
  }
  assert.throws(() => collectComponents(Both), /Both lists LpcAnimComponent and DirectionalSprite: an entity faces through one of them/);
});

test('onDirectionChanged opens with LpcAnimComponent too; without either component it warns naming both', () => {
  class Walker extends GameObject {
    static components = [LpcAnimComponent];
    onDirectionChanged() {}
  }
  class Nobody extends GameObject {
    static components = [];
    onDirectionChanged() {}
  }
  const said = [];
  const registered = [Walker, Nobody].map((c) => ({ class: c, components: collectComponents(c) }));
  warnMissingListenerTags(registered, GameObject, (m) => said.push(m));
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /Nobody defines onDirectionChanged .*DirectionalSprite or LpcAnimComponent/);
});

test('a character that did not load faces no way, so its game hears of no direction', () => {
  LpcAnimComponent.setAsset(2, 'failedToLoad', 'walk');
  assert.equal(LpcAnimComponent.assetId[2], 0);
  assert.equal(LpcAnimComponent.directionIndex[2], LpcAnimComponent.notified[2], 'onDirectionChanged(null) otherwise');
  LpcAnimComponent.resolve(2);
  assert.equal(LpcAnimComponent.directionIndex[2], LpcAnimComponent.notified[2], 'nor after the pass that follows the ticks');
});
