/**
 * preRender.interpolation blends a LiquidFun particle from where it was at the last publish, by index, and LiquidFun
 * moves particles to other indices when some die. Pre-render took a smaller count as the sign of it: a fountain whose
 * particles have a lifespan has as many born as died in a step, so each survivor was drawn on its way from where
 * another one had been. Physics counts its reorders in the render buffer now. The host's own code
 * (physicsHostImpl.js, weedjsPost.js) over the shipped WASM, and the real pre-render.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';
import { bindLiquidFunRender, liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';

const read = (path) => readFileSync(new URL(`../../src/box2d/${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** A function of a worker's source, by name (its own indent closes it). */
function functionText(source, name) {
  const from = source.indexOf(`  function ${name}(`);
  assert.ok(from > 0, `${name} is missing`);
  return source.slice(from, source.indexOf('\n  }\n', from) + 5);
}
const bindHostViews = new Function(`${functionText(read('physicsHostImpl.js'), 'bindLiquidFunRenderViews')}\nreturn bindLiquidFunRenderViews;`)();

test('the host and the engine bind the reorder counter at the same word, inside the buffer', () => {
  for (const n of [1, 2, 3, 4000, 65535]) {
    for (const at of [0, 64]) {
      const sab = new SharedArrayBuffer(at + liquidFunRenderByteSize(n));
      const host = bindHostViews(sab, n, at);
      const engine = bindLiquidFunRender(sab, n, at);
      assert.equal(host.reorders.byteOffset, engine.reorders.byteOffset);
      engine.layerMask[n - 1] = 0xffff;
      engine.reorders[0] = 7;
      assert.equal(host.reorders[0], 7);
      assert.equal(engine.layerMask[n - 1], 0xffff);
    }
  }
});

test('a fountain: the particles that stay are not blended from where others were', async () => {
  const CAP = 4000;
  const w = instantiateBox2dWasm(['create_world', 'create_particle_system', 'particle_reordered']);
  w.fn('set_particle_sub_steps')(1);
  const worldId = w.fn('create_world')(0, 0, 100, 30, 0.7, 3, CAP, 1);
  assert.ok(w.fn('bind_game_buffers')(16));
  assert.ok(w.fn('create_particle_system')(worldId, 10, 1.0, CAP));
  const box = (x0, life) => w.fn('create_particle_group_box')(x0, 0, x0 + 60, 60, 0, 0, 0.5, life, life, 0, 1, 1, 0, 0, 0, 0, 0, 0);
  const particles = () => w.fn('get_particle_count')();

  const sab = new SharedArrayBuffer(liquidFunRenderByteSize(CAP));
  const world = {
    particleReordered: () => w.fn('particle_reordered')(),
    getParticleCount: particles,
    getParticleOriginByteOffset: () => w.fn('get_particle_origin_byte_offset')(),
    resetParticleOrigins: () => w.fn('reset_particle_origins')(),
  };
  const followReorder = new Function('world', 'liquidFunViews', 'liquidFunMaxCount', 'Module',
    `function bumpLiquidFunStatics() {}\n${functionText(read('weedjsPost.js'), 'followLiquidFunReorder')}\nreturn followLiquidFunReorder;`,
  )(world, bindHostViews(sab, CAP, 0), CAP, { HEAP32: new Int32Array(w.memory.buffer) });

  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const poseSync = new Int32Array(new SharedArrayBuffer(8));
  pre.interpolatePhysicsPose = true;
  pre.poseSync = poseSync;
  pre.liquidFunMaxCount = CAP;
  pre.liquidFun = bindLiquidFunRender(sab, CAP);
  pre.liquidFun.x = new Float32Array(w.memory.buffer, w.fn('get_particle_x_byte_offset')(), CAP);
  pre.liquidFun.y = new Float32Array(w.memory.buffer, w.fn('get_particle_y_byte_offset')(), CAP);
  /** One physics frame and its publish, read by pre-render. */
  const frame = (steps = 1) => {
    for (let s = 0; s < steps; s++) {
      w.fn('step_world')(worldId, 1 / 60, 4);
      followReorder();
    }
    pre.liquidFun.count[0] = particles();
    Atomics.add(poseSync, 0, 1);
    pre._latchLiquidFunPrevPose();
  };

  box(0, 0.1);
  box(400, 0);
  const count = particles();
  frame();
  frame();
  assert.equal(pre._prevLfCount, count, 'nothing died: every particle is blended');
  const farthest = () => {
    let far = 0;
    for (let i = 0; i < Math.min(pre._prevLfCount, particles()); i++) far = Math.max(far, Math.abs(pre.liquidFun.x[i] - pre._prevLfX[i]));
    return far;
  };
  assert.ok(farthest() < 20, 'and from near where it is');

  // The first box's time is up, and as many are born beside it before the next publish.
  for (let s = 0; s < 10; s++) {
    w.fn('step_world')(worldId, 1 / 60, 4);
    followReorder();
  }
  box(800, 0);
  assert.equal(particles(), count, 'as many born as died');
  frame();
  assert.ok(farthest() < 20, `a particle is blended from ${farthest()} px away`);
  frame();
  assert.equal(pre._prevLfCount, count, 'the next frame blends again');
  assert.ok(farthest() < 20);
});
