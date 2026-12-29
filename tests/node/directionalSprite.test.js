// DX-DIRSPRITE on real code: a sheet's direction table (names, degrees, the count form, mirrored sides, the
// <name>_<direction> sheets), the direction picked for a facing and its margin, and what the component draws: the
// animation and flip of the direction its facing (manual, velocity, rotation) is nearest, a pinned animation, the
// name a finished play-once animation is heard by, and the logic worker's pass with onDirectionChanged.
import { bitsOfFlags } from '../../src/core/entityTypes.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildDirectionTable, detectDirectionGroups, pickDirection } from '../../src/core/spriteDirections.js';
import { DirectionalSprite, FACING_FROM, NO_DIRECTION } from '../../src/components/directionalSprite.js';
import { SpriteRenderer, setSpriteAt, setSpritesheetAt } from '../../src/components/spriteRenderer.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { collectComponents } from '../../src/util/utils.js';
import { createStaticHookTables } from '../../src/core/entityHooks.js';
import { installAtlas } from '../helpers/atlas.mjs';

const DEG = Math.PI / 180;
const N = 8;
const LPC = ['walk_up', 'walk_left', 'walk_down', 'walk_right', 'idle_up', 'idle_left', 'idle_down', 'idle_right', 'slash_left', 'die'];

function bind() {
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(N)), N);
  DirectionalSprite.initializeArrays(new SharedArrayBuffer(DirectionalSprite.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  for (const k of ['x', 'y', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  for (const k of ['vx', 'vy']) RigidBody[k] = new Float32Array(N);
  Transform.rotC.fill(1);
  LightEmitter.clearArrays();
  DirectionalSprite._tables = [];
}

// The atlas the test has built so far: a sheet() call installs it again with one more sheet, so the ids of the earlier ones stay.
let atlasSpec = { animations: {}, sheets: {} };
let sheetMarks = {};

/** A sheet as the scene installs it: its animations by index and its direction table. */
function sheet(name, animations, spec, artFloorScaleY = 0) {
  atlasSpec.sheets[name] = { animations: Object.fromEntries(animations.map((n) => [n, 1])) };
  sheetMarks[name] = { directions: buildDirectionTable(name, spec, animations, [], artFloorScaleY) };
  installAtlas(atlasSpec, sheetMarks);
  return SpriteSheetRegistry.getSpritesheetId(name);
}

function entity(i, sheetId, { from = FACING_FROM.MANUAL, facing = Math.PI / 2 } = {}) {
  SpriteRenderer.active[i] = 1;
  SpriteRenderer.scaleX[i] = 1;
  SpriteRenderer.scaleY[i] = 1;
  SpriteRenderer.spritesheetId[i] = sheetId;
  SpriteRenderer.animationState[i] = 255;
  DirectionalSprite.resetRow(i);
  DirectionalSprite.facingFrom[i] = from;
  DirectionalSprite.facing[i] = facing;
  const ds = Object.create(DirectionalSprite.prototype);
  Object.defineProperty(ds, 'index', { value: i });
  return ds;
}

const animOf = (i) => SpriteSheetRegistry.getAnimationName(SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]), SpriteRenderer.animationState[i]);

beforeEach(() => {
  SpriteSheetRegistry.clearForSceneUnload();
  atlasSpec = { animations: {}, sheets: {} };
  sheetMarks = {};
  resetWarnOnce();
  bind();
});

test('a sheet named <name>_<direction> gives one group per name, with the directions it has', () => {
  assert.deepEqual(detectDirectionGroups(LPC), {
    walk: { up: 'walk_up', left: 'walk_left', down: 'walk_down', right: 'walk_right' },
    idle: { up: 'idle_up', left: 'idle_left', down: 'idle_down', right: 'idle_right' },
    slash: { left: 'slash_left' },
  });
  const t = buildDirectionTable('civil', undefined, LPC);
  assert.deepEqual(t.groups, ['walk', 'idle', 'slash']);
  assert.deepEqual(t.names, ['right', 'down', 'left', 'up']);
  assert.equal(t.count, 4);
  assert.equal(t.uniform, true);
  // slash has only its left: every direction draws it.
  assert.deepEqual(t.anim.slice(8, 12), [8, 8, 8, 8]);
  assert.equal(t.groupOfAnim[LPC.indexOf('walk_down')], 0);
  assert.equal(t.groupOfAnim[LPC.indexOf('die')], -1);
  assert.equal(buildDirectionTable('civil', false, LPC), null);
  assert.equal(buildDirectionTable('rock', undefined, ['rock']), null);
});

test('radians, names, flips, the count form and mirrorX build the same kind of table', () => {
  const problems = [];
  const t = buildDirectionTable('gaucho', {
    walk: { down: 'walk_front', up: 'walk_back', right: 'walk_side', left: { anim: 'walk_side', flipX: true } },
  }, ['walk_front', 'walk_back', 'walk_side'], problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(t.names, ['right', 'down', 'left', 'up']);
  assert.deepEqual(t.flip, [0, 0, 1, 0]);
  assert.equal(t.hasFlip, true);

  const car = buildDirectionTable('hatch', { drive: { count: 8, anims: 'd{i}' } }, ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7']);
  assert.equal(car.count, 8);
  assert.deepEqual(car.names, ['0', '1', '2', '3', '4', '5', '6', '7']);
  assert.ok(Math.abs(car.angles[2] - Math.PI / 2) < 1e-12, 'clockwise on the screen: the third looks south');
  const ccw = buildDirectionTable('hatch', { drive: { count: 4, clockwise: false, anims: 'd{i}' } }, ['d0', 'd1', 'd2', 'd3']);
  assert.equal(ccw.anim[ccw.names.indexOf('1')], 1);
  assert.ok(Math.abs(ccw.angles[ccw.names.indexOf('1')] - 1.5 * Math.PI) < 1e-12, 'counter-clockwise: the second looks north');

  // Half a turn drawn, the rest mirrored: heading a looks like π - a. Keys in radians (a computed key keeps π exact).
  const half = buildDirectionTable('taxi', {
    drive: { 0: '0', [Math.PI / 4]: '45', [Math.PI / 2]: '90', [1.5 * Math.PI]: '270', [1.75 * Math.PI]: '315', mirrorX: true },
  }, ['0', '45', '90', '270', '315']);
  assert.equal(half.count, 8);
  const at = (deg) => half.angles.findIndex((a) => Math.abs(a - deg * DEG) < 1e-9);
  assert.equal(half.anim[at(135)], 1);
  assert.equal(half.flip[at(135)], 1);
  assert.equal(half.anim[at(180)], 0);
  assert.equal(half.flip[at(180)], 1);
  assert.equal(half.flip[at(90)], 0, 'a drawn direction is not mirrored over itself');
});

test('a wrong spec names each mistake and keeps the rest', () => {
  const problems = [];
  const t = buildDirectionTable('s', { walk: { up: 'walk_up', sideways: 'walk_left', down: 'nope' }, idle: 'idle_down' }, LPC, problems);
  assert.deepEqual(t.groups, ['walk']);
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /directions\.walk\.sideways: not a direction/);
  assert.match(problems.join('\n'), /directions\.walk\.down: no animation "nope"/);
  assert.match(problems.join('\n'), /directions\.idle: an object of directions/);
});

test('N-549: a direction whose animation the game left out (excludeAnimations) is left out in silence; a typo is still told', () => {
  const problems = [];
  const barn = buildDirectionTable('barn', { stand: { count: 4, anims: 's{i}' } }, ['s1'], problems, 0, ['s0', 's2']);
  assert.deepEqual(barn.names, ['1']);
  assert.deepEqual(problems, ['assets.spritesheets.barn.directions.stand: no animation "s3"']);
  const named = [];
  const walk = buildDirectionTable('civil', { walk: { up: 'walk_up', down: 'walk_down' } }, ['walk_up'], named, 0, ['walk_down']);
  assert.deepEqual(walk.names, ['up']);
  assert.deepEqual(named, []);
});

test('DX-ONEPATH decision 1: a sheet of 300 directions draws its 300th; past 65 535 is a problem; decision 2: an animation past 255 is not', () => {
  // Every 1.2° from east, four animations around: the direction column (a u16) holds 299.
  const ring = {};
  for (let k = 0; k < 300; k++) ring[(k * 2 * Math.PI) / 300] = `a${k % 4}`;
  const id = sheet('ring', ['a0', 'a1', 'a2', 'a3'], { walk: ring });
  const ds = entity(0, id, { facing: 358.8 * DEG });
  assert.equal(DirectionalSprite.setGroup(0, 'walk'), true);
  assert.equal(ds.directions.length, 300);
  assert.equal(DirectionalSprite.directionIndex[0], 299);
  assert.equal(animOf(0), 'a3');
  ds.facing = 1.2 * DEG;
  assert.equal(DirectionalSprite.directionIndex[0], 1);

  const problems = [];
  assert.equal(buildDirectionTable('s', { drive: { count: 65536, anims: 'd{i}' } }, ['d0'], problems), null);
  assert.match(problems.join('\n'), /count \(1\.\.65535\)/);
  // DX-ONEPATH decision 2: SpriteRenderer.animationState is a u16: directions naming the sheet's animations 256 to 299 load.
  const many = Array.from({ length: 300 }, (_, i) => `d${i}`);
  problems.length = 0;
  const wide = buildDirectionTable('s', { drive: { count: 300, anims: 'd{i}' } }, many, problems);
  assert.deepEqual(problems, []);
  assert.equal(wide.anim[299], 299);
});

test('the nearest direction, kept until the facing is past the border by the margin', () => {
  const t = buildDirectionTable('civil', undefined, LPC);
  const right = t.names.indexOf('right');
  const down = t.names.indexOf('down');
  assert.equal(pickDirection(t, 80 * DEG, NO_DIRECTION, 0), down);
  assert.equal(pickDirection(t, -10 * DEG, NO_DIRECTION, 0), right);
  assert.equal(pickDirection(t, 359 * DEG, NO_DIRECTION, 0), right);
  const margin = 9 * DEG;
  assert.equal(pickDirection(t, 47 * DEG, right, margin), right, 'past the border by 2°: within the margin');
  assert.equal(pickDirection(t, 50 * DEG, right, margin), down, 'past it by 5°: half the margin is spent on each side');
  // An uneven set takes the nearest the slow way.
  const odd = buildDirectionTable('odd', { walk: { 0: 'a', 1.75: 'b', 3.5: 'c' } }, ['a', 'b', 'c']);
  assert.equal(odd.uniform, false);
  assert.equal(pickDirection(odd, 160 * DEG, NO_DIRECTION, 0), odd.names.indexOf('3.5'));
});

test('the component draws the direction its manual facing is nearest, and the name of it', () => {
  const id = sheet('civil', LPC);
  const ds = entity(0, id);
  assert.equal(DirectionalSprite.setGroup(0, 'walk'), true);
  assert.equal(animOf(0), 'walk_down');
  assert.equal(ds.direction, 'down');
  ds.facing = Math.PI;
  assert.equal(animOf(0), 'walk_left');
  ds.lookAt(Transform.x[0], Transform.y[0] - 50);
  assert.equal(animOf(0), 'walk_up');
  assert.equal(ds.direction, 'up');
  assert.equal(DirectionalSprite.setGroup(0, 'idle'), true);
  assert.equal(animOf(0), 'idle_up', 'a new animation keeps the direction');
  assert.equal(DirectionalSprite.setGroup(0, 'walk_left'), false, 'a plain name is not a group');
  assert.deepEqual(ds.directions, ['right', 'down', 'left', 'up']);
  assert.ok(Math.abs(ds.turnMargin - 9 * DEG) < 1e-6, 'a tenth of the step');
});

test('velocity: a body faces where it moves and keeps the facing when it stops; without a body, the pose', () => {
  const id = sheet('civil', LPC);
  const ds = entity(0, id, { from: FACING_FROM.VELOCITY });
  RigidBody.active[0] = 1;
  DirectionalSprite.setGroup(0, 'walk');
  RigidBody.vx[0] = -30;
  RigidBody.vy[0] = 5;
  DirectionalSprite.resolve(0);
  assert.equal(ds.direction, 'left');
  RigidBody.vx[0] = 0.5;
  RigidBody.vy[0] = 0;
  DirectionalSprite.resolve(0);
  assert.equal(ds.direction, 'left', 'slower than 4 px/s keeps the facing');

  entity(1, id, { from: FACING_FROM.VELOCITY });
  DirectionalSprite.setGroup(1, 'walk');
  Transform.y[1] = 10;
  DirectionalSprite.resolve(1);
  assert.equal(DirectionalSprite.directionIndex[1], 1, 'moved 10 px south between two resolves');
});

test('facingFrom back to manual: it looks where it looked, not where its last turn left it', () => {
  const ds = entity(0, sheet('civil', LPC), { from: FACING_FROM.VELOCITY });
  RigidBody.active[0] = 1;
  DirectionalSprite.setGroup(0, 'walk');
  RigidBody.vx[0] = 30;
  DirectionalSprite.resolve(0);
  // 40 degrees of turn within the direction drawn: no turn of the sprite.
  RigidBody.vx[0] = 30 * Math.cos(40 * DEG);
  RigidBody.vy[0] = 30 * Math.sin(40 * DEG);
  DirectionalSprite.resolve(0);
  assert.equal(ds.direction, 'right');
  assert.ok(Math.abs(ds.facing - 40 * DEG) < 1e-5);
  ds.facingFrom = 'manual';
  assert.ok(Math.abs(ds.facing - 40 * DEG) < 1e-5, `facing ${ds.facing / DEG} degrees`);
  assert.equal(ds.direction, 'right');

  // And by velocity again, standing: where it was made to look, not the way it moved before.
  RigidBody.vx[0] = 0;
  RigidBody.vy[0] = 0;
  ds.lookAt(Transform.x[0], Transform.y[0] - 50);
  ds.facingFrom = 'velocity';
  DirectionalSprite.resolve(0);
  assert.equal(ds.direction, 'up');
  assert.ok(Math.abs(ds.facing + 90 * DEG) < 1e-5, `facing ${ds.facing / DEG} degrees`);
});

test('E-363: a setter given what the entity has changes nothing: the pose delta keeps running, the frame stays', () => {
  const id = sheet('civil', LPC);
  // Facing from the pose (no body): an FSM's onEnter setting 'velocity' again must not restart the delta.
  const ds = entity(0, id, { from: FACING_FROM.VELOCITY });
  DirectionalSprite.setGroup(0, 'walk');
  assert.equal(ds.direction, 'down');
  Transform.x[0] = -20;
  ds.facingFrom = 'velocity';
  DirectionalSprite.resolve(0);
  assert.equal(ds.direction, 'left', 'the 20 px west since the last resolve still count');
  const drawn = SpriteRenderer.animationState[0];
  assert.equal(DirectionalSprite.setGroup(0, 'walk'), true);
  assert.equal(SpriteRenderer.animationState[0], drawn, 'the group it plays, again');

  const m = entity(1, id);
  DirectionalSprite.setGroup(1, 'walk');
  m.facing = Math.PI;
  assert.equal(animOf(1), 'walk_left');
  m.facing = Math.PI;
  assert.equal(animOf(1), 'walk_left', 'the same facing again');
  m.facing = 0;
  assert.equal(animOf(1), 'walk_right', 'a new facing still resolves at once');
  ds.facingFrom = 'manual';
  assert.equal(DirectionalSprite.facingFrom[0], FACING_FROM.MANUAL, 'a new source is taken');
});

test('rotation: the heading picks the frame, and the sprite does not turn', () => {
  const id = sheet('hatch', ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'], { drive: { count: 8, anims: 'd{i}' } });
  const ds = entity(0, id, { from: FACING_FROM.ROTATION });
  SpriteRenderer.inheritTransformRotation[0] = 1;
  DirectionalSprite.resetRow(0);
  assert.equal(SpriteRenderer.inheritTransformRotation[0], 0);
  DirectionalSprite.facingFrom[0] = FACING_FROM.ROTATION;
  DirectionalSprite.setGroup(0, 'drive');
  Transform.rotC[0] = Math.cos(100 * DEG);
  Transform.rotS[0] = Math.sin(100 * DEG);
  DirectionalSprite.resolve(0);
  assert.equal(animOf(0), 'd2');
  assert.equal(ds.direction, '2');
  assert.ok(Math.abs(ds.directionAngle - Math.PI / 2) < 1e-12, 'the angle of the frame drawn, not of the heading');
});

test('a mirrored direction flips the sprite, and a light that follows the flip', () => {
  const id = sheet('gaucho', ['walk_front', 'walk_back', 'walk_side'], {
    walk: { down: 'walk_front', up: 'walk_back', right: 'walk_side', left: { anim: 'walk_side', flipX: true } },
  });
  const ds = entity(0, id, { facing: 0 });
  DirectionalSprite.setGroup(0, 'walk');
  assert.equal(SpriteRenderer.flip[0] & 1, 0);
  ds.facing = Math.PI;
  assert.equal(animOf(0), 'walk_side');
  assert.equal(SpriteRenderer.flip[0] & 1, 1);
  assert.equal(SpriteRenderer.scaleX[0], -1);
  ds.facing = Math.PI / 2;
  assert.equal(SpriteRenderer.flip[0] & 1, 0);
  assert.equal(SpriteRenderer.scaleX[0], 1);
});

test('a plain animation is pinned until the next directionless one; an ended one is heard by its group', () => {
  const id = sheet('civil', LPC);
  const ds = entity(0, id, { facing: Math.PI });
  DirectionalSprite.setGroup(0, 'walk');
  DirectionalSprite.pin(0, LPC.indexOf('die'));
  assert.equal(animOf(0), 'die');
  ds.facing = 0;
  assert.equal(animOf(0), 'die', 'facing does not move a pinned animation');
  assert.equal(DirectionalSprite.groupOf(0, LPC.indexOf('die')), null);
  DirectionalSprite.setGroup(0, 'slash');
  assert.equal(animOf(0), 'slash_left');
  assert.equal(DirectionalSprite.groupOf(0, LPC.indexOf('slash_left')), 'slash');
});

class Walker extends GameObject {
  static components = [DirectionalSprite];
}
// Stand-ins for a long component list (only their identity counts to collectComponents).
class RigidBodyLike {}
class PlainA {}
class PlainB {}
class PlainC {}
class PlainD {}
class PlainE {}
class PlainF {}
class PlainG {}

test('setAnimation on a directional entity: a group plays in its direction, a plain name is pinned, a missing one is said', () => {
  const id = sheet('civil', LPC);
  entity(0, id, { facing: 0 });
  assert.ok(collectComponents(Walker).includes(SpriteRenderer), 'DirectionalSprite brings its sprite');
  // Just before it, where a class listing it would have its sprite: the getter stays one of the fast slots.
  class Crowd extends GameObject {
    static components = [RigidBodyLike, DirectionalSprite, PlainA, PlainB, PlainC, PlainD, PlainE, PlainF, PlainG];
  }
  const list = collectComponents(Crowd);
  assert.equal(list.indexOf(SpriteRenderer), list.indexOf(DirectionalSprite) - 1);
  assert.ok(list.indexOf(SpriteRenderer) < 12, 'among the fast slots (gameObject.js COMPONENT_FIELDS)');
  const w = Object.create(Walker.prototype);
  w.index = 0;
  w._hasComponents = { SpriteRenderer: true, DirectionalSprite: true };
  w._componentBits = bitsOfFlags(w._hasComponents);
  // Its class registered for its type: a warning names the type's class (E-533).
  Transform.entityType[0] = 7;
  GameObject.classByType[7] = Walker;
  w.setAnimation('walk');
  assert.equal(animOf(0), 'walk_right');
  w.setAnimation('slash', false);
  assert.equal(animOf(0), 'slash_left');
  assert.equal(SpriteRenderer.loop[0], 0);
  w.setAnimation('idle_up');
  assert.equal(animOf(0), 'idle_up');
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    w.setAnimation('run');
    w.setAnimation('run');
  } finally {
    console.warn = warn;
  }
  assert.equal(seen.length, 1);
  assert.match(seen[0], /Walker\.setAnimation\('run'\): "run" is not one of sheet "civil"'s directionless animations \(walk, idle, slash\)/);
  assert.equal(animOf(0), 'idle_up', 'a missing name changes nothing');
});

test('setSpritesheet: the animation asked for goes on by its name, with the directions of the new sheet', () => {
  const civil = sheet('civil', LPC);
  // The same animations, numbered another way, in eight directions.
  const eight = ['idle', 'walk'].flatMap((a) => ['right', 'downRight', 'down', 'downLeft', 'left', 'upLeft', 'up', 'upRight'].map((d) => `${a}_${d}`));
  sheet('knight', ['die', ...eight]);
  const ds = entity(0, civil, { from: FACING_FROM.VELOCITY });
  RigidBody.active[0] = 1;
  const bits = bitsOfFlags({ SpriteRenderer: true, DirectionalSprite: true });
  DirectionalSprite.setGroup(0, 'walk');
  RigidBody.vx[0] = -30;
  DirectionalSprite.resolve(0);
  assert.equal(animOf(0), 'walk_left');
  RigidBody.vx[0] = 0; // it stands: nothing but the sheet changes
  setSpritesheetAt(0, bits, 'knight');
  assert.equal(animOf(0), 'walk_left');
  assert.equal(ds.direction, 'left');

  DirectionalSprite.pin(0, 0);
  assert.equal(animOf(0), 'die');
  setSpritesheetAt(0, bits, 'civil');
  assert.equal(animOf(0), 'die', 'a pinned animation too');
  assert.equal(ds.direction, 'left');

  // A sheet without it plays its first.
  DirectionalSprite.setGroup(0, 'slash');
  setSpritesheetAt(0, bits, 'knight');
  assert.equal(animOf(0), 'idle_left');
});

test('setSprite after a pinned animation: the sprite stays, the pin does not come back on the next pass', () => {
  atlasSpec.animations = { rock: 1, corpse: 1 };
  const civil = sheet('civil', LPC);
  entity(0, civil);
  DirectionalSprite.pin(0, LPC.indexOf('die'));
  assert.equal(animOf(0), 'die');
  setSpriteAt(0, bitsOfFlags({ SpriteRenderer: true, DirectionalSprite: true }), 'corpse');
  assert.equal(animOf(0), 'corpse');
  DirectionalSprite.resolve(0); // as the logic worker does after the ticks
  assert.equal(animOf(0), 'corpse');
});

test('setSpritesheet: the mirror of a flipped side does not stay on a sheet that flips none', () => {
  const gaucho = sheet('gaucho', ['walk_front', 'walk_back', 'walk_side'], {
    walk: { down: 'walk_front', up: 'walk_back', right: 'walk_side', left: { anim: 'walk_side', flipX: true } },
  });
  sheet('civil', LPC);
  entity(0, gaucho, { facing: Math.PI });
  DirectionalSprite.setGroup(0, 'walk');
  assert.equal(SpriteRenderer.flip[0] & 1, 1);
  setSpritesheetAt(0, bitsOfFlags({ SpriteRenderer: true, DirectionalSprite: true }), 'civil');
  assert.equal(animOf(0), 'walk_left');
  assert.equal(SpriteRenderer.flip[0] & 1, 0);
  assert.equal(SpriteRenderer.scaleX[0], 1);
});

test('the logic worker resolves after the ticks and tells the entity once per change', async () => {
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  SpriteSheetRegistry.clearForSceneUnload();
  bind();
  const id = sheet('civil', LPC);
  for (let i = 0; i < 3; i++) {
    entity(i, id, { from: FACING_FROM.VELOCITY });
    RigidBody.active[i] = 1;
    DirectionalSprite.setGroup(i, 'walk');
  }
  Transform.active.fill(1, 0, 3);
  const heard = [];
  const list = new Int32Array([3, 0, 1, 2]);
  const fake = {
    directionalTypes: [{ activeList: list, entityType: 0, component: DirectionalSprite, hook: true, decimated: null }],
    totalLogicWorkers: 1,
    workerIndex: 0,
    gameObjects: [0, 1, 2].map((i) => ({ directionalSprite: { get direction() { return ['right', 'down', 'left', 'up'][DirectionalSprite.directionIndex[i]]; } }, onDirectionChanged: (d) => heard.push([i, d]) })),
    _directionChanged: logic._directionChanged,
    // N-214: the entity loop is a method of its own.
    _resolveFacings: logic._resolveFacings,
    _elsewhere: logic._elsewhere,
    // WS-1: no scan kernel (the JavaScript loops).
    _facingScan: null,
    _facingScanTables: new Int32Array([-1, -1]),
    _entityThrew: () => assert.fail('threw'),
    // E-528: no type has a static onDirectionChanged.
    staticHooks: createStaticHookTables(256),
    _entityClassByType: [],
  };
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[0, 'down'], [1, 'down'], [2, 'down']], 'the first direction drawn is heard too');
  heard.length = 0;
  RigidBody.vx[1] = 40;
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[1, 'right']]);
  logic._resolveDirections.call(fake);
  assert.deepEqual(heard, [[1, 'right']], 'nothing new, nothing heard');
  assert.equal(animOf(1), 'walk_right');
});

test('E-364: a type that ticks every N frames through its buckets resolves the entities it ticked this frame', async () => {
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  SpriteSheetRegistry.clearForSceneUnload();
  bind();
  const id = sheet('civil', LPC);
  for (let i = 0; i < 4; i++) {
    entity(i, id, { from: FACING_FROM.VELOCITY });
    RigidBody.active[i] = 1;
    DirectionalSprite.setGroup(i, 'walk');
  }
  Transform.active.fill(1, 0, 4);
  const dirs = () => [0, 1, 2, 3].map((i) => ['right', 'down', 'left', 'up'][DirectionalSprite.directionIndex[i]]);
  assert.deepEqual(dirs(), ['down', 'down', 'down', 'down']);
  // tickInterval 2: entities 0 and 2 tick on even frames (phase 0), 1 and 3 on odd ones, as _rebuildTickBuckets lays them.
  const decimated = {
    tickInterval: 2,
    _bucketFrame: -1,
    _buckets: [Int32Array.of(0, 2), Int32Array.of(1, 3)],
    _bucketCounts: Int32Array.of(2, 2),
  };
  const fake = {
    directionalTypes: [{ activeList: new Int32Array([4, 0, 1, 2, 3]), entityType: 0, component: DirectionalSprite, hook: false, decimated }],
    totalLogicWorkers: 1,
    workerIndex: 0,
    gameObjects: [],
    _directionChanged: logic._directionChanged,
    // N-214: the entity loop is a method of its own.
    _resolveFacings: logic._resolveFacings,
    _elsewhere: logic._elsewhere,
    // WS-1: no scan kernel (the JavaScript loops).
    _facingScan: null,
    _facingScanTables: new Int32Array([-1, -1]),
    _entityThrew: () => assert.fail('threw'),
  };
  RigidBody.vx.fill(40, 0, 4);
  decimated._bucketFrame = 6;
  logic._resolveDirections.call(fake, 6);
  assert.deepEqual(dirs(), ['right', 'down', 'right', 'down'], 'frame 6 ticked phase 0: entities 0 and 2');
  decimated._bucketFrame = 7;
  logic._resolveDirections.call(fake, 7);
  assert.deepEqual(dirs(), ['right', 'right', 'right', 'right'], 'frame 7: entities 1 and 3');
  RigidBody.vx.fill(0, 0, 4);
  RigidBody.vy.fill(40, 0, 4);
  logic._resolveDirections.call(fake, 8);
  assert.deepEqual(dirs(), ['down', 'down', 'down', 'down'], 'a frame the buckets did not tick (countdown path): every entity');
});

test("E-726: born on another worker in the slot of one that died this frame: that worker alone resolves it and tells it", async () => {
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  SpriteSheetRegistry.clearForSceneUnload();
  bind();
  const id = sheet('civil', LPC);
  for (let i = 0; i < 2; i++) {
    entity(i, id, { from: FACING_FROM.VELOCITY });
    RigidBody.active[i] = 1;
    DirectionalSprite.setGroup(i, 'walk');
  }
  Transform.active.fill(1, 0, 2);
  RigidBody.vx[1] = 40;
  const heard = [];
  const worker = (workerIndex, ...ids) => ({
    directionalTypes: [{ activeList: Int32Array.of(ids.length, ...ids), entityType: 0, component: DirectionalSprite, hook: true, decimated: null }],
    totalLogicWorkers: 2,
    workerIndex,
    gameObjects: [0, 1].map((i) => ({ onDirectionChanged: (d) => heard.push([workerIndex, i, d]) })),
    _directionChanged: logic._directionChanged,
    _resolveFacings: logic._resolveFacings,
    _elsewhere: logic._elsewhere,
    _facingScan: null,
    _facingScanTables: new Int32Array([-1, -1]),
    _entityThrew: () => assert.fail('threw'),
    staticHooks: createStaticHookTables(256),
    _entityClassByType: [],
  });
  const row = () => [DirectionalSprite.directionIndex[1], DirectionalSprite.notified[1], SpriteRenderer.animationState[1]];
  const born = row();
  const liveOwner = GameObject._liveOwner;
  try {
    // Worker 0 listed both at its frame's start; 1 died since, and a spawn pinned to worker 1 has its slot.
    GameObject._liveOwner = Uint8Array.of(1, 2);
    logic._resolveDirections.call(worker(0, 0, 1));
    assert.deepEqual(heard, [[0, 0, 'down']]);
    assert.deepEqual(row(), born, 'the loops leave it as its spawn did');
    logic._resolveKeptDirections.call(worker(0), Int32Array.of(0, 1), 2, DirectionalSprite);
    assert.deepEqual(row(), born, 'and so does the pass over what the kernel kept');
    logic._resolveDirections.call(worker(1, 1));
    assert.deepEqual(heard, [[0, 0, 'down'], [1, 1, 'right']], 'its first direction, on its own worker');
  } finally {
    GameObject._liveOwner = liveOwner;
  }
});

test('a sheet drawn for an oblique camera: the frame that points where the facing does on the screen', () => {
  // Eight headings of a floor drawn 0.5 as tall as it is wide: 45 degrees there points 26.57 on the screen.
  const names = [0, 45, 90, 135, 180, 225, 270, 315].map((d) => `drive_${d}`);
  // Each key the heading in radians, as a spec gives it: its name is that key.
  const key = (degrees) => String(degrees * DEG);
  const spec = { drive: Object.fromEntries(names.map((n) => [key(Number(n.slice(6))), n])) };
  const flat = buildDirectionTable('car', spec, names);
  const t = buildDirectionTable('car', spec, names, [], 0.5);
  assert.equal(flat.floor, undefined);
  const deg = (r) => Math.round((r * 180) / Math.PI * 100) / 100;
  assert.deepEqual(t.angles.map(deg), [0, 26.57, 90, 153.43, 180, 206.57, 270, 333.43]);
  assert.deepEqual(t.floor.angles.map(deg), [0, 45, 90, 135, 180, 225, 270, 315], 'the floor\'s, for the lights\' frames');
  assert.equal(t.uniform, false);
  assert.equal(t.floor.uniform, true);
  assert.equal(t.floor.scaleY, 0.5);
  assert.deepEqual(t.names, flat.names, 'the directions keep their order and their names');
  assert.deepEqual(t.anim, flat.anim);
  // Four cardinals are where they were: an LPC person's table is the very one.
  const people = { walk: { right: 'w_r', down: 'w_d', left: 'w_l', up: 'w_u' } };
  const peopleNames = ['w_r', 'w_d', 'w_l', 'w_u'];
  assert.deepEqual(buildDirectionTable('p', people, peopleNames, [], 0.736), buildDirectionTable('p', people, peopleNames));

  // On an entity: a car driving 30 degrees down the screen shows the frame drawn at 45 on its floor; taken as the screen's
  // own, the same number was nearer to 45 and 26 alike. At 62 the frame at 90 is nearer (58.3 the border), not 45's.
  const id = sheet('car', names, spec, 0.5);
  const ds = entity(0, id, { from: FACING_FROM.ROTATION });
  ds.turnMargin = 0;
  const at = (degrees) => {
    Transform.rotC[0] = Math.cos((degrees * Math.PI) / 180);
    Transform.rotS[0] = Math.sin((degrees * Math.PI) / 180);
    DirectionalSprite.mode[0] = 1;
    DirectionalSprite.animation[0] = 0;
    DirectionalSprite.resolve(0);
    return ds.direction;
  };
  assert.equal(at(30), key(45));
  assert.equal(at(10), key(0));
  assert.equal(at(62), key(90), 'the border between 26.57 and 90 is 58.28');
  assert.equal(at(55), key(45));
  assert.ok(Math.abs(ds.directionAngle - Math.atan2(0.5, 1)) < 1e-9, 'directionAngle: where the picture points on the screen');
});
