// N-684. Filmed in inputsTogetherScene (60 Hz, a mover at 1 200 px/s with ParticleEmitter.follow), the trail's newest dot
// stood 20 px from its place beside its sprite in 58-82 % of frames since v0.21.0, a frame ahead along the motion. Since
// E-661 the simulation of the next frame runs while a frame is drawn: the renderer drew the particles at its own clock,
// read when it drew, by when the next logic frame had emitted its dot at the entity's next place; the sprite beside it
// was collected at the place before. Now each logic frame publishes the clock it ran at once it is out (its ticks have
// moved the entities, its followers, run after them, have emitted there: latencyStamp.js logicDone), pre-render writes
// the least of them into its queue slot just before its collect reads the poses (_writeParticleClock), and the renderer
// draws that frame's particles at it (particleLayers.js update): a dot born in a later logic frame is not born yet.
//
// On real code: logic's update and afterUpdate, pre-render's _writeParticleClock and _displayPose (what its collect reads
// for an entity without a body), the renderer's PixiParticleLayers.update, and where a particle stands at a clock in the
// renderer's math (tests/reference/gpuParticleEval.mjs, the shader's).
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { GpuParticleFollow } from '../../src/core/gpuParticleFollow.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { PixiParticleLayers } from '../../src/render/pixi/particleLayers.js';
import { RENDER_QUEUE_CAMERA_BYTES, createRenderQueueCameraViews } from '../../src/render/renderQueueLayout.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_REC } from '../../src/util/gpuParticleLayout.js';
import { bindLatencyStamp, createLatencyStampBuffer } from '../../src/util/latencyStamp.js';
import { seededRandom } from '../../src/util/utils.js';
import { evaluateGpuParticle } from '../reference/gpuParticleEval.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 4;
const FRAME = 1000 / 60;
/** The mover, its speed a frame (1 200 px/s at 60 Hz) and where its trail's dots are left (inputsTogetherScene's). */
const E = 1;
const STEP = 20;
const TRAIL_X = -48;
const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A logic worker (its real update and afterUpdate) ticking one mover, the scene's clock, a trail layer, a stamp buffer. */
async function setup(logicWorkers = 1) {
  const layers = { trail: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 4096 } };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers }, 1);
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  Time._setSimNow(1000);
  globalThis.rng = seededRandom(7, 'n684');
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Transform.active[E] = 1;
  Transform.x[E] = 100;
  Transform.y[E] = 200;
  const latency = bindLatencyStamp(createLatencyStampBuffer(logicWorkers));

  const logic = await loadWorker('logicWorker.js', 'logicWorker');
  class Mover {
    constructor(index) {
      this.index = index;
    }
    tick() {
      Transform.x[this.index] += STEP;
    }
  }
  logic.gameObjects = [null, new Mover(E)];
  logic.nonDecimatedTypes = [{ activeList: Uint16Array.of(1, E), needsScreenCallbacks: false, entityType: 0 }];
  logic.decimatedTypes = [];
  logic.tickAllTypes = [];
  logic.totalLogicWorkers = 1;
  logic.workerIndex = 0;
  logic._latency = latency;
  logic._frameChain = null;
  logic._latchDisplayPose = () => {};
  logic._drainSpawnCommandRing = () => {};
  logic.processListUpdates = () => {};
  logic.sendListUpdatesToLogic0 = () => {};
  // One dot a frame that stays where it is left, at (-48, 0) in the world's frame.
  const preset = ParticleEmitter.define({ layer: 'trail', lifespan: 200, gravity: 0, flat: true });
  ParticleEmitter.follow(E, preset, { rate: 60, offsetX: TRAIL_X, offsetY: 0, turn: false });

  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  pre._latency = latency;
  pre._frameChain = null;
  const slot = createRenderQueueCameraViews(new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES));
  pre.renderQueueParticleClock = slot.particleClock;
  const pose = new Float64Array(4);

  return {
    latency,
    /** Main's frame (the clock a frame on), then logic's frame of it. */
    logicFrame() {
      Time._advanceSimNow(FRAME);
      logic.update(FRAME, 1, false);
      logic.afterUpdate();
    },
    /** Pre-render's frame in update()'s order: the particle clock, then the collect's read of the mover's pose. */
    preRenderFrame() {
      pre._writeParticleClock();
      pre._displayPose(E, pose);
      return { clock: slot.particleClock[0], spriteX: pose[0] };
    },
    /** The renderer's frame of a queue slot whose particle clock is `clock`: the clock its batches draw at. */
    rendererClock(clock) {
      const worker = { canvasWidth: 1280, canvasHeight: 720, _renderZoom: 1, _renderCameraX: 0, _renderCameraY: 0, _renderCameraRot: 0, _queueParticleClock: clock };
      const layers = new PixiParticleLayers(worker);
      let drawnAt = NaN;
      layers.batches.push({ drawnParticles: 1, update: (c) => (drawnAt = c[0]) });
      layers.update();
      return drawnAt;
    },
    /**
     * The newest dot drawn at `clock` (the renderer's math: alive from its birth for its life; the clock on the ring's
     * epoch in a float32, as the shader's uniform has it, the births' type), or null.
     */
    newestDotAt(clock) {
      const ring = GpuParticles.layerOf('trail').rings[0];
      const drawnAt = Math.fround(clock - ring.epoch[0]);
      const published = GpuParticles.stats('trail')[0].published;
      let newest = null;
      for (let s = 0; s < published; s++) {
        const p = GpuParticles.evaluate('trail', 0, s, (rec, base, liveNow, out, h) => {
          const at = evaluateGpuParticle(rec, base, drawnAt, out, h);
          at.birth = rec[base + GPU_REC.BIRTH];
          return at;
        });
        if (p && p.alive && (newest === null || p.birth > newest.birth)) newest = p;
      }
      return newest;
    },
    restore() {
      GpuParticleFollow.reset();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
      Transform.clearArrays();
    },
  };
}

test('N-684: the trail\'s newest dot is drawn where the sprite beside it is, though logic ran its next frame first', { concurrency: false }, async () => {
  const s = await setup();
  try {
    for (let k = 0; k < 4; k++) s.logicFrame();
    for (let k = 0; k < 6; k++) {
      // Pre-render builds a frame from logic's last one; logic runs its next frame before the renderer draws it (E-661).
      const built = s.preRenderFrame();
      s.logicFrame();
      const clock = s.rendererClock(built.clock);
      assert.equal(clock, built.clock, 'the renderer draws the particles at the queue frame\'s clock');
      const dot = s.newestDotAt(clock);
      assert.ok(dot !== null, 'a dot is drawn');
      assert.ok(Math.abs(dot.x - (built.spriteX + TRAIL_X)) < 1e-3,
        `frame ${k}: the newest dot at ${dot.x}, its place beside the sprite at ${built.spriteX} is ${built.spriteX + TRAIL_X}`);
      // What the renderer's own clock, read now, would have drawn: logic's next frame's dot, a frame of travel ahead.
      const live = s.newestDotAt(Time.simNowMs);
      assert.ok(Math.abs(live.x - (built.spriteX + STEP + TRAIL_X)) < 1e-3, `frame ${k}: the live clock's dot at ${live.x}, sprite ${built.spriteX}, dot ${dot.x}`);
    }
  } finally {
    s.restore();
  }
});

test('N-684: logic\'s frame publishes the clock it ran at, and its follower emits at the place its ticks moved to', { concurrency: false }, async () => {
  const s = await setup();
  try {
    assert.ok(Number.isNaN(s.latency.logicDone[0]), 'no frame out yet');
    s.logicFrame();
    s.logicFrame();
    const ran = Time.simNowMs;
    assert.equal(s.latency.logicDone[0], ran, 'the frame out, at its clock');
    const dot = s.newestDotAt(ran);
    assert.equal(Transform.x[E], 140);
    assert.ok(Math.abs(dot.x - (140 + TRAIL_X)) < 1e-3, `emitted after the tick, at ${dot.x}`);
  } finally {
    s.restore();
  }
});

test('N-684: pre-render\'s particle clock is the least of the logic workers\', NaN while one has none; NaN draws live', { concurrency: false }, async () => {
  const s = await setup(3);
  try {
    const done = s.latency.logicDone;
    done[0] = 2000;
    done[2] = 1950;
    assert.ok(Number.isNaN(s.preRenderFrame().clock), 'logic worker 1 has no frame out');
    done[1] = 1990;
    assert.equal(s.preRenderFrame().clock, 1950, 'the slowest worker\'s');
    done[2] = 2016;
    assert.equal(s.preRenderFrame().clock, 1990);
    assert.equal(s.rendererClock(NaN), Time.simNowMs, 'no particle clock in the slot: the renderer\'s own');
  } finally {
    s.restore();
  }
});
