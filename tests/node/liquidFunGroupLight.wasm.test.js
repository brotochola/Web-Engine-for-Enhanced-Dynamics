/**
 * A LiquidFun group's light (an emit's lightRadius) is kept by group id, and LiquidFun gives a new group the first id
 * that is free. The groups an extraction or a split makes took the light a dead group had left under their id, or none
 * when the group they came from was lit. These run the physics worker whole on the shipped WASM (physicsWorkerVm.mjs)
 * and read the lights where the scene reads them, LiquidFun's group views.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunExtractSab } from '../../src/box2d/liquidFunExtract.js';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';

const FIRE = 100; // lightRadius 100 px: I = (100 / 10)²

function setup() {
  const w = bootLiquidFunWorker({ maxCount: 4000 });
  bindLiquidFunExtractSab(w.ready.liquidFunExtractSab);
  /** A box of water from x0 to x1, tracked, with this light and lifespan (ms; 0: for ever). */
  const emit = (x0, x1, lightRadius, lifespan) => {
    LiquidFun.createParticleBox({
      posX: (x0 + x1) / 2, posY: 1000, halfWidth: (x1 - x0) / 2, halfHeight: 30,
      trackGroup: true, lightRadius, lifespan: lifespan || undefined,
    });
  };
  /** The id of the group alive around x, and its first particle. */
  const groupAt = (x) => {
    const g = LiquidFun.getGroups().find((group) => Math.abs(group.x - x) < 40);
    assert.ok(g, `a group at x ${x}`);
    return { id: g.id, first: g.firstIndex };
  };
  const alive = (id) => LiquidFun.getGroups().some((g) => g.id === id);
  /** LiquidFun.extractAsync, answered by the worker between steps as its wake does. */
  const extract = async (groupId, first) => {
    const pending = LiquidFun.extractAsync(groupId, [first, first + 1, first + 2, first + 3, first + 4], 5, { trackGroup: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    w.context.weedjsServiceQueries();
    return pending;
  };
  const views = LiquidFun.getGroupViews();
  return {
    w, emit, groupAt, alive, extract,
    light: views.lightIntensity,
    sqrt: views.sqrtLightIntensity,
    release() {
      bindLiquidFunExtractSab(null);
      w.release();
    },
  };
}

test('what is extracted from a dark group stays dark under a dead fire\'s id', async () => {
  const s = setup();
  try {
    s.emit(100, 160, FIRE, 100);
    s.emit(500, 560, 0, 0);
    s.w.step();
    const fire = s.groupAt(130);
    const ice = s.groupAt(530);
    assert.equal(s.light[fire.id], FIRE);
    for (let i = 0; i < 30; i++) s.w.step();
    assert.equal(s.alive(fire.id), false, 'the fire went out');
    const now = s.groupAt(530);
    const piece = await s.extract(ice.id, now.first);
    assert.equal(piece, fire.id, 'the piece has the fire\'s id');
    assert.equal(s.light[piece], 0);
    assert.equal(s.sqrt[piece], 0);
  } finally {
    s.release();
  }
});

test('what is extracted from a fire burns on', async () => {
  const s = setup();
  try {
    s.emit(100, 160, FIRE, 0);
    s.w.step();
    const fire = s.groupAt(130);
    const piece = await s.extract(fire.id, fire.first);
    assert.ok(piece >= 0);
    assert.notEqual(piece, fire.id);
    assert.equal(s.light[piece], FIRE);
    assert.equal(s.sqrt[piece], 10);
    assert.equal(s.light[fire.id], FIRE);
  } finally {
    s.release();
  }
});

test('the parts of a split fire are lit, and the other groups keep theirs', () => {
  const s = setup();
  try {
    s.emit(100, 160, FIRE, 0);
    s.emit(500, 560, FIRE, 0);
    s.emit(900, 960, 0, 0);
    s.w.step();
    const left = s.groupAt(130).id;
    const right = s.groupAt(530).id;
    const dark = s.groupAt(930).id;
    LiquidFun.joinParticleGroups(left, right);
    s.w.step();
    assert.equal(s.alive(right), false, 'one group in two pieces far apart');
    s.light[right] = 4; // what a dead group of another light would have left there
    LiquidFun.splitParticleGroup(left);
    s.w.step();
    assert.equal(s.alive(right), true, 'the second piece is a group again');
    assert.equal(s.light[left], FIRE);
    assert.equal(s.light[right], FIRE);
    assert.equal(s.light[dark], 0);
  } finally {
    s.release();
  }
});
