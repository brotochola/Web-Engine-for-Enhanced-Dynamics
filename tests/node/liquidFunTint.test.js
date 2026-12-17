/**
 * The tint a game gives a LiquidFun particle is the one its sprite is painted with: LiquidFun's commands through the
 * ring to the physics host's own code (weedjsPost.js). 0 means "no tint" in the commands, so black became the default
 * blue, and createParticle's tint reached the particle's colour but not its sprite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';

const DEFAULT_BLUE = 0x3399ff;

/** The sprite tint of the first particle `make` asks for, made by the physics worker on the shipped WASM. */
function tintOf(make) {
  const w = bootLiquidFunWorker();
  try {
    make();
    w.step();
    const views = LiquidFun.getViews();
    assert.ok(views.count[0] > 0, 'a particle was made');
    return views.tint[0];
  } finally {
    w.release();
  }
}

const emit = (options) => () => LiquidFun.emit({ posX: 500, posY: 500, radius: 30, ...options });
const one = (options) => () => LiquidFun.createParticle({ x: 500, y: 500, ...options });

test('a tint paints the sprite, from emit and from createParticle', () => {
  assert.equal(tintOf(emit({ tint: 0xc6862a })), 0xc6862a);
  assert.equal(tintOf(one({ tint: 0xc6862a })), 0xc6862a);
  assert.equal(tintOf(one({ color: 0xffc6862a })), 0xc6862a);
  assert.equal(tintOf(emit({ tint: 0xc6862a, color: 0xff00ff00 })), 0xc6862a, 'the tint before the mixing colour');
});

test('black is black, and no tint the default blue', () => {
  assert.ok(tintOf(emit({ tint: 0x000000 })) <= 1);
  assert.ok(tintOf(one({ tint: 0x000000 })) <= 1);
  assert.equal(tintOf(emit({})), DEFAULT_BLUE);
  assert.equal(tintOf(one({})), DEFAULT_BLUE);
});
