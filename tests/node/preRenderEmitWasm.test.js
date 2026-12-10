// E-112 (W4a): the emit kernel (preRenderEmit.wasm, through preRenderEmitClient.js) against the shipped
// PreRenderWorker.emitSpriteQueue on a real worker, every column in the render-queue memory as the scene
// lays it out. Both sides start from the same state and run 30 frames; for every frame the kernel's sprite
// and decoration rows, the animation state (frame, last texture, bounds) and the missing-texture warnings
// must be what the JS made, and the rows of other types must be listed and left alone. The mix covers what
// the kernel copies from the JS: tiled sprites (world and local) and the tiles-dirty frames after them,
// sprites without an animation or a first frame, play-once animations held on their last frame, zIndex,
// Y-sort on and off, NaN and -0 shadow terms, decorations with and without a texture, and a collector
// longer than the queue. W4d: with BulletComponent in the memory, the bullet and trail rows too (hidden,
// short and -0 trails, offsets, a bullet without a first frame). With LightEmitter and Transform there, the glow rows
// (hidden by their scale or their alpha, NaN and -0 roots and offsets, every glow strength, the entity's zIndex). With
// ParticleComponent there (the particle memory placed in it), the particle rows (zenithal, flat and plain, flipped,
// the alpha fade on and off, the white circle and a texture past the animations). With the LiquidFun render buffer
// and pre-render's previous positions there, the LiquidFun rows (interpolated or not, with and without baseAlpha).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { ParticleComponent } from '../../src/components/particleComponent.js';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { computeBufferSize, createViews, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { depthFootCode } from '../reference/renderMathJs.mjs';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { createParticleMemory, particleMemoryBytes } from '../../src/util/particleMemory.js';
import { liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';
import {
  bindPreRenderEmit,
  EMIT_BOUNDS,
  EMIT_DECLINED,
  EMIT_OTHERS_ONLY,
  EMIT_PERSIST_MISS,
  EMIT_SORT_KEY,
  EMIT_TILES_DIRTY,
  EMIT_WARN_BULLET_START,
  EMIT_WARN_DECO_START,
  EMIT_WARN_NO_ANIM,
  EMIT_WARN_NO_START,
  EMIT_WARN_PARTICLE_START,
  EMIT_WARN_LF_START,
  EMIT_Y_SORT,
  bumpEmitDecorationEpoch,
  writeEmitBulletColumns,
  writeEmitColumns,
  writeEmitGlowColumns,
  writeEmitParticleColumns,
  writeEmitLiquidFunColumns,
  writeEmitTextures,
  writePersistColumns,
  setEmitKeyFrames,
  EMIT_SLOTS,
} from '../../src/workers/preRenderEmitClient.js';
import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { CLOCK_MASK, clockRate } from '../../src/util/animationClock.js';
import { animRecordTexture } from '../reference/animRecord.mjs';

const N = 700;
const DECOS = 300;
const MAX = 900;
const DT = 1000 / 60;
const FRAMES = 30;
const POOL = 64;
/** LiquidFun particles in the render buffer. */
const LFN = 96;
/** DX-GPUANIM: the clock time of frame 0, and frame f's (both runs of a case take the same clock frame by frame). */
const CLOCK0 = 987654;
const clockAt = (f) => (CLOCK0 + Math.floor(f * DT)) & CLOCK_MASK;
/** A custom sprite layer's id and rows (its queue and collector in the memory). */
const CL = 9;
const CLMAX = 500;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sheets 1-3 with 1-, 2-, 5- and 13-frame animations, frame sizes that change from frame to frame. */
function textureMetadata() {
  const animationFrameStart = [];
  const animationFrameCount = [];
  const widths = [];
  const heights = [];
  const proxyToGlobalAnim = {};
  let offset = 0;
  for (let sheet = 1; sheet <= 3; sheet++) {
    proxyToGlobalAnim[sheet] = {};
    [1, 2, 5, 13].forEach((frames, local) => {
      proxyToGlobalAnim[sheet][local] = animationFrameStart.length;
      animationFrameStart.push(offset);
      animationFrameCount.push(frames);
      for (let f = 0; f < frames; f++) {
        widths.push(16 + ((sheet * 7 + local * 3 + f * 5) % 50));
        heights.push(20 + ((sheet * 11 + f * 3) % 40));
      }
      offset += frames;
    });
  }
  // Sheet 4: state 0 maps past the last animation (no first frame), state 1 to nothing at all.
  proxyToGlobalAnim[4] = { 0: animationFrameStart.length + 5 };
  const animationNameToIndex = {};
  for (const name of ['_lightHalo', '_whiteCircle', '_bulletTrail']) {
    animationNameToIndex[name] = animationFrameStart.length;
    animationFrameStart.push(offset);
    animationFrameCount.push(1);
    widths.push(64);
    heights.push(64);
    offset += 1;
  }
  return {
    animationFrameStart,
    animationFrameCount,
    proxyToGlobalAnim,
    animationNameToIndex,
    totalFrames: offset,
    frameWidth: Uint16Array.from(widths),
    frameHeight: Uint16Array.from(heights),
  };
}

async function setup({ ySort, maxItems = MAX, count = MAX, seed = 0x5eed, persist = false, bullets = false, lights = false, particles = false, alphaFade = 0, liquidFun = false, interpolate = false, noBaseAlpha = false, customLayer = false, keyed = false, keyedDecorations = false, keyedLiquidFun = false, keyedParticles = false, faces = false, feet = false }) {
  const caps = gpuQueueCaps(maxItems, { enabled: false });
  // W4d: with `bullets`, BulletComponent in the memory where the scene puts it (the bullet tick's regions, W19).
  // With `lights`, LightEmitter in the emit's blocks and Transform's pose in the collect's (a scene without physics).
  const collect = bullets || lights
    ? {
        entities: N,
        transformBytes: Transform.getBufferSize(N),
        colliderBytes: 0,
        rigidBodyBytes: 0,
        bullets: bullets ? { bullets: POOL, entities: N, componentBytes: BulletComponent.getBufferSize(POOL), impacts: 8 } : null,
        visibility: null,
      }
    : null;
  const m = createRenderQueueMemory(maxItems, computeBufferSize(maxItems), computeGpuQueueBufferSize(caps), {
    entities: N,
    textureBytes: 1 << 20,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: ShadowCaster.getBufferSize(N),
    decorationBytes: DecorationComponent.getBufferSize(DECOS),
    lightBytes: lights ? LightEmitter.getBufferSize(N) : 0,
    particleBytes: particles ? particleMemoryBytes(POOL, ParticleComponent.getBufferSize(POOL)) : 0,
    liquidFun: liquidFun ? { maxCount: LFN, renderBytes: liquidFunRenderByteSize(LFN) } : null,
    customLayers: customLayer ? [{ layerId: CL, maxItems: CLMAX, queueBytes: computeBufferSize(CLMAX) }] : [],
    // E-177: with `keyed`, the keyed frames' resync header (and the main queue's key column and flags bound).
    pixiKeyed: keyed,
    // E-188: with `keyedDecorations` too, the decorations' records (their rows keyed by pool slot past the entities).
    keyedDecorations: keyed && keyedDecorations ? DECOS : 0,
    // E-194: with `keyedLiquidFun` too, the LiquidFun particles' records (keyed by index past the decorations).
    keyedLiquidFun: keyed && liquidFun && keyedLiquidFun ? LFN : 0,
    // E-492: with `keyedParticles` too, the particle slots (keyed by slot past the LiquidFun particles, no records).
    keyedParticles: keyed && particles && keyedParticles ? POOL : 0,
  }, null, null, false, collect);
  const e = m.layout.emit;
  // With `particles`, the particle memory in its region of this one, as the scene places it.
  const pm = particles
    ? createParticleMemory(POOL, ParticleComponent.getBufferSize(POOL), { memory: m.memory, baseByte: e.particleMemoryByte, bytes: e.particleMemoryBytes })
    : null;
  const buffers = {
    componentData: {
      ...coreComponentData(N),
      SpriteRenderer: m.buffer,
      ShadowCaster: m.buffer,
      DecorationComponent: m.buffer,
      // What the rows of other types read in the JS run (the kernel leaves those rows to it).
      LightEmitter: lights ? m.buffer : new SharedArrayBuffer(LightEmitter.getBufferSize(N)),
      ParticleComponent: particles ? m.buffer : new SharedArrayBuffer(ParticleComponent.getBufferSize(POOL)),
      BulletComponent: bullets ? m.buffer : new SharedArrayBuffer(BulletComponent.getBufferSize(POOL)),
    },
    componentDataByte: {
      SpriteRenderer: e.spriteRendererByte,
      ShadowCaster: e.shadowCasterByte,
      DecorationComponent: e.decorationByte,
      ...(bullets ? { BulletComponent: m.layout.collect.bullets.componentByte } : {}),
      ...(lights ? { LightEmitter: e.lightEmitterByte } : {}),
      ...(particles ? { ParticleComponent: pm.layout.componentByte } : {}),
    },
    // With `liquidFun`, the render buffer in its region of the memory, as the scene places it.
    ...(liquidFun ? { liquidFunRender: m.buffer, liquidFunRenderByte: e.liquidFunRenderByte } : {}),
  };
  for (const C of [SpriteRenderer, ShadowCaster, DecorationComponent, LightEmitter]) C.clearArrays();
  const meta = textureMetadata();
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // The JS emit the kernel replaced, for the runs with _emitWasm null (tests/reference).
  installEmitJs(worker);
  await initWorker(worker, {
    config: { worldWidth: 4000, worldHeight: 3000, preRender: { interpolation: false }, renderer: { ySort } },
    globalEntityCount: N,
    buffers,
    extra: {
      maxDecorations: DECOS,
      maxParticles: POOL,
      maxBullets: POOL,
      liquidFunMaxCount: liquidFun ? LFN : 0,
      textureMetadata: meta,
      // With `customLayer`, one custom sprite layer's queue and collector where the scene places them.
      ...(customLayer ? {
        customLayerRenderQueues: {
          [CL]: {
            dataA: m.buffer, dataAByte: e.customLayers[0].queueAByte, dataB: m.buffer, dataBByte: e.customLayers[0].queueBByte,
            collectorByte: e.customLayers[0].collectorByte, maxItems: CLMAX, layerId: CL, layerName: 'fx',
            // DX-ONEPATH step 2: with `keyed`, the layer's slot range in the keyed table (its rows carry keys).
            keyBase: e.customLayers[0].keyBase,
          },
        },
      } : {}),
      renderQueueMemory: m.memory,
      renderQueueLayout: m.layout,
      renderQueue: {
        maxItems,
        sync: new SharedArrayBuffer(8),
        dataA: m.buffer,
        dataAByte: m.layout.queueAByte,
        dataB: m.buffer,
        dataBByte: m.layout.queueBByte,
        cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: m.buffer,
        entityTextureByte: e.lastTextureByte,
      },
    },
  });
  bindPoseColumns(N);
  if (lights) {
    // Transform's pose where a scene without physics keeps it: the collect's pose block (x, y, rotation, rotC, rotS).
    const pose = m.layout.collect.poseByte;
    Transform.x = new Float32Array(m.buffer, pose, N);
    Transform.y = new Float32Array(m.buffer, pose + 4 * N, N);
    Transform.rotC = new Float32Array(m.buffer, pose + 12 * N, N);
    Transform.rotS = new Float32Array(m.buffer, pose + 16 * N, N);
    // DX-WORLD3D 1d: its z, in Transform's own region (the glow rows read it).
    Transform.z = new Float32Array(m.buffer, m.layout.collect.transformByte, N);
  }
  assert.equal(SpriteRenderer.scaleX.buffer, m.buffer, 'SpriteRenderer is in the memory');
  assert.equal(LightEmitter.color.buffer === m.buffer, lights, `LightEmitter is ${lights ? '' : 'not '}in the memory`);
  assert.equal(ParticleComponent.x.buffer === m.buffer, particles, `ParticleComponent is ${particles ? '' : 'not '}in the memory`);
  worker.zenithalMaxHeight = 220;
  worker.zenithalScaleFactor = 0.5;
  worker.zenithalAlphaFade = alphaFade;
  if (liquidFun) {
    assert.equal(worker.liquidFun.x.buffer, m.buffer, 'the LiquidFun render buffer is in the memory');
    assert.equal(worker._prevLfX.buffer, m.buffer, 'and the previous positions');
  }
  assert.equal(worker._renderableType.buffer, m.buffer, 'the collector is in the memory');
  assert.equal(BulletComponent.x.buffer === m.buffer, bullets, `BulletComponent is ${bullets ? '' : 'not '}in the memory`);
  worker._decorationZoomAlpha = 0.75;
  worker._animEndByType = new Uint8Array(256).fill(1);

  const r = rng(seed);
  // DX-GPUANIM: the frozen sprites' frames.
  const rc = rng(seed ^ 0xc10c);
  const sr = SpriteRenderer;
  for (let i = 0; i < N; i++) {
    sr.active[i] = 1;
    sr.scaleX[i] = i % 31 === 0 ? -1.25 : 0.5 + r();
    sr.scaleY[i] = i % 37 === 0 ? 0 : 0.5 + r();
    sr.alpha[i] = r();
    sr.tint[i] = (r() * 0xffffff) >>> 0;
    sr.anchorX[i] = r();
    sr.anchorY[i] = r();
    sr.inheritTransformRotation[i] = i % 3 === 0 ? 0 : 1;
    sr.spriteRotC[i] = Math.cos(i);
    sr.spriteRotS[i] = Math.sin(i);
    sr.zIndex[i] = (i % 5) - 2;
    // Tiled sprites, world and local; every other one is stretched.
    sr.repeatX[i] = i % 17 === 0 ? 32 : 0;
    sr.repeatY[i] = i % 23 === 0 ? 48 : 0;
    sr.tileMode[i] = i % 2 ? 2 : 1;
    sr.tileOffsetU[i] = (i * 977) & 0xffff;
    sr.tileOffsetV[i] = (i * 331) & 0xffff;
    sr.boundsHalfW[i] = 10 + (i % 40);
    sr.boundsHalfH[i] = 12 + (i % 30);
    // Sheets 1-3 with every state, sheet 4 (no first frame / no animation), sheet 0 (unset).
    sr.spritesheetId[i] = i % 41 === 0 ? 0 : i % 29 === 0 ? 4 : 1 + (i % 3);
    sr.animationState[i] = sr.spritesheetId[i] === 4 ? (i & 1) : i % 4;
    sr.isAnimated[i] = i % 7 === 0 ? 0 : 1;
    sr.animationSpeed[i] = 0.1 + r() * 0.9;
    sr.loop[i] = i % 11 === 0 ? 0 : 1;
    ShadowCaster.active[i] = i % 4 === 0 ? 0 : 1;
    ShadowCaster.heightMultiplier[i] = i % 13 === 0 ? NaN : i % 19 === 0 ? -0 : r() * 2;
    ShadowCaster.anchorOffsetX[i] = i % 9 === 0 ? -0 : r();
    ShadowCaster.anchorOffsetY[i] = i % 10 === 0 ? NaN : r();
    worker.entityFrameIndex[i] = (i * 7) % 15;
    // DX-GPUANIM: the clock's anchor as the setters keep it: a start up to 4 s back (some ahead, a wrapped elapsed time)
    // at the speed's rate; frozen (rate 0, the start its frames); and a rate written by hand that is NaN or negative.
    // The start takes the one draw of r() the old clock took: the rows the rest of the case draws stay the ones it drew.
    const back = (r() * 4000) | 0;
    const kind = i % 6;
    sr.animationRate[i] = kind === 4 ? 0 : i % 31 === 0 ? NaN : i % 37 === 0 ? -0.01 : clockRate(sr.animationSpeed[i]);
    sr.animationStart[i] = kind === 4 ? (rc() * 40) | 0 : (CLOCK0 - (i % 43 === 0 ? -500 : back)) & CLOCK_MASK;
  }
  worker._clockNow = clockAt(0);
  const meta2 = meta;
  for (let d = 0; d < DECOS; d++) {
    DecorationComponent.scaleX[d] = r();
    DecorationComponent.scaleY[d] = r();
    DecorationComponent.alpha[d] = r();
    DecorationComponent.tint[d] = (r() * 0xffffff) >>> 0;
    DecorationComponent.textureId[d] = d % 47 === 0 ? meta2.animationFrameStart.length + 9 : d % 12;
    DecorationComponent.anchorX[d] = r();
    DecorationComponent.anchorY[d] = r();
    // DX-FACES: every third one is no face.
    DecorationComponent.faceOct[d] = faces && d % 3 !== 0 ? 0x0101 + ((r() * 0xfafa) | 0) : 0;
    DecorationComponent.faceZ[d] = faces && d % 3 !== 0 ? (r() * 0xffff) | 0 : 0;
  }
  worker._faces = faces;
  // N-450: where the camera may draw pixel depth, the decorations' depth feet (the collect's: none, tiny, past the code's
  // reach both ways, NaN, -0, and anything in between).
  for (let d = 0; d < DECOS; d++) {
    const dy = d % 5 === 0 ? 0 : d % 7 === 0 ? NaN : d % 11 === 0 ? -0 : d % 13 === 0 ? 1e9 : d % 17 === 0 ? -1e9
      : d % 19 === 0 ? 0.001 : (r() - 0.5) * 600;
    DecorationComponent.depthFootDy[d] = feet ? dy : 0;
  }
  worker._depthFeet = feet;

  // Bullets (W4d), from a generator of their own: inactive ones, trails of no length (start at the bullet), shorter
  // than 0.1, with a -0 difference (x -0, start +0), muzzle offsets, a texture past the animations.
  const rb = rng(seed ^ 0xb011e7);
  const bc = BulletComponent;
  for (let s = 0; s < POOL; s++) {
    bc.active[s] = s % 7 === 0 ? 0 : 1;
    bc.x[s] = s % 13 === 0 ? -0 : rb() * 4000;
    bc.y[s] = rb() * 3000;
    bc.startX[s] = s % 13 === 0 ? 0 : s % 5 === 0 ? bc.x[s] : s % 6 === 0 ? bc.x[s] + 0.03 : bc.x[s] - (rb() - 0.5) * 300;
    bc.startY[s] = s % 5 === 0 || s % 6 === 0 ? bc.y[s] : bc.y[s] - (rb() - 0.5) * 300;
    bc.offsetY[s] = s % 3 === 0 ? 0 : -rb() * 40;
    bc.scale[s] = 0.25 + rb();
    bc.alpha[s] = rb();
    bc.tint[s] = (rb() * 0xffffff) >>> 0;
    bc.textureId[s] = s % 17 === 0 ? meta.animationFrameStart.length + 3 : s % 12;
    bc.spriteRotC[s] = Math.cos(s * 0.7);
    bc.spriteRotS[s] = Math.sin(s * 0.7);
    bc.bulletRotC[s] = Math.cos(s * 1.3);
    bc.bulletRotS[s] = Math.sin(s * 1.3);
    bc.trailWidth[s] = 0.5 + rb() * 3;
    bc.anchorX[s] = rb();
    bc.anchorY[s] = rb();
  }

  // Lights: no glow (the scale's floor: a radius under about 12), too faint (the alpha's), NaN and -0 radii, NaN and
  // -0 glow offsets, every strength and brightness.
  const rl = rng(seed ^ 0x9107);
  const le = LightEmitter;
  for (let i = 0; i < N; i++) {
    const radius = i % 11 === 0 ? 0 : i % 13 === 0 ? (i & 1 ? 5 : 11) : 70 + rl() * 1400;
    le.radius[i] = i % 17 === 0 ? NaN : i % 19 === 0 ? -0 : radius;
    le.glow[i] = [0, 0.4, 1.2, 0.0005][i % 4];
    // DX-GLOWRADIUS: some halos with their own radius (one under 1 px, hidden; NaN and -0 read as none).
    le.glowRadius[i] = i % 6 === 0 ? (i % 12 === 0 ? 0.5 : 8 + (i % 90)) : i % 29 === 0 ? NaN : i % 31 === 0 ? -0 : 0;
    le.brightness[i] = i % 5 === 0 ? 0.5 : 1;
    le.glowOffsetY[i] = i % 7 === 0 ? NaN : i % 9 === 0 ? -0 : rl() * 60 - 50;
    le.color[i] = (rl() * 0xffffffff) >>> 0;
    Transform.x[i] = i % 23 === 0 ? -0 : rl() * 4000;
    Transform.y[i] = rl() * 3000;
    // DX-LIGHTOFFSET: an offset on some lights, turned by the light's facing.
    le.offsetX[i] = i % 3 === 0 ? rl() * 40 - 20 : 0;
    le.offsetY[i] = i % 3 === 0 ? rl() * 40 - 20 : 0;
    const facing = rl() * 6.283;
    Transform.rotC[i] = Math.cos(facing);
    Transform.rotS[i] = Math.sin(facing);
    // DX-WORLD3D 1d: a halo rises with its entity (its row's z): on the floor, -0, below it and up to 116 px high.
    Transform.z[i] = i % 4 === 0 ? 0 : i % 7 === 0 ? -0 : (i % 37) * 3.5 - 10;
  }

  // Particles: zenithal (heights above and below the floor, -0, NaN), zenithal and flat, flat, plain; flipped either way;
  // texture 0 (the white circle), an animation, one past the animations.
  const rp = rng(seed ^ 0x9a27);
  const pc = ParticleComponent;
  for (let s = 0; s < POOL; s++) {
    pc.x[s] = rp() * 4000;
    pc.y[s] = rp() * 3000;
    pc.z[s] = s % 13 === 0 ? NaN : s % 9 === 0 ? -0 : s % 5 === 0 ? rp() * 30 : -rp() * 400;
    pc.scaleX[s] = 0.1 + rp() * 2;
    pc.scaleY[s] = 0.1 + rp() * 2;
    pc.flipX[s] = s % 3 === 0 ? 1 : 0;
    pc.flipY[s] = s % 4 === 0 ? 1 : 0;
    pc.rotC[s] = Math.cos(s * 0.9);
    pc.rotS[s] = Math.sin(s * 0.9);
    pc.alpha[s] = rp();
    pc.tint[s] = (rp() * 0xffffff) >>> 0;
    pc.textureId[s] = s % 6 === 0 ? 0 : s % 11 === 0 ? meta.animationFrameStart.length + 5 : 1 + (s % 10);
    pc.viewMode[s] = s % 2 === 0 ? 1 : 0;
    pc.flat[s] = s % 7 === 0 ? 1 : 0;
  }

  // LiquidFun particles: interpolated from a previous position (the first 12 with `interpolate`) or not, a baseAlpha
  // (missing on a second run), texture 0, an animation, one past the animations.
  if (liquidFun) {
    const rf = rng(seed ^ 0x1f1f);
    const lf = worker.liquidFun;
    lf.count[0] = LFN;
    for (let s = 0; s < LFN; s++) {
      lf.x[s] = rf() * 4000;
      lf.y[s] = rf() * 3000;
      lf.scaleX[s] = 0.2 + rf();
      lf.scaleY[s] = 0.2 + rf();
      lf.alpha[s] = rf();
      lf.baseAlpha[s] = s % 5 === 0 ? 1 : rf();
      lf.rotC[s] = Math.cos(s * 0.3);
      lf.rotS[s] = Math.sin(s * 0.3);
      lf.tint[s] = (rf() * 0xffffff) >>> 0;
      lf.textureId[s] = s % 4 === 0 ? 0 : s % 13 === 0 ? meta.animationFrameStart.length + 7 : 1 + (s % 9);
      worker._prevLfX[s] = lf.x[s] + (rf() - 0.5) * 20;
      worker._prevLfY[s] = lf.y[s] + (rf() - 0.5) * 20;
    }
    if (noBaseAlpha) lf.baseAlpha = null;
    worker.interpolatePhysicsPose = interpolate;
    worker._prevLfCount = 12;
    worker._poseAlpha = 0.37;
  }

  // The collector: sprites, decorations and a few rows of other types, poses in the queue (E-98d).
  // With `bullets`, a quarter of the rows are of other types, each type in turn walking the bullet slots, so the
  // bullet and trail rows reach every slot class above.
  const types = [];
  const indices = [];
  let other = 0;
  let pnext = 0;
  let lfnext = 0;
  // E-177: with `keyed`, each sprite an entity of its own, as the emit writes one row an entity (the same draws, so the
  // other rows are the same).
  const unique = keyed ? Array.from({ length: N }, (_, i) => (i * 389) % N) : null;
  let un = 0;
  for (let k = 0; k < count; k++) {
    const pick = r();
    if (pick < (bullets ? 0.55 : 0.62)) {
      const pickEntity = Math.floor(r() * N);
      types.push(0);
      indices.push(keyed ? unique[un++ % N] : pickEntity);
    }
    else if (pick < (bullets ? 0.75 : 0.92)) { types.push(2); indices.push(Math.floor(r() * DECOS)); }
    else if (particles && k % 3 === 1) { types.push(1); indices.push(pnext++ % POOL); }
    else if (liquidFun && k % 3 === 2) { types.push(7); indices.push(lfnext++ % LFN); }
    else if (lights && k % 3 !== 0) { types.push(3); indices.push((k * 7919) % N); }
    else if (bullets) { types.push([1, 3, 4, 5][other % 4]); indices.push((other >> 2) % POOL); other++; }
    else { types.push([1, 3, 4, 5][k % 4]); indices.push(k % POOL); }
  }
  const qViews = () => ({ x: worker.renderQueueX, y: worker.renderQueueY, rc: worker.renderQueueRotC, rs: worker.renderQueueRotS, z: worker.renderQueueZ });
  const q = qViews();
  for (let k = 0; k < count; k++) {
    worker._renderableType[k] = types[k];
    worker._renderableIndex[k] = indices[k];
    worker._renderableY[k] = Math.round(r() * 3000) * 128 + (k % 3 === 0 ? -0 : 0);
    q.x[k] = r() * 4000;
    q.y[k] = r() * 3000;
    q.rc[k] = Math.cos(k);
    q.rs[k] = Math.sin(k);
  }
  const source = worker._fillEmitSource(count, maxItems, worker._renderableY, worker._renderableType, worker._renderableIndex,
    q.x, q.y, q.rc, q.rs, q.z, persist, true, ySort);

  // Everything either side writes, to put back between the two runs.
  const state = [
    worker.entityFrameIndex, worker.entityLastTextureId, SpriteRenderer.boundsHalfW, SpriteRenderer.boundsHalfH,
  ];
  const queueBytes = new Uint8Array(m.buffer, m.layout.queueAByte, computeBufferSize(maxItems));
  const snapshot = () => ({
    queue: queueBytes.slice(),
    state: state.map((a) => a.slice()),
    tiled: new Set(worker._tiledTileColumns),
  });
  const restore = (s) => {
    queueBytes.set(s.queue);
    state.forEach((a, k) => a.set(s.state[k]));
    worker._tiledTileColumns = new Set(s.tiled);
  };

  const b = await bindPreRenderEmit(m.memory, e);
  assert.ok(writeEmitTextures(b, meta), 'the metadata fits the tables');
  return { worker, m, b, source, types, indices, count, maxItems, snapshot, restore, ySort, bullets, lights, particles, liquidFun, interpolate, customLayer, keyed };
}

/** DX-GPUANIM phase 4: preRenderEmit.c half_bits (a positive float's f16 bits, the mantissa truncated; 0 otherwise). */
const HALF_F32 = new Float32Array(1);
const HALF_U32 = new Uint32Array(HALF_F32.buffer);
function halfBits(v) {
  if (!(v > 0)) return 0;
  HALF_F32[0] = v;
  const x = HALF_U32[0];
  const ex = ((x >>> 23) & 0xff) - 127 + 15;
  const m = x & 0x7fffff;
  if (ex >= 31) return 0x7bff;
  if (ex <= 0) return ex < -10 ? 0 : ((m | 0x800000) >>> (14 - ex));
  return (ex << 10) | (m >>> 13);
}

/**
 * DX-GPUANIM phase 4: the record the emit gives sprite row r on a keyed queue with records (sprite_row's rule: an animated
 * sprite of a known clip of more than one frame that does not repeat its texture), as [word 4, word 6], or null. The
 * kernel writes it with a mark only; this is what the statics hold for the row however long it went unmarked.
 */
function recordOf(w, r, on) {
  if (!on || !w.renderQueueAnimWord || w.renderQueueAnimWord.length === 0) return null;
  const idx = w._renderableIndex[r];
  const g = w.proxyToGlobalAnim?.[SpriteRenderer.spritesheetId[idx]]?.[SpriteRenderer.animationState[idx]];
  if (g === undefined || g < 0 || g > 0x7fff || g >= w.animationFrameCount.length) return null;
  if (!SpriteRenderer.isAnimated[idx] || !(w.animationFrameCount[g] > 1)) return null;
  if (w.renderQueueRepeatX[r] !== 0 || w.renderQueueRepeatY[r] !== 0) return null;
  const start = SpriteRenderer.animationStart[idx];
  const word4 = ((start < 0x3fffffff ? start : 0x3fffffff) | (SpriteRenderer.loop[idx] === 1 ? 0x40000000 : 0)) >>> 0;
  const word6 = (0x80000000 | (g << 16) | halfBits(SpriteRenderer.animationRate[idx])) >>> 0;
  return [word4, word6];
}

/**
 * E-177: queue row r's statics as gpuPack.c packs them for an indexed frame (depth 0, a zero after). DX-GPUANIM phase 4:
 * with `records` (the kernel's gpuFrames), a record row's words 4 and 6 are its record.
 */
function rowStatics(w, r, records = false) {
  const f = new Float32Array(12);
  const u = new Uint32Array(f.buffer);
  f[0] = w.renderQueueScaleX[r];
  f[1] = w.renderQueueScaleY[r];
  f[2] = w.renderQueueAnchorX[r];
  f[3] = w.renderQueueAnchorY[r];
  let a = w.renderQueueAlpha[r];
  if (!(a >= 0)) a = 0;
  else if (a > 1) a = 1;
  u[5] = ((((a * 255 + 0.5) | 0) & 255) << 24 | (w.renderQueueTint[r] & 0xffffff)) >>> 0;
  // DX-GPUANIM phase 4: a record row's words 4 and 6 are its animation record (the keyed pack's record_words).
  const record = recordOf(w, r, records);
  if (record !== null) {
    u[4] = record[0];
    u[6] = record[1];
  } else {
    f[6] = w.renderQueueTextureId[r];
  }
  f[7] = w.renderQueueTileMulX ? w.renderQueueTileMulX[r] : 0;
  f[8] = w.renderQueueTileMulY ? w.renderQueueTileMulY[r] : 0;
  f[9] = (w.renderQueueTileOffsetU ? w.renderQueueTileOffsetU[r] : 0) * (1 / 65535);
  f[10] = (w.renderQueueTileOffsetV ? w.renderQueueTileOffsetV[r] : 0) * (1 / 65535);
  return u;
}

/**
 * E-312: the kernel's column table for the next queue frame, Pixi having drawn the frame before (keyed frames v2: a key
 * is marked for a change after the frame Pixi last drew keyed; the first frame marks every key).
 */
function writeEmitColumnsNext(b, ...rest) {
  b.testKeyFrame = (b.testKeyFrame | 0) + 1;
  setEmitKeyFrames(b, b.testKeyFrame, b.testKeyFrame - 1);
  return writeEmitColumns(b, ...rest);
}

/** E-177: the bit of a sprite's key that says its statics changed since the emit before (preRenderEmit.c KEY_CHANGED). */
const KEY_CHANGED = 0x80000000;
/** E-189: with KEY_CHANGED, the bit that says the texture alone changed (preRenderEmit.c KEY_TEX_ONLY). */
const KEY_TEX_ONLY = 0x40000000;
const KEY_FLAGS = (KEY_CHANGED | KEY_TEX_ONLY) >>> 0;
const TEX_WORD = 6;

/**
 * E-177: Pixi's statics texture as the keys build it: a sprite row whose key carries the changed bit sends its statics to
 * its entity's row (E-189: its texture word alone when the key also carries KEY_TEX_ONLY). After every frame each drawn
 * sprite's key is its entity, and its entity's row holds the row's statics, marked or not: a row marked for its texture
 * alone whose other statics moved shows here. `st.tex` carries the texture between frames.
 */
function checkKeys(k, n, label, st) {
  const w = k.worker;
  // DX-GPUANIM phase 4: whether this queue carries records (the kernel binding's gpuFrames).
  const records = !!(k.b && k.b.gpuFrames);
  const keys = w.renderQueueKey;
  let sprites = 0;
  let marked = 0;
  let texOnly = 0;
  for (let r = 0; r < n; r++) {
    if (w._renderableType[r] !== 0) continue;
    sprites++;
    const raw = keys[r];
    const e = (raw & ~KEY_FLAGS) >>> 0;
    if (e !== w._renderableIndex[r]) assert.fail(`${label}: row ${r}'s key ${raw} is not its entity ${w._renderableIndex[r]}`);
    if ((raw & KEY_TEX_ONLY) !== 0 && raw < KEY_CHANGED) assert.fail(`${label}: row ${r}'s texture-only bit without the changed one`);
    // DX-GPUANIM phase 4: a record shows, on the GPU, the frame the CPU picked at the queue frame's clock; a marked row
    // carries it in the queue (the record words the kernel wrote), an unmarked one leaves its slot as it was.
    const record = recordOf(w, r, records);
    if (record !== null) {
      st.records = (st.records | 0) + 1;
      const tex = animRecordTexture(record[0], record[1], w._clockNow, w.animationFrameStart, w.animationFrameCount);
      if (tex !== w.renderQueueTextureId[r]) {
        assert.fail(`${label}: row ${r}'s record shows texture ${tex}, the CPU picked ${w.renderQueueTextureId[r]}`);
      }
    }
    if (raw >= KEY_CHANGED && records) {
      const qw = [w.renderQueueAnimStart[r], w.renderQueueAnimWord[r]];
      const want = record ?? [0, 0];
      if (qw[0] !== want[0] || qw[1] !== want[1]) {
        assert.fail(`${label}: marked row ${r}'s record words ${qw} in the queue, not ${want}`);
      }
    }
    if (raw >= KEY_CHANGED) {
      if ((raw & KEY_TEX_ONLY) !== 0) {
        const words = rowStatics(w, r, records);
        st.tex[e * 12 + TEX_WORD] = words[TEX_WORD];
        st.tex[e * 12 + 4] = words[4];
        texOnly++;
      } else {
        st.tex.set(rowStatics(w, r, records), e * 12);
      }
      marked++;
    }
  }
  for (let r = 0; r < n; r++) {
    if (w._renderableType[r] !== 0) continue;
    const e = (keys[r] & ~KEY_FLAGS) >>> 0;
    const want = rowStatics(w, r, records);
    for (let j = 0; j < 12; j++) {
      if (st.tex[e * 12 + j] !== want[j]) {
        assert.fail(`${label}: row ${r}'s entity ${e} (${keys[r] >= KEY_CHANGED ? 'marked' : 'not marked'}), statics word ${j}: ${st.tex[e * 12 + j]} vs ${want[j]}`);
      }
    }
  }
  return { sprites, marked, texOnly };
}

/** The queue columns a row has. */
const ROW_COLUMNS = [
  'renderQueueX', 'renderQueueY', 'renderQueueScaleX', 'renderQueueScaleY', 'renderQueueRotC', 'renderQueueRotS',
  'renderQueueAlpha', 'renderQueueTint', 'renderQueueTextureId', 'renderQueueAnchorX', 'renderQueueAnchorY',
  'renderQueueType', 'renderQueueSortKey', 'renderQueueRepeatX', 'renderQueueRepeatY', 'renderQueueTileMode',
  'renderQueueTileOffsetU', 'renderQueueTileOffsetV', 'renderQueueTileMulX', 'renderQueueTileMulY',
  'renderQueueShadowH', 'renderQueueShadowOffX', 'renderQueueShadowOffY', 'renderQueueZ',
];

function hex(bytes, at, n) {
  return [...bytes.subarray(at, at + n)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Both sides wrote a NaN in the float word at byte `at`. A zenithal particle's NaN height gives a NaN alpha: V8's
 * Math.min and Math.max make the CPU's own NaN for it (sign set on x64, clear on ARM), the kernel keeps its input's. A NaN
 * is a NaN whatever its bits (v0.17's measure:all of world3d: these tests failed on Linux and Windows ARM).
 */
function bothNaN(a, b, at) {
  const nan = (bytes) => Number.isNaN(new DataView(bytes.buffer, bytes.byteOffset + at, 4).getFloat32(0, true));
  return nan(a) && nan(b);
}

/** `queue` (a snapshot from queueAByte `qa`) with every NaN of its float row columns as one NaN (bothNaN's why). */
function oneNaN(queue, worker, qa) {
  const d = new DataView(queue.buffer, queue.byteOffset, queue.byteLength);
  for (const c of ROW_COLUMNS) {
    const v = worker[c];
    if (!(v instanceof Float32Array)) continue;
    const from = Math.max(0, v.byteOffset - qa);
    const to = Math.min(queue.byteLength, v.byteOffset - qa + v.byteLength);
    for (let at = from; at + 4 <= to; at += 4) if (Number.isNaN(d.getFloat32(at, true))) d.setUint32(at, 0x7fc00000, true);
  }
  return queue;
}

async function runCase(t, opts) {
  const k = await setup(opts);
  const { worker, b, source, types, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  /** The rows the kernel writes: sprites and decorations, and (W4d) bullets and trails with their component in the memory. */
  const ours = (type) => type === 0 || type === 2 || (k.bullets && (type === 4 || type === 5)) || (k.lights && type === 3)
    || (k.particles && type === 1) || (k.liquidFun && type === 7);
  if (k.liquidFun) {
    // The LiquidFun rows reach every case the kernel copies.
    const seen = new Set();
    for (let r = 0; r < n; r++) {
      if (types[r] !== 7) continue;
      const s = k.indices[r];
      seen.add(k.interpolate && s < 12 ? 'interpolated' : 'at its position');
      seen.add(s % 4 === 0 ? 'white' : s % 13 === 0 ? 'no texture' : 'texture');
    }
    const expected = ['at its position', 'no texture', 'texture', 'white', ...(k.interpolate ? ['interpolated'] : [])];
    assert.deepEqual([...seen].sort(), expected.sort());
  }
  if (k.particles) {
    // The particle rows reach every branch the kernel copies.
    const seen = new Set();
    for (let r = 0; r < n; r++) {
      if (types[r] !== 1) continue;
      const s = k.indices[r];
      const zen = s % 2 === 0;
      const flat = s % 7 === 0;
      seen.add(zen && !flat ? 'zenithal' : zen ? 'zenithal flat' : flat ? 'flat' : 'plain');
      seen.add(s % 6 === 0 ? 'white' : s % 11 === 0 ? 'no texture' : 'texture');
      if (s % 3 === 0 && s % 4 === 0) seen.add('flipped both');
    }
    assert.deepEqual([...seen].sort(), ['flat', 'flipped both', 'no texture', 'plain', 'texture', 'white', 'zenithal', 'zenithal flat']);
  }
  if (k.lights) {
    // The glow rows reach every case the kernel copies.
    const seen = new Set();
    for (let r = 0; r < n; r++) {
      if (types[r] !== 3) continue;
      const i = k.indices[r];
      const glow = [0, 0.5, 1, 0.5][i % 4];
      if (i % 11 === 0 || i % 17 === 0 || i % 19 === 0 || glow === 0) seen.add('no scale or no glow');
      else if (i % 13 === 0) seen.add('too faint');
      else seen.add(i % 7 === 0 ? 'drawn, NaN offset' : i % 9 === 0 ? 'drawn, -0 offset' : 'drawn');
    }
    assert.deepEqual([...seen].sort(), ['drawn', 'drawn, -0 offset', 'drawn, NaN offset', 'no scale or no glow', 'too faint']);
    // DX-GLOWRADIUS: some of them carry their own radius, one of those under 1 px.
    const own = new Set();
    for (let r = 0; r < n; r++) {
      if (types[r] !== 3) continue;
      const radius = LightEmitter.glowRadius[k.indices[r]];
      if (radius > 0) own.add(radius < 1 ? 'under 1 px' : 'own radius');
    }
    assert.deepEqual([...own].sort(), ['own radius', 'under 1 px']);
  }
  if (k.bullets) {
    // The bullet and trail rows reach every case the kernel copies (setup's bullet slots).
    const seen = new Set();
    for (let r = 0; r < n; r++) {
      const type = types[r];
      if (type !== 4 && type !== 5) continue;
      const slot = k.indices[r];
      if (slot % 7 === 0) seen.add(`${type} inactive`);
      else if (type === 4) seen.add(slot % 17 === 0 ? '4 no texture' : '4 drawn');
      else if (slot % 13 === 0) seen.add('5 -0 dx');
      else seen.add(slot % 5 === 0 || slot % 6 === 0 ? '5 too short' : '5 drawn');
    }
    assert.deepEqual([...seen].sort(), ['4 drawn', '4 inactive', '4 no texture', '5 -0 dx', '5 drawn', '5 inactive', '5 too short']);
  }
  const start = k.snapshot();

  // The JS: 30 frames, the queue and the state after each, the warnings it made. The worker
  // bound the kernel at init; unbound, emitSpriteQueue is the JS loop.
  worker._emitWasm = null;
  const jsFrames = [];
  const warns = [];
  const realWarn = worker._warnMissingTexture;
  worker._warnMissingTexture = (key) => warns.push(key);
  for (let f = 0; f < FRAMES; f++) {
    warns.length = 0;
    worker._clockNow = clockAt(f);
    const written = worker.emitSpriteQueue(DT, source);
    assert.equal(written, n);
    // The kernel's warnings: not the builtin lookups, nor a bullet's when the bullet rows are left to the JS.
    const kernelWarn = (w) => !w.startsWith('name:') && (k.bullets || !w.startsWith('frameStart:bullet:'))
      && (k.particles || !w.startsWith('frameStart:particle:')) && (k.liquidFun || !w.startsWith('frameStart:liquidFun:'));
    jsFrames.push({ snap: k.snapshot(), warns: warns.filter(kernelWarn).sort() });
  }
  worker._warnMissingTexture = realWarn;

  // The kernel from the same start. Rows of other types hold a marker it must not change.
  k.restore(start);
  const marker = 0x5a;
  for (let r = 0; r < n; r++) {
    if (ours(types[r])) continue;
    for (const c of ROW_COLUMNS) {
      const v = worker[c];
      if (v) new Uint8Array(v.buffer, v.byteOffset + r * v.BYTES_PER_ELEMENT, v.BYTES_PER_ELEMENT).fill(marker);
    }
  }
  // L1: the regions the kernel must never write hold a canary through every frame.
  const L = k.m.layout;
  const queueSize = computeBufferSize(maxItems);
  const untouched = [
    ['guard', 0, L.queueAByte],
    ['queueB', L.queueBByte, queueSize],
    ['gpu queues and the pack scratch', L.gpuAByte, L.emit.spriteRendererByte - L.gpuAByte],
  ].map(([name, at, bytes]) => [name, new Uint8Array(k.m.buffer, at, bytes)]);
  for (const [, bytes] of untouched) bytes.fill(0xa5);
  const results = b.results;
  // E-177: Pixi's statics texture as the keys build it (empty at first), every sprite flagged at first as a spawn leaves
  // it (keyedDirty); the main queue's source (persist marks it) binds the key column and the flags.
  const keySt = { tex: new Uint32Array(N * 12) };
  const keyMarks = [];
  const kernelSource = k.keyed ? { ...source, persist: true } : source;
  if (k.keyed) SpriteRenderer.keyedDirty.fill(1);
  for (let f = 0; f < FRAMES; f++) {
    worker._clockNow = clockAt(f);
    assert.ok(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource), 'every column is in the memory');
    assert.equal(writeEmitBulletColumns(b, BulletComponent, worker._resolveBuiltinTextureId('_bulletTrail')), k.bullets, 'the bullet columns');
    assert.equal(writeEmitGlowColumns(b, LightEmitter, Transform, worker._resolveBuiltinTextureId('_lightHalo')), k.lights, 'the glow columns');
    assert.equal(writeEmitParticleColumns(b, ParticleComponent, worker._resolveBuiltinTextureId('_whiteCircle'),
      worker.zenithalMaxHeight, worker.zenithalScaleFactor, worker.zenithalAlphaFade), k.particles, 'the particle columns');
    const lfPrev = worker.interpolatePhysicsPose && worker._prevLfX ? worker._prevLfCount : 0;
    assert.equal(writeEmitLiquidFunColumns(b, worker.liquidFun, worker._prevLfX, worker._prevLfY, lfPrev, worker._poseAlpha,
      worker._resolveBuiltinTextureId('_whiteCircle')), k.liquidFun, 'the LiquidFun columns');
    const tilesDirty = worker.renderQueueTileMode !== null && (worker._faces || worker._tiledTileColumns.has(worker.renderQueueTileMode));
    const flags = EMIT_SORT_KEY | (k.ySort ? EMIT_Y_SORT : 0) | (tilesDirty ? EMIT_TILES_DIRTY : 0) | EMIT_BOUNDS;
    const written = b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, worker._decorationZoomAlpha, worker._zBand);
    assert.notEqual(written, EMIT_DECLINED);
    assert.equal(written, n, `frame ${f}: rows written`);
    if (worker._faces) {
      // The face in the row, from the component: the JS side mirrors the kernel, so the two could be wrong together.
      let faces = 0;
      for (let r = 0; r < n; r++) {
        if (worker._renderableType[r] !== 2) continue;
        const d = worker._renderableIndex[r];
        assert.equal(worker.renderQueueTileOffsetU[r], DecorationComponent.faceOct[d], `frame ${f} row ${r}: the normal`);
        // N-450: with feet, one that is no face carries its foot instead (below).
        if (!worker._depthFeet || DecorationComponent.faceOct[d] !== 0) {
          assert.equal(worker.renderQueueTileOffsetV[r], DecorationComponent.faceZ[d], `frame ${f} row ${r}: the height`);
        }
        if (DecorationComponent.faceOct[d] !== 0) faces++;
      }
      assert.ok(faces > 50, `frame ${f}: ${faces} faces drawn`);
    }
    if (worker._depthFeet) {
      // N-450: one that is no face carries its depth foot code in V (U 0), whatever its slot's height says.
      let codes = 0;
      for (let r = 0; r < n; r++) {
        if (worker._renderableType[r] !== 2) continue;
        const d = worker._renderableIndex[r];
        const oct = worker._faces ? DecorationComponent.faceOct[d] : 0;
        assert.equal(worker.renderQueueTileOffsetU[r], oct, `frame ${f} row ${r}: the normal`);
        const v = oct !== 0 ? DecorationComponent.faceZ[d] : depthFootCode(DecorationComponent.depthFootDy[d]);
        assert.equal(worker.renderQueueTileOffsetV[r], v, `frame ${f} row ${r}: the height or the foot`);
        if (oct === 0 && v !== 0) codes++;
      }
      assert.ok(codes > 50, `frame ${f}: ${codes} feet drawn`);
    }
    if (results[2] && worker.renderQueueTileMode !== null) worker._tiledTileColumns.add(worker.renderQueueTileMode);
    if (k.keyed) keyMarks.push(checkKeys(k, n, `frame ${f}`, keySt));
    const js = jsFrames[f];
    // State: every entity, every frame.
    const now = k.snapshot();
    for (let s = 0; s < now.state.length; s++) {
      assert.deepEqual(Buffer.from(now.state[s].buffer, now.state[s].byteOffset, now.state[s].byteLength),
        Buffer.from(js.snap.state[s].buffer, js.snap.state[s].byteOffset, js.snap.state[s].byteLength), `frame ${f}: state ${s}`);
    }
    // Rows: sprites and decorations equal to the JS's, bit for bit; the others untouched and listed.
    // [collector row, queue row] pairs: the same row without an Adobe root.
    const foreign = [];
    for (let r = 0; r < results[3]; r++) foreign.push([b.u32[b.foreignAt + 2 * r], b.u32[b.foreignAt + 2 * r + 1]]);
    const expectForeign = [];
    for (let r = 0; r < n; r++) if (!ours(types[r])) expectForeign.push([r, r]);
    assert.deepEqual(foreign, expectForeign, `frame ${f}: the rows left to the JS`);
    const qa = k.m.layout.queueAByte;
    for (let r = 0; r < n; r++) {
      const mine = ours(types[r]);
      for (const c of ROW_COLUMNS) {
        const v = worker[c];
        if (!v) continue;
        const bpe = v.BYTES_PER_ELEMENT;
        const at = v.byteOffset - qa + r * bpe;
        if (mine && v instanceof Float32Array && bothNaN(now.queue, js.snap.queue, at)) continue;
        for (let x = 0; x < bpe; x++) {
          const got = now.queue[at + x];
          if (mine && got !== js.snap.queue[at + x]) {
            assert.fail(`frame ${f} row ${r} (type ${types[r]}) ${c}: ${hex(now.queue, at, bpe)}, the JS wrote ${hex(js.snap.queue, at, bpe)}`);
          }
          if (!mine && got !== marker) assert.fail(`frame ${f} row ${r} (type ${types[r]}) ${c} was written`);
        }
      }
    }
    // Warnings: the JS's, from the kernel's list.
    const kWarns = [];
    for (let r = 0; r < results[1]; r++) {
      const idx = b.u32[b.warnsAt + 2 * r];
      const kind = b.u32[b.warnsAt + 2 * r + 1];
      kWarns.push(warnKey(worker, idx, kind));
    }
    assert.deepEqual(kWarns.sort(), js.warns, `frame ${f}: warnings`);
  }
  for (const [name, bytes] of untouched) {
    const at = bytes.findIndex((x) => x !== 0xa5);
    assert.equal(at, -1, `the kernel wrote ${name} (byte ${at})`);
  }
  t.diagnostic(`${n} rows, ${jsFrames[0].warns.length} warnings a frame`);
  if (k.keyed) {
    // The first frame marks every sprite (every flag set); after it, the ones whose frame or texture moved and the
    // repeating ones.
    assert.equal(keyMarks[0].marked, keyMarks[0].sprites, 'the first frame marks every sprite');
    assert.ok(keyMarks.slice(1).some((x) => x.marked > 0), 'later frames mark the animated sprites');
    assert.ok(keyMarks.slice(1).every((x) => x.marked < x.sprites), 'later frames mark fewer than all');
    // E-189: an animation's step changes the texture alone, and goes up as such; DX-GPUANIM phase 4: unless the row
    // carries its animation record, whose frame the GPU picks (its step marks nothing; checkKeys checks the record shows
    // the CPU's frame).
    assert.ok(keyMarks.slice(1).some((x) => x.texOnly > 0) || keySt.records > 0, 'later frames mark sprites for their texture alone, or carry records');
    assert.ok(keySt.records > 0, 'the keyed queue carries animation records');
    t.diagnostic(`marked a frame: ${keyMarks.map((x) => `${x.marked} (${x.texOnly} texture alone)`).join(' ')}`);
  }
}

/** The key the JS warns under, for a kernel warning. */
function warnKey(worker, idx, kind) {
  if (kind === EMIT_WARN_NO_ANIM) return `sprite:${SpriteRenderer.spritesheetId[idx]}:${SpriteRenderer.animationState[idx]}`;
  if (kind === EMIT_WARN_NO_START) {
    const g = worker.proxyToGlobalAnim[SpriteRenderer.spritesheetId[idx]][SpriteRenderer.animationState[idx]];
    return `animStart:${g}`;
  }
  if (kind === EMIT_WARN_DECO_START) return `frameStart:decoration:${DecorationComponent.textureId[idx]}`;
  if (kind === EMIT_WARN_BULLET_START) return `frameStart:bullet:${BulletComponent.textureId[idx]}`;
  if (kind === EMIT_WARN_PARTICLE_START) return `frameStart:particle:${ParticleComponent.textureId[idx]}`;
  if (kind === EMIT_WARN_LF_START) return `frameStart:liquidFun:${worker.liquidFun.textureId[idx]}`;
  return `kind ${kind}`;
}

test('the emit kernel writes what emitSpriteQueue writes, Y-sorted', async (t) => {
  await runCase(t, { ySort: true });
});

test('the emit kernel writes what emitSpriteQueue writes, without Y-sort', async (t) => {
  await runCase(t, { ySort: false, seed: 0xbeef });
});

test('DX-FACES: a decoration\'s row carries its face in the tile offsets, and a sprite\'s row stays untiled', async (t) => {
  await runCase(t, { ySort: true, faces: true });
});

test('N-450: a decoration that is no face carries its depth foot code in V where the camera may draw pixel depth', async (t) => {
  await runCase(t, { ySort: true, faces: true, feet: true, seed: 0x450 });
  await runCase(t, { ySort: true, feet: true, seed: 0x451 });
});

test("E-177: the emit marks a sprite's key when its statics changed since the emit before", async (t) => {
  await runCase(t, { ySort: true, keyed: true });
});

// E-312, keyed frames v2: Pixi takes the newest queue, so it may not draw a queue frame. The next emit, told the frame
// Pixi last drew keyed, marks every change after it: Pixi's texture, built from the frames it drew alone, holds every
// row's statics (checkKeys), the changes of the frame it skipped included, statics and animation steps alike.
test('E-312: after a queue frame Pixi did not draw, the next emit marks the changes of both', async () => {
  const k = await setup({ ySort: true, keyed: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  SpriteRenderer.keyedDirty.fill(1);
  const st = { tex: new Uint32Array(N * 12) };
  const emitAt = (frame, since) => {
    w._clockNow = clockAt(frame);
    setEmitKeyFrames(b, frame, since);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
  };
  emitAt(1, 0);
  const first = checkKeys(k, n, 'frame 1', st);
  assert.equal(first.marked, first.sprites, 'the first frame marks every sprite');
  // Frame 2: a few sprites in the queue change a static (a setter flags them); Pixi does not draw it.
  const changed = [];
  for (let r = 0; r < n && changed.length < 20; r += 7) {
    // A repeating sprite is marked every frame (E-189): left out.
    if (w._renderableType[r] !== 0 || w.renderQueueRepeatX[r] !== 0 || w.renderQueueRepeatY[r] !== 0) continue;
    const e = w._renderableIndex[r];
    SpriteRenderer.scaleX[e] *= 1.25;
    SpriteRenderer.keyedDirty[e] = 1;
    changed.push(e);
  }
  assert.equal(changed.length, 20);
  emitAt(2, 1);
  // Frame 3, told Pixi last drew frame 1: the changes of frame 2 marked again, with frame 3's.
  emitAt(3, 1);
  const third = checkKeys(k, n, 'frame 3 after frame 2 skipped', st);
  assert.ok(third.marked >= changed.length, `the skipped frame's changes marked (${third.marked})`);
  // Frame 4, Pixi having drawn frame 3: frame 2's changes are not marked again.
  emitAt(4, 3);
  const keys = w.renderQueueKey;
  for (let r = 0; r < n; r++) {
    if (w._renderableType[r] !== 0 || !changed.includes(w._renderableIndex[r])) continue;
    if (keys[r] >= KEY_CHANGED && (keys[r] & KEY_TEX_ONLY) === 0) assert.fail(`row ${r}: drawn since, marked again`);
  }
  checkKeys(k, n, 'frame 4', st);
});

// E-312 step 2: told nothing reads them (K_SKIP), the emit leaves an unmarked keyed sprite row's tint and anchor
// unwritten and writes everything else; a marked row (a change after K_SINCE, a repeating sprite) gets them all. Pixi's
// texture, built from the marked rows alone, still holds every row's statics the frame after. Alpha and scale go on
// every row, marked or not: the keyed casters' scan (a frame's mirror from the scale's sign) and the opaque pass (alpha,
// cover) read them by queue row, which holds another sprite from one frame to the next (Predator ?light3d=1: a mirrored
// tree's sun shadow drawn unmirrored every other frame, from the scale the other sprite left in that buffer's row).
test('E-312 step 2: with K_SKIP the emit writes tint and anchor of marked keyed rows only, alpha and scale of every row', async () => {
  const k = await setup({ ySort: true, keyed: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  SpriteRenderer.keyedDirty.fill(1);
  const st = { tex: new Uint32Array(N * 12) };
  const emitAt = (frame, since, skip) => {
    w._clockNow = clockAt(frame);
    setEmitKeyFrames(b, frame, since, skip);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
  };
  // The first frame (K_SINCE 0) marks every row, so it skips none even when told to.
  const skipped = ['renderQueueTint', 'renderQueueAnchorX', 'renderQueueAnchorY'];
  const everyRow = [['renderQueueAlpha', 'alpha'], ['renderQueueScaleX', 'scaleX'], ['renderQueueScaleY', 'scaleY']];
  const scramble = () => {
    for (const c of skipped) w[c].fill(c === 'renderQueueTint' ? 0xdeadbeef : -12345.5, 0, n);
    for (const [c] of everyRow) w[c].fill(-12345.5, 0, n);
  };
  scramble();
  emitAt(1, 0, true);
  const first = checkKeys(k, n, 'frame 1', st);
  assert.equal(first.marked, first.sprites);
  // Frame 2: a few sprites change a static; Pixi drew frame 1.
  const changed = new Set();
  for (let r = 0; r < n && changed.size < 20; r += 7) {
    if (w._renderableType[r] !== 0 || w.renderQueueRepeatX[r] !== 0 || w.renderQueueRepeatY[r] !== 0) continue;
    const e = w._renderableIndex[r];
    SpriteRenderer.alpha[e] *= 0.5;
    SpriteRenderer.keyedDirty[e] = 1;
    changed.add(e);
  }
  scramble();
  const xBefore = Float32Array.from(w.renderQueueX.subarray(0, n));
  emitAt(2, 1, true);
  const keys = w.renderQueueKey;
  let kept = 0;
  let written = 0;
  for (let r = 0; r < n; r++) {
    if (w._renderableType[r] !== 0) continue;
    const e = (keys[r] & ~KEY_FLAGS) >>> 0;
    const full = keys[r] >= KEY_CHANGED && (keys[r] & KEY_TEX_ONLY) === 0;
    const repeating = w.renderQueueRepeatX[r] !== 0 || w.renderQueueRepeatY[r] !== 0;
    if (changed.has(e) || repeating) assert.ok(full, `row ${r}: changed or repeating, marked`);
    const untouched = w.renderQueueTint[r] === 0xdeadbeef && w.renderQueueAnchorX[r] === -12345.5;
    for (const [c, column] of everyRow) {
      assert.equal(w[c][r], Math.fround(SpriteRenderer[column][e]), `row ${r}: ${c} written, marked or not`);
    }
    if (full) {
      assert.ok(!untouched, `row ${r}: marked, its statics written`);
      assert.equal(w.renderQueueAlpha[r], SpriteRenderer.alpha[e], `row ${r}: its alpha`);
      st.tex.set(rowStatics(w, r, !!b.gpuFrames), e * 12);
      written++;
    } else {
      for (const c of skipped) {
        const want = c === 'renderQueueTint' ? 0xdeadbeef : -12345.5;
        if (w[c][r] !== want) assert.fail(`row ${r}: unmarked, ${c} written`);
      }
      if ((keys[r] & KEY_TEX_ONLY) !== 0) {
        const words = rowStatics(w, r, !!b.gpuFrames);
        st.tex[e * 12 + 4] = words[4];
        st.tex[e * 12 + TEX_WORD] = words[TEX_WORD];
      }
      kept++;
    }
  }
  assert.ok(written >= changed.size && kept > n / 2, `${written} rows written, ${kept} left`);
  assert.ok(w.renderQueueX.subarray(0, n).some((x, r) => x !== xBefore[r]) || n > 0, 'the poses written');
  // Frame 3, not told to skip: every row written, and Pixi's texture (frames 1 to 3's marks) holds them all.
  emitAt(3, 2, false);
  checkKeys(k, n, 'frame 3', st);
});

// N-238: a mark a sprite took in a queue frame Pixi never drew keyed (it took a newer one, or drew that one split) was lost
// when the sprite was out of view in the frame Pixi then drew keyed: K_SINCE passed its change frame, so the frame it came
// back in left it unmarked, and Pixi drew it from a statics row never written (its first frame in view was the skipped
// one) or an old one (its change was). Predator: Pixi's first keyed frame was queue frame 2, whose camera had jumped away
// from frame 1's, so the trees, lamps and rocks first seen in frame 1 and back in view from frame 3 on were drawn from
// rows of zeros (scale 0). The emit marks a sprite entering the view (missing from the queue frame before) as changed,
// once; a persist frame misses on one, so the full emit writes the statics the mark sends.
test('N-238: a sprite out of view in the frame Pixi drew keyed is marked as it comes back', async () => {
  const k = await setup({ ySort: true, keyed: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  const cIndex = w._renderableIndex;
  SpriteRenderer.keyedDirty.fill(1);
  const st = { tex: new Uint32Array(N * 12) };
  const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
  const emitAt = (frame, since) => {
    w._clockNow = clockAt(frame);
    setEmitKeyFrames(b, frame, since);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
  };
  const plain = (e) => SpriteRenderer.repeatX[e] === 0 && SpriteRenderer.repeatY[e] === 0;
  // 40 rows of sprites that do not repeat (a repeating one is marked every frame), and entities never in the queue to
  // stand in for theirs while they are out of view.
  const inQueue = new Set();
  const rows = [];
  for (let r = 0; r < n; r++) {
    if (w._renderableType[r] !== 0) continue;
    inQueue.add(cIndex[r]);
    if (rows.length < 40 && r % 3 === 0 && plain(cIndex[r])) rows.push(r);
  }
  const spare = [];
  for (let e = 0; e < N; e++) if (!inQueue.has(e) && plain(e)) spare.push(e);
  assert.ok(rows.length === 40 && spare.length >= 61, `${rows.length} rows, ${spare.length} spare entities`);
  const own = rows.map((r) => cIndex[r]);
  const hold = (list) => rows.forEach((r, j) => { cIndex[r] = list[j]; });
  const fullMarks = () => {
    const out = new Set();
    for (let r = 0; r < n; r++) {
      const raw = w.renderQueueKey[r];
      if (w._renderableType[r] === 0 && raw >= KEY_CHANGED && (raw & KEY_TEX_ONLY) === 0) out.add(cIndex[r]);
    }
    return out;
  };
  // Frame 1, which Pixi does not draw (the scene's first: every row marked, every flag taken): all 40 in view.
  hold(own);
  emitAt(1, 0);
  // Frame 2, drawn keyed (still marking every row): the first 20 out of view (stand-ins hold their rows).
  hold([...spare.slice(0, 20), ...own.slice(20)]);
  emitAt(2, 0);
  checkKeys(k, n, 'frame 2', st);
  // Frame 3, which Pixi does not draw: the last 20 change a static.
  for (const e of own.slice(20)) {
    SpriteRenderer.scaleX[e] *= 1.25;
    SpriteRenderer.keyedDirty[e] = 1;
  }
  emitAt(3, 2);
  // Frame 4, drawn keyed: all 40 out of view.
  hold(spare.slice(20, 60));
  emitAt(4, 2);
  checkKeys(k, n, 'frame 4, all 40 out of view', st);
  // Frame 5: back in view, marked (the first 20's statics never sent, the last 20's sent before frame 3), so Pixi's
  // texture holds them.
  hold(own);
  emitAt(5, 4);
  const marks = fullMarks();
  for (const e of own) assert.ok(marks.has(e), `entity ${e}: back in view, marked`);
  for (const e of marks) assert.ok(own.includes(e) || !plain(e), `entity ${e}: marked, but neither back in view nor repeating`);
  checkKeys(k, n, 'frame 5, all 40 back in view', st);
  // Frame 6: marked once.
  emitAt(6, 5);
  const again = fullMarks();
  for (const e of own) assert.ok(!again.has(e), `entity ${e}: not marked again`);
  checkKeys(k, n, 'frame 6', st);

  // A persist frame: buffer 0 and buffer 1 hold their rows (each frame's full emit and its remember), then buffer 0's
  // rows again with a sprite that was out of view in buffer 1's frame: a miss (a hit would leave it unmarked).
  const persistAt = (frame, buf) => {
    w._clockNow = clockAt(frame);
    w._queueBuf = buf;
    w._setWriteBuffer(buf);
    setEmitKeyFrames(b, frame, frame - 1);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    assert.ok(writePersistColumns(b, w, SpriteRenderer, buf));
    const got = b.persistFrame(b.tableByte, count, maxItems, flags, DT / 1000, w._zBand);
    if (got === EMIT_PERSIST_MISS) {
      b.persistTakeDirty(b.tableByte, count, maxItems);
      assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
      b.persistRemember(b.tableByte, count, maxItems);
    }
    return got;
  };
  persistAt(7, 0);
  cIndex[rows[0]] = spare[60];
  persistAt(8, 1);
  cIndex[rows[0]] = own[0];
  assert.equal(persistAt(9, 0), EMIT_PERSIST_MISS, 'buffer 0\'s rows, a sprite among them out of view in the frame before');
  assert.equal(fullMarks().has(own[0]), true, 'the full emit marks it');
  persistAt(10, 1);
  assert.notEqual(persistAt(11, 0), EMIT_PERSIST_MISS, 'buffer 0\'s rows, every sprite in view in the frame before');
});

// N-238, the keys by slot and by index: a keyed decoration slot first in view in a frame Pixi skipped, and a LiquidFun
// particle whose statics changed there, out of view in the frame Pixi then drew keyed, are marked as they come back.
test('N-238: a decoration slot or LiquidFun particle out of view in the frame Pixi drew keyed is marked as it comes back', async () => {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, liquidFun: true, keyedLiquidFun: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  const lf = w.liquidFun;
  const white = w._resolveBuiltinTextureId('_whiteCircle');
  const cType = w._renderableType;
  const cIndex = w._renderableIndex;
  SpriteRenderer.keyedDirty.fill(1);
  // Pixi's statics texture for the decoration and LiquidFun keys, as the marked rows of the frames it draws leave it.
  const copy = new Uint32Array((DECOS + LFN) * 12);
  const ours = (r) => cType[r] === 2 || cType[r] === 7;
  const keyOf = (r) => (cType[r] === 2 ? cIndex[r] : DECOS + cIndex[r]);
  const emitAt = (frame, since, drawn) => {
    w._clockNow = clockAt(frame);
    setEmitKeyFrames(b, frame, since);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    assert.ok(writeEmitLiquidFunColumns(b, lf, w._prevLfX, w._prevLfY, 0, w._poseAlpha, white));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    const marked = new Set();
    for (let r = 0; drawn && r < n; r++) {
      if (!ours(r) || w.renderQueueKey[r] < KEY_CHANGED) continue;
      copy.set(rowStatics(w, r, !!b.gpuFrames), keyOf(r) * 12);
      marked.add(keyOf(r));
    }
    for (let r = 0; drawn && r < n; r++) {
      if (!ours(r)) continue;
      const want = rowStatics(w, r, !!b.gpuFrames);
      for (let j = 0; j < 12; j++) {
        if (copy[keyOf(r) * 12 + j] !== want[j]) {
          assert.fail(`frame ${frame}: row ${r}'s ${cType[r] === 2 ? 'decoration' : 'particle'} ${cIndex[r]}, statics word ${j}: ${copy[keyOf(r) * 12 + j]} vs ${want[j]}`);
        }
      }
    }
    return marked;
  };
  // Ten decoration rows, and slots in no row to hold them: ten stand-ins, and ten first in view in the skipped frame.
  const decoRows = [];
  const used = new Set();
  for (let r = 0; r < n; r++) {
    if (cType[r] !== 2) continue;
    used.add(cIndex[r]);
    if (decoRows.length < 10 && r % 2 === 0) decoRows.push(r);
  }
  const spareSlots = [];
  for (let d = 0; d < DECOS; d++) if (!used.has(d)) spareSlots.push(d);
  assert.ok(decoRows.length === 10 && spareSlots.length >= 20, `${decoRows.length} rows, ${spareSlots.length} spare slots`);
  const standIns = spareSlots.slice(0, 10);
  const firstSeen = spareSlots.slice(10, 20);
  const holdDecos = (list) => decoRows.forEach((r, j) => { cIndex[r] = list[j]; });
  // Three LiquidFun particles in view, every row of theirs, and a particle in view to stand in for them.
  const lfRows = [];
  for (let r = 0; r < n; r++) if (cType[r] === 7) lfRows.push(r);
  const particles = [...new Set(lfRows.map((r) => cIndex[r]))].slice(0, 4);
  assert.equal(particles.length, 4);
  const [stand, ...changed] = particles;
  const theirRows = lfRows.filter((r) => changed.includes(cIndex[r]));
  // Frame 1, drawn.
  holdDecos(standIns);
  emitAt(1, 0, true);
  // Frame 2, which Pixi does not draw: ten slots enter the view, three particles change a static (physics announces it).
  holdDecos(firstSeen);
  for (const p of changed) lf.tint[p] = (lf.tint[p] ^ 0x00ff00) >>> 0;
  Atomics.add(lf.staticsEpoch, 0, 1);
  emitAt(2, 1, false);
  // Frame 3, drawn keyed: the ten slots and the three particles out of view.
  holdDecos(standIns);
  for (const r of theirRows) cIndex[r] = stand;
  emitAt(3, 1, true);
  // Frame 4: back in view, marked, so Pixi's copy holds their statics (emitAt checks every row's).
  holdDecos(firstSeen);
  lfRows.forEach((r) => { if (theirRows.includes(r)) cIndex[r] = k.indices[r]; });
  const back = emitAt(4, 3, true);
  for (const d of firstSeen) assert.ok(back.has(d), `decoration ${d}: back in view, marked`);
  for (const p of changed) assert.ok(back.has(DECOS + p), `particle ${p}: back in view, marked`);
  // Frame 5: marked once.
  const again = emitAt(5, 4, true);
  for (const d of firstSeen) assert.ok(!again.has(d), `decoration ${d}: not marked again`);
  for (const p of changed) assert.ok(!again.has(DECOS + p), `particle ${p}: not marked again`);
});

/**
 * N-469: a scene with keyed decorations and keyed LiquidFun particles, emitted frame by frame, with Pixi's statics texture
 * for their keys (decoration slot d at d, LiquidFun particle p at DECOS + p) as the marked rows of the frames it draws
 * leave it. `emitAt(frame, since, drawn)`: the queue frame, the one Pixi last drew keyed (E-312), whether Pixi draws this
 * one keyed; it returns each key drawn and whether its first row was marked (a later row of a key is never marked), and
 * with `drawn` fails on any row whose statics the copy does not hold. `announce()`: physics says a LiquidFun static moved.
 */
async function keyedDecoLfScene() {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, liquidFun: true, keyedLiquidFun: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  const lf = w.liquidFun;
  const white = w._resolveBuiltinTextureId('_whiteCircle');
  const cType = w._renderableType;
  const cIndex = w._renderableIndex;
  SpriteRenderer.keyedDirty.fill(1);
  const copy = new Uint32Array((DECOS + LFN) * 12);
  const ours = (r) => cType[r] === 2 || cType[r] === 7;
  const keyOf = (r) => (cType[r] === 2 ? cIndex[r] : DECOS + cIndex[r]);
  const emitAt = (frame, since, drawn) => {
    w._clockNow = clockAt(frame);
    setEmitKeyFrames(b, frame, since);
    assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    assert.ok(writeEmitLiquidFunColumns(b, lf, w._prevLfX, w._prevLfY, 0, w._poseAlpha, white));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    const marked = new Map();
    for (let r = 0; r < n; r++) {
      if (!ours(r)) continue;
      const raw = w.renderQueueKey[r];
      const key = keyOf(r);
      if (!marked.has(key)) marked.set(key, raw >= KEY_CHANGED);
      else assert.ok(raw < KEY_CHANGED, `frame ${frame} row ${r}: key ${key}'s later row is not marked again`);
      if (drawn && raw >= KEY_CHANGED) copy.set(rowStatics(w, r, !!b.gpuFrames), key * 12);
    }
    for (let r = 0; drawn && r < n; r++) {
      if (!ours(r)) continue;
      const want = rowStatics(w, r, !!b.gpuFrames);
      const key = keyOf(r);
      for (let j = 0; j < 12; j++) {
        if (copy[key * 12 + j] !== want[j]) {
          assert.fail(`frame ${frame}: row ${r}'s ${cType[r] === 2 ? 'decoration' : 'LiquidFun particle'} ${cIndex[r]}, statics word ${j}: the copy holds ${copy[key * 12 + j]}, the row ${want[j]}`);
        }
      }
    }
    return marked;
  };
  const announce = () => Atomics.add(lf.staticsEpoch, 0, 1);
  return { ...k, n, lf, emitAt, announce };
}

// N-469: change_mark (decorations, LiquidFun particles) moved a key's change frame to the frame that marked it, so with
// Pixi a frame behind the emit (it has drawn frame f - 2 as pre-render emits f) a key that changed once was marked again
// on every frame after. Now, as a sprite's: marked in the frame of the change and the next (Pixi may draw that one before
// the change's), then not.
test('N-469: with Pixi a frame behind, a decoration or LiquidFun particle that changed once is marked until Pixi draws past it', async () => {
  const k = await keyedDecoLfScene();
  const { lf, emitAt, announce } = k;
  let f = 0;
  const lagged = () => { f++; return emitAt(f, Math.max(0, f - 2), true); };
  const markedOf = (m) => [...m.keys()].filter((key) => m.get(key)).sort((x, y) => x - y);
  assert.ok([...lagged().values()].every(Boolean), 'the first emit marks every key');
  lagged();
  for (let j = 0; j < 3; j++) assert.deepEqual(markedOf(lagged()), [], `frame ${f}: nothing changed, nothing marked`);
  const m = lagged();
  const decos = [...m.keys()].filter((key) => key < DECOS);
  const parts = [...m.keys()].filter((key) => key >= DECOS).map((key) => key - DECOS);
  assert.ok(decos.length > 10 && parts.length > 10, `${decos.length} decorations, ${parts.length} LiquidFun particles drawn`);
  const [d0, d1] = decos;
  const [p0, p1] = parts;
  DecorationComponent.tint[d0] = (DecorationComponent.tint[d0] ^ 0x00ff00) >>> 0;
  DecorationComponent.alpha[d1] *= 0.5;
  lf.tint[p0] = (lf.tint[p0] ^ 0x00ff00) >>> 0;
  lf.scaleX[p1] *= 1.5;
  announce();
  const want = [d0, d1, DECOS + p0, DECOS + p1].sort((x, y) => x - y);
  assert.deepEqual(markedOf(lagged()), want, 'the frame of the change');
  assert.deepEqual(markedOf(lagged()), want, 'the next, which Pixi may draw before it has drawn the change\'s');
  for (let j = 0; j < 5; j++) assert.deepEqual(markedOf(lagged()), [], `frame ${f}: Pixi has drawn the change`);
  // Pixi stalled on the frame before a change: the change is marked on every frame until Pixi draws past it.
  const stalled = f - 1;
  DecorationComponent.textureId[d1] = (DecorationComponent.textureId[d1] + 1) % 12;
  f++;
  const at = f;
  assert.deepEqual(markedOf(emitAt(f, stalled, true)), [d1], 'the frame of the change');
  for (let j = 0; j < 3; j++) { f++; assert.deepEqual(markedOf(emitAt(f, stalled, true)), [d1], `frame ${f}: Pixi has not drawn the change`); }
  f++;
  assert.deepEqual(markedOf(emitAt(f, at, true)), [], 'drawn past it');
});

// N-505 put the owner's id in a decoration's statics (its G-buffer word), and the record did not compare it: a slot freed
// by one entity and taken by another in the same tick (the pool gives back the last slot freed), the same in all the rest,
// kept the old owner's id on Pixi's side, so the light pass took its pixels as the old owner's.
test('N-505: a decoration slot whose owner alone changed is marked where there is a G-buffer, and not where there is none', async () => {
  for (const gbuf of [true, false]) {
    const k = await keyedDecoLfScene();
    k.worker._gbufOn = gbuf;
    const owner = DecorationComponent.owner;
    const decos = [...new Set(Array.from({ length: k.n }, (_, r) => r).filter((r) => k.worker._renderableType[r] === 2)
      .map((r) => k.worker._renderableIndex[r]))];
    const [d0, d1] = decos;
    owner.fill(0);
    owner[d0] = 101;
    const markedOf = (m) => [...m.keys()].filter((key) => m.get(key));
    let f = 0;
    const emit = () => { f++; return markedOf(k.emitAt(f, f - 1, true)); };
    emit();
    assert.deepEqual(emit(), [], 'nothing changed, nothing marked');
    owner[d0] = 201;
    assert.deepEqual(emit(), gbuf ? [d0] : [], 'another owner, everything else the same');
    assert.deepEqual(emit(), [], 'marked once');
    owner[d1] = 7;
    assert.deepEqual(emit(), gbuf ? [d1] : [], 'a loose decoration that gets an owner');
    owner[d0] = 0;
    assert.deepEqual(emit(), gbuf ? [d0] : [], 'and one that loses it');
  }
});

// N-469: Pixi's copy, replayed from the marked rows of the frames it draws keyed (in their order), holds every decoration
// and LiquidFun row's statics in each of them, with Pixi drawing 0 to 3 frames behind the emit, skipping frames, keys
// changing (LiquidFun's announced), leaving the view and coming back. Three seeds, 100 frames each.
test('N-469: Pixi\'s copy of the decoration and LiquidFun statics holds every row\'s, with Pixi behind and skipping frames', async () => {
  for (const seed of [0x469a, 0x469b, 0x469c]) {
    const k = await keyedDecoLfScene();
    const { worker: w, lf, emitAt, announce } = k;
    const cIndex = w._renderableIndex;
    const rows = [];
    for (let r = 0; r < k.n; r++) if (w._renderableType[r] === 2 || w._renderableType[r] === 7) rows.push(r);
    const home = rows.map((r) => cIndex[r]);
    const rnd = rng(seed);
    const drawnFrames = [];
    let since = 0;
    let marks = 0;
    let quiet = 0;
    for (let frame = 1; frame <= 100; frame++) {
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j];
        const x = rnd();
        if (w._renderableType[r] === 2) {
          const d = home[j];
          if (x < 0.02) DecorationComponent.tint[d] = (rnd() * 0xffffff) >>> 0;
          else if (x < 0.03) DecorationComponent.alpha[d] = rnd();
          else if (x < 0.04) DecorationComponent.textureId[d] = (rnd() * 12) | 0;
          else if (x < 0.05) DecorationComponent.scaleX[d] = rnd();
        } else {
          const p = home[j];
          if (x < 0.02) lf.tint[p] = (rnd() * 0xffffff) >>> 0;
          else if (x < 0.03) lf.alpha[p] = rnd();
          else if (x < 0.04) lf.scaleY[p] = 0.2 + rnd();
          lf.x[p] += 1;
        }
      }
      announce();
      // Some rows show another key of their type (a key leaves the view, another doubles).
      rows.forEach((r, j) => {
        const other = rows[(j + 1) % rows.length];
        cIndex[r] = rnd() < 0.06 && w._renderableType[other] === w._renderableType[r] ? home[(j + 1) % rows.length] : home[j];
      });
      // Pixi has drawn the frames it drew up to 0 to 3 frames back; it draws this one keyed or skips it.
      const lag = (rnd() * 4) | 0;
      for (const d of drawnFrames) if (d <= frame - 1 - lag && d > since) since = d;
      const drawn = rnd() < 0.7;
      const m = emitAt(frame, since, drawn);
      for (const v of m.values()) { if (v) marks++; else quiet++; }
      if (drawn) drawnFrames.push(frame);
    }
    rows.forEach((r, j) => { cIndex[r] = home[j]; });
    assert.ok(marks > 300 && quiet > 3000, `seed ${seed}: marked ${marks}, unmarked ${quiet} keys`);
  }
});

// E-320: the collect writes the poses into the queue being written (E-98d), so the emit's stash is that queue's own pose
// columns and the kernel leaves them where they are (a sprite that does not inherit its rotation still takes its own).
// From the same start, the frames with the stash in the queue write what the frames write copying it from elsewhere
// (queue buffer B's pose columns, given A's before each frame): every byte of queue A and the animation state.
// E-330: a keyed frame with every column present and Y-sorted keys takes the in-place copy without the column tests;
// the frames copying the stash take the loop with them all.
/** E-330: the table slots preRenderEmit.c's all_columns needs (with the sort-key and Y-sort flags). */
const ALL_COLUMNS = ['qKey', 'kChange', 'aLastTex', 'sKeyedDirty', 'qType', 'sZ', 'scActive', 'scH', 'scOffX', 'scOffY',
  'qShadowH', 'qShadowOffX', 'qShadowOffY', 'qRepeatX', 'qRepeatY', 'qTileMode', 'qTileOffU', 'qTileOffV', 'qTileMulX',
  'qTileMulY', 'qSortKey'];

test('E-320, E-330: the emit with the poses already in the queue writes what it writes copying them from elsewhere', async (t) => {
  const cases = [
    { ySort: true },
    { ySort: false, seed: 0xbeef },
    { ySort: true, keyed: true, allColumns: true },
    { ySort: true, keyed: true, skip: true, allColumns: true, seed: 0x330 },
    { ySort: false, keyed: true, seed: 0x331 },
    { ySort: true, keyed: true, keyedDecorations: true, faces: true, allColumns: true, seed: 0x332 },
    { ySort: true, faces: true },
    { ySort: true, bullets: true, lights: true, particles: true, seed: 0x320 },
  ];
  for (const opts of cases) {
    const k = await setup(opts);
    const { worker: w, b, source, count, maxItems } = k;
    const n = Math.min(count, maxItems);
    const A = w.renderQueueBuffers[0];
    const B = w.renderQueueBuffers[1];
    assert.equal(source.stashX, A.x, 'the stash is queue A\'s pose columns');
    assert.equal(w.renderQueueX, A.x, 'the emit writes queue A');
    // Every column a row gets but the poses holds a marker at the start, so a store one loop leaves out shows.
    for (const c of [...ROW_COLUMNS.slice(6), 'renderQueueKey']) {
      if (c === 'renderQueueRotC' || c === 'renderQueueRotS' || c === 'renderQueueZ') continue;
      const v = w[c];
      if (v && v.length) new Uint8Array(v.buffer, v.byteOffset, n * v.BYTES_PER_ELEMENT).fill(0x5a);
    }
    const memory = new Uint8Array(k.m.buffer);
    const startMemory = memory.slice();
    const start = k.snapshot();
    const queueA = new Uint8Array(k.m.buffer, k.m.layout.queueAByte, computeBufferSize(maxItems));
    const run = (inQueue) => {
      memory.set(startMemory);
      k.restore(start);
      b.testKeyFrame = 0;
      if (k.keyed) SpriteRenderer.keyedDirty.fill(1);
      const src = { ...source, persist: k.keyed ? true : source.persist };
      if (!inQueue) Object.assign(src, { stashX: B.x, stashY: B.y, stashRotC: B.rotC, stashRotS: B.rotS, stashZ: B.z });
      const frames = [];
      for (let f = 0; f < 12; f++) {
        w._clockNow = clockAt(f);
        if (!inQueue) {
          B.x.set(A.x.subarray(0, n));
          B.y.set(A.y.subarray(0, n));
          B.rotC.set(A.rotC.subarray(0, n));
          B.rotS.set(A.rotS.subarray(0, n));
          B.z.set(A.z.subarray(0, n));
        }
        // Pixi drew the frame before; with \`skip\`, nothing reads an unmarked row's statics (K_SKIP).
        setEmitKeyFrames(b, f + 1, f, opts.skip === true);
        assert.ok(writeEmitColumns(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, src), 'every column is in the memory');
        if (f === 0 && inQueue) {
          const missing = ALL_COLUMNS.filter((name) => b.table[EMIT_SLOTS.indexOf(name)] === 0);
          if (opts.allColumns) assert.deepEqual(missing, [], 'the frame takes the all-columns copy (E-330)');
          else assert.ok(missing.length > 0 || !opts.ySort, 'the frame takes another copy');
        }
        writeEmitBulletColumns(b, BulletComponent, w._resolveBuiltinTextureId('_bulletTrail'));
        writeEmitGlowColumns(b, LightEmitter, Transform, w._resolveBuiltinTextureId('_lightHalo'));
        writeEmitParticleColumns(b, ParticleComponent, w._resolveBuiltinTextureId('_whiteCircle'),
          w.zenithalMaxHeight, w.zenithalScaleFactor, w.zenithalAlphaFade);
        const tilesDirty = w.renderQueueTileMode !== null && (w._faces || w._tiledTileColumns.has(w.renderQueueTileMode));
        const flags = EMIT_SORT_KEY | (k.ySort ? EMIT_Y_SORT : 0) | (tilesDirty ? EMIT_TILES_DIRTY : 0) | EMIT_BOUNDS;
        assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n, `frame ${f}: rows`);
        if (b.results[2] && w.renderQueueTileMode !== null) w._tiledTileColumns.add(w.renderQueueTileMode);
        frames.push({ queue: queueA.slice(), state: k.snapshot().state, counts: Array.from(b.results.subarray(0, 4)) });
      }
      return frames;
    };
    const copied = run(false);
    const inQueue = run(true);
    for (let f = 0; f < copied.length; f++) {
      const at = inQueue[f].queue.findIndex((x, i) => x !== copied[f].queue[i]);
      assert.equal(at, -1, `${JSON.stringify(opts)} frame ${f}: queue A differs at byte ${at}`);
      assert.deepEqual(inQueue[f].counts, copied[f].counts, `${JSON.stringify(opts)} frame ${f}: the counts`);
      inQueue[f].state.forEach((v, s) => {
        const c = copied[f].state[s];
        assert.deepEqual(Buffer.from(v.buffer, v.byteOffset, v.byteLength), Buffer.from(c.buffer, c.byteOffset, c.byteLength),
          `${JSON.stringify(opts)} frame ${f}: state ${s}`);
      });
    }
    t.diagnostic(`${JSON.stringify(opts)}: ${n} rows, ${new Set(k.types.slice(0, n)).size} row types`);
  }
});

test('the emit kernel fills a queue to its capacity', async (t) => {
  await runCase(t, { ySort: true, maxItems: 600, count: 600, seed: 0xfeed });
});

test('W4d: the emit kernel writes the bullet and trail rows emitSpriteQueue writes, BulletComponent in the memory', async (t) => {
  await runCase(t, { ySort: true, bullets: true, seed: 0xb0b });
  await runCase(t, { ySort: false, bullets: true, seed: 0xb1b });
});

test('the emit kernel writes the glow rows emitSpriteQueue writes, LightEmitter and Transform in the memory', async (t) => {
  await runCase(t, { ySort: true, lights: true, seed: 0x6107 });
  await runCase(t, { ySort: false, lights: true, bullets: true, seed: 0x6108 });
});

test('the emit kernel writes the particle rows emitSpriteQueue writes, the particle memory in the render-queue memory', async (t) => {
  await runCase(t, { ySort: true, particles: true, seed: 0x9a71 });
  await runCase(t, { ySort: false, particles: true, alphaFade: 0.8, seed: 0x9a72 });
  await runCase(t, { ySort: true, particles: true, lights: true, bullets: true, alphaFade: 2.5, seed: 0x9a73 });
});

test('the emit kernel writes the LiquidFun rows emitSpriteQueue writes, its render buffer in the render-queue memory', async (t) => {
  await runCase(t, { ySort: true, liquidFun: true, interpolate: true, seed: 0x1f01 });
  await runCase(t, { ySort: false, liquidFun: true, interpolate: false, seed: 0x1f02 });
  // Without baseAlpha (the JS multiplies by 1), with particles in the memory too.
  await runCase(t, { ySort: true, liquidFun: true, interpolate: true, particles: true, noBaseAlpha: true, seed: 0x1f03 });
});

// Close-out group B. A custom sprite layer's queue goes through the same emit (buildCustomLayerQueues): its collector
// keeps a pose stash written at the collect, as the entities' does (E-98d), and with the collector and both queue
// buffers in the memory the kernel writes the layer's rows. 30 frames of the layer through buildCustomLayerQueues,
// the JS loop against the kernel, from the same start: the layer's queue and the animation state.
test('a custom layer\'s queue through the emit kernel is the one the JS writes', async (t) => {
  for (const ySort of [true, false]) {
    const k = await setup({ ySort, bullets: true, lights: true, particles: true, liquidFun: true, customLayer: true, seed: ySort ? 0xc1a1 : 0xc1a2 });
    const { worker, m } = k;
    const entry = worker._customLayerEntries[0];
    assert.ok(entry && entry.layerId === CL, 'the worker made the layer');
    const c = entry.collector;
    assert.equal(c.type.buffer, m.buffer, 'its collector is in the memory');
    assert.equal(c.stashX.buffer, m.buffer, 'its pose stash too');
    worker._setWriteBuffer(0);
    assert.equal(entry.ref.x.buffer, m.buffer, 'and its queue');
    // The layer's rows: the entities collector's first rows, poses from a generator.
    const r = rng(ySort ? 0x51a : 0x51b);
    const rows = CLMAX - 7;
    for (let i = 0; i < rows; i++) {
      c.type[i] = k.types[i];
      c.index[i] = k.indices[i];
      c.y[i] = Math.round(r() * 3000) * 128;
      c.stashX[i] = r() * 4000;
      c.stashY[i] = r() * 3000;
      c.stashRotC[i] = Math.cos(i * 0.7);
      c.stashRotS[i] = Math.sin(i * 0.7);
    }
    const L = m.layout.emit.customLayers[0];
    const layerQueue = new Uint8Array(m.buffer, L.queueAByte, computeBufferSize(CLMAX));
    const start = { main: k.snapshot(), layer: layerQueue.slice() };
    const bound = worker._emitWasm;
    let kernelCalls = 0;
    const realRows = bound.emitRows;
    bound.emitRows = (...args) => {
      kernelCalls++;
      return realRows(...args);
    };
    const run = (kernel) => {
      k.restore(start.main);
      layerQueue.set(start.layer);
      worker._emitWasm = kernel;
      worker._setWriteBuffer(0);
      const frames = [];
      for (let f = 0; f < FRAMES; f++) {
        c.count = rows;
        worker._clockNow = clockAt(f);
        worker.buildCustomLayerQueues(DT);
        frames.push({ queue: layerQueue.slice(), count: entry.ref.count[0], state: k.snapshot().state });
      }
      return frames;
    };
    const js = run(null);
    const wasm = run(bound);
    bound.emitRows = realRows;
    worker._emitWasm = bound;
    assert.equal(kernelCalls, FRAMES, 'the kernel took every frame of the layer');
    for (let f = 0; f < FRAMES; f++) {
      assert.equal(wasm[f].count, js[f].count, `frame ${f}: rows`);
      const at = wasm[f].queue.findIndex((x, i) => x !== js[f].queue[i]);
      assert.equal(at, -1, `frame ${f}: the layer's queue differs at byte ${at}`);
      wasm[f].state.forEach((v, s2) => {
        assert.deepEqual(Buffer.from(v.buffer, v.byteOffset, v.byteLength), Buffer.from(js[f].state[s2].buffer, js[f].state[s2].byteOffset, js[f].state[s2].byteLength), `frame ${f}: state ${s2}`);
      });
    }
    t.diagnostic(`ySort ${ySort}: ${js[0].count} rows in the layer, ${new Set(k.types.slice(0, rows)).size} row types`);
  }
});

// The stash a custom layer's collect now writes (_writeRenderable: the display pose of a sprite, a decoration's world
// position and facing) gives the queue the JS emit wrote when the layer had no stash and took the poses at the emit.
test('a custom layer emitted from its stash writes what the emit wrote taking the poses itself', async () => {
  const k = await setup({ ySort: true, customLayer: true, seed: 0xc1a3 });
  const { worker, m } = k;
  const entry = worker._customLayerEntries[0];
  const c = entry.collector;
  const rows = CLMAX - 3;
  const pose = new Float32Array(4);
  const r = rng(0x51c);
  for (let i = 0; i < N; i++) {
    Transform.x[i] = r() * 4000;
    Transform.y[i] = r() * 3000;
    Transform.rotC[i] = Math.cos(i * 0.3);
    Transform.rotS[i] = Math.sin(i * 0.3);
  }
  for (let d = 0; d < DECOS; d++) {
    DecorationComponent.rotC[d] = Math.cos(d * 1.1);
    DecorationComponent.rotS[d] = Math.sin(d * 1.1);
  }
  for (let i = 0; i < rows; i++) {
    const type = k.types[i] === 0 || k.types[i] === 2 ? k.types[i] : 0;
    const idx = type === 2 ? k.indices[i] % DECOS : k.indices[i];
    c.type[i] = type;
    c.index[i] = idx;
    c.y[i] = Math.round(r() * 3000) * 128;
    // What _writeRenderable stashes.
    if (type === 0) {
      worker._displayPose(idx, pose);
      c.stashX[i] = pose[0];
      c.stashY[i] = pose[1];
      c.stashRotC[i] = pose[2];
      c.stashRotS[i] = pose[3];
      c.stashZ[i] = Transform.z[idx];
    } else {
      worker._decorationWorldXY(idx, pose);
      c.stashX[i] = pose[0];
      c.stashY[i] = pose[1];
      c.stashRotC[i] = DecorationComponent.rotC[idx];
      c.stashRotS[i] = DecorationComponent.rotS[idx];
      c.stashZ[i] = worker._decorationZ(idx);
    }
  }
  const L = m.layout.emit.customLayers[0];
  const layerQueue = new Uint8Array(m.buffer, L.queueAByte, computeBufferSize(CLMAX));
  const start = { main: k.snapshot(), layer: layerQueue.slice() };
  const stash = [c.stashX, c.stashY, c.stashRotC, c.stashRotS, c.stashZ];
  const run = (withStash) => {
    k.restore(start.main);
    layerQueue.set(start.layer);
    worker._emitWasm = null;
    worker._setWriteBuffer(0);
    if (!withStash) c.stashX = c.stashY = c.stashRotC = c.stashRotS = c.stashZ = null;
    c.count = rows;
    worker.buildCustomLayerQueues(DT);
    [c.stashX, c.stashY, c.stashRotC, c.stashRotS, c.stashZ] = stash;
    return layerQueue.slice();
  };
  const without = run(false);
  const withIt = run(true);
  const at = withIt.findIndex((x, i) => x !== without[i]);
  assert.equal(at, -1, `the layer's queue differs at byte ${at}`);
});

// DX-ONEPATH step 2: in a scene whose frames are keyed, a custom layer Pixi draws keyed (the layout gave it a slot range)
// has its rows carry their entities' keys, marked with the entities queue's frames: every row while Pixi has drawn none
// keyed, then the changes after the frame it last drew, whichever queue holds the entity. Its rows keep every statics
// (no K_SKIP: a frame Pixi draws split reads them), and a frame whose entities queue had no rows still marks them.
test('a keyed custom layer\'s rows carry their entities\' keys, marked with the entities queue\'s frames', async () => {
  const k = await setup({ ySort: true, customLayer: true, keyed: true, seed: 0xc1a4 });
  const { worker: w, m } = k;
  const entry = w._customLayerEntries[0];
  assert.equal(entry.keyed, true, 'the layout keys the layer');
  assert.ok(w._keyedFrames, 'the scene keys its frames');
  const b = w._emitWasm;
  const c = entry.collector;
  // The layer's rows: sprites of distinct entities (one row an entity), their poses in the stash.
  const rows = 120;
  for (let i = 0; i < rows; i++) {
    c.type[i] = 0;
    c.index[i] = i * 5;
    c.y[i] = i * 128;
    c.stashX[i] = 100 + i;
    c.stashY[i] = 200 + i;
    c.stashRotC[i] = 1;
    c.stashRotS[i] = 0;
    // Plain sprites: no clock moving their frame, no tiles (a repeating sprite is marked every frame, E-189).
    const e = i * 5;
    SpriteRenderer.tint[e] = 0x123456 + i;
    SpriteRenderer.isAnimated[e] = 0;
    SpriteRenderer.repeatX[e] = 0;
    SpriteRenderer.repeatY[e] = 0;
  }
  const header = w._keyedHeader;
  const L = m.layout.emit.customLayers[0];
  const emit = (frame, drawn, skip = false) => {
    w.renderQueueFrame = frame - 1;
    w._setWriteBuffer((frame - 1) & 1);
    Atomics.store(header, PIXI_KEYED_HEADER.DRAWN, drawn);
    // The entities queue's emit sets the frames when it runs (with its K_SKIP); `skip` stands for that one's.
    if (skip) setEmitKeyFrames(b, frame, drawn, true);
    w._clockNow = clockAt(frame);
    c.count = rows;
    w.buildCustomLayerQueues(DT);
    return createViews(m.buffer, CLMAX, (frame - 1) & 1 ? L.queueBByte : L.queueAByte);
  };
  SpriteRenderer.keyedDirty.fill(0);
  // Frame 1, Pixi has drawn none keyed: the entities queue empty (its emit did not run), every row marked.
  let q = emit(1, 0);
  assert.equal(q.count[0], rows);
  assert.equal(b.keyFrame, 1, 'the layer\'s emit set the frame');
  assert.equal(Atomics.load(header, PIXI_KEYED_HEADER.SINCE0), 0, 'and this buffer\'s SINCE');
  for (let i = 0; i < rows; i++) {
    assert.equal(q.key[i] & ~KEY_FLAGS, i * 5, `row ${i}: its entity's key`);
    assert.ok(q.key[i] >= KEY_CHANGED, `row ${i}: marked, Pixi holding no statics yet`);
  }
  // Frame 2, Pixi drew frame 1: nothing changed, nothing marked; two sprites change a static (their setters' flags).
  q = emit(2, 1);
  for (let i = 0; i < rows; i++) assert.ok(q.key[i] < KEY_CHANGED, `frame 2 row ${i}: unmarked`);
  SpriteRenderer.tint[10 * 5] = 0xabcdef;
  SpriteRenderer.keyedDirty[10 * 5] = 1;
  SpriteRenderer.scaleX[20 * 5] *= 2;
  SpriteRenderer.keyedDirty[20 * 5] = 1;
  // Frame 3, Pixi a frame behind (it drew frame 1), and the entities queue's emit set K_SKIP: the changes marked, every
  // row's statics written all the same.
  for (let i = 0; i < rows; i++) {
    const at = (3 - 1) & 1 ? L.queueBByte : L.queueAByte;
    createViews(m.buffer, CLMAX, at).tint[i] = 0;
  }
  q = emit(3, 1, true);
  const marked = [];
  for (let i = 0; i < rows; i++) if (q.key[i] >= KEY_CHANGED) marked.push(i);
  assert.deepEqual(marked, [10, 20], 'the two changes marked');
  for (let i = 0; i < rows; i++) {
    assert.equal(q.tint[i], SpriteRenderer.tint[i * 5], `frame 3 row ${i}: its tint written, unmarked or not`);
  }
  assert.equal(SpriteRenderer.keyedDirty[10 * 5], 0, 'the layer\'s emit took the flags');
  // Frame 4, Pixi still on frame 1: frame 3's changes stay marked until Pixi draws past them.
  q = emit(4, 1);
  assert.ok(q.key[10] >= KEY_CHANGED && q.key[20] >= KEY_CHANGED, 'still marked');
  q = emit(5, 4);
  assert.ok(q.key[10] < KEY_CHANGED && q.key[20] < KEY_CHANGED, 'drawn since: unmarked');
  // Hidden, the layer is not emitted (Pixi draws none of it), and a change made meanwhile is not lost: the frame it shows
  // again marks its rows as entering the view (N-238), Pixi having drawn frames past the change.
  const savedVisible = Layer._visible;
  try {
    Layer._visible = new Uint8Array(32).fill(1);
    Layer._visible[CL] = 0;
    q = emit(6, 5);
    assert.equal(q.count[0], 0, 'hidden: no rows');
    SpriteRenderer.tint[30 * 5] = 0x445566;
    SpriteRenderer.keyedDirty[30 * 5] = 1;
    q = emit(7, 6);
    assert.equal(q.count[0], 0);
    assert.equal(SpriteRenderer.keyedDirty[30 * 5], 1, 'its flag left for the frame it shows');
    Layer._visible[CL] = 1;
    q = emit(8, 7);
    assert.equal(q.count[0], rows, 'shown again');
    for (let i = 0; i < rows; i++) assert.ok(q.key[i] >= KEY_CHANGED, `frame 8 row ${i}: marked as it enters the view`);
    assert.equal(q.tint[30], 0x445566);
  } finally {
    Layer._visible = savedVisible;
  }
});

test('a frame with an Adobe root or a LiquidFun row is declined before anything is written', async () => {
  const k = await setup({ ySort: true });
  const { worker, b, source } = k;
  for (const type of [6, 7]) {
    worker._renderableType[17] = type;
    const before = k.snapshot();
    assert.ok(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, source));
    const written = b.emitRows(b.tableByte, source.count, source.maxItems, EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS, DT / 1000, 1, worker._zBand);
    assert.equal(written, EMIT_DECLINED, `type ${type}`);
    const after = k.snapshot();
    assert.deepEqual(Buffer.from(after.queue), Buffer.from(before.queue), 'the queue is untouched');
    after.state.forEach((a, s) => assert.deepEqual(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(before.state[s].buffer, before.state[s].byteOffset, before.state[s].byteLength)));
  }
});

test('a column outside the memory makes the table refuse, so the JS emits', async () => {
  const k = await setup({ ySort: true });
  const { worker, b, source } = k;
  const saved = SpriteRenderer.alpha;
  SpriteRenderer.alpha = new Float32Array(N);
  assert.equal(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, source), false);
  SpriteRenderer.alpha = saved;
  assert.equal(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, source), true);
});

test('emitSpriteQueue through the kernel writes every row the JS loop writes, other types included', async (t) => {
  // Every row type's columns in the memory, as the scene lays them (close-out group B): the kernel writes every row.
  const cases = [[true, 0x9a74, false], [false, 0xc0ffee, false], [true, 0xdecade, true], [false, 0xb2b, true]];
  for (const [ySort, seed, liquidFun] of cases) {
    const k = await setup({ ySort, bullets: true, lights: true, particles: true, liquidFun, interpolate: liquidFun, alphaFade: 0.6, seed });
    const { worker, source } = k;
    const bound = worker._emitWasm;
    assert.ok(bound, 'the worker bound the kernel at init');
    assert.ok(bound.texturesReady, 'and wrote the metadata tables');
    let kernelCalls = 0;
    const realRows = bound.emitRows;
    bound.emitRows = (...args) => {
      kernelCalls++;
      return realRows(...args);
    };
    const start = k.snapshot();
    const realWarn = worker._warnMissingTexture;
    const run = (kernel) => {
      worker._emitWasm = kernel;
      const frames = [];
      for (let f = 0; f < FRAMES; f++) {
        const warns = [];
        worker._warnMissingTexture = (key) => warns.push(key);
        worker._clockNow = clockAt(f);
        const written = worker.emitSpriteQueue(DT, source);
        frames.push({ written, snap: k.snapshot(), warns: warns.sort() });
      }
      worker._warnMissingTexture = realWarn;
      return frames;
    };
    const js = run(null);
    k.restore(start);
    const wasm = run(bound);
    assert.equal(kernelCalls, FRAMES, 'the kernel took every frame');
    for (let f = 0; f < FRAMES; f++) {
      assert.equal(wasm[f].written, js[f].written, `frame ${f}: rows`);
      const a = oneNaN(wasm[f].snap.queue, worker, k.m.layout.queueAByte);
      const b = oneNaN(js[f].snap.queue, worker, k.m.layout.queueAByte);
      const at = a.findIndex((x, i) => x !== b[i]);
      assert.equal(at, -1, `frame ${f}: the queue differs at byte ${at}`);
      wasm[f].snap.state.forEach((v, s2) => {
        assert.deepEqual(Buffer.from(v.buffer, v.byteOffset, v.byteLength), Buffer.from(js[f].snap.state[s2].buffer, js[f].snap.state[s2].byteOffset, js[f].snap.state[s2].byteLength), `frame ${f}: state ${s2}`);
      });
      assert.deepEqual([...wasm[f].snap.tiled], [...js[f].snap.tiled], `frame ${f}: tiled columns`);
      assert.deepEqual(wasm[f].warns, js[f].warns, `frame ${f}: warnings`);
    }
    t.diagnostic(`ySort ${ySort}, LiquidFun ${liquidFun}: ${js[0].written} rows, ${k.types.filter((x) => x !== 0 && x !== 2).length} of other types`);
  }
});

// W4c, E-116: the persist path. Frame after frame on alternating queue buffers, the kernel's persist_frame
// and persist_remember against the shipped _type0PersistHit, _writeType0PosesOnly and _rememberType0Set,
// with what makes a frame miss scheduled in: dirty sprites (and the other buffer's full emit they force),
// a changed animation, swapped collector rows and a frame past its animation's end (the repair misses).
// persist_frame writes the pose columns of the rows it passed before it missed, which the full emit after
// a miss rewrites; so on a miss both sides run that full emit, emit_rows (held to the JS full emit by the
// tests above), then the remember.
const PERSIST_FRAMES = 40;

/** The regions the persist path writes, as [name, byte, bytes]. */
function persistRegions(m, maxItems) {
  const L = m.layout;
  const e = L.emit;
  const q = computeBufferSize(maxItems);
  const n = e.persistRows;
  return [
    ['queueA', L.queueAByte, q], ['queueB', L.queueBByte, q],
    ['spriteRenderer', e.spriteRendererByte, SpriteRenderer.getBufferSize(N)],
    ['frame', e.frameByte, N * 2], ['lastTexture', e.lastTextureByte, N * 2],
    ['persistType', e.persistTypeByte, 2 * n], ['persistEntity', e.persistEntityByte, 8 * n],
    ['persistFrame', e.persistFrameByte, 4 * n], ['persistAnim', e.persistAnimByte, 4 * n],
  ];
}

/** Run fn with an order on the entity queue (a zIndex user, and Y-sort on the entities layer when ySort). */
async function withPersistOrder(ySort, fn) {
  // Sort keys on persist frames need an order: a zIndex user, and Y-sort on the entities layer.
  SpriteRenderer._zIndexUsers[0] = 1;
  const savedLayer = [Layer._ySorting, Layer.entitiesId];
  if (ySort) {
    Layer._ySorting = new Uint8Array(32);
    Layer.entitiesId = 0;
    Layer._ySorting[0] = 1;
  }
  try {
    await fn();
  } finally {
    [Layer._ySorting, Layer.entitiesId] = savedLayer;
  }
}

/**
 * The persist cases' frames: prepare(f) flips to buffer f & 1, writes the frame's poses into the stash
 * (the queue's own columns, E-98d, or the other buffer's), changes shadow casters with no dirty flag (the
 * persist frames must refresh their terms) and makes what misses on schedule: dirty sprites, a changed
 * animation, swapped collector rows, a frame past its animation's end and, with adobe, an Adobe root for
 * six frames. Some animated sprites get NaN clocks first: neither path advances them (N-65). The same calls give
 * the same frames on both runs.
 */
function persistSchedule(k, { inQueue, seed, adobe, casters = true }) {
  const { worker, count } = k;
  const cType = worker._renderableType;
  const cIndex = worker._renderableIndex;
  const sprites = [];
  for (let r = 0; r < count; r++) if (cType[r] === 0) sprites.push(r);
  // N-65: a NaN speed holds the frame (DX-GPUANIM: its rate, written by hand).
  for (const r of sprites.slice(0, 60)) if (SpriteRenderer.isAnimated[cIndex[r]]) SpriteRenderer.animationRate[cIndex[r]] = NaN;
  const animatedRow = sprites.find((r) => SpriteRenderer.isAnimated[cIndex[r]] && SpriteRenderer.spritesheetId[cIndex[r]] === 2
    && SpriteRenderer.animationState[cIndex[r]] === 3);
  assert.ok(animatedRow !== undefined, 'a sprite with a 13-frame animation');
  return (f) => {
    const buf = f & 1;
    worker._queueBuf = buf;
    worker._setWriteBuffer(buf);
    const o = worker.renderQueueBuffers[buf ^ 1];
    const st = inQueue
      ? { x: worker.renderQueueX, y: worker.renderQueueY, rc: worker.renderQueueRotC, rs: worker.renderQueueRotS, z: worker.renderQueueZ }
      : { x: o.x, y: o.y, rc: o.rotC, rs: o.rotS, z: o.z };
    const r = rng(seed * 1000 + f);
    for (let i = 0; i < count; i++) {
      st.x[i] = r() * 4000;
      st.y[i] = r() * 3000;
      st.rc[i] = Math.cos(f + i);
      st.rs[i] = Math.sin(f + i);
    }
    if (f % 7 === 3) for (let j = 0; j < 5; j++) SpriteRenderer.renderDirty[cIndex[sprites[Math.floor(r() * sprites.length)]]] = 1;
    if (f % 11 === 5) {
      const idx = cIndex[sprites[Math.floor(r() * sprites.length)]];
      if (SpriteRenderer.spritesheetId[idx] !== 4) SpriteRenderer.animationState[idx] = (SpriteRenderer.animationState[idx] + 1) % 4;
    }
    if (f % 13 === 8) {
      const a = Math.floor(r() * count);
      const c = Math.floor(r() * count);
      [cType[a], cType[c]] = [cType[c], cType[a]];
      [cIndex[a], cIndex[c]] = [cIndex[c], cIndex[a]];
    }
    if (f === 17) worker.entityFrameIndex[cIndex[animatedRow]] = 99;
    // ShadowCaster columns change with no dirty flag: every persist frame refreshes the shadow terms.
    if (casters && f % 5 === 2) {
      for (let j = 0; j < 8; j++) {
        const idx = cIndex[sprites[Math.floor(r() * sprites.length)]];
        ShadowCaster.heightMultiplier[idx] = r() * 2;
        ShadowCaster.active[idx] ^= 1;
      }
    }
    if (adobe && f === 20) cType[5] = 6;
    if (adobe && f === 26) cType[5] = k.types[5];
    return { buf, st };
  };
}

async function runPersistCase(t, { ySort, inQueue, seed, keyed = false }) {
  const k = await setup({ ySort, seed, persist: true, keyed });
  await withPersistOrder(ySort, () => persistFrames(t, k, { ySort, inQueue, seed }));
}

async function persistFrames(t, k, { ySort, inQueue, seed }) {
  const { worker, b, m, maxItems } = k;
  const count = k.count;
  assert.equal(worker._entityYSort(), ySort);
  assert.ok(worker._queueHasOrder());
  const all = new Uint8Array(m.buffer);
  const regions = persistRegions(m, maxItems);
  const cType = worker._renderableType;
  const cIndex = worker._renderableIndex;
  const cY = worker._renderableY;
  // No Adobe root: emit_rows declines a frame with one (the worker's JS loop then rewrites every row);
  // the test after this one has the Adobe miss.
  const prepare = persistSchedule(k, { inQueue, seed, adobe: false });
  // E-177: with keyed frames, every sprite starts flagged (as a spawn leaves it). The flags and the marks in the key
  // column are the kernel's alone (the JS persist path knows neither), so the comparison below leaves keyedDirty and the
  // queues' key columns out; checkKeys judges what they do.
  if (k.keyed) SpriteRenderer.keyedDirty.fill(1);
  const dirtyAt = SpriteRenderer.keyedDirty.byteOffset - m.layout.emit.spriteRendererByte;
  const queueViews = createViews(m.buffer, maxItems, m.layout.queueAByte);
  const keyAt = queueViews.key.byteOffset - m.layout.queueAByte;
  // DX-GPUANIM phase 4: the record words go with the marks (the JS persist path writes neither; checkKeys checks them).
  const animStartAt = queueViews.animStart.byteOffset - m.layout.queueAByte;
  const animWordAt = queueViews.animWord.byteOffset - m.layout.queueAByte;
  const start = all.slice();

  /** This frame's column table, its flags, and the full emit a miss leads to. */
  const frameTable = (buf, st) => {
    const source = worker._fillEmitSource(count, maxItems, cY, cType, cIndex, st.x, st.y, st.rc, st.rs, st.z, true, true, ySort);
    assert.ok(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, source), 'every column is in the memory');
    assert.ok(writePersistColumns(b, worker, SpriteRenderer, buf), 'and the persist rows');
    const sort = !!(worker.renderQueueSortKey && worker._queueHasOrder());
    return (sort ? EMIT_SORT_KEY : 0) | (sort && worker._entityYSort() ? EMIT_Y_SORT : 0) | EMIT_BOUNDS;
  };
  const fullEmit = (flags) => {
    const tilesDirty = worker.renderQueueTileMode !== null && worker._tiledTileColumns.has(worker.renderQueueTileMode);
    const written = b.emitRows(b.tableByte, count, maxItems, flags | (tilesDirty ? EMIT_TILES_DIRTY : 0), DT / 1000,
      worker._decorationZoomAlpha, worker._zBand);
    assert.notEqual(written, EMIT_DECLINED);
    if (b.results[2] && worker.renderQueueTileMode !== null) worker._tiledTileColumns.add(worker.renderQueueTileMode);
  };
  const record = (hit, others, moved, repaired) => ({
    hit, others, moved, repaired, counts: [...worker._persistCount],
    mem: regions.map(([name, at, bytes]) => {
      const copy = all.slice(at, at + bytes);
      if (k.keyed && name === 'spriteRenderer') copy.fill(0, dirtyAt, dirtyAt + N);
      if (k.keyed && (name === 'queueA' || name === 'queueB')) {
        copy.fill(0, keyAt, keyAt + 4 * maxItems);
        copy.fill(0, animStartAt, animStartAt + 4 * maxItems);
        copy.fill(0, animWordAt, animWordAt + 4 * maxItems);
      }
      return copy;
    }),
  });

  // The JS persist path.
  const js = [];
  for (let f = 0; f < PERSIST_FRAMES; f++) {
    const { buf, st } = prepare(f);
    worker._clockNow = clockAt(f);
    const flags = frameTable(buf, st);
    const hit = worker._type0PersistHit(buf, count, cType, cIndex);
    const others = hit ? worker._writeType0PosesOnly(count, cType, cIndex, cY, st.x, st.y, st.rc, st.rs, st.z, DT) : 0;
    if (!hit) {
      fullEmit(flags);
      worker._rememberType0Set(buf, count, cType, cIndex);
    }
    js.push(record(hit, others, hit ? worker._persistFramesMoved : 0, hit ? worker._persistFramesRepaired : 0));
  }

  // The kernel, from the same start.
  all.set(start);
  worker._persistCount = [0, 0];
  worker._tiledTileColumns = new Set();
  const kinds = { hit: 0, repaired: 0, moved: 0 };
  // E-177: Pixi's statics texture as the keys build it, after each frame, persist frames among them (a persisted sprite's
  // statics move only with a repaired or advanced texture, or a flag).
  const keySt = { tex: new Uint32Array(N * 12) };
  for (let f = 0; f < PERSIST_FRAMES; f++) {
    const { buf, st } = prepare(f);
    worker._clockNow = clockAt(f);
    const flags = frameTable(buf, st);
    let hit = false;
    let others = 0;
    let moved = 0;
    let repaired = 0;
    if (worker._persistCount[buf] === count) {
      const got = b.persistFrame(b.tableByte, count, maxItems, flags, DT / 1000, worker._zBand);
      hit = got !== EMIT_PERSIST_MISS;
      if (hit) {
        others = got;
        moved = b.results[1];
        repaired = b.results[2];
      }
    }
    if (!hit) {
      const cleared = b.persistTakeDirty(b.tableByte, count, maxItems);
      fullEmit(flags);
      b.persistRemember(b.tableByte, count, maxItems);
      worker._persistCount[buf] = count;
      if (cleared) worker._persistCount[buf ^ 1] = -1;
    }
    if (k.keyed) checkKeys(k, Math.min(count, maxItems), `frame ${f} (${hit ? 'persist' : 'full'})`, keySt);
    const got = record(hit, others, moved, repaired);
    const want = js[f];
    assert.deepEqual({ hit: got.hit, others: got.others, moved: got.moved, repaired: got.repaired, counts: got.counts },
      { hit: want.hit, others: want.others, moved: want.moved, repaired: want.repaired, counts: want.counts }, `frame ${f}`);
    regions.forEach(([name], r) => {
      const at = got.mem[r].findIndex((x, i) => x !== want.mem[r][i]);
      assert.equal(at, -1, `frame ${f}: ${name} differs at byte ${at}`);
    });
    if (hit) kinds.hit++;
    kinds.repaired += repaired;
    kinds.moved += moved;
  }
  // The schedule must have reached every branch it is there for.
  assert.ok(kinds.hit >= 10 && kinds.hit <= PERSIST_FRAMES - 10, `hits ${kinds.hit}`);
  assert.ok(kinds.repaired > 0 && kinds.moved > 0, JSON.stringify(kinds));
  t.diagnostic(`${count} rows: ${kinds.hit} persist frames of ${PERSIST_FRAMES}, ${kinds.repaired} repaired, ${kinds.moved} moved`);
}

test('the persist path in the kernel does what the JS persist path does, Y-sorted', async (t) => {
  await runPersistCase(t, { ySort: true, inQueue: true, seed: 0x9e1 });
});

test("E-177: persist frames mark the keys as the full emit does: the repaired and advanced textures, the flagged sprites", async (t) => {
  await runPersistCase(t, { ySort: true, inQueue: true, seed: 0x9e1, keyed: true });
});

test('the persist path in the kernel does what the JS persist path does, without Y-sort', async (t) => {
  await runPersistCase(t, { ySort: false, inQueue: true, seed: 0x9e2 });
});

test('the persist path in the kernel copies a stash that is not the queue', async (t) => {
  await runPersistCase(t, { ySort: true, inQueue: false, seed: 0x9e3 });
});

test('persist_frame misses on a frame with an Adobe root, which it held last time too', async () => {
  const k = await setup({ ySort: false, seed: 0xad0, persist: true });
  const { worker, b, count, maxItems } = k;
  worker._queueBuf = 0;
  worker._setWriteBuffer(0);
  const source = worker._fillEmitSource(count, maxItems, worker._renderableY, worker._renderableType, worker._renderableIndex,
    worker.renderQueueX, worker.renderQueueY, worker.renderQueueRotC, worker.renderQueueRotS, worker.renderQueueZ, true, true, false);
  const frame = () => {
    assert.ok(writeEmitColumnsNext(b, worker, SpriteRenderer, ShadowCaster, DecorationComponent, source));
    assert.ok(writePersistColumns(b, worker, SpriteRenderer, 0));
    b.persistRemember(b.tableByte, count, maxItems);
    return b.persistFrame(b.tableByte, count, maxItems, 0, DT / 1000, worker._zBand);
  };
  worker._renderableType[5] = 6;
  assert.equal(frame(), EMIT_PERSIST_MISS, 'the same rows, an Adobe root among them');
  worker._renderableType[5] = k.types[5];
  assert.notEqual(frame(), EMIT_PERSIST_MISS, 'the same rows without it');
});

/**
 * emitSpriteQueue on persist frames with the kernel against the JS, end to end. Without casters the scene
 * has no ShadowCaster (its columns unbound): the kernel leaves the sprite rows' shadow terms (E-117), the
 * JS writes their zeros again, and the queues must not differ.
 */
async function runWiredPersist(t, cases, casters) {
  for (const { ySort, seed } of cases) {
    // Every row type's columns in the memory, as the scene lays them: a persist frame's other rows go through the kernel too.
    const k = await setup({ ySort, seed, persist: true, bullets: true, lights: true, particles: true, liquidFun: true, interpolate: true });
    // No ShadowCaster: its columns unbound, as in a scene that never registered it (the next setup binds them).
    if (!casters) for (const c of ['active', 'heightMultiplier', 'anchorOffsetX', 'anchorOffsetY']) ShadowCaster[c] = null;
    await withPersistOrder(ySort, async () => {
      const { worker, m, maxItems, count } = k;
      const bound = worker._emitWasm;
      assert.ok(bound && bound.texturesReady, 'the worker bound the kernel and wrote its tables');
      const calls = { persistFrame: 0, persistHits: 0, persistRemember: 0, emitRows: 0, othersOnly: 0 };
      for (const name of ['persistFrame', 'persistRemember', 'emitRows']) {
        const real = bound[name];
        bound[name] = (...args) => {
          calls[name]++;
          const got = real(...args);
          if (name === 'persistFrame' && got !== EMIT_PERSIST_MISS) calls.persistHits++;
          if (name === 'emitRows' && (args[3] & EMIT_OTHERS_ONLY) !== 0) calls.othersOnly++;
          return got;
        };
      }
      const all = new Uint8Array(m.buffer);
      const regions = persistRegions(m, maxItems);
      // No Adobe root here: the JS loop's Adobe branch needs AdobeAnimComponent (the kernel test has one).
      const prepare = persistSchedule(k, { inQueue: true, seed, adobe: false, casters });
      const start = all.slice();
      const startGen = worker._staticGen;
      const realWarn = worker._warnMissingTexture;
      const run = (kernel) => {
        all.set(start);
        worker._persistCount = [0, 0];
        worker._tiledTileColumns = new Set();
        worker._staticGen = startGen;
        worker._emitWasm = kernel;
        const frames = [];
        for (let f = 0; f < PERSIST_FRAMES; f++) {
          const { st } = prepare(f);
          const warns = [];
          worker._warnMissingTexture = (key) => warns.push(key);
          const hasOrder = worker._queueHasOrder();
          const source = worker._fillEmitSource(count, maxItems, worker._renderableY, worker._renderableType,
            worker._renderableIndex, st.x, st.y, st.rc, st.rs, st.z, true, hasOrder, hasOrder && worker._entityYSort());
          worker._clockNow = clockAt(f);
          const written = worker.emitSpriteQueue(DT, source);
          frames.push({
            written, warns: warns.sort(), counts: [...worker._persistCount], gen: worker._staticGen,
            tiled: [...worker._tiledTileColumns].length, mem: regions.map(([, at, bytes]) => all.slice(at, at + bytes)),
          });
        }
        worker._warnMissingTexture = realWarn;
        return frames;
      };
      const js = run(null);
      assert.deepEqual(calls, { persistFrame: 0, persistHits: 0, persistRemember: 0, emitRows: 0, othersOnly: 0 }, 'the JS run called no kernel');
      const wasm = run(bound);
      for (let f = 0; f < PERSIST_FRAMES; f++) {
        const got = wasm[f];
        const want = js[f];
        assert.deepEqual({ written: got.written, counts: got.counts, gen: got.gen, tiled: got.tiled },
          { written: want.written, counts: want.counts, gen: want.gen, tiled: want.tiled }, `frame ${f}`);
        assert.deepEqual(got.warns, want.warns, `frame ${f}: warnings`);
        regions.forEach(([name], r) => {
          const at = got.mem[r].findIndex((x, i) => x !== want.mem[r][i]);
          assert.equal(at, -1, `frame ${f}: ${name} differs at byte ${at}`);
        });
      }
      // Every frame went through the kernel: persist_frame unless the count changed, and on a miss the
      // full emit and the remember; a hit with rows of other types (every collector here has some) their emit.
      assert.equal(calls.persistHits + calls.persistRemember, PERSIST_FRAMES, JSON.stringify(calls));
      assert.equal(calls.emitRows, calls.persistRemember + calls.othersOnly, JSON.stringify(calls));
      assert.equal(calls.othersOnly, calls.persistHits, JSON.stringify(calls));
      assert.ok(calls.persistHits >= 10 && calls.persistRemember >= 10, JSON.stringify(calls));
      t.diagnostic(`ySort ${ySort}${casters ? '' : ', no ShadowCaster'}: ${JSON.stringify(calls)}`);
    });
  }
}

test('emitSpriteQueue through the kernel takes the persist frames the JS takes and writes what it writes', async (t) => {
  await runWiredPersist(t, [{ ySort: true, seed: 0xa11 }, { ySort: false, seed: 0xa12 }, { ySort: true, seed: 0xa13 }], true);
});

test('without ShadowCaster the kernel leaves the shadow terms the full emit wrote (E-117)', async (t) => {
  await runWiredPersist(t, [{ ySort: true, seed: 0xa13 }], false);
});

// E-188: with the keyed decorations' records laid out, a decoration row's key is its pool slot past the entities, marked
// when the statics the row got differ from the ones its slot last emitted (a texture, an alpha, a tint, the zoom's fade),
// or its record is from an earlier epoch (pre-render moves it when Pixi asks for every statics again). The first
// emit of a slot marks it; its rows later in the same frame do not need to.
test('DX-FACES: a decoration keyed by its slot is marked when its face changes', async () => {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, faces: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  SpriteRenderer.keyedDirty.fill(1);
  const frame = () => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS | EMIT_TILES_DIRTY;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    const marked = new Map();
    for (let r = 0; r < n; r++) {
      if (w._renderableType[r] !== 2) continue;
      const d = w._renderableIndex[r];
      if (!marked.has(d)) marked.set(d, w.renderQueueKey[r] >= KEY_CHANGED);
    }
    return marked;
  };
  const drawn = [...frame().keys()];
  assert.ok(drawn.length > 50, 'decorations drawn');
  assert.ok([...frame().values()].every((x) => !x), 'faces that held mark none');
  const [d0, d1] = drawn;
  DecorationComponent.faceOct[d0] = (DecorationComponent.faceOct[d0] ^ 0x0102) || 0x0101;
  DecorationComponent.faceZ[d1] = (DecorationComponent.faceZ[d1] + 8) & 0xffff;
  const m = frame();
  assert.deepEqual(drawn.filter((d) => m.get(d)), [d0, d1], 'a normal and a height mark their slot alone');
});

test('N-450: a decoration keyed by its slot is marked when its depth foot code changes, a face never by its foot', async () => {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, faces: true, feet: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  SpriteRenderer.keyedDirty.fill(1);
  const frame = () => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS | EMIT_TILES_DIRTY;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    const marked = new Map();
    for (let r = 0; r < n; r++) {
      if (w._renderableType[r] !== 2) continue;
      const d = w._renderableIndex[r];
      if (!marked.has(d)) marked.set(d, w.renderQueueKey[r] >= KEY_CHANGED);
    }
    return marked;
  };
  const drawn = [...frame().keys()];
  assert.ok(drawn.length > 50, 'decorations drawn');
  assert.ok([...frame().values()].every((x) => !x), 'feet that held mark none');
  const plain = drawn.filter((d) => DecorationComponent.faceOct[d] === 0 && Math.abs(DecorationComponent.depthFootDy[d]) < 1000);
  const face = drawn.find((d) => DecorationComponent.faceOct[d] !== 0);
  assert.ok(plain.length >= 2 && face !== undefined);
  const [d0, d1] = plain;
  DecorationComponent.depthFootDy[d0] = DecorationComponent.depthFootDy[d0] === 37.5 ? 38.5 : 37.5;
  DecorationComponent.depthFootDy[d1] += 1;
  DecorationComponent.depthFootDy[face] = 99;
  const m = frame();
  assert.deepEqual(drawn.filter((d) => m.get(d)), [d0, d1], 'a foot whose code moved marks its slot alone, a face none');
});

// A row belongs to whatever sorts there next: a zoom changes what is on screen, and every row after that changes hands.
test('DX-FACES: a sprite that sorts into a row a face held carries no face', async () => {
  const k = await setup({ ySort: true, faces: true });
  const { worker: w, b, source, count, maxItems } = k;
  const n = Math.min(count, maxItems);
  const emit = () => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, source));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS | EMIT_TILES_DIRTY;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
  };
  emit();
  const faces = [];
  const plain = [];
  for (let r = 0; r < n; r++) {
    const e = w._renderableIndex[r];
    if (w._renderableType[r] === 2 && w.renderQueueTileOffsetU[r] !== 0) faces.push(r);
    if (w._renderableType[r] === 0 && SpriteRenderer.repeatX[e] === 0 && SpriteRenderer.repeatY[e] === 0) plain.push(r);
  }
  const pairs = Math.min(faces.length, plain.length);
  assert.ok(pairs > 50, `${pairs} rows change hands`);
  for (let p = 0; p < pairs; p++) {
    const [a, c] = [faces[p], plain[p]];
    const [type, index] = [w._renderableType[a], w._renderableIndex[a]];
    w._renderableType[a] = w._renderableType[c];
    w._renderableIndex[a] = w._renderableIndex[c];
    w._renderableType[c] = type;
    w._renderableIndex[c] = index;
  }
  emit();
  for (let p = 0; p < pairs; p++) {
    assert.equal(w.renderQueueTileOffsetU[faces[p]], 0, `row ${faces[p]}: a sprite is no face`);
    assert.equal(w.renderQueueTileOffsetV[faces[p]], 0, `row ${faces[p]}: and has no face's height`);
    const d = w._renderableIndex[plain[p]];
    assert.equal(w.renderQueueTileOffsetU[plain[p]], DecorationComponent.faceOct[d], `row ${plain[p]}: the face that moved there`);
  }
});

test('E-188: the emit keys a decoration by its pool slot, marked when its statics moved', async () => {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true });
  const { worker: w, b, source, count, maxItems } = k;
  assert.ok(b.decoKeyedByte >= 0, 'the records are laid out');
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  SpriteRenderer.keyedDirty.fill(1);
  const frame = () => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    // Each decoration slot drawn this frame: whether its first row was marked; and every row's key.
    const marked = new Map();
    for (let r = 0; r < n; r++) {
      const raw = w.renderQueueKey[r];
      const key = (raw & ~KEY_FLAGS) >>> 0;
      if (w._renderableType[r] === 0) {
        assert.equal(key, w._renderableIndex[r], `row ${r}: a sprite keeps its entity's key`);
        continue;
      }
      if (w._renderableType[r] !== 2) continue;
      const d = w._renderableIndex[r];
      assert.equal(key, N + d, `row ${r}: decoration ${d}'s key is its slot past the entities`);
      if (!marked.has(d)) marked.set(d, raw >= KEY_CHANGED);
      else assert.ok(raw < KEY_CHANGED, `row ${r}: decoration ${d}'s later row is not marked again`);
    }
    return marked;
  };
  const all = (m) => [...m.values()].every(Boolean);
  const none = (m) => [...m.values()].every((x) => !x);
  let m = frame();
  assert.ok(m.size > 50, `decorations drawn (${m.size})`);
  assert.ok(all(m), 'the first emit marks every decoration');
  assert.ok(none(frame()), 'statics that held mark none');
  const drawn = [...m.keys()];
  const [d0, d1, d2] = drawn;
  DecorationComponent.textureId[d0] = (DecorationComponent.textureId[d0] + 1) % 12;
  DecorationComponent.alpha[d1] *= 0.5;
  DecorationComponent.tint[d2] = (DecorationComponent.tint[d2] ^ 0x00ff00) >>> 0;
  m = frame();
  assert.deepEqual(drawn.filter((d) => m.get(d)), [d0, d1, d2], 'a texture, an alpha and a tint mark their slot alone');
  assert.ok(none(frame()));
  w._decorationZoomAlpha = 0.5;
  assert.ok(all(frame()), 'the zoom\'s fade moves every decoration\'s alpha');
  assert.ok(none(frame()));
  bumpEmitDecorationEpoch(b);
  assert.ok(all(frame()), 'a new epoch marks every decoration');
  assert.ok(none(frame()));
});

// E-194: with the keyed LiquidFun records laid out, a LiquidFun row's key is its particle index past the keyed
// decorations, marked as a decoration's is: when the statics its row got differ from the ones that index last emitted
// (LiquidFun compacts its buffers, so a particle that moved index is marked where its statics differ), or the record is
// from an earlier epoch. Pixi's copy, replayed from the marked rows, always holds every LiquidFun row's statics.
test('E-194: the emit keys a LiquidFun particle by its index past the keyed decorations, marked when its statics moved', async () => {
  const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, liquidFun: true, keyedLiquidFun: true });
  const { worker: w, b, source, count, maxItems } = k;
  assert.ok(b.lfKeyedByte >= 0, 'the records are laid out');
  assert.equal(b.lfKeyBase, N + DECOS, 'past the keyed decorations');
  const n = Math.min(count, maxItems);
  const kernelSource = { ...source, persist: true };
  const lf = w.liquidFun;
  const white = w._resolveBuiltinTextureId('_whiteCircle');
  SpriteRenderer.keyedDirty.fill(1);
  // Pixi's statics texture for the LiquidFun keys, as the marked rows leave it.
  const copy = new Uint32Array(LFN * 12);
  // check: Pixi's copy holds every row's statics (not after a change physics did not announce, by design).
  const frame = (check = true) => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
    assert.ok(writeEmitLiquidFunColumns(b, lf, w._prevLfX, w._prevLfY, 0, w._poseAlpha, white));
    const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
    assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
    const marked = new Map();
    for (let r = 0; r < n; r++) {
      if (w._renderableType[r] !== 7) continue;
      const raw = w.renderQueueKey[r];
      const p = w._renderableIndex[r];
      assert.equal((raw & ~KEY_FLAGS) >>> 0, N + DECOS + p, `row ${r}: particle ${p}'s key`);
      assert.equal(raw & KEY_TEX_ONLY, 0, `row ${r}: a LiquidFun mark is never the texture alone`);
      if (!marked.has(p)) marked.set(p, raw >= KEY_CHANGED);
      else assert.ok(raw < KEY_CHANGED, `row ${r}: particle ${p}'s later row is not marked again`);
      if (raw >= KEY_CHANGED) copy.set(rowStatics(w, r, !!b.gpuFrames), p * 12);
    }
    for (let r = 0; check && r < n; r++) {
      if (w._renderableType[r] !== 7) continue;
      const p = w._renderableIndex[r];
      const want = rowStatics(w, r, !!b.gpuFrames);
      for (let j = 0; j < 12; j++) {
        if (copy[p * 12 + j] !== want[j]) assert.fail(`row ${r}: particle ${p}'s statics word ${j} is stale in the copy`);
      }
    }
    return marked;
  };
  const all = (m) => [...m.values()].every(Boolean);
  const none = (m) => [...m.values()].every((x) => !x);
  let m = frame();
  assert.ok(m.size > 20, `LiquidFun particles drawn (${m.size})`);
  assert.ok(all(m), 'the first emit marks every particle');
  // Moving changes no statics.
  for (let s = 0; s < LFN; s++) { lf.x[s] += 3; lf.y[s] -= 2; lf.rotC[s] = Math.cos(s); lf.rotS[s] = Math.sin(s); }
  assert.ok(none(frame()), 'a frame of moves marks none');
  const drawn = [...m.keys()];
  const [p0, p1, p2, p3] = drawn;
  // Step 2: physics announces each change to the statics by moving its counter; the emit reads its records only then.
  assert.ok(lf.staticsEpoch, 'the render buffer has the counter');
  const announce = () => Atomics.add(lf.staticsEpoch, 0, 1);
  lf.tint[p0] = (lf.tint[p0] ^ 0x00ff00) >>> 0;
  lf.scaleX[p1] *= 1.5;
  lf.alpha[p2] *= 0.5;
  lf.textureId[p3] = lf.textureId[p3] === 2 ? 3 : 2;
  assert.ok(none(frame(false)), 'a change physics did not announce is not looked for');
  announce();
  m = frame();
  assert.deepEqual(drawn.filter((p) => m.get(p)), [p0, p1, p2, p3], 'a tint, a scale, an alpha and a texture mark their index alone');
  assert.ok(none(frame()));
  // A compaction moves particles to other indices: two that trade indices (and statics) mark both, nothing else.
  const [a, c] = [drawn[4], drawn[5]];
  for (const key of ['scaleX', 'scaleY', 'alpha', 'tint', 'textureId']) {
    const t = lf[key][a];
    lf[key][a] = lf[key][c];
    lf[key][c] = t;
  }
  announce();
  m = frame();
  assert.deepEqual(drawn.filter((p) => m.get(p)), [a, c], 'two particles that traded indices mark both');
  assert.ok(none(frame()));
  bumpEmitDecorationEpoch(b);
  assert.ok(all(frame()), 'a new epoch marks every particle');
  assert.ok(none(frame()));
  // A frame with the counter unmoved reads no record: a record made stale behind the emit's back stays unread.
  const recs = new Uint32Array(k.m.buffer, b.lfKeyedByte, LFN * 8);
  const saved = recs.slice();
  recs.fill(0xdeadbeef);
  assert.ok(none(frame()), 'the records were not read');
  announce();
  assert.ok(all(frame()), 'read again once physics announces a change');
  recs.set(saved);
});

// E-492: with the keyed particle slots laid out, a particle row's key is its slot past the keyed LiquidFun particles,
// marked on every row (Pixi's keyed pack sends its statics only where its texture does not hold them); without them, and
// past them, the row has no key.
test('E-492: the emit keys a particle by its slot past the keyed LiquidFun particles, every row marked', async () => {
  for (const keyedParticles of [true, false]) {
    const k = await setup({ ySort: true, keyed: true, keyedDecorations: true, particles: true, keyedParticles });
    const { worker: w, b, source, count, maxItems } = k;
    assert.equal(b.pKeyedCount, keyedParticles ? POOL : 0, 'the keyed slots');
    assert.equal(b.pKeyBase, N + DECOS, 'past the keyed decorations (no LiquidFun particles here)');
    const n = Math.min(count, maxItems);
    const kernelSource = { ...source, persist: true };
    SpriteRenderer.keyedDirty.fill(1);
    for (let f = 0; f < 3; f++) {
      w._clockNow = clockAt(f);
      assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, kernelSource));
      assert.ok(writeEmitParticleColumns(b, ParticleComponent, w._resolveBuiltinTextureId('_whiteCircle'),
        w.zenithalMaxHeight, w.zenithalScaleFactor, w.zenithalAlphaFade));
      const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
      assert.equal(b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand), n);
      let rows = 0;
      for (let r = 0; r < n; r++) {
        if (w._renderableType[r] !== 1) continue;
        rows++;
        const p = w._renderableIndex[r];
        const want = keyedParticles ? ((N + DECOS + p) | KEY_CHANGED) >>> 0 : 0xffffffff;
        if (w.renderQueueKey[r] !== want) assert.fail(`frame ${f} row ${r}: particle ${p}'s key ${w.renderQueueKey[r]}, not ${want}`);
      }
      assert.ok(rows > 20, `frame ${f}: particle rows drawn (${rows})`);
    }
  }
});

// N-220: the gate slots of the bullets, glows, particles and LiquidFun (bActive, lColor, pcX, lfX) were written only by
// their own column writers, and a frame whose table only writeEmitColumns wrote (the persist path's callers, the ASan
// harness) read what an earlier frame left there: an address past the memory trapped emit_rows in trail_row. Every
// table now starts its frame with the gates shut; a writer opens its own.
test('N-220: a frame through writeEmitColumns alone reads no stale gate (bullets, glows, particles, LiquidFun)', async () => {
  const GATES = ['bActive', 'lColor', 'pcX', 'lfX'];
  const SLOT = Object.fromEntries(GATES.map((name) => [name, EMIT_SLOTS.indexOf(name)]));
  const k = await setup({ ySort: true, bullets: true, lights: true, particles: true });
  const { worker: w, b, source, count, maxItems } = k;
  const flags = EMIT_SORT_KEY | EMIT_Y_SORT | EMIT_BOUNDS;
  const frame = () => {
    assert.ok(writeEmitColumnsNext(b, w, SpriteRenderer, ShadowCaster, DecorationComponent, source));
    return b.emitRows(b.tableByte, count, maxItems, flags, DT / 1000, w._decorationZoomAlpha, w._zBand);
  };
  const start = k.snapshot();
  for (const s of GATES) b.table[SLOT[s]] = 0;
  const clean = frame();
  const cleanQueue = k.snapshot().queue;
  k.restore(start);
  const past = (b.buffer.byteLength + 65536) >>> 0;
  for (const s of GATES) b.table[SLOT[s]] = past;
  const stale = frame();
  for (const s of GATES) assert.equal(b.table[SLOT[s]], 0, `${s}: shut by writeEmitColumns`);
  assert.equal(stale, clean);
  assert.deepEqual(k.snapshot().queue, cleanQueue, 'the rows a frame with clean gates writes');
});
