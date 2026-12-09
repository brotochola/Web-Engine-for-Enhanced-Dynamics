/**
 * Pre-render's emit (wasm/preRenderEmit.c emit_rows, persist_frame, persist_remember) under ASan, on
 * preRenderEmitWasm.test.js's scenes: the real PreRenderWorker initialized as the test initializes it, but on the ASan
 * module's memory, every region of the render-queue memory (createRenderQueueMemory's layout: the queues, the emit's
 * component blocks and state, the collect's pose and bullet blocks, the custom layers) moved into a malloc'd block of
 * its own, 64-byte aligned as the product aligns them, at the bytes renderQueueMemoryRegions gives it; so an access past
 * a region's end lands in a redzone instead of the next region. The columns inside one component block or one queue stay
 * where the product lays them.
 * The emit keeps state from frame to frame, so each kernel call is run twice from the same bytes: every block of the
 * case is copied, the ASan kernel runs, its blocks are copied, the first copy is put back, the shipped kernel runs, and
 * every block must hold the same bytes after both (a write to the wrong region shows too). Cases: the test's runCase
 * scenes (Y-sort on and off, faces, keyed frames, a queue filled to its capacity, bullets, glows, particles with their
 * alpha fade, LiquidFun interpolated and not, without baseAlpha, keyed decorations and LiquidFun), 30 frames each, and
 * its persist path (persist_frame and persist_remember on alternating buffers, with dirty sprites, changed animations,
 * swapped rows and a frame past its animation's end on schedule), Y-sorted and not, the stash in the queue and not.
 * DX-GPUANIM phase 6: piece roots (collector type 6, Adobe and .lpc) on preRenderEmitPieceRoots.test.js's scene, frame
 * after frame, as one row for the GPU to expand (setEmitGpuPieces on) or none (off: held back; DX-ONEPATH, the CPU
 * expansion is gone), small queues and capacities included: roots that also draw a sprite, a root slot that turns into a
 * sprite and back, roots out of the queue for a frame, clips out of range, with no layers or of more than 255, GPU pieces
 * switched on and off between frames.
 */
import { relocateTree } from '../asanCases.mjs';

const N = 700;
const DECOS = 300;
const MAX = 900;
const DT = 1000 / 60;
const POOL = 64;
const LFN = 96;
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

async function imports(ctx) {
  const mods = await Promise.all([
    'src/components/transform.js', 'src/components/spriteRenderer.js', 'src/components/shadowCaster.js',
    'src/components/decorationComponent.js', 'src/components/particleComponent.js', 'src/components/bulletComponent.js',
    'src/components/lightEmitter.js', 'src/core/layer.js', 'src/render/renderQueueLayout.js', 'src/render/gpuQueueLayout.js',
    'src/util/renderQueueMemory.js', 'src/util/wasmMemoryMap.js', 'src/util/particleMemory.js', 'src/render/liquidFunRender.js',
    'src/workers/preRenderEmitClient.js', 'tests/bench/workerHarness.mjs', 'src/render/gpuPackClient.js',
  ].map((p) => ctx.importRepo(p)));
  const [tr, sr, sc, dc, pc, bc, le, layer, rql, gql, rqm, map, pm, lfr, client, harness, pack] = mods;
  return {
    Transform: tr.Transform, SpriteRenderer: sr.SpriteRenderer, ShadowCaster: sc.ShadowCaster,
    DecorationComponent: dc.DecorationComponent, ParticleComponent: pc.ParticleComponent, BulletComponent: bc.BulletComponent,
    LightEmitter: le.LightEmitter, Layer: layer.Layer, rql, gql, rqm, map, pm, lfr, client, harness, pack,
  };
}

/** preRenderEmitWasm.test.js textureMetadata: sheets 1-3 with 1-, 2-, 5- and 13-frame animations, sheet 4 without. */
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
    animationFrameStart, animationFrameCount, proxyToGlobalAnim, animationNameToIndex, totalFrames: offset,
    frameWidth: Uint16Array.from(widths), frameHeight: Uint16Array.from(heights),
  };
}

/** renderQueueMemory.js pixiExtraSpec (not exported): the Pixi pack scratch beyond its rows, as the memory sizes it. */
function pixiExtraSpec(S, emit, maxItems) {
  if (!emit) return null;
  const tableSlots = S.rqm.GPU_PACK_TABLE_SLOTS + 2 * ((emit.customLayers && emit.customLayers.length) | 0);
  const keyRows = emit.pixiKeyed
    ? S.gql.gpuIndexedStaticRows((emit.entities | 0) + (emit.keyedDecorations | 0) + (emit.keyedLiquidFun | 0) + (maxItems | 0))
    : 0;
  return { glowRows: emit.pixiGlowRows | 0, tableSlots, tableBytes: tableSlots * S.pack.GPU_PACK_COLUMNS.length * 4, keyRows };
}

/** DX-ONEPATH decision 2: the bytes of textureMetadata()'s tables in the emit's region (-1 in a revision before it). */
function textureTablesBytes(S) {
  return typeof S.map.emitTextureTablesLayout === 'function' ? S.map.emitTextureTablesLayout(textureMetadata()).bytes : -1;
}

/**
 * The test's setup on the ASan module's memory: the product layout relocated region by region (relocateTree), the
 * worker initialized on it, every column filled as the test fills it, the emit kernel bound.
 */
async function setup(ctx, S, o) {
  const { session } = ctx;
  const { Transform, SpriteRenderer, ShadowCaster, DecorationComponent, ParticleComponent, BulletComponent, LightEmitter } = S;
  const ySort = o.ySort;
  const maxItems = o.maxItems ?? MAX;
  const count = o.count ?? MAX;
  const seed = o.seed ?? 0x5eed;
  const caps = S.gql.gpuQueueCaps(maxItems, { enabled: false });
  const collect = o.bullets || o.lights
    ? {
        entities: N, transformBytes: Transform.getBufferSize(N), colliderBytes: 0, rigidBodyBytes: 0,
        bullets: o.bullets ? { bullets: POOL, entities: N, componentBytes: BulletComponent.getBufferSize(POOL), impacts: 8 } : null,
        visibility: null,
      }
    : null;
  const emitSpec = {
    entities: N,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: ShadowCaster.getBufferSize(N),
    decorationBytes: DecorationComponent.getBufferSize(DECOS),
    lightBytes: o.lights ? LightEmitter.getBufferSize(N) : 0,
    particleBytes: o.particles ? S.pm.particleMemoryBytes(POOL, ParticleComponent.getBufferSize(POOL)) : 0,
    liquidFun: o.liquidFun ? { maxCount: LFN, renderBytes: S.lfr.liquidFunRenderByteSize(LFN) } : null,
    customLayers: o.customLayer ? [{ layerId: CL, maxItems: CLMAX, queueBytes: S.rql.computeBufferSize(CLMAX) }] : [],
    pixiKeyed: !!o.keyed,
    keyedDecorations: o.keyed && o.keyedDecorations ? DECOS : 0,
    keyedLiquidFun: o.keyed && o.liquidFun && o.keyedLiquidFun ? LFN : 0,
    // DX-ONEPATH decision 2: the texture tables' region, exactly the metadata's (a revision before it ignores the key).
    textureBytes: textureTablesBytes(S),
  };
  const queueBytes = S.rql.computeBufferSize(maxItems);
  const gpuQueueBytes = S.gql.computeGpuQueueBufferSize(caps);
  const product = S.rqm.createRenderQueueMemory(maxItems, queueBytes, gpuQueueBytes, emitSpec, null, null, false, collect);
  const tableBytes = S.rqm.GPU_PACK_TABLE_SLOTS * S.pack.GPU_PACK_COLUMNS.length * 4;
  // The product's whole map (its keyed marks and held textures too); a revision older than renderQueueMemoryMap, the
  // wasmMemoryMap regions alone.
  const map = S.rqm.renderQueueMemoryMap
    ? S.rqm.renderQueueMemoryMap(maxItems, queueBytes, gpuQueueBytes, emitSpec, null, null, false, collect)
    : S.map.renderQueueMemoryRegions(queueBytes, gpuQueueBytes, maxItems, tableBytes, emitSpec, null, null, 0, collect, null,
      pixiExtraSpec(S, emitSpec, maxItems));
  if (map.regions.queueB.byte !== product.layout.queueBByte || map.regions.emitTable.byte !== product.layout.emit.tableByte) {
    throw new Error('preRenderEmit: the region map and createRenderQueueMemory disagree');
  }
  const { layout } = relocateTree(session, map, product.layout, ['emit', '']);
  const e = layout.emit;
  const buffer = session.buffer;
  const memory = session.memory;
  const pm = o.particles
    ? S.pm.createParticleMemory(POOL, ParticleComponent.getBufferSize(POOL), { memory, baseByte: e.particleMemoryByte, bytes: e.particleMemoryBytes })
    : null;
  const buffers = {
    componentData: {
      ...S.harness.coreComponentData(N),
      SpriteRenderer: buffer,
      ShadowCaster: buffer,
      DecorationComponent: buffer,
      LightEmitter: o.lights ? buffer : new SharedArrayBuffer(LightEmitter.getBufferSize(N)),
      ParticleComponent: o.particles ? buffer : new SharedArrayBuffer(ParticleComponent.getBufferSize(POOL)),
      BulletComponent: o.bullets ? buffer : new SharedArrayBuffer(BulletComponent.getBufferSize(POOL)),
    },
    componentDataByte: {
      SpriteRenderer: e.spriteRendererByte,
      ShadowCaster: e.shadowCasterByte,
      DecorationComponent: e.decorationByte,
      ...(o.bullets ? { BulletComponent: layout.collect.bullets.componentByte } : {}),
      ...(o.lights ? { LightEmitter: e.lightEmitterByte } : {}),
      ...(o.particles ? { ParticleComponent: pm.layout.componentByte } : {}),
    },
    ...(o.liquidFun ? { liquidFunRender: buffer, liquidFunRenderByte: e.liquidFunRenderByte } : {}),
  };
  for (const C of [SpriteRenderer, ShadowCaster, DecorationComponent, LightEmitter]) C.clearArrays();
  const meta = textureMetadata();
  const worker = await S.harness.loadWorker('preRenderWorker.js', 'preRenderWorker');
  await S.harness.initWorker(worker, {
    config: { worldWidth: 4000, worldHeight: 3000, preRender: { interpolation: false }, renderer: { ySort } },
    globalEntityCount: N,
    buffers,
    extra: {
      maxDecorations: DECOS,
      maxParticles: POOL,
      maxBullets: POOL,
      liquidFunMaxCount: o.liquidFun ? LFN : 0,
      textureMetadata: meta,
      ...(o.customLayer ? {
        customLayerRenderQueues: {
          [CL]: {
            dataA: buffer, dataAByte: e.customLayers[0].queueAByte, dataB: buffer, dataBByte: e.customLayers[0].queueBByte,
            collectorByte: e.customLayers[0].collectorByte, maxItems: CLMAX, layerId: CL, layerName: 'fx',
          },
        },
      } : {}),
      renderQueueMemory: memory,
      renderQueueLayout: layout,
      renderQueue: {
        maxItems,
        sync: new SharedArrayBuffer(8),
        dataA: buffer,
        dataAByte: layout.queueAByte,
        dataB: buffer,
        dataBByte: layout.queueBByte,
        cameraA: new SharedArrayBuffer(S.rql.RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(S.rql.RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: buffer,
        entityTextureByte: e.lastTextureByte,
      },
    },
  });
  S.harness.bindPoseColumns(N);
  if (o.lights) {
    const pose = layout.collect.poseByte;
    Transform.x = new Float32Array(buffer, pose, N);
    Transform.y = new Float32Array(buffer, pose + 4 * N, N);
    Transform.rotC = new Float32Array(buffer, pose + 12 * N, N);
    Transform.rotS = new Float32Array(buffer, pose + 16 * N, N);
  }
  if (SpriteRenderer.scaleX.buffer !== buffer || worker._renderableType.buffer !== buffer) {
    throw new Error('preRenderEmit: the worker did not bind its columns on the ASan memory');
  }
  worker.zenithalMaxHeight = 220;
  worker.zenithalScaleFactor = 0.5;
  worker.zenithalAlphaFade = o.alphaFade ?? 0;
  worker._decorationZoomAlpha = 0.75;
  worker._animEndByType = new Uint8Array(256).fill(1);

  const r = rng(seed);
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
    sr.repeatX[i] = i % 17 === 0 ? 32 : 0;
    sr.repeatY[i] = i % 23 === 0 ? 48 : 0;
    sr.tileMode[i] = i % 2 ? 2 : 1;
    sr.tileOffsetU[i] = (i * 977) & 0xffff;
    sr.tileOffsetV[i] = (i * 331) & 0xffff;
    sr.boundsHalfW[i] = 10 + (i % 40);
    sr.boundsHalfH[i] = 12 + (i % 30);
    sr.spritesheetId[i] = i % 41 === 0 ? 0 : i % 29 === 0 ? 4 : 1 + (i % 3);
    sr.animationState[i] = sr.spritesheetId[i] === 4 ? (i & 1) : i % 4;
    sr.isAnimated[i] = i % 7 === 0 ? 0 : 1;
    sr.animationSpeed[i] = 0.1 + r() * 0.9;
    // DX-GPUANIM: the clock rate in frames a ms (not rounded to an f16: the kernel takes any).
    sr.animationRate[i] = Math.fround(sr.animationSpeed[i] * 0.06);
    sr.loop[i] = i % 11 === 0 ? 0 : 1;
    ShadowCaster.active[i] = i % 4 === 0 ? 0 : 1;
    ShadowCaster.heightMultiplier[i] = i % 13 === 0 ? NaN : i % 19 === 0 ? -0 : r() * 2;
    ShadowCaster.anchorOffsetX[i] = i % 9 === 0 ? -0 : r();
    ShadowCaster.anchorOffsetY[i] = i % 10 === 0 ? NaN : r();
    worker.entityFrameIndex[i] = (i * 7) % 15;
    // DX-GPUANIM: a stamp up to 4 s back (the draw the old clock's phase took); anchors made on the first frame.
    sr.animationStart[i] = (987654 - ((r() * 4000) | 0)) & 0x3fffffff;
  }
  for (let d = 0; d < DECOS; d++) {
    DecorationComponent.scaleX[d] = r();
    DecorationComponent.scaleY[d] = r();
    DecorationComponent.alpha[d] = r();
    DecorationComponent.tint[d] = (r() * 0xffffff) >>> 0;
    DecorationComponent.textureId[d] = d % 47 === 0 ? meta.animationFrameStart.length + 9 : d % 12;
    DecorationComponent.anchorX[d] = r();
    DecorationComponent.anchorY[d] = r();
    DecorationComponent.faceOct[d] = o.faces && d % 3 !== 0 ? 0x0101 + ((r() * 0xfafa) | 0) : 0;
    DecorationComponent.faceZ[d] = o.faces && d % 3 !== 0 ? (r() * 0xffff) | 0 : 0;
  }
  worker._faces = !!o.faces;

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

  const rl = rng(seed ^ 0x9107);
  const le = LightEmitter;
  for (let i = 0; i < N; i++) {
    const radius = i % 11 === 0 ? 0 : i % 13 === 0 ? (i & 1 ? 5 : 11) : 70 + rl() * 1400;
    le.radius[i] = i % 17 === 0 ? NaN : i % 19 === 0 ? -0 : radius;
    le.glow[i] = [0, 0.4, 1.2, 0.0005][i % 4];
    le.brightness[i] = i % 5 === 0 ? 0.5 : 1;
    le.glowOffsetY[i] = i % 7 === 0 ? NaN : i % 9 === 0 ? -0 : rl() * 60 - 50;
    le.color[i] = (rl() * 0xffffffff) >>> 0;
    Transform.x[i] = i % 23 === 0 ? -0 : rl() * 4000;
    Transform.y[i] = rl() * 3000;
    le.offsetX[i] = i % 3 === 0 ? rl() * 40 - 20 : 0;
    le.offsetY[i] = i % 3 === 0 ? rl() * 40 - 20 : 0;
    const facing = rl() * 6.283;
    Transform.rotC[i] = Math.cos(facing);
    Transform.rotS[i] = Math.sin(facing);
  }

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

  if (o.liquidFun) {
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
    if (o.noBaseAlpha) lf.baseAlpha = null;
    worker.interpolatePhysicsPose = !!o.interpolate;
    worker._prevLfCount = 12;
    worker._poseAlpha = 0.37;
  }

  const types = [];
  const indices = [];
  let other = 0;
  let pnext = 0;
  let lfnext = 0;
  const unique = o.keyed ? Array.from({ length: N }, (_, i) => (i * 389) % N) : null;
  let un = 0;
  for (let k = 0; k < count; k++) {
    const pick = r();
    if (pick < (o.bullets ? 0.55 : 0.62)) {
      const pickEntity = Math.floor(r() * N);
      types.push(0);
      indices.push(o.keyed ? unique[un++ % N] : pickEntity);
    } else if (pick < (o.bullets ? 0.75 : 0.92)) {
      types.push(2);
      indices.push(Math.floor(r() * DECOS));
    } else if (o.particles && k % 3 === 1) {
      types.push(1);
      indices.push(pnext++ % POOL);
    } else if (o.liquidFun && k % 3 === 2) {
      types.push(7);
      indices.push(lfnext++ % LFN);
    } else if (o.lights && k % 3 !== 0) {
      types.push(3);
      indices.push((k * 7919) % N);
    } else if (o.bullets) {
      types.push([1, 3, 4, 5][other % 4]);
      indices.push((other >> 2) % POOL);
      other++;
    } else {
      types.push([1, 3, 4, 5][k % 4]);
      indices.push(k % POOL);
    }
  }
  const q = { x: worker.renderQueueX, y: worker.renderQueueY, rc: worker.renderQueueRotC, rs: worker.renderQueueRotS, z: worker.renderQueueZ };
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
    q.x, q.y, q.rc, q.rs, q.z, !!o.persist, true, ySort);
  const b = await S.client.bindPreRenderEmit(memory, e);
  if (!S.client.writeEmitTextures(b, meta)) throw new Error('preRenderEmit: the metadata does not fit the tables');
  return { worker, layout, b, source, types, count, maxItems, ySort, ...o };
}

/**
 * One kernel call made twice from the same bytes: the ASan build (asanFn), then the shipped one (shippedFn), every
 * block of the case copied before and put back between them. Returns the shipped call's value, or throws a mismatch.
 */
function dualCall(session, label, asanFn, shippedFn) {
  const blocks = session.allocs.map((a) => new Uint8Array(session.buffer, a.ptr, a.bytes));
  const before = blocks.map((v) => Buffer.from(v));
  const got = asanFn();
  const after = blocks.map((v) => Buffer.from(v));
  blocks.forEach((v, i) => v.set(before[i]));
  const want = shippedFn();
  if (got !== want) return { value: want, mismatch: `${label}: returned ${got}, the shipped kernel ${want}` };
  for (let i = 0; i < blocks.length; i++) {
    if (Buffer.compare(blocks[i], after[i]) !== 0) {
      let at = 0;
      while (blocks[i][at] === after[i][at]) at++;
      return { value: want, mismatch: `${label}: '${session.allocs[i].name}' differs from the shipped kernel's at byte ${at}` };
    }
  }
  return { value: want, mismatch: null };
}

/** The kernel's three exports, ASan's and the shipped one's, with the ASan calls counted. */
function kernels(session, b) {
  const counter = { n: 0 };
  const wrap = (name) => {
    const fn = session.fn(name);
    return (...a) => {
      counter.n++;
      return fn(...a);
    };
  };
  return {
    counter,
    shipped: { emitRows: b.emitRows, persistFrame: b.persistFrame, persistTakeDirty: b.persistTakeDirty, persistRemember: b.persistRemember },
    asan: { emitRows: wrap('emit_rows'), persistFrame: wrap('persist_frame'), persistTakeDirty: wrap('persist_take_dirty'), persistRemember: wrap('persist_remember') },
  };
}

/** The test's runCase, the kernel half: `frames` frames of emit_rows, each run twice (dualCall). */
function emitCase(S, opts, frames) {
  return async (ctx) => {
    const { session } = ctx;
    const k = await setup(ctx, S, opts);
    const { worker, b, source, count, maxItems } = k;
    const C = S.client;
    const K = kernels(session, b);
    const kernelSource = k.keyed ? { ...source, persist: true } : source;
    if (k.keyed) S.SpriteRenderer.keyedDirty.fill(1);
    let rows = 0;
    for (let f = 0; f < frames; f++) {
      b.testKeyFrame = (b.testKeyFrame | 0) + 1;
      C.setEmitKeyFrames(b, b.testKeyFrame, b.testKeyFrame - 1);
      // DX-GPUANIM: each frame 1/60 s later on the sprites' clock.
      worker._clockNow = (987654 + Math.floor(f * DT)) & 0x3fffffff;
      if (!C.writeEmitColumns(b, worker, S.SpriteRenderer, S.ShadowCaster, S.DecorationComponent, kernelSource)) {
        return { calls: K.counter.n, rows, mismatch: `frame ${f}: a column is not in the memory` };
      }
      C.writeEmitBulletColumns(b, S.BulletComponent, worker._resolveBuiltinTextureId('_bulletTrail'));
      C.writeEmitGlowColumns(b, S.LightEmitter, S.Transform, worker._resolveBuiltinTextureId('_lightHalo'));
      C.writeEmitParticleColumns(b, S.ParticleComponent, worker._resolveBuiltinTextureId('_whiteCircle'),
        worker.zenithalMaxHeight, worker.zenithalScaleFactor, worker.zenithalAlphaFade);
      const lfPrev = worker.interpolatePhysicsPose && worker._prevLfX ? worker._prevLfCount : 0;
      C.writeEmitLiquidFunColumns(b, worker.liquidFun, worker._prevLfX, worker._prevLfY, lfPrev, worker._poseAlpha,
        worker._resolveBuiltinTextureId('_whiteCircle'));
      const tilesDirty = worker.renderQueueTileMode !== null && (worker._faces || worker._tiledTileColumns.has(worker.renderQueueTileMode));
      const flags = C.EMIT_SORT_KEY | (k.ySort ? C.EMIT_Y_SORT : 0) | (tilesDirty ? C.EMIT_TILES_DIRTY : 0) | C.EMIT_BOUNDS;
      const args = [b.tableByte, count, maxItems, flags, DT / 1000, worker._decorationZoomAlpha, worker._zBand];
      const d = dualCall(session, `frame ${f}`, () => K.asan.emitRows(...args), () => K.shipped.emitRows(...args));
      if (d.mismatch) return { calls: K.counter.n, rows, mismatch: d.mismatch };
      if (d.value === C.EMIT_DECLINED) return { calls: K.counter.n, rows, mismatch: `frame ${f}: the kernel declined the frame` };
      rows += d.value;
      if (b.results[2] && worker.renderQueueTileMode !== null) worker._tiledTileColumns.add(worker.renderQueueTileMode);
    }
    return { calls: K.counter.n, rows, mismatch: null };
  };
}

/** The test's persistSchedule: the frames' poses, and what makes a frame miss, on schedule. */
function persistSchedule(S, k, { inQueue, seed }) {
  const { worker, count } = k;
  const SR = S.SpriteRenderer;
  const cType = worker._renderableType;
  const cIndex = worker._renderableIndex;
  const sprites = [];
  for (let r = 0; r < count; r++) if (cType[r] === 0) sprites.push(r);
  for (const r of sprites.slice(0, 60)) if (SR.isAnimated[cIndex[r]]) SR.animationRate[cIndex[r]] = NaN;
  const animatedRow = sprites.find((r) => SR.isAnimated[cIndex[r]] && SR.spritesheetId[cIndex[r]] === 2 && SR.animationState[cIndex[r]] === 3);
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
    if (f % 7 === 3) for (let j = 0; j < 5; j++) SR.renderDirty[cIndex[sprites[Math.floor(r() * sprites.length)]]] = 1;
    if (f % 11 === 5) {
      const idx = cIndex[sprites[Math.floor(r() * sprites.length)]];
      if (SR.spritesheetId[idx] !== 4) SR.animationState[idx] = (SR.animationState[idx] + 1) % 4;
    }
    if (f % 13 === 8) {
      const a = Math.floor(r() * count);
      const c = Math.floor(r() * count);
      [cType[a], cType[c]] = [cType[c], cType[a]];
      [cIndex[a], cIndex[c]] = [cIndex[c], cIndex[a]];
    }
    if (f === 17 && animatedRow !== undefined) worker.entityFrameIndex[cIndex[animatedRow]] = 99;
    if (f % 5 === 2) {
      for (let j = 0; j < 8; j++) {
        const idx = cIndex[sprites[Math.floor(r() * sprites.length)]];
        S.ShadowCaster.heightMultiplier[idx] = r() * 2;
        S.ShadowCaster.active[idx] ^= 1;
      }
    }
    return { buf, st };
  };
}

/**
 * The test's persistFrames, the kernel half: persist_frame where the buffer holds the frame, else persist_take_dirty,
 * emit_rows and persist_remember.
 */
function persistCase(S, opts, frames) {
  return async (ctx) => {
    const { session } = ctx;
    const k = await setup(ctx, S, { ...opts, persist: true });
    const { worker, b, maxItems } = k;
    const count = k.count;
    const C = S.client;
    const K = kernels(session, b);
    const SR = S.SpriteRenderer;
    const savedLayer = [S.Layer._ySorting, S.Layer.entitiesId];
    SR._zIndexUsers[0] = 1;
    if (opts.ySort) {
      S.Layer._ySorting = new Uint8Array(32);
      S.Layer.entitiesId = 0;
      S.Layer._ySorting[0] = 1;
    }
    try {
      const prepare = persistSchedule(S, k, opts);
      if (k.keyed) SR.keyedDirty.fill(1);
      const cType = worker._renderableType;
      const cIndex = worker._renderableIndex;
      const cY = worker._renderableY;
      worker._persistCount = [0, 0];
      worker._tiledTileColumns = new Set();
      let rows = 0;
      let hits = 0;
      for (let f = 0; f < frames; f++) {
        const { buf, st } = prepare(f);
        const source = worker._fillEmitSource(count, maxItems, cY, cType, cIndex, st.x, st.y, st.rc, st.rs, st.z, true, true, opts.ySort);
        b.testKeyFrame = (b.testKeyFrame | 0) + 1;
        C.setEmitKeyFrames(b, b.testKeyFrame, b.testKeyFrame - 1);
        worker._clockNow = (987654 + Math.floor(f * DT)) & 0x3fffffff;
        if (!C.writeEmitColumns(b, worker, SR, S.ShadowCaster, S.DecorationComponent, source) || !C.writePersistColumns(b, worker, SR, buf)) {
          return { calls: K.counter.n, rows, mismatch: `frame ${f}: a column is not in the memory` };
        }
        const sort = !!(worker.renderQueueSortKey && worker._queueHasOrder());
        const flags = (sort ? C.EMIT_SORT_KEY : 0) | (sort && worker._entityYSort() ? C.EMIT_Y_SORT : 0) | C.EMIT_BOUNDS;
        let hit = false;
        if (worker._persistCount[buf] === count) {
          const args = [b.tableByte, count, maxItems, flags, DT / 1000, worker._zBand];
          const d = dualCall(session, `frame ${f} persist_frame`, () => K.asan.persistFrame(...args), () => K.shipped.persistFrame(...args));
          if (d.mismatch) return { calls: K.counter.n, rows, mismatch: d.mismatch };
          hit = d.value !== C.EMIT_PERSIST_MISS;
          if (hit) hits++;
        }
        if (!hit) {
          const targs = [b.tableByte, count, maxItems];
          const take = dualCall(session, `frame ${f} persist_take_dirty`, () => K.asan.persistTakeDirty(...targs), () => K.shipped.persistTakeDirty(...targs));
          if (take.mismatch) return { calls: K.counter.n, rows, mismatch: take.mismatch };
          const tilesDirty = worker.renderQueueTileMode !== null && worker._tiledTileColumns.has(worker.renderQueueTileMode);
          const args = [b.tableByte, count, maxItems, flags | (tilesDirty ? C.EMIT_TILES_DIRTY : 0), DT / 1000, worker._decorationZoomAlpha, worker._zBand];
          const d = dualCall(session, `frame ${f} emit_rows`, () => K.asan.emitRows(...args), () => K.shipped.emitRows(...args));
          if (d.mismatch) return { calls: K.counter.n, rows, mismatch: d.mismatch };
          if (d.value === C.EMIT_DECLINED) return { calls: K.counter.n, rows, mismatch: `frame ${f}: the kernel declined the frame` };
          rows += d.value;
          if (b.results[2] && worker.renderQueueTileMode !== null) worker._tiledTileColumns.add(worker.renderQueueTileMode);
          const rargs = [b.tableByte, count, maxItems];
          const rem = dualCall(session, `frame ${f} persist_remember`, () => K.asan.persistRemember(...rargs), () => K.shipped.persistRemember(...rargs));
          if (rem.mismatch) return { calls: K.counter.n, rows, mismatch: rem.mismatch };
          worker._persistCount[buf] = count;
          if (take.value) worker._persistCount[buf ^ 1] = -1;
        } else {
          rows += count;
        }
      }
      if (hits === 0) return { calls: K.counter.n, rows, mismatch: 'no frame took the persist path' };
      return { calls: K.counter.n, rows, mismatch: null };
    } finally {
      [S.Layer._ySorting, S.Layer.entitiesId] = savedLayer;
    }
  };
}

// --- DX-GPUANIM phase 6: piece roots (collector type 6) --------------------------------------------------------------------
// preRenderEmitPieceRoots.test.js's scene on the ASan module's memory: the real worker with AdobeAnimComponent and
// LpcAnimComponent in a keyed render-queue memory (every region relocated, the Adobe asset tables' too), assets registered
// as there (a uniform Adobe one, a wide one with a frame of no layers, a clip of 300 layers that no u8 counts, and the
// .lpc fixture), roots driven frame after frame: the emit writes a root as one row for the GPU to expand (setEmitGpuPieces
// on) or holds it back, no row (off, or a queue that is not keyed), and keeps each root's last record, statics and frame
// in rootKeyed.

const PN = 40;
const PNOW = 100000;

/** preRenderEmitPieceRoots.test.js uniformAsset: `clips` lists, per clip, the layer count of each of its frames. */
function uniformAsset(clips) {
  const counts = clips.flat();
  const pieces = counts.reduce((a, b) => a + b, 0);
  const column = (value) => Float32Array.from({ length: pieces }, (_, p) => value(p));
  let frame = 0;
  let piece = 0;
  return {
    clipNames: clips.map((_, k) => `clip${k}`),
    clipFrameStart: Uint32Array.from(clips, (c) => (frame += c.length) - c.length),
    clipFrameCount: Uint16Array.from(clips, (c) => c.length),
    clipFrameRate: new Float32Array(clips.length).fill(24),
    assetBoundsMinX: -50, assetBoundsMinY: -100, assetBoundsMaxX: 50, assetBoundsMaxY: 0,
    framePieceStart: Uint32Array.from(counts, (n) => (piece += n) - n),
    framePieceCount: Uint16Array.from(counts),
    pieceTextureId: new Uint16Array(pieces),
    pieceX: column((p) => p * 3),
    pieceY: column((p) => -p),
    pieceRotation: column(() => 0),
    pieceScaleX: column(() => 1),
    pieceScaleY: column(() => 1),
    pieceAlpha: column(() => 1),
    pieceAnchorX: column(() => 0.5),
    pieceAnchorY: column(() => 0.5),
  };
}

/** The piece components, the registry with the three assets registered (a registry shared by the cases), the clock helpers. */
async function pieceImports(ctx) {
  const [adobe, lpc, registry, clips, clock, fixture] = await Promise.all([
    'src/components/adobeAnimComponent.js', 'src/components/lpcAnimComponent.js', 'src/core/adobeAnimRegistry.js',
    'src/core/animationClips.js', 'src/util/animationClock.js', 'tests/helpers/lpcFixture.mjs',
  ].map((p) => ctx.importRepo(p)));
  const R = registry.AdobeAnimRegistry;
  R.clearForSceneUnload();
  const uniformId = R.register('uniform', uniformAsset([[2, 3], [1], [4, 0, 2]]));
  // Clips: 31 layers at most, one of 1 to 3, one of no layers at all, one of 300 (past the 255 a root row counts).
  const wideId = R.register('wide', uniformAsset([[30, 12, 31], [1, 2, 3], [0, 0, 0], [300, 3]]));
  const lpcAsset = clips.lpcPieceAsset('lpc', await fixture.lpcFixtureDoc());
  const lpcId = R.register('lpc', lpcAsset);
  return {
    Adobe: adobe.AdobeAnimComponent, Lpc: lpc.LpcAnimComponent, clockRateOf: clock.clockRateOf, CLOCK_MASK: clock.CLOCK_MASK,
    ids: { uniformId, wideId, lpcId }, lpcClips: lpcAsset.clipFrameCount.length,
  };
}

/** The roots: entity, component, asset, clip, loop, how far back the clock started (ms), the rate (frames a ms). */
function pieceRoster(P) {
  const { uniformId, wideId, lpcId } = P.ids;
  const roster = [
    { entity: 0, lpc: false, asset: uniformId, clip: 0, loop: 1, back: 90, rate: 0.024 },
    { entity: 1, lpc: false, asset: uniformId, clip: 2, loop: 0, back: 700, rate: 0.03 },
    { entity: 2, lpc: false, asset: uniformId, clip: 1, loop: 1, back: 10, rate: 0.024 },
    { entity: 3, lpc: false, asset: wideId, clip: 0, loop: 1, back: 400, rate: 0.05 },
    { entity: 4, lpc: false, asset: wideId, clip: 2, loop: 1, back: 40, rate: 0.024 },
    { entity: 5, lpc: false, asset: wideId, clip: 3, loop: 1, back: 120, rate: 0.024 },
    { entity: 6, lpc: false, asset: wideId, clip: 9, loop: 1, back: 120, rate: 0.024 },
  ];
  for (let k = 0; k < 10; k++) {
    roster.push({ entity: 7 + k, lpc: true, asset: lpcId, clip: (k * 3) % P.lpcClips, loop: k & 1, back: 50 + 100 * k, rate: 1 + 0.25 * k });
  }
  roster.push({ entity: 17, lpc: true, asset: 200, clip: 0, loop: 1, back: 90, rate: 1 });
  return roster;
}

const SPRITE_ENTITIES = [20, 21, 22, 23];

/**
 * The scene on the ASan module's memory (setup's way: every region of the product's layout in a block of its own), a
 * worker booted on it as the test boots one, the roots' columns and the sprites' filled. Returns what a frame needs.
 */
async function pieceSetup(ctx, S, P, o) {
  const { session } = ctx;
  const { SpriteRenderer, Adobe, Lpc } = { ...S, ...P };
  const maxItems = o.maxItems ?? 1024;
  const caps = S.gql.gpuQueueCaps(maxItems, { enabled: false });
  const emitSpec = {
    entities: PN,
    spriteBytes: SpriteRenderer.getBufferSize(PN),
    casterBytes: 0,
    decorationBytes: 0,
    adobe: { animBytes: Adobe.getBufferSize(PN), lpcAnimBytes: Lpc.getBufferSize(PN), tableBytes: 1 << 20 },
    pixiKeyed: o.keyed !== false,
    textureBytes: textureTablesBytes(S),
  };
  const queueBytes = S.rql.computeBufferSize(maxItems);
  const gpuQueueBytes = S.gql.computeGpuQueueBufferSize(caps);
  const product = S.rqm.createRenderQueueMemory(maxItems, queueBytes, gpuQueueBytes, emitSpec);
  const map = S.rqm.renderQueueMemoryMap(maxItems, queueBytes, gpuQueueBytes, emitSpec);
  if (map.regions.queueB.byte !== product.layout.queueBByte || map.regions.emitTable.byte !== product.layout.emit.tableByte) {
    throw new Error('preRenderEmit: the region map and createRenderQueueMemory disagree');
  }
  const { layout } = relocateTree(session, map, product.layout, ['emit', '']);
  const e = layout.emit;
  const buffer = session.buffer;
  const memory = session.memory;
  for (const C of [SpriteRenderer, Adobe, Lpc]) C.clearArrays();
  const worker = await S.harness.loadWorker('preRenderWorker.js', 'preRenderWorker');
  await S.harness.initWorker(worker, {
    config: { worldWidth: 1000, worldHeight: 1000, preRender: { interpolation: false } },
    globalEntityCount: PN,
    buffers: {
      componentData: { ...S.harness.coreComponentData(PN), SpriteRenderer: buffer, AdobeAnimComponent: buffer, LpcAnimComponent: buffer },
      componentDataByte: { SpriteRenderer: e.spriteRendererByte, AdobeAnimComponent: e.adobeAnimByte, LpcAnimComponent: e.lpcAnimByte },
    },
    extra: {
      textureMetadata: textureMetadata(),
      renderQueueMemory: memory,
      renderQueueLayout: layout,
      renderQueue: {
        maxItems,
        sync: new SharedArrayBuffer(8),
        dataA: buffer,
        dataAByte: layout.queueAByte,
        dataB: buffer,
        dataBByte: layout.queueBByte,
        cameraA: new SharedArrayBuffer(S.rql.RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(S.rql.RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: buffer,
        entityTextureByte: e.lastTextureByte,
      },
    },
  });
  S.harness.bindPoseColumns(PN);
  const b = worker._emitWasm;
  if (!b || !b.texturesReady) throw new Error('preRenderEmit: the emit kernel did not bind');
  if (e.rootKeyedByte < 0 && o.keyed !== false) throw new Error('preRenderEmit: the layout has no roots\' records');
  if (Lpc.tint.buffer !== buffer || SpriteRenderer.scaleX.buffer !== buffer || worker._renderableType.buffer !== buffer) {
    throw new Error('preRenderEmit: the worker did not bind its columns on the ASan memory');
  }
  const roster = pieceRoster(P);
  for (const entity of [...roster.map((r) => r.entity), ...SPRITE_ENTITIES]) {
    SpriteRenderer.spritesheetId[entity] = 1;
    SpriteRenderer.scaleX[entity] = 1;
    SpriteRenderer.scaleY[entity] = 1;
    SpriteRenderer.alpha[entity] = 1;
  }
  for (const entity of SPRITE_ENTITIES) SpriteRenderer.active[entity] = 1;
  return { worker, b, layout, roster, maxItems, session };
}

/** A root's component columns as the test's boot() sets them (the clock `now`; `k` varies the statics). */
function writeRoot(P, S, root, k, now) {
  const C = root.lpc ? P.Lpc : P.Adobe;
  const other = root.lpc ? P.Adobe : P.Lpc;
  const i = root.entity;
  other.active[i] = 0;
  C.active[i] = 1;
  C.assetId[i] = root.asset;
  C.clipId[i] = root.clip;
  C.loop[i] = root.loop;
  C.animationStart[i] = (now - root.back) & P.CLOCK_MASK;
  C.animationRate[i] = P.clockRateOf(root.rate * 1000);
  C.scaleX[i] = k % 3 === 1 ? -0.5 : 1.5 + (k % 4);
  C.scaleY[i] = 0.75 + (k % 5);
  C.anchorX[i] = 0.125 * (k % 8 + 1);
  C.anchorY[i] = 1;
  C.rotC[i] = Math.cos(0.4 + k);
  C.rotS[i] = Math.sin(0.4 + k);
  C.alpha[i] = 0.5 + 0.1 * (k % 5);
  C.tint[i] = (0x102030 * (k + 1)) & 0xffffff;
}

/**
 * Frames of the roster through emit_rows, each run twice (dualCall): the first frame marks every root; a root's play
 * (clip, clock start), statics, loop and a clip out of range change between frames; roots leave the queue for a frame and
 * come back; the entities of two roots draw a sprite too (their roots have no row then), one root's slot becomes a sprite
 * and goes back, and a sprite row and a root row of one entity meet in both orders. `o.gpu(f)` says whether GPU pieces are
 * on in frame f; a frame with them off (or a queue that is not keyed) writes the sprites' rows alone.
 */
function pieceCase(S, o) {
  return async (ctx) => {
    const { session } = ctx;
    const P = await pieceImports(ctx);
    const k = await pieceSetup(ctx, S, P, o);
    const { worker, b, roster, maxItems } = k;
    const C = S.client;
    const K = kernels(session, b);
    const SR = S.SpriteRenderer;
    const frames = ctx.quick ? Math.min(o.frames ?? 14, 9) : o.frames ?? 14;
    const capacity = o.capacity ?? maxItems;
    const r = rng(o.seed ?? 0x9137);
    const pose = { x: worker._renderablePx, y: worker._renderablePy, rc: worker._renderableRotC, rs: worker._renderableRotS, z: worker.renderQueueZ };
    const BOTH = [1, 8];
    const TURNS = [2, 9];
    let rows = 0;
    let instances = 0;
    let gpuFrames = 0;
    worker._clockNow = PNOW;
    roster.forEach((root, n) => writeRoot(P, S, root, n, PNOW));
    for (let f = 0; f < frames; f++) {
      const now = (PNOW + Math.floor(f * 29.3)) & P.CLOCK_MASK;
      worker._clockNow = now;
      const frame = f + 1;
      const since = f === 0 || f === 10 ? 0 : f === 6 ? frame - 2 : frame - 1;
      // What changes between frames.
      if (f % 4 === 1) {
        for (const n of [0, 7, 12]) {
          roster[n].back = 5 + ((r() * 300) | 0);
          writeRootPlay(P, roster[n], now);
        }
      }
      if (f % 6 === 2) for (const n of [3, 10]) writeRoot(P, S, roster[n], n + f, now);
      if (f === 5) P.Adobe.clipId[roster[0].entity] = 1;
      if (f === 7) P.Lpc.loop[roster[8].entity] ^= 1;
      if (f === 9) {
        P.Adobe.clipId[roster[3].entity] = 1;
        P.Adobe.clipId[roster[0].entity] = 99;
        P.Lpc.clipId[roster[9].entity] = 255;
      }
      if (f === 11) {
        P.Adobe.clipId[roster[0].entity] = 2;
        P.Adobe.assetId[roster[2].entity] = 77;
      }
      if (f === 12) P.Adobe.assetId[roster[2].entity] = roster[2].asset;
      if (f % 3 === 0) SR.keyedDirty.fill(1);
      for (const entity of BOTH) SR.active[entity] = f >= 2 && f <= 7 ? 1 : 0;
      for (const entity of TURNS) {
        // Entity 2's root is an Adobe one, entity 9's a .lpc one: each stops being a root while it is a sprite.
        const sprite = f >= 4 && f < 8;
        (entity === 2 ? P.Adobe : P.Lpc).active[entity] = sprite ? 0 : 1;
        SR.active[entity] = sprite ? 1 : 0;
      }
      // The collector's rows: roots (type 6) or the sprite an entity turned into (type 0), a few roots out of view.
      const entries = [];
      for (const root of roster) {
        const sprite = TURNS.includes(root.entity) && f >= 4 && f < 8;
        if (f % 5 === 3 && root.entity % 3 === f % 3) continue;
        if (BOTH.includes(root.entity) && f === 6) entries.push([root.entity, 0]);
        entries.push([root.entity, sprite ? 0 : 6]);
        if (BOTH.includes(root.entity) && f === 7) entries.push([root.entity, 0]);
        if (root.entity === 5 && f === 8) entries.push([SPRITE_ENTITIES[0], 0]);
      }
      for (const entity of SPRITE_ENTITIES) entries.push([entity, 0]);
      const count = Math.min(entries.length, maxItems);
      entries.slice(0, count).forEach(([entity, type], i) => {
        worker._renderableType[i] = type;
        worker._renderableIndex[i] = entity;
        worker._renderableY[i] = 0;
        pose.x[i] = 100 + entity * 10.25 + f;
        pose.y[i] = 200 + entity * 7.5 - f * 0.5;
        pose.rc[i] = Math.cos(entity * 0.3 + f * 0.01);
        pose.rs[i] = Math.sin(entity * 0.3 + f * 0.01);
      });
      const gpu = !!o.gpu(f);
      if (gpu) gpuFrames++;
      const held = !gpu || o.keyed === false;
      const sprites = entries.slice(0, Math.min(count, capacity)).filter(([, type]) => type === 0).length;
      if (o.keyed !== false) {
        C.setEmitGpuPieces(b, gpu);
        C.setEmitKeyFrames(b, frame, since);
      }
      const source = worker._fillEmitSource(count, maxItems, worker._renderableY, worker._renderableType, worker._renderableIndex,
        pose.x, pose.y, pose.rc, pose.rs, pose.z, true, false, false);
      if (!worker._writeEmitTable(source, 0)) return { calls: K.counter.n, rows, mismatch: `frame ${f}: the table is refused` };
      const args = [b.tableByte, count, capacity, C.EMIT_BOUNDS, 1 / 60, 1, worker._zBand];
      const d = dualCall(session, `frame ${f}`, () => K.asan.emitRows(...args), () => K.shipped.emitRows(...args));
      if (d.mismatch) return { calls: K.counter.n, rows, mismatch: d.mismatch };
      if (d.value === C.EMIT_DECLINED) return { calls: K.counter.n, rows, mismatch: `frame ${f}: the kernel declined the frame` };
      if (held && (d.value > sprites || b.results[0] !== 0)) {
        return { calls: K.counter.n, rows, mismatch: `frame ${f}: held roots wrote rows (${d.value} rows, ${sprites} sprites)` };
      }
      rows += d.value;
      instances += b.results[0];
    }
    // The case must have run the path it is named for (a case that took another would pass for nothing).
    if (o.expect === 'gpu' && instances === 0) return { calls: K.counter.n, rows, mismatch: 'no frame wrote a root for the GPU' };
    if (gpuFrames === 0 && o.expect === 'gpu') return { calls: K.counter.n, rows, mismatch: 'no frame had GPU pieces on' };
    return { calls: K.counter.n, rows, mismatch: null };
  };
}

/** A root's play restarted: its clock started `back` ms before `now`. */
function writeRootPlay(P, root, now) {
  (root.lpc ? P.Lpc : P.Adobe).animationStart[root.entity] = (now - root.back) & P.CLOCK_MASK;
}

// Quick runs take the even ones: on, off, a small queue, a queue that is not keyed.
const PIECE_CASES = [
  ['GPU pieces on: a row a root, instances, marks across frames', { gpu: () => true, expect: 'gpu', seed: 0x9101 }],
  ['GPU pieces on and off in turn (the roots\' records kept across)', { gpu: (f) => f % 2 === 0, expect: 'gpu', seed: 0x9103 }],
  ['GPU pieces off: the roots held back, no row', { gpu: () => false, expect: 'held', seed: 0x9102 }],
  ['GPU pieces on for a few frames in the middle', { gpu: (f) => f >= 4 && f < 9, expect: 'gpu', seed: 0x9104 }],
  ['GPU pieces on, a queue of 16 rows (the collector cut there)', { gpu: () => true, expect: 'gpu', maxItems: 16, seed: 0x9106 }],
  ['GPU pieces off, a capacity of 12 in a queue of 1024', { gpu: () => false, expect: 'held', capacity: 12, seed: 0x9107 }],
  ['GPU pieces asked for on a queue that is not keyed: held back', { gpu: () => true, keyed: false, expect: 'held', seed: 0x9109 }],
  ['GPU pieces on, a capacity of 12 in a queue of 1024', { gpu: () => true, expect: 'gpu', capacity: 12, seed: 0x9108 }],
];

const EMIT_CASES = [
  ['Y-sorted', { ySort: true }],
  ['without Y-sort', { ySort: false, seed: 0xbeef }],
  ['faces', { ySort: true, faces: true }],
  ['keyed frames', { ySort: true, keyed: true }],
  ['a queue filled to its capacity', { ySort: true, maxItems: 600, count: 600, seed: 0xfeed }],
  ['bullets, Y-sorted', { ySort: true, bullets: true, seed: 0xb0b }],
  ['bullets', { ySort: false, bullets: true, seed: 0xb1b }],
  ['glows', { ySort: true, lights: true, seed: 0x6107 }],
  ['glows and bullets', { ySort: false, lights: true, bullets: true, seed: 0x6108 }],
  ['particles', { ySort: true, particles: true, seed: 0x9a71 }],
  ['particles, alpha fade', { ySort: false, particles: true, alphaFade: 0.8, seed: 0x9a72 }],
  ['particles, glows and bullets', { ySort: true, particles: true, lights: true, bullets: true, alphaFade: 2.5, seed: 0x9a73 }],
  ['LiquidFun, interpolated', { ySort: true, liquidFun: true, interpolate: true, seed: 0x1f01 }],
  ['LiquidFun', { ySort: false, liquidFun: true, interpolate: false, seed: 0x1f02 }],
  ['LiquidFun without baseAlpha, particles', { ySort: true, liquidFun: true, interpolate: true, particles: true, noBaseAlpha: true, seed: 0x1f03 }],
  ['keyed decorations and LiquidFun', { ySort: true, keyed: true, keyedDecorations: true, liquidFun: true, keyedLiquidFun: true, seed: 0x1f04 }],
  ['a custom layer in the memory', { ySort: true, customLayer: true, seed: 0xc1 }],
];

const PERSIST_CASES = [
  ['Y-sorted, the stash in the queue', { ySort: true, inQueue: true, seed: 0x9e1 }],
  ['keyed, Y-sorted', { ySort: true, inQueue: true, seed: 0x9e2, keyed: true }],
  ['without Y-sort', { ySort: false, inQueue: true, seed: 0x9e3 }],
  ['a stash that is not the queue', { ySort: true, inQueue: false, seed: 0x9e4 }],
];

export default {
  name: 'preRenderEmit',
  sources: ['wasm/preRenderEmit.c'],
  exports: ['emit_rows', 'persist_frame', 'persist_take_dirty', 'persist_remember'],

  async groups(ctx) {
    const S = await imports(ctx);
    const frames = ctx.quick ? 6 : 30;
    const emit = (ctx.quick ? EMIT_CASES.filter((_, i) => i % 3 === 0) : EMIT_CASES)
      .map(([label, o]) => ({ label, run: emitCase(S, o, frames) }));
    const persist = (ctx.quick ? PERSIST_CASES.slice(0, 1) : PERSIST_CASES)
      .map(([label, o]) => ({ label, run: persistCase(S, o, ctx.quick ? 20 : 40) }));
    const groups = [
      { label: 'emit_rows on preRenderEmitWasm\'s scenes, frame after frame', cases: emit },
      { label: 'the persist path (persist_frame, persist_remember, emit_rows on a miss)', cases: persist },
    ];
    // DX-GPUANIM phase 6: piece roots, on a revision that has them (its .lpc fixture is the working tree's).
    if (!ctx.rev && typeof S.client.setEmitGpuPieces === 'function') {
      const roots = (ctx.quick ? PIECE_CASES.filter((_, i) => i % 2 === 0) : PIECE_CASES)
        .map(([label, o]) => ({ label, run: pieceCase(S, o) }));
      groups.push({ label: 'DX-GPUANIM phase 6: piece roots as one row for the GPU or held back (rootKeyed across frames)', cases: roots });
    }
    return groups;
  },
};
