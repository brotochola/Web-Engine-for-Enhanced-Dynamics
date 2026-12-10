/**
 * The tint a game gives a LiquidFun particle is the one its sprite is painted with: LiquidFun's commands through the
 * ring to the physics host's own code (weedjsPost.js). 0 means "no tint" in the commands, so black became the default
 * blue, and createParticle's tint reached the particle's colour but not its sprite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindCommandRing, createCommandRingSab, drainCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunRender, liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';

const post = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const from = post.indexOf('  function paintNewLiquidFunParticles(');
const paintText = post.slice(from, post.indexOf('\n  }\n', from) + 5);
const DEFAULT_BLUE = 0x3399ff;

/** The sprite tint of the one particle `make` asks for. */
function tintOf(make) {
  const ring = createCommandRingSab(64);
  bindCommandRing(ring);
  make();
  const views = bindLiquidFunRender(new SharedArrayBuffer(liquidFunRenderByteSize(4)), 4);
  const paint = new Function('world', 'liquidFunViews',
    `const liquidFunMaxCount = 4; let liquidFunPaintedHighWater = 0; let liquidFunFading = false;
    function bumpLiquidFunStatics() {}\n${paintText}\nreturn paintNewLiquidFunParticles;`)({ getParticleCount: () => 1 }, views);
  const emit = { tintBits: 0, color: 0, scaleSet: 0, layerMaskSet: 0, lifetimeMax: 0 };
  drainCommandRing(new Int32Array(ring), new Float32Array(ring), {
    setLiquidFunEmit: (packed, spacing, strength, tint) => { emit.tintBits = tint >>> 0; },
    setLiquidFunPayload: (userData, color) => { emit.color = color; },
    createParticle: () => paint(0, emit),
    createParticleGroupCircle: () => paint(0, emit),
  });
  bindCommandRing(null);
  return views.tint[0];
}

const emit = (options) => () => LiquidFun.emit({ posX: 0, posY: 0, radius: 5, ...options });
const one = (options) => () => LiquidFun.createParticle({ x: 0, y: 0, ...options });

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
