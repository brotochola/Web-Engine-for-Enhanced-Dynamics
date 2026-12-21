// E-597: the logic worker's facing pass leaves out a sprite that faces its velocity and stands. Parity: a crowd that walks,
// stops, turns, is pinned, has its animation and flip set by hand and changes group, frame after frame, draws and hears
// exactly what it drew and heard when the pass resolved every entity.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { DirectionalSprite, FACING_FROM } from '../../src/components/directionalSprite.js';
import { HAS_DIRECTIONAL, HAS_SPRITE } from '../../src/core/entityTypes.js';
import { SpriteRenderer, flipBitAt, setAnimationStateAt } from '../../src/components/spriteRenderer.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { seededRandom } from '../../src/util/utils.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 64;
const FRAMES = 400;
const ANIMS = ['walk_up', 'walk_left', 'walk_down', 'walk_right', 'idle_up', 'idle_left', 'idle_down', 'idle_right', 'die'];
const BITS = HAS_SPRITE | HAS_DIRECTIONAL;

function world() {
  SpriteSheetRegistry.clearForSceneUnload();
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);
  DirectionalSprite.initializeArrays(new SharedArrayBuffer(DirectionalSprite.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  for (const k of ['vx', 'vy']) RigidBody[k] = new Float32Array(N);
  Transform.rotC.fill(1);
  LightEmitter.clearArrays();
  DirectionalSprite._tables = [];
  // Four directions, the left one the right one mirrored: a flip the resolve puts back.
  const spec = {
    walk: { right: 'walk_right', down: 'walk_down', left: { anim: 'walk_right', flipX: true }, up: 'walk_up' },
    idle: { right: 'idle_right', down: 'idle_down', left: { anim: 'idle_right', flipX: true }, up: 'idle_up' },
  };
  installAtlas({ animations: {}, sheets: { civil: { animations: Object.fromEntries(ANIMS.map((n) => [n, 1])) } } },
    { civil: { directions: buildDirectionTable('civil', spec, ANIMS) } });
  const id = SpriteSheetRegistry.getSpritesheetId('civil');
  for (let i = 0; i < N; i++) {
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.scaleX[i] = 1;
    SpriteRenderer.scaleY[i] = 1;
    SpriteRenderer.spritesheetId[i] = id;
    SpriteRenderer.animationState[i] = 255;
    DirectionalSprite.resetRow(i);
    // Most face their velocity with a body; some without one, some by rotation, some by hand.
    const kind = i % 8;
    RigidBody.active[i] = kind === 6 ? 0 : 1;
    DirectionalSprite.facingFrom[i] = kind === 7 ? FACING_FROM.MANUAL : kind === 5 ? FACING_FROM.ROTATION : FACING_FROM.VELOCITY;
    DirectionalSprite.setGroup(i, 'walk');
  }
  Transform.active.fill(1);
}

/** One run of the scenario; `pass` resolves the frame. Returns every frame's drawing and what was heard. */
function run(pass) {
  world();
  const rand = seededRandom(11, 'e597');
  const heard = [];
  const frames = [];
  for (let f = 0; f < FRAMES; f++) {
    for (let i = 0; i < N; i++) {
      const r = rand();
      // About one in thirty walks this frame; the others stand (a speed under 4 px/s, or none).
      if (r < 0.035) {
        const a = rand() * Math.PI * 2;
        RigidBody.vx[i] = Math.cos(a) * 60;
        RigidBody.vy[i] = Math.sin(a) * 60;
        Transform.x[i] += RigidBody.vx[i] / 60;
        Transform.y[i] += RigidBody.vy[i] / 60;
      } else if (r < 0.5) {
        RigidBody.vx[i] = (rand() - 0.5) * 4;
        RigidBody.vy[i] = (rand() - 0.5) * 4;
      }
      const a = Math.floor(rand() * 400);
      if (a === 0) setAnimationStateAt(i, BITS, ANIMS.indexOf('die'));
      else if (a === 1) flipBitAt(i, BITS, 1, rand() < 0.5);
      else if (a === 2) DirectionalSprite.setGroup(i, rand() < 0.5 ? 'walk' : 'idle');
      else if (a === 3) DirectionalSprite.pin(i, ANIMS.indexOf('die'));
      else if (a === 4) DirectionalSprite.unpin(i);
      else if (a === 5) DirectionalSprite.setFacing(i, rand() * Math.PI * 2);
      else if (a === 6) Transform.rotC[i] = Math.cos(rand() * 7);
    }
    pass(heard);
    frames.push([Array.from(SpriteRenderer.animationState), Array.from(SpriteRenderer.flip), Array.from(DirectionalSprite.directionIndex)]);
  }
  return { frames, heard };
}

test('E-597: the pass that leaves out who stands draws and tells exactly what resolving everyone did', async () => {
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  const list = new Int32Array(N + 1);
  list[0] = N;
  for (let i = 0; i < N; i++) list[1 + i] = i;
  let heard = null;
  const fake = {
    directionalTypes: [{ activeList: list, entityType: 0, component: DirectionalSprite, hook: true, decimated: null }],
    totalLogicWorkers: 1,
    workerIndex: 0,
    gameObjects: Array.from({ length: N }, (_, i) => ({ directionalSprite: { get direction() { return DirectionalSprite.directionIndex[i]; } }, onDirectionChanged: (d) => heard.push([i, d]) })),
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
  const skipping = run((h) => {
    heard = h;
    logic._resolveDirections.call(fake, 0);
  });
  // The pass as it was: every entity resolved.
  const everyone = run((h) => {
    heard = h;
    for (let e = 0; e < N; e++) {
      DirectionalSprite.resolve(e);
      if (DirectionalSprite.directionIndex[e] !== DirectionalSprite.notified[e]) logic._directionChanged.call(fake, e, true, DirectionalSprite);
    }
  });
  assert.ok(everyone.heard.length > 50, `the crowd turns (${everyone.heard.length} turns heard)`);
  assert.deepEqual(skipping.heard, everyone.heard);
  for (let f = 0; f < FRAMES; f++) assert.deepEqual(skipping.frames[f], everyone.frames[f], `frame ${f}`);
});
