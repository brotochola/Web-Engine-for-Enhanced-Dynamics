// WeedJS bridge — loaded by box2dWasm.js (always).
// Owns Module; physicsHostImpl.js calls weedjsDoStep in-process.
// Skip on em-pthread pool workers.

(function () {
  if (self.name === 'em-pthread') {
    return;
  }

  // SST-12: this worker's first load marks, on the clock every thread shares (see physicsHostImpl.js, which posts
  // them): the realm's creation, this file's start (after the glue was fetched and run) and its siblings loaded.
  const PHYSICS_TIME_ORIGIN = performance.timeOrigin;
  // A source build's entry (box2dWorkerEntry.js) left its own marks: they go after the origin.
  self.__weedPhysicsLoadMarks = ['worker origin', PHYSICS_TIME_ORIGIN].concat(
    self.__weedPhysicsLoadMarks || [],
    ['post evaluated', PHYSICS_TIME_ORIGIN + performance.now()],
  );
  importScripts(
    'box2dConstantsImpl.js',
    'physicsConfigImpl.js',
    'physicsApi.js',
    'box2dCommandRingImpl.js',
    'box2dContactRingImpl.js',
    'box2dContactHitRingImpl.js',
    'box2dJointBreakRingImpl.js',
    'box2dMovedBodiesImpl.js',
    'box2dSyncSlotImpl.js',
    'box2dQueryAabbImpl.js',
    'box2dOverlapCircleImpl.js',
    'box2dRayCastImpl.js',
    'box2dCastRayAllImpl.js',
    'liquidFunQueryImpl.js',
    'liquidFunExtractImpl.js',
    'liquidFunUserDataListImpl.js',
  );
  self.__weedPhysicsLoadMarks.push('siblings loaded', PHYSICS_TIME_ORIGIN + performance.now());
  const drainBox2dCommandRing = Box2dCommandRing.drainCommandRing;
  const readBox2dCommandRingOverflow = Box2dCommandRing.readCommandRingOverflow;
  const box2dCommandRingWritePosition = Box2dCommandRing.commandRingWritePosition;
  const publishBox2dContactEvent = Box2dContactRing.publishContactEvent;
  const CONTACT_KIND = Box2dContactRing.BOX2D_CONTACT_KIND;
  const publishContactHit = Box2dContactHitRing.publishContactHit;
  const publishJointBreak = Box2dJointBreakRing.publishJointBreak;
  const publishMovedBodies = Box2dMovedBodies.publishMovedBodies;
  const bindMovedBodies = Box2dMovedBodies.bindMovedBodies;

  const MAX_POLY_VERTS = 8;
  const BODY_DIRTY = {
    LIFECYCLE: 1,
    BODY_TYPE: 1 << 1,
    DAMPING: 1 << 2,
    MASS: 1 << 3,
    FILTER: 1 << 4,
    FRICTION: 1 << 5,
    GEOMETRY: 1 << 6,
  };
  // Units: px, px/s, px/s², rad, rad/s (Box2D native — no frame-unit scale).

  let world = null;
  /** createPhysicsApi's raw body creators (createBodyForEntity, E-91). */
  let bodyCreators = null;
  let verdletSubSteps = 4;
  /** Set by physicsHostImpl before init (weedjsEnableHostMode). */
  let hostMode = false;
  let hostEntityCount = 0;
  let hostSubSteps = 4;
  let hostDt = 0;
  /** B7: ordinary steps of hostDt this frame (physicsHostImpl splits a long frame). */
  let hostSteps = 1;
  // N-17: LiquidFun.setRadialGravity, kept until the next call (accel 0 = off).
  let radialGravityX = 0;
  let radialGravityY = 0;
  let radialGravityAccel = 0;
  // B7: moved-body events gathered over a frame's earlier steps (allocated on first use).
  let gatherMovedSlots = null;
  let gatherMovedAsleep = null;
  let gatherMovedAt = null;
  let gatherMovedCount = 0;
  let moduleReady = false;
  const moduleReadyWaiters = [];
  let cmdI32 = null;
  let cmdF32 = null;
  let contactRingI32 = null;
  let hitRingBound = false;
  let jointBreakRingBound = false;
  let views = null;
  let hasBody = null;
  /** 1 while the Box2D body holds several shapes (compound fixtures, chain segments). */
  let multiShape = null;
  let createFailed = null;
  let denseList = null;
  let densePositions = null;
  let denseCount = 0;
  /** E-246: runs of consecutive slots that hold a body, kept by addDenseBody and removeDenseBody. */
  let denseRuns = 0;
  let lastBodySyncVisited = 0;
  let bodyDirtyFlags = null;
  let bodyDirtyWords = null;
  // The same bytes 16 bits a word, so an Atomics result is always a Smi (E-87, box2dBodySync.js).
  let bodyDirtyHalves = null;
  let bodyGeneration = null;
  let seenBodyGeneration = null;
  // SST-17: the bodies made in the current sync (bornEntity, bornCount; an entity's place in the list in bornSlot, valid
  // when the list holds that entity there) and the command ring's write position when that sync began (bornRingMark).
  let bornSlot = new Int32Array(0);
  let bornEntity = new Int32Array(64);
  let bornCount = 0;
  let bornRingMark = 0;
  // Bumped in bumpBodyGeneration. publishPose skips per-body Atomics.load when it matches.
  let poseGenEpoch = null;
  let seenPoseGenEpoch = 0;
  let jointViews = null;
  let liquidFunViews = null;
  let liquidFunGroupsViews = null;
  let liquidFunMaxCount = 0;
  let liquidFunUserDataU32 = null;
  let liquidFunDensity = 1.0;
  let liquidFunXFloatOffset = 0;
  let liquidFunYFloatOffset = 0;
  let liquidFunAlphaFloatOffset = 0;
  /** High-water of painted thin-SAB emit slots; wipe only this range on clear. */
  let liquidFunPaintedHighWater = 0;
  // E-194: a group made with fadeToAlpha0 and a lifespan changes its particles' alpha every step.
  let liquidFunFading = false;
  /** Scene world AABB [0,w]×[0,h]; OOB particle centers get LF_ZOMBIE before step. */
  let liquidFunWorldW = 0;
  let liquidFunWorldH = 0;
  const LF_ZOMBIE = 1 << 0;
  /** Off-screen pose written into HEAP x/y on clear so mid-step readers never see old puddles. */
  const LF_CLEARED_XY = -1e8;
  let pendingLiquidFunEmitA = {
    spacing: 0,
    strength: 0.5,
    tintBits: 0,
    textureId: 0,
    viscousScale: 1,
    trackGroup: 0,
    groupFlags: 0,
    lifetimeMin: 0,
    lifetimeMax: 0, // <= 0 = no age-based destruction (default)
    fadeToAlpha0: 0, // 0 = opaque until destroy; 1 = lerp alpha over life
    scaleSet: 0, // 1 = this burst set scale/alpha
    scaleMin: 1,
    scaleMax: 1,
    alphaMin: 1,
    alphaMax: 1,
    layerMask: 0,
    layerMaskSet: 0,
    lightIntensity: 0,
    userData: 0,
    color: 0,
    vx: 0,
    vy: 0,
    omega: 0,
    pending: false,
  };
  let pendingLiquidFunEmit = pendingLiquidFunEmitA;
  // The particle system def's coefficients (lfParticleSystemDef), from physicsConfigImpl.js's defaults (CR-20: this
  // file had a copy of them).
  const LF_TUNING_KEYS = [
    'dampingStrength', 'pressureStrength', 'viscousStrength', 'tensileStrength', 'powderStrength', 'springStrength',
    'staticPressureStrength', 'staticPressureRelaxation', 'staticPressureIterations', 'ejectionStrength',
    'colorMixingStrength', 'repulsiveStrength',
  ];
  let pendingParticleTuning = {};
  for (const key of LF_TUNING_KEYS) pendingParticleTuning[key] = WeedPhysicsConfig.PHYSICS_SIM_DEFAULTS.liquidFun[key];
  let jointHandle = null; // Int32Array, -1 = none, -2 = broken, or refused by Box2D: none until the slot is made again
  let jointSeenRev = null; // Uint32Array — last synced Joint.revision
  let jointDense = null; // Uint16Array — indices with live WASM handles
  let jointDenseNext = null; // Uint16Array — syncJoints builds the next list here, then the two swap
  let jointDenseCount = 0;
  let jointLive = null; // Uint8Array scratch (dense-sized marks only)
  let maxJoints = 0;
  let jointCapacityWarn = false;
  let fixtureViews = null;
  let maxFixtures = 0;
  let chainViews = null;
  let maxChainPoints = 0;
  // chain-scratch-start
  let chainVertexHeapPointer = 0;
  let chainVertexHeapFloatIndex = 0;
  let chainVertexHeapCapacity = 0;

  function releaseChainVertexScratch() {
    if (!chainVertexHeapPointer) return;
    Module._free(chainVertexHeapPointer);
    chainVertexHeapPointer = 0;
    chainVertexHeapFloatIndex = 0;
    chainVertexHeapCapacity = 0;
  }

  function ensureChainVertexScratch() {
    const req = maxChainPoints | 0;
    if (!(req > 0)) {
      releaseChainVertexScratch();
      return;
    }
    if (chainVertexHeapPointer && req <= chainVertexHeapCapacity) return;
    releaseChainVertexScratch();
    chainVertexHeapPointer = Module._malloc(req * 8);
    chainVertexHeapFloatIndex = chainVertexHeapPointer >> 2;
    chainVertexHeapCapacity = req;
  }
  // chain-scratch-end
  // Lifetime = physics worker. Not a JS new Float32Array per fixture.
  let polygonVertexHeapPointer = 0;
  let polygonVertexHeapFloatIndex = 0;
  let pxChan = null;
  let pyChan = null;
  let rotChan = null;
  let vxChan = null;
  let vyChan = null;
  let angChan = null;
  let sleepingU8 = null;
  let statsF32 = null;
  let collectDetailedStats = false;
  let publishContactRing = true;

  // Published pose double-buffer (render-queue style): visuals read post-step snapshot
  let poseSync = null; // Int32Array [readyFrame, consumedFrame, E-197 stamp of slot 0, of slot 1]
  // E-197: the latency stamp buffer (logic's word, index 3) and the stamp the next published pose carries.
  let latencyI32 = null;
  let poseStamp = 0;
  // E-198: the frame chain ([0] the logic workers' frames done), how many logic workers add to it, the count seen at
  // the last step, the step it may wait again from after a timeout, and this worker's step and frame period averages.
  let chainI32 = null;
  let chainLogicWorkers = 0;
  let chainSeen = 0;
  let chainOffUntil = 0;
  let chainSteps = 0;
  let chainStepMs = NaN;
  let chainPeriodMs = NaN;
  let chainLastStart = NaN;
  let chainWaited = 0;
  let poseBuffers = [null, null]; // { x, y, rotC, rotS } Float32Array views
  // E-327: Box2D's rotation stamps (a word per block of 1 << rotationBlockShift slots: the epoch of the last export that
  // wrote a rotation in it), the epoch word its exports stamp with (publishPose advances it), whether Box2D stamps (else
  // the stamps are this worker's zeros and every publish copies every rotation), and the epoch each pose buffer was last
  // published at (-1: copy every rotation).
  let rotationStamps = new Int32Array(0);
  let rotationEpoch = new Int32Array(1);
  let rotationBlockShift = 6;
  let rotationTracked = false;
  const poseRotationSince = new Int32Array([-1, -1]);
  let poseCapacity = 0;
  let poseFrame = 0;
  let posePublishTotal = 0;
  let poseSkipTotal = 0;

  // The stats slots (box2dConstantsImpl.js, loaded above: CR-20).
  const PS = Box2dConstants.PHYSICS_STATS;

  let heapHighWaterKb = 0;
  // HEAP_USED_KB is mallinfo, which walks every chunk of the heap under its lock: read every HEAP_READ_STEPS
  // steps (about a second), the last figure kept in between (N-71). The memory panel is its only reader.
  const HEAP_READ_STEPS = 60;
  let heapUsedKb = 0;
  let stepsUntilHeapRead = 0;
  let weedjsHeapBytesUsed = null;
  let weedjsMemoryPeakBytes = null;
  // 90 % of Box2D's memory, in KB (0 = unknown): past it, one warning to raise physics.wasmMemoryMB.
  let memoryWarnKb = 0;
  let memoryWarned = false;
  // DX-CONFIGCHECK: each silent loss said once (the stats count them only with detailed stats on).
  let commandOverflowWarned = false;
  let contactRingWarned = false;
  let eventCapWarned = false;
  let jointEventCapWarned = false;

  function bindWeedViews(desc) {
    // Pose/vel/sleeping are HEAP-only (bound in bindStateChannels). The host's component columns supply the rest.
    views = {
      entityActive: desc.entityActive,
      x: null,
      y: null,
      rotation: null,
      rbActive: desc.rbActive,
      rbStatic: desc.rbStatic,
      // DX-KINEMATIC: RigidBody.kinematic (1: a kinematic body, unless static).
      rbKinematic: desc.rbKinematic || null,
      vx: null,
      vy: null,
      ax: desc.ax,
      ay: desc.ay,
      px: desc.px || null,
      py: desc.py || null,
      pRotation: desc.pRotation || null,
      angularVelocity: null,
      angularAccel: desc.angularAccel,
      mass: desc.mass,
      inertia: desc.inertia || null,
      linearDamping: desc.linearDamping,
      angularDamping: desc.angularDamping,
      sleeping: null,
      fixedRotation: desc.fixedRotation || null,
      sleepThreshold: desc.sleepThreshold || null,
      colActive: desc.colActive,
      offsetX: desc.offsetX,
      offsetY: desc.offsetY,
      shapeType: desc.shapeType,
      radius: desc.radius,
      width: desc.width,
      height: desc.height,
      isTrigger: desc.isTrigger,
      collisionLayer: desc.collisionLayer,
      collisionMask: desc.collisionMask,
      collisionGroupIndex: desc.collisionGroupIndex,
      friction: desc.friction,
      restitution: desc.restitution,
      enableHitEvents: desc.enableHitEvents,
      polyCount: desc.polyCount,
      polyVertexX: desc.polyVertexX,
      polyVertexY: desc.polyVertexY,
      fixtureCount: desc.fixtureCount || null,
    };
  }

  function bindFixtureViews(desc, maxF) {
    if (!desc || !(maxF > 0)) {
      fixtureViews = null;
      maxFixtures = 0;
      return;
    }
    maxFixtures = maxF | 0;
    fixtureViews = desc;
  }

  function bindChainViews(desc, maxPoints) {
    if (!desc || !(maxPoints > 0)) {
      chainViews = null;
      maxChainPoints = 0;
      releaseChainVertexScratch();
      return;
    }
    maxChainPoints = maxPoints | 0;
    chainViews = desc;
  }

  function bindBodySyncViews(desc) {
    if (!desc) {
      bodyDirtyFlags = null;
      bodyDirtyWords = null;
      bodyDirtyHalves = null;
      bodyGeneration = null;
      poseGenEpoch = null;
      return;
    }
    bodyDirtyFlags = desc.dirtyFlags;
    bodyDirtyWords = desc.dirtyWords;
    bodyDirtyHalves = new Uint16Array(desc.dirtyWords.buffer, desc.dirtyWords.byteOffset, desc.dirtyWords.length * 2);
    bodyGeneration = desc.generation;
    poseGenEpoch = desc.epoch || null;
  }

  function bindJointViews(desc, maxJ) {
    if (!desc || !(maxJ > 0)) {
      jointViews = null;
      jointHandle = null;
      jointSeenRev = null;
      jointDense = null;
      jointDenseNext = null;
      jointDenseCount = 0;
      jointLive = null;
      maxJoints = 0;
      return;
    }
    maxJoints = maxJ | 0;
    jointViews = desc;
    jointHandle = new Int32Array(maxJoints);
    jointHandle.fill(-1);
    jointSeenRev = new Uint32Array(maxJoints);
    jointDense = new Uint16Array(maxJoints);
    jointDenseNext = new Uint16Array(maxJoints);
    jointDenseCount = 0;
    jointLive = new Uint8Array(maxJoints);
  }

  function jointEntityA(jv, idx) {
    return jv.entityA ? jv.entityA[idx] >>> 0 : jv.pairs[idx] >>> 16;
  }

  function jointEntityB(jv, idx) {
    return jv.entityB ? jv.entityB[idx] >>> 0 : jv.pairs[idx] & 0xffff;
  }

  function bindStateChannels(ready, entityCount) {
    const sab = ready.sab;
    const n = ready.bodyCapacity;
    const off = ready.channelOffsets;
    pxChan = new Float32Array(sab, off[STATE_CHANNELS.X] << 2, n);
    pyChan = new Float32Array(sab, off[STATE_CHANNELS.Y] << 2, n);
    rotChan = new Float32Array(sab, off[STATE_CHANNELS.ROTATION] << 2, n);
    vxChan = new Float32Array(sab, off[STATE_CHANNELS.VX] << 2, n);
    vyChan = new Float32Array(sab, off[STATE_CHANNELS.VY] << 2, n);
    angChan = new Float32Array(sab, off[STATE_CHANNELS.ANG_VEL] << 2, n);
    const rotCChan = new Float32Array(sab, off[STATE_CHANNELS.ROT_C] << 2, n);
    const rotSChan = new Float32Array(sab, off[STATE_CHANNELS.ROT_S] << 2, n);
    const speedChan = new Float32Array(sab, off[STATE_CHANNELS.SPEED] << 2, n);
    sleepingU8 =
      ready.sleepingByteOffset >= 0
        ? new Uint8Array(sab, ready.sleepingByteOffset, n)
        : null;

    // HEAP is sole pose/vel/sleep store — zero channels, then point views (zero-copy).
    const count = Math.min(entityCount | 0, n);
    pxChan.fill(0, 0, count);
    pyChan.fill(0, 0, count);
    rotChan.fill(0, 0, count);
    vxChan.fill(0, 0, count);
    vyChan.fill(0, 0, count);
    angChan.fill(0, 0, count);
    rotCChan.fill(1, 0, count);
    rotSChan.fill(0, 0, count);
    speedChan.fill(0, 0, count);
    if (sleepingU8) sleepingU8.fill(0, 0, count);

    views.x = pxChan;
    views.y = pyChan;
    views.rotation = rotChan;
    views.rotC = rotCChan;
    views.rotS = rotSChan;
    bindRotationStamps(sab, ready, n);
    views.vx = vxChan;
    views.vy = vyChan;
    views.angularVelocity = angChan;
    if (sleepingU8) {
      views.sleeping = sleepingU8;
    }

    seedPrevPose(count);
  }

  /**
   * E-327: Box2D's rotation stamps and their epoch (getReadyPayload's rotation fields), or this worker's zeros for n slots
   * when the module has none (every publish then copies every rotation). Either way both pose buffers copy every
   * rotation on their next publish.
   */
  function bindRotationStamps(sab, ready, n) {
    const count = ready.rotationStampCount | 0;
    if (count > 0 && (ready.rotationStampsByteOffset | 0) > 0 && (ready.rotationEpochByteOffset | 0) > 0) {
      rotationStamps = new Int32Array(sab, ready.rotationStampsByteOffset, count);
      rotationEpoch = new Int32Array(sab, ready.rotationEpochByteOffset, 1);
      rotationBlockShift = ready.rotationBlockShift | 0;
      rotationTracked = true;
    } else {
      rotationBlockShift = 6;
      rotationStamps = new Int32Array((n + 63) >> 6);
      rotationEpoch = new Int32Array(1);
      rotationTracked = false;
    }
    poseRotationSince[0] = -1;
    poseRotationSince[1] = -1;
  }

  function bindPosePublish(pose) {
    poseSync = null;
    poseRotationSince[0] = -1;
    poseRotationSince[1] = -1;
    poseBuffers = [null, null];
    poseCapacity = 0;
    poseFrame = 0;
    if (!pose || !pose.sync || !pose.dataA || !pose.dataB) return;
    const n = pose.capacity | 0;
    if (!(n > 0)) return;
    poseCapacity = n;
    poseSync = new Int32Array(pose.sync);
    latencyI32 = pose.latency && pose.latency.byteLength >= 16 ? new Int32Array(pose.latency, 0, 4) : null;
    chainI32 = pose.chain ? new Int32Array(pose.chain) : null;
    chainLogicWorkers = pose.logicWorkers | 0;
    chainSeen = chainI32 ? Atomics.load(chainI32, 0) : 0;
    // 4 channels: x,y,rotC,rotS, from each buffer's byte (a region of Box2D's block, Phase 4; else 0).
    const bytesPerBuf = n * 4 * 4;
    for (let i = 0; i < 2; i++) {
      const sab = i === 0 ? pose.dataA : pose.dataB;
      const at = (i === 0 ? pose.dataAByte : pose.dataBByte) | 0;
      poseBuffers[i] = {
        x: new Float32Array(sab, at, n),
        y: new Float32Array(sab, at + n * 4, n),
        rotC: new Float32Array(sab, at + n * 8, n),
        rotS: new Float32Array(sab, at + n * 12, n),
      };
      if (sab.byteLength < at + bytesPerBuf) {
        console.warn('[weedjs-box2d] pose buffer too small', sab.byteLength, bytesPerBuf);
      }
    }
  }

  function seedPrevPose(count) {
    if (!views.px) return;
    const n = count | 0;
    for (let i = 0; i < n; i++) {
      views.px[i] = views.x[i];
      views.py[i] = views.y[i];
      // pRotation unused by render; leave untouched (no atan2)
    }
  }

  // E-246: when the bodies sit in long runs of slots, publishPose and snapshotPrevPose walk the slots in order and copy
  // each run of RUN_COPY_MIN or more slots with a body with set(), one call per column, instead of a load and a store per
  // body and column in the dense list's order (which despawns and respawns shuffle). Shorter runs keep the per-slot copy:
  // each set() makes subarray views, so a run must be long enough to pay for them.
  const RUN_COPY_MIN = 256;
  /** E-246: the slot walk pays when the average run holds this many bodies or more (scattered holes do not). */
  const RUN_WALK_MIN = 32;

  /**
   * E-246: whether walking the slots beats the dense list: 3/4 of the slots or more with a body (the walk reads them in
   * order, short runs too), or runs of RUN_WALK_MIN bodies or more on average (an entity pool's slots: Predator's 24 800
   * bodies in 42 600 slots) with a quarter of the slots or more holding one, so the walk never crosses a vast empty table.
   */
  function slotsMostlyBodies() {
    const has = densePositions;
    if (has === null) return false;
    const slots = has.length;
    return denseCount * 4 >= slots * 3 || (denseCount * 4 >= slots && denseRuns * RUN_WALK_MIN <= denseCount);
  }

  /**
   * E-587: after a respawn, the slot walk also with half the slots or more holding a body, in runs however short: the
   * dense list's generation check (an Atomics.load and a read of each body's two generations, in the order despawns and
   * respawns shuffle) costs three to four times the walk's plain reads in order. Predator's fight leaves about 41 000
   * bodies in 61 600 slots in up to 7 500 runs and respawns every frame: there publishPose took the dense list and cost
   * 1.9-2.8 ms a step. Without a respawn the dense list's plain copy stays: with random holes and a list near slot order
   * it beats the walk (publishPoseMicrobench at 55 % of the slots: 312-344 against 482-517 us).
   */
  function slotsHalfBodies() {
    return densePositions !== null && denseCount * 2 >= densePositions.length;
  }

  /** Snapshot prev pose before world.step. Live bodies only (denseList). */
  function snapshotPrevPose(entityCount) {
    if (!views.px) return;
    const list = denseList;
    const x = views.x;
    const y = views.y;
    const px = views.px;
    const py = views.py;
    if (!list) {
      const n = entityCount | 0;
      const rb = views.rbActive;
      for (let i = 0; i < n; i++) {
        if (rb && !rb[i]) continue;
        px[i] = x[i];
        py[i] = y[i];
      }
      return;
    }
    if (slotsMostlyBodies()) {
      snapshotPrevPoseBySlot(x, y, px, py);
      return;
    }
    const n = denseCount | 0;
    for (let d = 0; d < n; d++) {
      const i = list[d];
      px[i] = x[i];
      py[i] = y[i];
    }
  }

  /**
   * N-217: the first slot from i on that holds a body (has[] at 0 or more), or slots. A loop of its own: nested in a slot
   * walk's run loop, V8 put this skip in OSR and left that code at every run of bodies (6 580 times in 8 s in
   * publishPoseBySlot at Predator crowd 2.5).
   */
  function firstBodySlot(has, i, slots) {
    while (i < slots && has[i] < 0) i++;
    return i;
  }

  /** N-217: the first slot from i on with no body, or slots (firstBodySlot's twin). */
  function runEndSlot(has, i, slots) {
    while (i < slots && has[i] >= 0) i++;
    return i;
  }

  /** E-246: snapshotPrevPose over the slots in order, runs of bodies copied with set(). */
  function snapshotPrevPoseBySlot(x, y, px, py) {
    const has = densePositions;
    const slots = has.length;
    let i = 0;
    while (i < slots) {
      const start = firstBodySlot(has, i, slots);
      i = runEndSlot(has, start, slots);
      copyPrevRange(start, i, x, y, px, py);
    }
  }

  /** E-246: slots [start, end) of x, y into the previous pose: with set() when the stretch is long. */
  function copyPrevRange(start, end, x, y, px, py) {
    if (end - start >= RUN_COPY_MIN) {
      px.set(x.subarray(start, end), start);
      py.set(y.subarray(start, end), start);
      return;
    }
    for (let k = start; k < end; k++) {
      px[k] = x[k];
      py[k] = y[k];
    }
  }

  /**
   * Publish post-step Transform into double-buffered pose SAB (Atomics seq).
   * SoA: x, y, rotC, rotS.
   * E-327: rotations only where they may have changed since the buffer written now was last written. Box2D stamps a
   * block of slots with the epoch (rotationEpoch) whenever an export writes a rotation in it: the step's export of a body
   * that turned, and every whole export (a command such as setRotationCS or a teleport, a body's creation at a respawn,
   * a body that fell asleep). A block stamped after the epoch this buffer was last published at (poseRotationSince) gets
   * its rotations copied; the others are neither read nor written, so their lines stay shared in the readers' caches
   * (Predator's people never turn: half of every publish was rotations rewritten with the values they held). Without
   * Box2D's stamps (rotationTracked false) the stamps stay 0, the epochs -1, and every rotation is copied every time.
   */
  function publishPose(/* entityCount */) {
    if (!poseSync || !poseBuffers[0] || !denseList) return;
    const writeIdx = poseFrame & 1;
    const buf = poseBuffers[writeIdx];
    const x = views.x;
    const y = views.y;
    const rotC = views.rotC;
    const rotS = views.rotS;
    const outX = buf.x;
    const outY = buf.y;
    const outC = buf.rotC;
    const outS = buf.rotS;
    const list = denseList;
    const n = denseCount;
    const stamps = rotationStamps;
    const shift = rotationBlockShift;
    const since = poseRotationSince[writeIdx];
    const epochNow = rotationEpoch[0] | 0;
    const epoch = poseGenEpoch ? (Atomics.load(poseGenEpoch, 0) | 0) : 0;
    // No epoch buffer: keep the per-body generation load. Matching epoch: nobody respawned.
    // A skip must not latch the epoch, or the next frame would publish the stale slot.
    const epochSame = poseGenEpoch ? epoch === (seenPoseGenEpoch | 0) : false;
    let skipped = 0;
    // E-246: nobody respawned, so every body publishes: by slot when most slots hold one. After a respawn (a crowd
    // that dies and respawns does every frame) each body's generation is checked, in slot order too.
    if (epochSame && slotsMostlyBodies()) publishPoseBySlot(x, y, rotC, rotS, outX, outY, outC, outS, since);
    else if (!epochSame && bodyGeneration && seenBodyGeneration && (slotsMostlyBodies() || slotsHalfBodies())) {
      skipped = publishPoseBySlotChecked(x, y, rotC, rotS, outX, outY, outC, outS, since);
    } else for (let d = 0; d < n; d++) {
      const i = list[d];
      if (
        !epochSame &&
        bodyGeneration &&
        seenBodyGeneration &&
        (seenBodyGeneration[i] | 0) !== (Atomics.load(bodyGeneration, i) | 0)
      ) {
        skipped++;
        continue;
      }
      outX[i] = x[i];
      outY[i] = y[i];
      if (((stamps[i >> shift] - since) | 0) > 0) {
        outC[i] = rotC[i];
        outS[i] = rotS[i];
      }
    }
    // N-86: the fast path checked the epoch once, before a loop that takes about a millisecond. A slot despawned and
    // respawned inside it got its old body's pose over the invalidation (rotC and rotS 0): put that back for every
    // slot whose body is not the one this worker last saw, as the slow path would have skipped it.
    // N-214: the epoch read again on every frame, not only after the fast path: a frame of Predator's warm-up never took
    // that path (its crowd respawns), so TurboFan compiled the call with no feedback and that code deopted there each
    // frame that did, never replaced (287 times in 8 s); its comparison too, for the same reason.
    const epochAfter = poseGenEpoch ? (Atomics.load(poseGenEpoch, 0) | 0) : epoch;
    const epochMoved = epochAfter !== epoch;
    if (epochSame && epochMoved && bodyGeneration && seenBodyGeneration) {
      for (let d = 0; d < n; d++) {
        const i = list[d];
        if ((seenBodyGeneration[i] | 0) === (Atomics.load(bodyGeneration, i) | 0)) continue;
        outC[i] = 0;
        outS[i] = 0;
        // E-327: this buffer's next publish writes that rotation again (the next epoch is after this one).
        stamps[i >> shift] = (epochNow + 1) | 0;
        skipped++;
      }
    }
    if (poseGenEpoch && skipped === 0) seenPoseGenEpoch = epoch;
    // E-327: stamps from here on carry the next epoch, after the one this buffer now holds everything up to.
    if (rotationTracked) {
      poseRotationSince[writeIdx] = epochNow;
      rotationEpoch[0] = (epochNow + 1) | 0;
    }
    // E-197: the slot's stamp before the frame that makes it readable.
    if (poseSync.length >= 4) poseSync[2 + writeIdx] = poseStamp;
    poseFrame++;
    Atomics.store(poseSync, 0, poseFrame);
    Atomics.notify(poseSync, 0, 1);
  }

  /**
   * E-246: publishPose's copy over the slots in order, runs of bodies copied with set(). E-327: rotations only in the
   * blocks stamped after `since`.
   */
  function publishPoseBySlot(x, y, rotC, rotS, outX, outY, outC, outS, since) {
    const has = densePositions;
    const slots = has.length;
    let i = 0;
    // N-217: no loop inside this one (each skip and each run's copy is a function of its own).
    while (i < slots) {
      const start = firstBodySlot(has, i, slots);
      i = runEndSlot(has, start, slots);
      copyPoseRange(start, i, x, y, rotC, rotS, outX, outY, outC, outS, since);
    }
  }

  /**
   * E-246: publishPose's copy over the slots in order after a respawn: a slot whose body is not the one this worker last
   * saw (its generation moved) is skipped, as the dense list's loop skips it. Returns the slots skipped.
   */
  function publishPoseBySlotChecked(x, y, rotC, rotS, outX, outY, outC, outS, since) {
    const has = densePositions;
    const slots = has.length;
    const gen = bodyGeneration;
    const seen = seenBodyGeneration;
    checkedSkipped = 0;
    let i = 0;
    // N-217: no loop inside this one (the skip and each run are functions of their own).
    while (i < slots) {
      i = publishCheckedRun(firstBodySlot(has, i, slots), slots, has, seen, gen, x, y, rotC, rotS, outX, outY, outC, outS, since);
    }
    return checkedSkipped;
  }

  /** N-217: publishPoseBySlotChecked's slots skipped this publish (publishCheckedRun counts them). */
  let checkedSkipped = 0;

  /**
   * N-217: one run of bodies from slot i, copied in stretches between the slots whose body is not the one this worker
   * last saw (counted in checkedSkipped). Returns the slot after the run.
   */
  function publishCheckedRun(i, slots, has, seen, gen, x, y, rotC, rotS, outX, outY, outC, outS, since) {
    let start = i;
    while (i < slots && has[i] >= 0) {
      // A plain read: the writer bumps a generation (Atomics.add) before the epoch (Atomics.add), and publishPose read
      // the epoch with Atomics.load first, so every bump behind that epoch is visible; one landing during this loop
      // moves the epoch again and is caught on the next publish, as with Atomics.load here.
      if ((seen[i] | 0) !== (gen[i] | 0)) {
        copyPoseRange(start, i, x, y, rotC, rotS, outX, outY, outC, outS, since);
        checkedSkipped++;
        start = i + 1;
      }
      i++;
    }
    copyPoseRange(start, i, x, y, rotC, rotS, outX, outY, outC, outS, since);
    return i;
  }

  /**
   * E-246: slots [start, end) of the pose columns into the publish buffer: with set() when the stretch is long. E-327:
   * rotations only in the blocks stamped after `since`.
   */
  function copyPoseRange(start, end, x, y, rotC, rotS, outX, outY, outC, outS, since) {
    if (end - start >= RUN_COPY_MIN) {
      outX.set(x.subarray(start, end), start);
      outY.set(y.subarray(start, end), start);
      copyStampedRotations(start, end, rotC, rotS, outC, outS, since);
      return;
    }
    const stamps = rotationStamps;
    const shift = rotationBlockShift;
    for (let k = start; k < end; k++) {
      outX[k] = x[k];
      outY[k] = y[k];
      if (((stamps[k >> shift] - since) | 0) > 0) {
        outC[k] = rotC[k];
        outS[k] = rotS[k];
      }
    }
  }

  /**
   * E-327: the rotations of slots [start, end) into the publish buffer, in each stretch of blocks stamped after `since`
   * (one set() per column and stretch); the other blocks are not touched.
   */
  function copyStampedRotations(start, end, rotC, rotS, outC, outS, since) {
    const stamps = rotationStamps;
    const shift = rotationBlockShift;
    const last = (end - 1) >> shift;
    let b = start >> shift;
    while (b <= last) {
      if (((stamps[b] - since) | 0) <= 0) {
        b++;
        continue;
      }
      let e = b + 1;
      while (e <= last && ((stamps[e] - since) | 0) > 0) e++;
      const from = b << shift > start ? b << shift : start;
      const to = e << shift < end ? e << shift : end;
      outC.set(rotC.subarray(from, to), from);
      outS.set(rotS.subarray(from, to), from);
      b = e;
    }
  }

  /**
   * Next pose write would overwrite the slot pre_render is still reading.
   * Never skip world.step — only skip publish. HEAP keeps moving; next free
   * slot gets the latest pose (forward skip, not rewind, no sim hitch).
   */
  function posePublishBlocked() {
    if (!poseSync) return false;
    return poseFrame > Atomics.load(poseSync, 1);
  }

  function notePosePublishStats() {
    if (!statsF32) return;
    statsF32[PS.POSE_SKIP_TOTAL] = poseSkipTotal;
    statsF32[PS.POSE_PUBLISH_TOTAL] = posePublishTotal;
  }

  function maybePublishPose(entityCount) {
    posePublishTotal++;
    if (posePublishBlocked()) {
      poseSkipTotal++;
      notePosePublishStats();
      return;
    }
    publishPose(entityCount);
    notePosePublishStats();
  }

  /** DX-PARENT: Transform's link views from the init payload (physicsHostImpl's links), or none. */
  function bindChildLinks(desc, entityCount) {
    if (!desc || !desc.words || !desc.parent) {
      useChildLinks(null, null, 0xffff, null, null, null, null, null, null, null, 0);
      return;
    }
    useChildLinks(
      desc.words,
      desc.parent,
      desc.parentWidth === 32 ? 0xffffffff : 0xffff,
      desc.localX,
      desc.localY,
      desc.localRotation,
      desc.parentLife,
      desc.life,
      desc.list,
      desc.orphans,
      entityCount,
      desc.z || null,
      desc.localZ || null,
    );
  }

  // child-links-start (tests/node/transformParent.test.js runs this block as shipped)
  const linkFence = new Int32Array(typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(4) : new ArrayBuffer(4));
  // DX-PARENT / DX-PARENTTREE: Transform.parent, entity trees of any depth, composed by physics once a frame, parents
  // before children. Any entity can be a parent: a body (its pose is Box2D's), a body-less entity (logic poses it before
  // physics steps), or another child. The child list is rebuilt from Transform.parent only when logic moves the link
  // version (links change rarely): every child, ordered by depth (the children of root parents, then theirs, ...), so
  // one walk finds each parent written before its children read it. An entity without a parent costs nothing, and with
  // no link at all a step reads one word.
  // - After the step and before the pose is published (doStep's writeChildPoses), each body-less child goes where its
  //   parent is: parent.xy + rotate(parent.rotation, local.xy), turned by parent.rotation + localRotation. Every reader
  //   of a child (pre-render's and Pixi's light gathering, the WASM glow rows, logic's next frame) runs after the pose is
  //   published, so it finds the child where its parent is in the same frame.
  // - DX-KINEMATIC: a child with a kinematic body is not written. Before the step (driveKinematicChildren) it gets the
  //   velocity that takes it, by the end of the frame's steps, to where its parent will be then (a body parent's pose
  //   moved on by its velocity), so it pushes the dynamic bodies in its way as a moving body does; a teleport of an
  //   ancestor's body places it there instead. A child with any other body is left to Box2D (logic refuses that link,
  //   and unlinks a child whose body stops being kinematic).
  // - A child whose parent's life moved (the parent despawned, maybe respawned in the same frame) is an orphan: no longer
  //   written, it goes in the ring logic0 drains (logic0 despawns it), and so do its own children in the same walk: a
  //   despawn takes its subtree within a frame. A parent that is not active with the same life is still spawning (or its
  //   despawn is under way, which moves its life): its children wait.
  // - A loop (two workers each linking the other's entity at once; logic refuses a loop it can see) is left out, with a
  //   warning: its entities stay where they are.
  const CHILD_PI = Math.PI;
  const CHILD_TWO_PI = 2 * Math.PI;
  // An entry's kind: a body-less child (physics writes its pose), a kinematic body (driven by velocity), another body.
  const CHILD_BODYLESS = 0;
  const CHILD_KINEMATIC = 1;
  const CHILD_OTHER_BODY = 2;
  // The rebuild's depths: not known yet, on the walk up now, in a loop or under one.
  const DEPTH_UNKNOWN = -1;
  const DEPTH_WALKING = -2;
  const DEPTH_LOOP = -3;
  // Transform's link words and columns (src/components/transform.js: LINK_* and the region after the columns).
  let linkWords = null;
  let linkParent = null;
  let linkNone = 0xffff;
  let linkLocalX = null;
  let linkLocalY = null;
  let linkLocalRot = null;
  // DX-WORLD3D: Transform.z (a child's is composed: its parent's plus its localZ) and localZ; never null while links are
  // bound, so the walks carry no test for them.
  let linkZ = new Float32Array(0);
  let linkLocalZ = new Float32Array(0);
  let linkParentLife = null;
  let linkLife = null;
  let linkPublished = null;
  let linkOrphans = null;
  // The entities the links cover; the arrays below are made at the first rebuild (none in a scene without links).
  let linkEntityCount = 0;
  // Physics' child list in depth order, its length, and the link version it was built from (0: none was ever made).
  let childList = new Int32Array(0);
  let childCount = 0;
  let childVersion = 0;
  // Per entry: its kind, and the entry of its parent when that parent is a child too (-1: a root parent).
  let childKind = new Uint8Array(0);
  let childParentEntry = new Int32Array(0);
  // Entries with a body: with none, the walk takes its copy that writes every entry.
  let childBodied = 0;
  // Per entity: 1 for a child queued as an orphan since the list was built: neither written nor published.
  let childQueued = new Uint8Array(0);
  // cos and sin of each entry's localRotation, and the value they are of (NaN: not computed yet).
  let childCos = new Float64Array(0);
  let childSin = new Float64Array(0);
  let childTurn = new Float64Array(0);
  // The published list is behind physics' own (a rebuild, a new orphan).
  let childPublishDue = false;
  // The rebuild's scratch: per entity its depth and its entry; the children gathered; the walk up; entries per depth.
  let childDepth = new Int32Array(0);
  let childEntryOf = new Int32Array(0);
  let childGathered = new Int32Array(0);
  let childWalk = new Int32Array(0);
  let childDepthStart = new Int32Array(8);
  // DX-KINEMATIC: the entries driveKinematicChildren walks (each kinematic child and the listed ancestors it is posed
  // from) in depth order, and per entry [x, y, cos, sin] where it will be after the frame's steps and whether a teleport
  // of an ancestor's body places it this frame (made with the first kinematic child).
  let driveList = new Int32Array(0);
  let driveCount = 0;
  let drivePose = new Float64Array(0);
  let driveJump = new Uint8Array(0);
  let childLoopWarned = false;

  function useChildLinks(words, parent, none, localX, localY, localRot, parentLife, life, published, orphans, entityCount,
    z = null, localZ = null) {
    linkWords = words;
    linkParent = parent;
    linkNone = none;
    linkLocalX = localX;
    linkLocalY = localY;
    linkLocalRot = localRot;
    // A caller without the height columns (a test) gets columns of its own: the walks still write them.
    const zCount = words !== null ? entityCount | 0 : 0;
    linkZ = z && z.length >= zCount ? z : new Float32Array(zCount);
    linkLocalZ = localZ && localZ.length >= zCount ? localZ : new Float32Array(zCount);
    linkParentLife = parentLife;
    linkLife = life;
    linkPublished = published;
    linkOrphans = orphans;
    linkEntityCount = words !== null ? entityCount | 0 : 0;
    childList = new Int32Array(0);
    childKind = new Uint8Array(0);
    childParentEntry = new Int32Array(0);
    childQueued = new Uint8Array(0);
    childCos = new Float64Array(0);
    childSin = new Float64Array(0);
    childTurn = new Float64Array(0);
    childDepth = new Int32Array(0);
    childEntryOf = new Int32Array(0);
    childGathered = new Int32Array(0);
    childWalk = new Int32Array(0);
    driveList = new Int32Array(0);
    drivePose = new Float64Array(0);
    driveJump = new Uint8Array(0);
    childCount = 0;
    childBodied = 0;
    driveCount = 0;
    childVersion = 0;
    childPublishDue = false;
    childLoopWarned = false;
  }

  /** The rebuild's arrays for n entities, made once (the first rebuild: a link was made). */
  function sizeChildLinks(n) {
    childList = new Int32Array(n);
    childKind = new Uint8Array(n);
    childParentEntry = new Int32Array(n);
    childQueued = new Uint8Array(n);
    childCos = new Float64Array(n);
    childSin = new Float64Array(n);
    childTurn = new Float64Array(n);
    childDepth = new Int32Array(n);
    childEntryOf = new Int32Array(n);
    childGathered = new Int32Array(n);
    childWalk = new Int32Array(n);
    driveList = new Int32Array(n);
    driveJump = new Uint8Array(n);
  }

  /**
   * DX-KINEMATIC, before the step (T: the frame's steps, in seconds; 0 while paused): the list again if a link changed,
   * then each kinematic child driven to where its parent will be.
   */
  function prepareChildLinks(T) {
    const words = linkWords;
    if (words === null) return;
    const version = Atomics.load(words, 0);
    if (version !== childVersion) rebuildChildList(version);
    if (driveCount > 0) driveKinematicChildren(T);
  }

  /** Children to place, or a link made or cleared since the last walk. */
  function childLinksLive() {
    return linkWords !== null && (childCount > 0 || Atomics.load(linkWords, 0) !== childVersion);
  }

  /** After the step, before publishPose: every body-less child where its parent is. */
  function writeChildPoses() {
    const words = linkWords;
    if (words === null) return;
    const version = Atomics.load(words, 0);
    if (version !== childVersion) rebuildChildList(version);
    const n = childCount;
    if (n > 0) {
      if (childBodied === 0) walkChildren(n);
      else walkMixedChildren(n);
    }
    if (childPublishDue) publishChildList();
  }

  /**
   * The child list from Transform.parent: every slot with a parent (a spawning child too; the walk skips it), parents
   * before children, each entry's kind, its parent's entry, and the kinematic children's drive list.
   */
  function rebuildChildList(version) {
    childVersion = version;
    const parent = linkParent;
    const none = linkNone;
    const n = parent.length < linkEntityCount ? parent.length : linkEntityCount;
    if (childList.length !== n) sizeChildLinks(n);
    childQueued.fill(0);
    const gathered = childGathered;
    const depth = childDepth;
    let count = 0;
    for (let c = 0; c < n; c++) {
      if (parent[c] === none) continue;
      depth[c] = DEPTH_UNKNOWN;
      gathered[count++] = c;
    }
    let maxDepth = -1;
    let looped = 0;
    for (let k = 0; k < count; k++) {
      const d = childDepthOf(gathered[k], n);
      if (d > maxDepth) maxDepth = d;
      else if (d === DEPTH_LOOP) looped++;
    }
    if (looped > 0) warnChildLoop(gathered, count);
    // Parents before children: a counting sort by depth, stable in index order.
    if (childDepthStart.length < maxDepth + 2) childDepthStart = new Int32Array((maxDepth + 2) * 2);
    const start = childDepthStart;
    start.fill(0, 0, maxDepth + 2);
    for (let k = 0; k < count; k++) {
      const d = depth[gathered[k]];
      if (d >= 0) start[d + 1]++;
    }
    for (let d = 1; d <= maxDepth + 1; d++) start[d] += start[d - 1];
    const list = childList;
    const entryOf = childEntryOf;
    for (let k = 0; k < count; k++) {
      const c = gathered[k];
      const d = depth[c];
      if (d < 0) continue;
      const e = start[d]++;
      list[e] = c;
      entryOf[c] = e;
    }
    const listed = count - looped;
    // Each entry's parent entry and kind.
    const up = childParentEntry;
    const kind = childKind;
    const turn = childTurn;
    const rbActive = views.rbActive || null;
    const colActive = views.colActive || null;
    const rbStatic = views.rbStatic || null;
    const rbKinematic = views.rbKinematic || null;
    let bodied = 0;
    let kinematic = 0;
    for (let e = 0; e < listed; e++) {
      const c = list[e];
      const p = parent[c];
      up[e] = p < n && parent[p] !== none ? entryOf[p] : -1;
      turn[e] = NaN;
      const rb = rbActive !== null && rbActive[c] !== 0;
      if (!rb && !(colActive !== null && colActive[c] !== 0)) {
        kind[e] = CHILD_BODYLESS;
        continue;
      }
      bodied++;
      if (rb && rbKinematic !== null && rbKinematic[c] !== 0 && rbStatic[c] === 0) {
        kind[e] = CHILD_KINEMATIC;
        kinematic++;
      } else {
        kind[e] = CHILD_OTHER_BODY;
      }
    }
    childCount = listed;
    childBodied = bodied;
    driveCount = kinematic > 0 ? buildDriveList(listed) : 0;
    childPublishDue = true;
  }

  /**
   * Child c's depth (0 under a root parent, one that follows nobody), set for every child on its way up as well; or
   * DEPTH_LOOP for a child in a loop or under one. A walk up to the first child whose depth is known, then back down.
   */
  function childDepthOf(c, n) {
    const parent = linkParent;
    const none = linkNone;
    const depth = childDepth;
    const walk = childWalk;
    let top = 0;
    let q = c;
    let base = -1;
    for (;;) {
      const known = depth[q];
      if (known >= 0 || known === DEPTH_LOOP) {
        base = known;
        break;
      }
      if (known === DEPTH_WALKING) {
        base = DEPTH_LOOP;
        break;
      }
      depth[q] = DEPTH_WALKING;
      walk[top++] = q;
      const p = parent[q];
      // A parent out of range, or one that follows nobody, is a root: q is at depth 0.
      if (!(p < n) || parent[p] === none) {
        base = -1;
        break;
      }
      q = p;
    }
    let d = base;
    for (let k = top - 1; k >= 0; k--) {
      if (base !== DEPTH_LOOP) d++;
      depth[walk[k]] = d;
    }
    return depth[c];
  }

  /** A loop in the links: said once, with the entities in it (or under it). */
  function warnChildLoop(gathered, count) {
    if (childLoopWarned) return;
    childLoopWarned = true;
    const names = [];
    for (let k = 0; k < count && names.length < 8; k++) {
      if (childDepth[gathered[k]] === DEPTH_LOOP) names.push(gathered[k]);
    }
    console.warn(
      `[weedjs-box2d] Transform.parent: entities ${names.join(', ')} are in a loop of parents (or under one); they no ` +
        'longer follow anyone until a link changes.',
    );
  }

  /** The drive list: each kinematic entry and every listed ancestor it is posed from, in depth order. Its length. */
  function buildDriveList(listed) {
    if (drivePose.length !== childList.length * 4) drivePose = new Float64Array(childList.length * 4);
    const kind = childKind;
    const up = childParentEntry;
    const mark = driveJump;
    mark.fill(0, 0, listed);
    for (let e = 0; e < listed; e++) {
      if (kind[e] !== CHILD_KINEMATIC) continue;
      let a = e;
      while (a >= 0 && mark[a] === 0) {
        mark[a] = 1;
        a = up[a];
      }
    }
    const list = driveList;
    let m = 0;
    for (let e = 0; e < listed; e++) if (mark[e] !== 0) list[m++] = e;
    return m;
  }

  /** The post-step walk when every entry is body-less: orphans found, each child written. */
  function walkChildren(n) {
    const list = childList;
    const parent = linkParent;
    const none = linkNone;
    const active = views.entityActive;
    const life = linkLife;
    const parentLife = linkParentLife;
    const queued = childQueued;
    const x = views.x;
    const y = views.y;
    const rotation = views.rotation;
    const rotC = views.rotC;
    const rotS = views.rotS;
    const localX = linkLocalX;
    const localY = linkLocalY;
    const localRot = linkLocalRot;
    const z = linkZ;
    const localZ = linkLocalZ;
    const cosT = childCos;
    const sinT = childSin;
    const turn = childTurn;
    for (let k = 0; k < n; k++) {
      const c = list[k];
      // A child spawning (0) or despawning (2) is left alone, as is one already queued.
      if (active[c] !== 1 || queued[c] !== 0) continue;
      const p = parent[c];
      // Unlinked since the list was built: the version moved, the next step rebuilds.
      if (p === none) continue;
      // Its parent's life moved (it despawned), or its parent is an orphan this walk queued: the subtree goes.
      if (life[p] !== parentLife[c] || queued[p] !== 0) {
        queueOrphan(c);
        continue;
      }
      // Not active in the same life: still spawning (on a logic worker), or its despawn is under way.
      if (active[p] !== 1) continue;
      z[c] = z[p] + localZ[c];
      const lr = localRot[c];
      if (lr !== turn[k]) {
        turn[k] = lr;
        cosT[k] = Math.cos(lr);
        sinT[k] = Math.sin(lr);
      }
      const pc = rotC[p];
      const ps = rotS[p];
      const lx = localX[c];
      const ly = localY[c];
      x[c] = x[p] + pc * lx - ps * ly;
      y[c] = y[p] + ps * lx + pc * ly;
      const lc = cosT[k];
      const ls = sinT[k];
      rotC[c] = pc * lc - ps * ls;
      rotS[c] = ps * lc + pc * ls;
      let r = rotation[p] + lr;
      if (r > CHILD_PI) r -= CHILD_TWO_PI;
      else if (r <= -CHILD_PI) r += CHILD_TWO_PI;
      rotation[c] = r;
    }
  }

  /**
   * walkChildren's copy for a list with bodies: the same orphan checks for every entry, and only the body-less ones
   * written (a kinematic child is Box2D's after the step; the hot copy above has no kind test).
   */
  function walkMixedChildren(n) {
    const list = childList;
    const kind = childKind;
    const parent = linkParent;
    const none = linkNone;
    const active = views.entityActive;
    const life = linkLife;
    const parentLife = linkParentLife;
    const queued = childQueued;
    const x = views.x;
    const y = views.y;
    const rotation = views.rotation;
    const rotC = views.rotC;
    const rotS = views.rotS;
    const localX = linkLocalX;
    const localY = linkLocalY;
    const localRot = linkLocalRot;
    const z = linkZ;
    const localZ = linkLocalZ;
    const cosT = childCos;
    const sinT = childSin;
    const turn = childTurn;
    for (let k = 0; k < n; k++) {
      const c = list[k];
      if (active[c] !== 1 || queued[c] !== 0) continue;
      const p = parent[c];
      if (p === none) continue;
      if (life[p] !== parentLife[c] || queued[p] !== 0) {
        queueOrphan(c);
        continue;
      }
      if (active[p] !== 1) continue;
      // DX-WORLD3D: every child's height, a kinematic one's too (Box2D has none).
      z[c] = z[p] + localZ[c];
      if (kind[k] !== CHILD_BODYLESS) continue;
      const lr = localRot[c];
      if (lr !== turn[k]) {
        turn[k] = lr;
        cosT[k] = Math.cos(lr);
        sinT[k] = Math.sin(lr);
      }
      const pc = rotC[p];
      const ps = rotS[p];
      const lx = localX[c];
      const ly = localY[c];
      x[c] = x[p] + pc * lx - ps * ly;
      y[c] = y[p] + ps * lx + pc * ly;
      const lc = cosT[k];
      const ls = sinT[k];
      rotC[c] = pc * lc - ps * ls;
      rotS[c] = ps * lc + pc * ls;
      let r = rotation[p] + lr;
      if (r > CHILD_PI) r -= CHILD_TWO_PI;
      else if (r <= -CHILD_PI) r += CHILD_TWO_PI;
      rotation[c] = r;
    }
  }

  /**
   * DX-KINEMATIC, before the step: each kinematic child's velocity, the one that takes it to where its parent will be
   * after the frame's steps (T seconds): a body parent's pose moved on by its velocity (exact for a kinematic parent;
   * a dynamic one's forces this step are not foreseen, and the next frame starts from where the child got to), a
   * body-less parent's pose as logic left it this frame, a child parent's where it is driven or composed to (it comes
   * first in the list). A kinematic body's mass center is its origin, so (target - position) / T is Box2D's own
   * b2Body_SetTargetTransform. A teleport of an ancestor's body this frame (its SET_TRANSFORM), or T of 0 (a paused
   * frame), places the child there instead, still. A velocity that is the one Box2D holds is not sent again.
   */
  function driveKinematicChildren(T) {
    const m = driveCount;
    const list = childList;
    const drive = driveList;
    const kind = childKind;
    const up = childParentEntry;
    const parent = linkParent;
    const none = linkNone;
    const active = views.entityActive;
    const life = linkLife;
    const parentLife = linkParentLife;
    const queued = childQueued;
    const x = views.x;
    const y = views.y;
    const rotC = views.rotC;
    const rotS = views.rotS;
    const vx = views.vx;
    const vy = views.vy;
    const w = views.angularVelocity;
    const fixed = views.fixedRotation || null;
    const bodies = hasBody;
    const teleported = pendingTeleportBits;
    const localX = linkLocalX;
    const localY = linkLocalY;
    const localRot = linkLocalRot;
    const cosT = childCos;
    const sinT = childSin;
    const turn = childTurn;
    const pose = drivePose;
    const jump = driveJump;
    const still = !(T > 0);
    const invT = still ? 0 : 1 / T;
    for (let j = 0; j < m; j++) {
      const e = drive[j];
      const c = list[e];
      const p = parent[c];
      const at = e * 4;
      if (p === none) {
        jump[e] = 0;
        continue;
      }
      // Where its parent will be, and whether the parent jumped there.
      let px = 0;
      let py = 0;
      let pc = 1;
      let ps = 0;
      let jumped = still ? 1 : 0;
      const pe = up[e];
      if (pe >= 0 && kind[pe] !== CHILD_OTHER_BODY) {
        const pa = pe * 4;
        px = pose[pa];
        py = pose[pa + 1];
        pc = pose[pa + 2];
        ps = pose[pa + 3];
        if (jump[pe] !== 0) jumped = 1;
      } else if (bodies !== null && p < bodies.length && bodies[p] !== 0) {
        const by = still ? 0 : w[p] * T;
        const bc = Math.cos(by);
        const bs = Math.sin(by);
        px = x[p] + (still ? 0 : vx[p] * T);
        py = y[p] + (still ? 0 : vy[p] * T);
        pc = rotC[p] * bc - rotS[p] * bs;
        ps = rotS[p] * bc + rotC[p] * bs;
        if (teleported !== null && teleported[p] !== 0) jumped = 1;
      } else {
        px = x[p];
        py = y[p];
        pc = rotC[p];
        ps = rotS[p];
      }
      const lr = localRot[c];
      if (lr !== turn[e]) {
        turn[e] = lr;
        cosT[e] = Math.cos(lr);
        sinT[e] = Math.sin(lr);
      }
      const lx = localX[c];
      const ly = localY[c];
      const lc = cosT[e];
      const ls = sinT[e];
      const tx = px + pc * lx - ps * ly;
      const ty = py + ps * lx + pc * ly;
      const tc = pc * lc - ps * ls;
      const ts = ps * lc + pc * ls;
      pose[at] = tx;
      pose[at + 1] = ty;
      pose[at + 2] = tc;
      pose[at + 3] = ts;
      jump[e] = jumped;
      if (kind[e] !== CHILD_KINEMATIC) continue;
      // Driven only while it and its parent are alive in the lives they were linked in (the walk after the step
      // queues an orphan), and once Box2D has its body.
      if (active[c] !== 1 || queued[c] !== 0 || active[p] !== 1 || life[p] !== parentLife[c]) continue;
      if (bodies === null || bodies[c] === 0) continue;
      if (jumped !== 0) {
        bodySetTransformFn(c, tx, ty, tc, ts);
        bodySetLinearVelocityFn(c, 0, 0);
        bodySetAngularVelocityFn(c, 0);
        markTeleportMoved(c);
        continue;
      }
      const nvx = (tx - x[c]) * invT;
      const nvy = (ty - y[c]) * invT;
      if (vx[c] !== Math.fround(nvx) || vy[c] !== Math.fround(nvy)) bodySetLinearVelocityFn(c, nvx, nvy);
      if (fixed !== null && fixed[c] !== 0) continue;
      const cc = rotC[c];
      const cs = rotS[c];
      const nw = Math.atan2(cc * ts - cs * tc, cc * tc + cs * ts) * invT;
      if (w[c] !== Math.fround(nw)) bodySetAngularVelocityFn(c, nw);
    }
  }

  /** Child c lost its parent: into the ring for logic0 (which checks it again and despawns it). Full: next step. */
  function queueOrphan(c) {
    const words = linkWords;
    const ring = linkOrphans;
    // The head is this worker's own word; the tail is logic0's.
    const head = words[4];
    if (((head - Atomics.load(words, 5)) | 0) >= ring.length) return;
    ring[head & (ring.length - 1)] = c;
    Atomics.store(words, 4, (head + 1) | 0);
    childQueued[c] = 1;
    childPublishDue = true;
  }

  /**
   * The body-less children physics writes, in depth order, for pre-render (which composes them from their parent's
   * drawn pose, parents first), under a seqlock. A kinematic child is drawn at its body's pose.
   */
  function publishChildList() {
    childPublishDue = false;
    const words = linkWords;
    const out = linkPublished;
    const list = childList;
    const kind = childKind;
    const queued = childQueued;
    const n = childCount;
    const seq = words[2];
    Atomics.store(words, 2, (seq + 1) | 0);
    // N-452: the odd mark before the list on a weakly ordered CPU (src/util/memoryFence.js, copied).
    Atomics.add(linkFence, 0, 0);
    let m = 0;
    for (let k = 0; k < n; k++) {
      const c = list[k];
      if (queued[c] === 0 && kind[k] === CHILD_BODYLESS) out[m++] = c;
    }
    Atomics.store(words, 3, m);
    Atomics.store(words, 2, (seq + 2) | 0);
  }
  // child-links-end

  function isFixedRotation(i) {
    return !!(views.fixedRotation && views.fixedRotation[i]);
  }

  function categoryBitsFor(i) {
    const layer = views.collisionLayer[i] | 0;
    return layer <= 31 ? 1 << layer : 1;
  }

  // polygon-mass-area-start
  // The area Box2D 3 weighs a convex polygon by. With a skin r it pushes each
  // vertex out by 1.412·r along the bisector of its two edge normals
  // (b2ComputePolygonMass), so density must be mass / this area, or a skinned
  // body comes out heavier than RigidBody.mass: (1 + 2r/s)² for a square of
  // side s. Collinear vertices are skipped, as b2ComputeHull drops them.
  // Either winding (b2ComputeHull accepts both).
  function polygonMassArea(xs, ys, base, count, r) {
    if (count < 3) return 0;
    let twice = 0;
    for (let v = 0; v < count; v++) {
      const n = v + 1 < count ? v + 1 : 0;
      twice += xs[base + v] * ys[base + n] - xs[base + n] * ys[base + v];
    }
    if (!(r > 0)) return Math.abs(twice) * 0.5;
    // Outward normal of a CCW edge (dx, dy) is (dy, -dx) / length; CW flips it.
    const push = (twice > 0 ? 1.412 : -1.412) * r;
    twice = 0;
    let firstX = 0;
    let firstY = 0;
    let prevX = 0;
    let prevY = 0;
    let have = false;
    for (let v = 0; v < count; v++) {
      const p = v > 0 ? v - 1 : count - 1;
      const n = v + 1 < count ? v + 1 : 0;
      const x = xs[base + v];
      const y = ys[base + v];
      const e1x = x - xs[base + p];
      const e1y = y - ys[base + p];
      const e2x = xs[base + n] - x;
      const e2y = ys[base + n] - y;
      const l1 = Math.sqrt(e1x * e1x + e1y * e1y);
      const l2 = Math.sqrt(e2x * e2x + e2y * e2y);
      if (!(l1 > 0) || !(l2 > 0)) continue;
      if (Math.abs(e1x * e2y - e1y * e2x) <= 1e-6 * l1 * l2) continue;
      let mx = e1y / l1 + e2y / l2;
      let my = -e1x / l1 - e2x / l2;
      const ml = Math.sqrt(mx * mx + my * my);
      mx /= ml;
      my /= ml;
      const px = x + push * mx;
      const py = y + push * my;
      if (have) {
        twice += prevX * py - px * prevY;
      } else {
        firstX = px;
        firstY = py;
        have = true;
      }
      prevX = px;
      prevY = py;
    }
    if (!have) return 0;
    twice += prevX * firstY - firstX * prevY;
    return Math.abs(twice) * 0.5;
  }
  // polygon-mass-area-end

  function fixtureAreaSum(entityIdx, skin) {
    const F = fixtureViews;
    if (!F || !F.head) return 0;
    const inv = 0xffff;
    let cur = F.head[entityIdx];
    let area = 0;
    let guard = 0;
    while (cur !== inv && guard++ < maxFixtures) {
      if (F.active[cur]) {
        const count = F.vertCount[cur] | 0;
        if (count >= 3) {
          area += polygonMassArea(F.vertexX, F.vertexY, cur * MAX_POLY_VERTS, count, skin);
        }
      }
      cur = F.next[cur];
    }
    return area;
  }

  function ensurePolygonVertexScratch() {
    if (polygonVertexHeapPointer) return;
    polygonVertexHeapPointer = Module._malloc(MAX_POLY_VERTS * 2 * 4);
    polygonVertexHeapFloatIndex = polygonVertexHeapPointer >> 2;
  }

  function writePolygonToHeapScratch(srcX, srcY, base, count) {
    ensurePolygonVertexScratch();
    const heapBase = polygonVertexHeapFloatIndex;
    for (let v = 0; v < count; v++) {
      Module.HEAPF32[heapBase + v * 2] = srcX[base + v];
      Module.HEAPF32[heapBase + v * 2 + 1] = srcY[base + v];
    }
    return polygonVertexHeapPointer;
  }

  function syncChain(entityIdx) {
    const C = chainViews;
    if (!C || !bodySetChainFn) return 0;
    const count = C.count[entityIdx] | 0;
    const isLoop = C.loop[entityIdx] | 0;
    if (isLoop ? count < 3 : count < 4) {
      if (bodyClearShapesFn) bodyClearShapesFn(entityIdx);
      return 0;
    }
    ensureChainVertexScratch();
    const begin = C.begin[entityIdx] | 0;
    const src = begin * 2;
    const heapBase = chainVertexHeapFloatIndex;
    const ox = views.offsetX[entityIdx] || 0;
    const oy = views.offsetY[entityIdx] || 0;
    for (let v = 0; v < count; v++) {
      Module.HEAPF32[heapBase + v * 2] = C.xy[src + v * 2] + ox;
      Module.HEAPF32[heapBase + v * 2 + 1] = C.xy[src + v * 2 + 1] + oy;
    }
    const friction = views.friction[entityIdx];
    bodySetChainFn(
      entityIdx,
      chainVertexHeapPointer,
      count,
      isLoop,
      friction >= 0 ? friction : 0,
      views.restitution[entityIdx] || 0,
      categoryBitsFor(entityIdx) >>> 0,
      views.collisionMask[entityIdx] >>> 0,
      views.collisionGroupIndex[entityIdx] | 0,
    );
    return 1;
  }

  function polygonSkin(entityIdx) {
    const r = views.radius[entityIdx];
    return r > 0 ? r : 0;
  }

  function addAllFixtures(entityIdx) {
    const F = fixtureViews;
    if (!F || !F.head || !bodyAddShapePolygonFn) return 0;
    const inv = 0xffff;
    let cur = F.head[entityIdx];
    let n = 0;
    let guard = 0;
    const ox = views.offsetX[entityIdx] || 0;
    const oy = views.offsetY[entityIdx] || 0;
    while (cur !== inv && guard++ < maxFixtures) {
      if (F.active[cur]) {
        const count = F.vertCount[cur] | 0;
        if (count >= 3) {
          const base = cur * MAX_POLY_VERTS;
          const ptr = writePolygonToHeapScratch(F.vertexX, F.vertexY, base, count);
          bodyAddShapePolygonFn(entityIdx, ptr, count, ox, oy, polygonSkin(entityIdx));
          n++;
        }
      }
      cur = F.next[cur];
    }
    return n;
  }

  function densityForEntity(i, shape) {
    let area = 0;
    if (shape === ShapeType.Circle) {
      const r = views.radius[i];
      area = Math.PI * r * r;
    } else if (shape === ShapeType.Box) {
      area = views.width[i] * views.height[i];
    } else if (shape === ShapeType.Polygon) {
      // Box2D weighs a skinned polygon by more than its hull (polygonMassArea).
      const skin = polygonSkin(i);
      const extras = views.fixtureCount ? views.fixtureCount[i] | 0 : 0;
      if (extras > 0) {
        area = fixtureAreaSum(i, skin);
      } else {
        area = polygonMassArea(
          views.polyVertexX, views.polyVertexY, i * MAX_POLY_VERTS, views.polyCount[i] | 0, skin,
        );
      }
    }
    const mass = views.mass[i];
    return mass > 0 && area > 0 ? mass / area : 1;
  }

  function createBodyForEntity(i) {
    const rb = views.rbActive[i] !== 0;
    const col = views.colActive[i] !== 0;
    const shape = views.shapeType[i] | 0;
    // Collider-only → implicit static. Chains are static in Box2D 3.
    const chain = shape === ShapeType.Chain;
    const type = bodyTypeOf(i, rb, chain);
    const rawFriction = views.friction[i];
    const friction = rawFriction >= 0 ? rawFriction : 0;
    const restitution = views.restitution[i] || 0;
    const enableHitEvents = views.enableHitEvents[i] !== 0;
    const linearDamping = views.linearDamping[i] || 0;
    const angularDamping = views.angularDamping[i] || 0;
    const fixedRotation = isFixedRotation(i);
    const angle = fixedRotation ? 0 : views.rotation[i];
    const x = views.x[i];
    const y = views.y[i];
    const vx = views.vx[i];
    const vy = views.vy[i];
    const angularVelocity = views.angularVelocity[i];
    const fixed = fixedRotation ? 1 : 0;
    const worldId = world.worldId;
    // Every body goes straight to the wasm creators, with the values the old option-object API
    // merged from these fields (every material field is set here, so its defaults never applied).
    // The object, its spread copies and the handle were 8.6 MB/s of the physics thread's
    // allocation in spawnStormScene (E-91). A polygon's vertices go through the fixtures' heap
    // scratch (N-303 CR-2: it built an array and malloc'd a copy per body).

    multiShape[i] = 0;
    try {
      if (!rb && !col) return false;
      const extras = col && views.fixtureCount ? views.fixtureCount[i] | 0 : 0;
      // A shapeless body: a RigidBody without Collider (moves, no contacts), or one that gets its
      // shapes next, from its fixtures or its chain.
      if (!col || extras > 0 || shape === ShapeType.Chain) {
        const slot = bodyCreators.createBody(
          worldId, type, x, y, angle, linearDamping, angularDamping, 1, vx, vy, angularVelocity, fixed, i
        );
        if (slot < 0) throw new Error('create failed');
        if (!col) return true;
        multiShape[i] = 1;
        if (!(extras > 0 ? addAllFixtures(i) : syncChain(i))) {
          try {
            world.destroyBody(i);
          } catch (_) {
            /* slot may already be clear */
          }
          return false;
        }
        return true;
      }
      const density = densityForEntity(i, shape);
      const sensor = views.isTrigger[i] !== 0 ? 1 : 0;
      const hits = enableHitEvents ? 1 : 0;
      const categoryBits = categoryBitsFor(i);
      const maskBits = views.collisionMask[i] >>> 0;
      const groupIndex = views.collisionGroupIndex[i] | 0;
      if (shape === ShapeType.Circle) {
        const r = views.radius[i];
        if (!(r > 0)) return false;
        const slot = bodyCreators.createBodyCircle(
          worldId, type, x, y, angle, r, views.offsetX[i], views.offsetY[i],
          density, friction, restitution, linearDamping, angularDamping, 1, vx, vy, angularVelocity,
          sensor, hits, categoryBits, maskBits, groupIndex, fixed, i
        );
        if (slot < 0) throw new Error('createCircle failed');
      } else if (shape === ShapeType.Box) {
        const hx = views.width[i] * 0.5;
        const hy = views.height[i] * 0.5;
        if (!(hx > 0 && hy > 0)) return false;
        const slot = bodyCreators.createBodyBox(
          worldId, type, x, y, angle, hx, hy, views.offsetX[i], views.offsetY[i],
          density, friction, restitution, linearDamping, angularDamping, 1, vx, vy, angularVelocity,
          sensor, hits, categoryBits, maskBits, groupIndex, fixed, i
        );
        if (slot < 0) throw new Error('createBox failed');
      } else if (shape === ShapeType.Polygon) {
        const count = views.polyCount[i] | 0;
        if (count < 3) return false;
        const vertices = writePolygonToHeapScratch(views.polyVertexX, views.polyVertexY, i * MAX_POLY_VERTS, count);
        const slot = bodyCreators.createBodyPolygon(
          worldId, type, x, y, angle, vertices, count, views.offsetX[i], views.offsetY[i],
          density, friction, restitution, linearDamping, angularDamping, 1, vx, vy, angularVelocity,
          sensor, hits, categoryBits, maskBits, groupIndex, fixed, i, polygonSkin(i)
        );
        if (slot < 0) throw new Error('createPolygon failed');
      } else {
        return false;
      }
    } catch (err) {
      console.error('[weedjs-box2d] createBody failed', i, err);
      return false;
    }
    return true;
  }

  /**
   * Box2D's type for entity i's body: static for a Collider alone, a chain or RigidBody.static; kinematic for
   * RigidBody.kinematic (DX-KINEMATIC); dynamic otherwise.
   */
  function bodyTypeOf(i, rb, chain) {
    if (!rb || chain || views.rbStatic[i] !== 0) return Box2dBodyType.STATIC;
    const kinematic = views.rbKinematic;
    return kinematic !== null && kinematic[i] !== 0 ? Box2dBodyType.KINEMATIC : Box2dBodyType.DYNAMIC;
  }

  // sync-body-geometry-start
  function syncBodyGeometry(i) {
    const shapeNow = views.shapeType[i] | 0;
    if (shapeNow === ShapeType.Chain) {
      syncChain(i);
      multiShape[i] = 1;
      return;
    }
    const extras = views.fixtureCount ? views.fixtureCount[i] | 0 : 0;
    if (extras > 0) {
      if (bodyClearShapesFn) bodyClearShapesFn(i);
      addAllFixtures(i);
      multiShape[i] = 1;
      return;
    }
    // body_set_shape_* replaces one shape (or adds one to a shapeless body).
    // A body left with several (compound fixtures, chain segments) would keep
    // the other N-1, so clear it first. Single-shape bodies keep the in-place
    // set: clearing would end and restart their contacts on every resize.
    if (multiShape[i]) {
      if (bodyClearShapesFn) bodyClearShapesFn(i);
      multiShape[i] = 0;
    }
    const shape = views.shapeType[i] | 0;
    const offsetX = views.offsetX[i];
    const offsetY = views.offsetY[i];
    if (shape === ShapeType.Circle) {
      const radius = views.radius[i];
      if (radius > 0) {
        bodySetShapeCircleFn(i, radius, offsetX, offsetY);
      }
    } else if (shape === ShapeType.Box) {
      const hx = views.width[i] * 0.5;
      const hy = views.height[i] * 0.5;
      if (hx > 0 && hy > 0) {
        bodySetShapeBoxFn(i, hx, hy, offsetX, offsetY);
      }
    } else if (shape === ShapeType.Polygon) {
      const count = views.polyCount[i] | 0;
      if (count < 3) {
        if (bodyClearShapesFn) bodyClearShapesFn(i);
        return;
      }
      const base = i * MAX_POLY_VERTS;
      const ptr = writePolygonToHeapScratch(views.polyVertexX, views.polyVertexY, base, count);
      bodySetShapePolygonFn(i, ptr, count, offsetX, offsetY, polygonSkin(i));
    }
  }
  // sync-body-geometry-end

  function syncBodyProperties(i, flags) {
    const rb = views.rbActive[i] !== 0;
    const col = views.colActive[i] !== 0;
    if (flags & BODY_DIRTY.BODY_TYPE) {
      // Collider-only stays static even if rbStatic SoA is stale.
      // A chain stays static even if the flag is still dynamic.
      bodySetTypeFn(i, bodyTypeOf(i, rb, (views.shapeType[i] | 0) === ShapeType.Chain));
    }
    if (flags & BODY_DIRTY.DAMPING) {
      bodySetLinearDampingFn(i, views.linearDamping[i]);
      bodySetAngularDampingFn(i, views.angularDamping[i]);
    }
    if (flags & BODY_DIRTY.GEOMETRY) {
      if (col) {
        syncBodyGeometry(i);
      } else if (bodyClearShapesFn) {
        bodyClearShapesFn(i);
      }
    }
    if (col && flags & (BODY_DIRTY.MASS | BODY_DIRTY.GEOMETRY)) {
      if ((views.shapeType[i] | 0) !== ShapeType.Chain) {
        bodySetDensityFn(i, densityForEntity(i, views.shapeType[i] | 0));
      }
    }
    if (col && flags & BODY_DIRTY.FILTER) {
      bodySetFilterFn(
        i,
        categoryBitsFor(i) >>> 0,
        views.collisionMask[i] >>> 0,
        views.collisionGroupIndex[i] | 0,
      );
    }
    if (col && flags & BODY_DIRTY.FRICTION) {
      const friction = views.friction[i];
      bodySetFrictionFn(i, friction >= 0 ? friction : 0);
      bodySetRestitutionFn(i, views.restitution[i] || 0);
    }
  }

  /** E-246: 1 when slot i holds a body (out of range: none). */
  function slotHasBody(i) {
    return i >= 0 && i < densePositions.length && densePositions[i] >= 0;
  }

  function addDenseBody(i) {
    if (densePositions[i] >= 0) return;
    // A body between two runs joins them, next to one extends it, alone starts one.
    denseRuns += 1 - (slotHasBody(i - 1) ? 1 : 0) - (slotHasBody(i + 1) ? 1 : 0);
    densePositions[i] = denseCount;
    denseList[denseCount++] = i;
  }

  function removeDenseBody(i) {
    const position = densePositions[i];
    if (position < 0) return;
    const lastPosition = --denseCount;
    const lastEntity = denseList[lastPosition];
    if (position !== lastPosition) {
      denseList[position] = lastEntity;
      densePositions[lastEntity] = position;
    }
    densePositions[i] = -1;
    denseRuns -= 1 - (slotHasBody(i - 1) ? 1 : 0) - (slotHasBody(i + 1) ? 1 : 0);
  }

  function syncBodySlot(i, flags) {
    let changes = 0;
    let created = false;
    // E-126. A body created, destroyed or reshaped changes the cells it covers without a move
    // event: the moved list carries it, as it carries a teleport, so the spatial grid rewritten
    // for the bodies that moved rewrites this one too.
    if ((flags & (BODY_DIRTY.LIFECYCLE | BODY_DIRTY.GEOMETRY)) !== 0) markTeleportMoved(i);
    const want =
      views.entityActive[i] !== 0 &&
        (views.rbActive[i] !== 0 || views.colActive[i] !== 0)
        ? 1
        : 0;
    let have = hasBody[i];
    let replaced = false;
    const generation = bodyGeneration
      ? Atomics.load(bodyGeneration, i)
      : 0;

    if (have && (!want || seenBodyGeneration[i] !== generation)) {
      // Box2D 3 b2DestroyBody also destroys attached joints (body.c). Wrapper
      // g_joints[] stays live → step_world export_all_joints uses stale
      // b2JointId → b2Array_Get OOB. Drop WASM joints first.
      destroyWasmJointsForEntity(i);
      try {
        world.destroyBody(i);
      } catch (_) {
        /* slot may already be clear */
      }
      hasBody[i] = 0;
      createFailed[i] = 0;
      have = 0;
      replaced = true;
      removeDenseBody(i);
      changes++;
    }

    // body-create-start
    if (want && !have) {
      const rotC = views.rotC[i];
      const rotS = views.rotS[i];
      if (createBodyForEntity(i)) {
        hasBody[i] = 1;
        // Box2D's own cosine and sine of an angle are up to 0.0017 rad off, and a body made again each frame (a collider
        // that is dug) would turn by itself: the entity's exact ones go in.
        if (rotS !== 0 && !isFixedRotation(i)) bodySetTransformFn(i, views.x[i], views.y[i], rotC, rotS);
        createFailed[i] = 0;
        seenBodyGeneration[i] = generation;
        addDenseBody(i);
        created = true;
        changes++;
        const sleepThreshold = views.sleepThreshold ? views.sleepThreshold[i] : 0;
        if (sleepThreshold > 0) {
          bodySetSleepThresholdFn(i, sleepThreshold);
        }
        if (views.px) {
          views.px[i] = views.x[i];
          views.py[i] = views.y[i];
        }
      } else if (views.entityActive[i] !== 0 && (views.rbActive[i] !== 0 || views.colActive[i] !== 0)) {
        if (!createFailed[i]) {
          createFailed[i] = 1;
          console.warn('[weedjs-box2d] createBody failed; retry next step', i);
        }
        if (bodyDirtyFlags && bodyDirtyWords) {
          Atomics.or(bodyDirtyFlags, i, BODY_DIRTY.LIFECYCLE);
          Atomics.or(bodyDirtyHalves, i >>> 4, 1 << (i & 15));
        }
      }
      // Otherwise the entity was despawned while this step created its body (createBodyForEntity found no
      // RigidBody or Collider active): nothing failed and there is nothing to retry; the despawn marks the slot.
      // SpawnStorm warned 470 times a second here, and the warning was ~23 % of its physics.
    }
    // body-create-end
    // In the place of another: the last step may have written that one's pose over the columns after a setter's write,
    // so the pose commands sent meanwhile are applied (rigidBody.js, sendSpawnedMotion).
    if (created && !replaced) noteBorn(i);
    // LIFECYCLE alone = create/destroy above. Extra bits (GEOMETRY / BODY_TYPE /
    // FILTER / …) still need property sync — including the create frame.
    // Spawn swallows markBodyDirty inside withBodyDirtyDeferred, then bumps
    // LIFECYCLE; callers that OR GEOMETRY after spawn were ignored when
    // created===true, so multi-fixture islands stayed shapeless until a later remesh.
    if (hasBody[i] && flags !== BODY_DIRTY.LIFECYCLE) {
      syncBodyProperties(i, flags);
    }
    return changes;
  }

  /** SST-17: body i made in this sync. */
  function noteBorn(i) {
    if (bornCount === bornEntity.length) {
      const grown = new Int32Array(bornCount * 2);
      grown.set(bornEntity);
      bornEntity = grown;
    }
    bornEntity[bornCount] = i;
    if (i < bornSlot.length) bornSlot[i] = bornCount;
    bornCount++;
  }

  /**
   * SST-17: whether a SET_TRANSFORM at ring position `position` for entity e is one the body already reflects: e's body
   * was made in this sync, and the command was claimed before the sync began, so its setter had written the columns the
   * body was made from (it writes them, then claims the slot). Positions wrap as int32: compared by their difference.
   */
  function bornPastCommand(e, position) {
    if (((position - bornRingMark) | 0) >= 0 || e >= bornSlot.length) return false;
    const k = bornSlot[e];
    return k < bornCount && bornEntity[k] === e;
  }

  /**
   * Whether entity e has a body for a command that no column holds (an impulse, a kinematic target, a sleep). One spawned since
   * this step's sync has none yet: it is made here, or the command its onSpawned sent would be lost.
   */
  function bodyForCommand(e) {
    if (hasBody[e]) return true;
    if (!(e < bodyDirtyFlags.length) || (Atomics.load(bodyDirtyFlags, e) & BODY_DIRTY.LIFECYCLE) === 0) return false;
    syncBodySlot(e, Atomics.exchange(bodyDirtyFlags, e, 0));
    return hasBody[e] === 1;
  }

  function syncBodies(entityCount) {
    if (!bodyDirtyFlags || !bodyDirtyWords) {
      throw new Error('[weedjs-box2d] body dirty sync buffers required');
    }
    bornCount = 0;
    bornRingMark = box2dCommandRingWritePosition(cmdI32);
    let changes = 0;
    let visited = 0;
    // sync-bodies-drain-start
    const words = bodyDirtyWords;
    const halves = bodyDirtyHalves;
    for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
      // A plain read first: most words are empty, and in Chrome every Atomics call is a builtin
      // call. A bit set after this read is drained next step, as one set after the exchange always
      // was. Each half is exchanged on its own so the result stays a Smi (E-87).
      if (words[wordIndex] === 0) continue;
      for (let h = wordIndex << 1, hEnd = h + 2; h < hEnd; h++) {
        let bits = Atomics.exchange(halves, h, 0);
        while (bits !== 0) {
          const bit = 31 - Math.clz32(bits & -bits);
          const i = (h << 4) + bit;
          bits &= bits - 1;
          if (i >= entityCount) continue;
          const flags = Atomics.exchange(bodyDirtyFlags, i, 0);
          visited++;
          changes += syncBodySlot(i, flags);
        }
      }
    }
    // sync-bodies-drain-end
    lastBodySyncVisited = visited;
    return changes;
  }

  function jointRevision(idx) {
    const rev = jointViews.revision;
    return rev ? Atomics.load(rev, idx) >>> 0 : 0;
  }

  /** Whether the slot was given to another joint, or its anchors or axis changed, since the revision physics last saw. */
  function jointMadeSince(idx, rev) {
    return ((jointSeenRev[idx] ^ rev) & JOINT_REVISION.MADE_MASK) !== 0;
  }

  function destroyJointAt(idx) {
    const h = jointHandle[idx];
    if (h < 0) {
      if (h === -2) jointHandle[idx] = -1;
      return;
    }
    try {
      world.destroyJoint(h);
    } catch (_) {
      /* already gone with body */
    }
    jointHandle[idx] = -1;
    jointSeenRev[idx] = 0;
  }

  function destroyWasmJointsForEntity(entityIdx) {
    if (!jointHandle || !jointViews || entityIdx < 0) return;
    for (let k = 0; k < jointDenseCount; k++) {
      const idx = jointDense[k];
      if (jointHandle[idx] < 0) continue;
      if (jointEntityA(jointViews, idx) === entityIdx || jointEntityB(jointViews, idx) === entityIdx) {
        destroyJointAt(idx);
      }
    }
  }

  const _jointScratchOpts = {
    bodyA: { slot: 0 },
    bodyB: { slot: 0 },
    localAnchorAX: 0,
    localAnchorAY: 0,
    localAnchorBX: 0,
    localAnchorBY: 0,
    length: 0,
    enableSpring: false,
    hertz: 0,
    dampingRatio: 0,
    enableLimit: false,
    lowerAngle: 0,
    upperAngle: 0,
    enableMotor: false,
    motorSpeed: 0,
    maxMotorTorque: 0,
    axisAngle: 0,
    lowerTranslation: 0,
    upperTranslation: 0,
    maxMotorForce: 0,
    linearHertz: 0,
    angularHertz: 0,
    linearDampingRatio: 0,
    angularDampingRatio: 0,
  };

  function createJointAt(idx) {
    const jv = jointViews;
    const a = jointEntityA(jv, idx);
    const b = jointEntityB(jv, idx);
    if (a === b || !hasBody[a] || !hasBody[b]) return false;
    const rev = jointRevision(idx);
    if (jointHandle[idx] === -2) {
      if (!jointMadeSince(idx, rev)) return false;
      jointHandle[idx] = -1;
    }

    const opts = _jointScratchOpts;
    opts.bodyA.slot = a;
    opts.bodyB.slot = b;
    opts.localAnchorAX = jv.localAnchorAX[idx];
    opts.localAnchorAY = jv.localAnchorAY[idx];
    opts.localAnchorBX = jv.localAnchorBX[idx];
    opts.localAnchorBY = jv.localAnchorBY[idx];

    let handleObj = null;
    try {
      const t = jv.type[idx] | 0;
      if (t === JOINT_TYPE.DISTANCE) {
        opts.length = jv.length[idx];
        opts.enableSpring = jv.enableSpring[idx] !== 0;
        opts.hertz = jv.hertz[idx];
        opts.dampingRatio = jv.dampingRatio[idx];
        handleObj = world.createDistanceJointLocal(opts);
      } else if (t === JOINT_TYPE.REVOLUTE) {
        opts.enableLimit = jv.enableLimit[idx] !== 0;
        opts.lowerAngle = jv.lowerAngle[idx];
        opts.upperAngle = jv.upperAngle[idx];
        opts.enableMotor = jv.enableMotor[idx] !== 0;
        opts.motorSpeed = jv.motorSpeed[idx];
        opts.maxMotorTorque = jv.maxMotorTorque[idx];
        handleObj = world.createRevoluteJointLocal(opts);
      } else if (t === JOINT_TYPE.PRISMATIC) {
        opts.axisAngle = jv.linearHertz[idx];
        opts.enableLimit = jv.enableLimit[idx] !== 0;
        opts.lowerTranslation = jv.lowerAngle[idx];
        opts.upperTranslation = jv.upperAngle[idx];
        opts.enableMotor = jv.enableMotor[idx] !== 0;
        opts.motorSpeed = jv.motorSpeed[idx];
        opts.maxMotorForce = jv.maxMotorTorque[idx];
        handleObj = world.createPrismaticJointLocal(opts);
      } else if (t === JOINT_TYPE.WELD) {
        opts.linearHertz = jv.linearHertz[idx];
        opts.angularHertz = jv.angularHertz[idx];
        opts.linearDampingRatio = jv.linearDampingRatio[idx];
        opts.angularDampingRatio = jv.angularDampingRatio[idx];
        handleObj = world.createWeldJointLocal(opts);
      } else {
        return false;
      }
    } catch (err) {
      jointHandle[idx] = -2;
      jointSeenRev[idx] = rev;
      if (!jointCapacityWarn) {
        jointCapacityWarn = true;
        console.warn(
          '[weedjs-box2d] joint create failed (OOM/cap/reject) — stop retry',
          err?.message ?? err,
        );
      }
      return false;
    }

    jointHandle[idx] = handleObj.handle;
    jointSeenRev[idx] = rev;
    const force = jv.forceThreshold ? jv.forceThreshold[idx] : Infinity;
    const torque = jv.torqueThreshold ? jv.torqueThreshold[idx] : Infinity;
    handleObj.configure(
      idx,
      Number.isFinite(force) ? force : 1e30,
      Number.isFinite(torque) ? torque : 1e30,
    );
    return true;
  }

  let updateMotorJointFn = null;
  let updateDistanceJointFn = null;
  let updateWeldJointFn = null;

  // joint-update-start
  /** N-558: Joint.update's limits, motor or spring on the live joint, which keeps its impulses and its place. */
  function updateJointAt(idx, rev) {
    const jv = jointViews;
    const h = jointHandle[idx];
    const t = jv.type[idx];
    jointSeenRev[idx] = rev;
    if (t === JOINT_TYPE.DISTANCE) {
      updateDistanceJointFn(h, jv.length[idx] > 0 ? jv.length[idx] : 1, jv.enableSpring[idx], jv.hertz[idx], jv.dampingRatio[idx]);
    } else if (t === JOINT_TYPE.WELD) {
      updateWeldJointFn(h, jv.linearHertz[idx], jv.angularHertz[idx], jv.linearDampingRatio[idx], jv.angularDampingRatio[idx]);
    } else {
      updateMotorJointFn(
        h, jv.enableLimit[idx], jv.lowerAngle[idx], jv.upperAngle[idx], jv.enableMotor[idx], jv.motorSpeed[idx], jv.maxMotorTorque[idx],
      );
    }
  }
  // joint-update-end

  function syncJoints() {
    if (!jointViews || !jointHandle || !world) return 0;
    // joint-sync-start
    const jv = jointViews;
    const activeCount = Atomics.load(jv.activeCount, 0) | 0;
    let changes = 0;

    for (let i = 0; i < jointDenseCount; i++) {
      jointLive[jointDense[i]] = 0;
    }

    let nextDenseCount = 0;
    for (let slot = 0; slot < activeCount; slot++) {
      const idx = jv.activeIndices[slot];
      if (idx === 0xffff || !jv.active[idx]) continue;
      jointLive[idx] = 1;
      const a = jointEntityA(jv, idx);
      const b = jointEntityB(jv, idx);
      const want = hasBody[a] && hasBody[b] ? 1 : 0;
      const have = jointHandle[idx] >= 0 ? 1 : 0;
      const rev = jointRevision(idx);
      if (want && have && jointSeenRev[idx] !== rev) {
        if (jointMadeSince(idx, rev)) {
          destroyJointAt(idx);
          createJointAt(idx);
        } else {
          updateJointAt(idx, rev);
        }
        changes++;
      } else if (want && !have) {
        if (createJointAt(idx)) changes++;
      } else if (!want && have) {
        destroyJointAt(idx);
        changes++;
      }
      if (jointHandle[idx] >= 0) {
        jointDenseNext[nextDenseCount++] = idx;
      }
    }

    // The joints live last step and gone from the active list now (Joint.remove): the last step's list, intact. Built
    // in place, the new list overwrote the removed joint's entry with the one moved into its slot, and Box2D kept it.
    for (let i = 0; i < jointDenseCount; i++) {
      const idx = jointDense[i];
      if (!jointLive[idx] && jointHandle[idx] >= 0) {
        destroyJointAt(idx);
        changes++;
      }
    }
    const lastDense = jointDense;
    jointDense = jointDenseNext;
    jointDenseNext = lastDense;
    jointDenseCount = nextDenseCount;
    // joint-sync-end
    return changes;
  }

  let sleepingEnabled = true;

  let bodyApplyForceCenterFn = null;
  let bodyApplyTorqueFn = null;
  // W28: bodies_apply_accelerations (bodies_apply_accelerations_u32 for a list of 32-bit indices, N-253),
  // applyForcesAndTorque's loop in one call, and the byte offsets it reads (denseList and the RigidBody columns in
  // Box2D's memory). null: the JS loop.
  let applyAccelerationsFn = null;
  const accelBytes = new Int32Array(8);
  /** The heap block allocDenseList took (0: none), freed when it takes another. */
  let denseListPtr = 0;
  let bodyApplyLinearImpulseFn = null;
  let bodyApplyLinearImpulseCenterFn = null;
  let bodyApplyAngularImpulseFn = null;

  // body-impulse-start
  /** APPLY_IMPULSE: Box2D's own impulse; a point (both finite) also turns the body about its centre of mass. */
  function applyImpulseToBody(entity, ix, iy, px, py) {
    if (!bodyForCommand(entity)) return;
    if (px === px && py === py) bodyApplyLinearImpulseFn(entity, ix, iy, px, py, 1);
    else bodyApplyLinearImpulseCenterFn(entity, ix, iy, 1);
  }

  function applyAngularImpulseToBody(entity, impulse) {
    if (!bodyForCommand(entity) || isFixedRotation(entity)) return;
    bodyApplyAngularImpulseFn(entity, impulse, 1);
  }
  // body-impulse-end
  let bodySetLinearVelocityFn = null;
  let bodySetTransformFn = null;
  let bodySetAwakeFn = null;
  let bodySetAngularVelocityFn = null;
  let bodySetFixedRotationFn = null;
  let bodySetTypeFn = null;
  let bodySetLinearDampingFn = null;
  let bodySetAngularDampingFn = null;
  let bodySetFilterFn = null;
  let bodySetFrictionFn = null;
  let bodySetRestitutionFn = null;
  let bodySetSleepThresholdFn = null;
  let bodySetDensityFn = null;
  let bodySetShapeBoxFn = null;
  let bodySetShapeCircleFn = null;
  let bodySetShapePolygonFn = null;
  let bodyAddShapePolygonFn = null;
  let bodyClearShapesFn = null;
  let bodySetChainFn = null;

  // Teleports skip b2BodyMoveEvent — accumulate and merge into moved SAB after step
  let pendingTeleportBits = null;
  let pendingTeleportList = null;
  let pendingTeleportCount = 0;

  function markTeleportMoved(entity) {
    const e = entity | 0;
    if (!pendingTeleportBits || e < 0 || e >= pendingTeleportBits.length) return;
    if (pendingTeleportBits[e]) return;
    pendingTeleportBits[e] = 1;
    pendingTeleportList[pendingTeleportCount++] = e >>> 0;
  }

  // kinematic-targets-start
  // DX-KINEMATIC: moveKinematicTo's targets, gathered by the command drain (the last target of a frame wins) and used
  // before the step: the entities, and per entity its mark (1 while listed) and [x, y, cos, sin]. Made at the first.
  let kinematicTargets = new Int32Array(0);
  let kinematicTargetCount = 0;
  let kinematicTargetMark = new Uint8Array(0);
  let kinematicTargetPose = new Float64Array(0);

  /** A MOVE_KINEMATIC command: kept for the step, for a kinematic body Box2D holds. */
  function noteKinematicTarget(entity, x, y, c, s) {
    const bodies = hasBody;
    const kinematic = views.rbKinematic;
    if (bodies === null || !(entity < bodies.length) || !bodyForCommand(entity)) return;
    if (kinematic === null || kinematic[entity] === 0 || views.rbStatic[entity] !== 0) return;
    const n = bodies.length;
    if (kinematicTargetMark.length !== n) {
      kinematicTargets = new Int32Array(n);
      kinematicTargetMark = new Uint8Array(n);
      kinematicTargetPose = new Float64Array(n * 4);
      kinematicTargetCount = 0;
    }
    if (kinematicTargetMark[entity] === 0) {
      kinematicTargetMark[entity] = 1;
      kinematicTargets[kinematicTargetCount++] = entity;
    }
    const at = entity * 4;
    const pose = kinematicTargetPose;
    pose[at] = x;
    pose[at + 1] = y;
    pose[at + 2] = c;
    pose[at + 3] = s;
  }

  /**
   * Before the step: each target's body gets the velocity that takes it there by the end of the frame's steps (T
   * seconds): (target - position) / T, which is Box2D's b2Body_SetTargetTransform (a kinematic body's mass center is
   * its origin), and the turn to the target's rotation / T. T of 0 (a paused frame): placed there, and done.
   */
  function driveKinematicTargets(T) {
    const n = kinematicTargetCount;
    if (n === 0) return;
    const list = kinematicTargets;
    const pose = kinematicTargetPose;
    const bodies = hasBody;
    const x = views.x;
    const y = views.y;
    const rotC = views.rotC;
    const rotS = views.rotS;
    const fixed = views.fixedRotation || null;
    if (!(T > 0)) {
      for (let k = 0; k < n; k++) {
        const e = list[k];
        kinematicTargetMark[e] = 0;
        if (bodies[e] === 0) continue;
        const at = e * 4;
        bodySetTransformFn(e, pose[at], pose[at + 1], pose[at + 2], pose[at + 3]);
        markTeleportMoved(e);
      }
      kinematicTargetCount = 0;
      return;
    }
    const invT = 1 / T;
    for (let k = 0; k < n; k++) {
      const e = list[k];
      if (bodies[e] === 0) continue;
      const at = e * 4;
      bodySetLinearVelocityFn(e, (pose[at] - x[e]) * invT, (pose[at + 1] - y[e]) * invT);
      if (fixed !== null && fixed[e] !== 0) continue;
      const cc = rotC[e];
      const cs = rotS[e];
      const tc = pose[at + 2];
      const ts = pose[at + 3];
      bodySetAngularVelocityFn(e, Math.atan2(cc * ts - cs * tc, cc * tc + cs * ts) * invT);
    }
  }

  /** After the step: each target is reached; its body stops there (velocity 0), and the list is cleared. */
  function stopKinematicTargets() {
    const n = kinematicTargetCount;
    if (n === 0) return;
    const list = kinematicTargets;
    const bodies = hasBody;
    for (let k = 0; k < n; k++) {
      const e = list[k];
      kinematicTargetMark[e] = 0;
      if (bodies[e] === 0) continue;
      bodySetLinearVelocityFn(e, 0, 0);
      bodySetAngularVelocityFn(e, 0);
    }
    kinematicTargetCount = 0;
  }
  // kinematic-targets-end

  // Hoisted once — drainCommands must not allocate a fresh handlers object every step
  const cmdHandlers = {
    applyImpulse: applyImpulseToBody,
    applyAngularImpulse: applyAngularImpulseToBody,
    setTransform(entity, x, y, rotC, rotS, position) {
      if (!hasBody[entity]) return;
      // SST-17: made in this sync from the columns this command's setter had written (a spawn's position setters).
      if (bornPastCommand(entity, position)) return;
      let c = rotC;
      let s = rotS;
      if (isFixedRotation(entity)) {
        c = 1;
        s = 0;
      }
      bodySetTransformFn(entity, x, y, c, s);
      if (bodySetAwakeFn) bodySetAwakeFn(entity, 1);
      markTeleportMoved(entity);
    },
    setVelocity(entity, vx, vy) {
      if (!hasBody[entity]) return;
      bodySetLinearVelocityFn(entity, vx, vy);
    },
    setRotCS(entity, rotC, rotS) {
      if (!hasBody[entity]) return;
      const x = pxChan[entity];
      const y = pyChan[entity];
      let c = rotC;
      let s = rotS;
      if (isFixedRotation(entity)) {
        c = 1;
        s = 0;
      }
      bodySetTransformFn(entity, x, y, c, s);
      if (bodySetAwakeFn) bodySetAwakeFn(entity, 1);
      markTeleportMoved(entity);
    },
    setAngularVelocity(entity, w) {
      if (!hasBody[entity]) return;
      bodySetAngularVelocityFn(entity, w);
    },
    moveKinematic: noteKinematicTarget,
    setFixedRotation(entity, flag) {
      if (!hasBody[entity]) return;
      const f = flag ? 1 : 0;
      bodySetFixedRotationFn(entity, f);
      if (f) {
        rotChan[entity] = 0;
        if (views.rotC) views.rotC[entity] = 1;
        if (views.rotS) views.rotS[entity] = 0;
        bodySetAngularVelocityFn(entity, 0);
      }
    },
    explode(maskBits, x, y, radius, impulsePerLength) {
      if (!world) return;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(radius) ||
        !(radius > 0) ||
        !Number.isFinite(impulsePerLength)
      ) {
        return;
      }
      world.explode(x, y, radius, radius * 0.5, impulsePerLength, maskBits >>> 0);
    },
    setSleepThreshold(entity, threshold) {
      if (!hasBody[entity]) return;
      bodySetSleepThresholdFn(entity, threshold);
    },
    setAwake(entity, flag) {
      if (!bodySetAwakeFn || !bodyForCommand(entity)) return;
      bodySetAwakeFn(entity, flag ? 1 : 0);
    },
    setLiquidFunEmit(packed, spacing, strength, tintBits, viscousScale) {
      pendingLiquidFunEmit.textureId = packed & 0xffff;
      pendingLiquidFunEmit.trackGroup = (packed >>> 16) & 1;
      pendingLiquidFunEmit.groupFlags = (packed >>> 17) & 0xf;
      pendingLiquidFunEmit.spacing = spacing || 0;
      pendingLiquidFunEmit.strength = strength || 0;
      pendingLiquidFunEmit.tintBits = tintBits >>> 0;
      pendingLiquidFunEmit.viscousScale = viscousScale > 0 ? viscousScale : 1;
      pendingLiquidFunEmit.pending = true;
    },
    setLiquidFunLifespan(lifetimeMinSec, lifetimeMaxSec, fadeToAlpha0) {
      pendingLiquidFunEmit.lifetimeMin = lifetimeMinSec || 0;
      pendingLiquidFunEmit.lifetimeMax = lifetimeMaxSec || 0;
      pendingLiquidFunEmit.fadeToAlpha0 = fadeToAlpha0 ? 1 : 0;
      pendingLiquidFunEmit.pending = true;
    },
    setLiquidFunScale(scaleMin, scaleMax, alphaMin, alphaMax) {
      pendingLiquidFunEmit.scaleSet = 1;
      pendingLiquidFunEmit.scaleMin = scaleMin;
      pendingLiquidFunEmit.scaleMax = scaleMax;
      pendingLiquidFunEmit.alphaMin = alphaMin;
      pendingLiquidFunEmit.alphaMax = alphaMax;
      pendingLiquidFunEmit.pending = true;
    },
    setLiquidFunLight(lightIntensity) {
      pendingLiquidFunEmit.lightIntensity = lightIntensity > 0 ? lightIntensity : 0;
      pendingLiquidFunEmit.pending = true;
    },
    setLiquidFunLayers(mask) {
      pendingLiquidFunEmit.layerMask = mask & 0xffff;
      pendingLiquidFunEmit.layerMaskSet = 1;
      pendingLiquidFunEmit.pending = true;
    },
    setLiquidFunPayload(userData, color, vx, vy, omega) {
      pendingLiquidFunEmit.userData = userData >>> 0;
      pendingLiquidFunEmit.color = color >>> 0;
      pendingLiquidFunEmit.vx = vx || 0;
      pendingLiquidFunEmit.vy = vy || 0;
      pendingLiquidFunEmit.omega = omega || 0;
      pendingLiquidFunEmit.pending = true;
    },
    setParticleUserData(index, bits) {
      if (!world || typeof world.setParticleUserData !== 'function') return;
      world.setParticleUserData(index, bits);
    },
    setParticleUserDataRange(first, last, bits) {
      if (!world || typeof world.setParticleUserDataRange !== 'function') return;
      world.setParticleUserDataRange(first, last, bits);
    },
    setParticleUserDataList() {
      if (typeof LiquidFunUserDataList === 'undefined') return;
      LiquidFunUserDataList.applyLiquidFunUserDataList(liquidFunUserDataU32, function (index, bits) {
        if (world && typeof world.setParticleUserData === 'function') {
          world.setParticleUserData(index, bits);
        }
      });
    },
    setParticleColor(index, rgba) {
      if (!world || typeof world.setParticleColor !== 'function') return;
      world.setParticleColor(index, rgba);
    },
    setParticleColorRange(first, last, rgba) {
      if (!world || typeof world.setParticleColorRange !== 'function') return;
      world.setParticleColorRange(first, last, rgba);
    },
    setParticleFlags(index, flags) {
      if (!world || typeof world.setParticleFlags !== 'function') return;
      world.setParticleFlags(index, flags);
    },
    setParticleViscousScale(index, scale) {
      if (!world || typeof world.setParticleViscousScale !== 'function') return;
      world.setParticleViscousScale(index, scale);
    },
    setParticleViscousScaleRange(first, last, scale) {
      if (!world || typeof world.setParticleViscousScaleRange !== 'function') return;
      world.setParticleViscousScaleRange(first, last, scale);
    },
    setGroupFlags(groupId, flags) {
      if (!world || typeof world.setParticleGroupFlags !== 'function') return;
      world.setParticleGroupFlags(groupId, flags);
    },
    destroyParticle(index) {
      if (!world || typeof world.destroyParticle !== 'function') return;
      world.destroyParticle(index);
    },
    createParticle(flags, x, y, vx, vy) {
      if (!world || typeof world.createParticle !== 'function') return;
      const emit = takePendingLiquidFunEmit();
      const oldCount = world.getParticleCount();
      world.createParticle(x, y, vx, vy, flags || 0, emit.userData, packedEmitColor(emit));
      paintNewLiquidFunParticles(oldCount, emit);
    },
    particleApplyForceRange(first, last, fx, fy) {
      if (!world || typeof world.particleApplyForceRange !== 'function') return;
      world.particleApplyForceRange(first, last, fx, fy);
    },
    particleApplyImpulseRange(first, last, ix, iy) {
      if (!world || typeof world.particleApplyLinearImpulseRange !== 'function') return;
      world.particleApplyLinearImpulseRange(first, last, ix, iy);
    },
    extractParticles(groupId, count, groupFlags, trackGroup) {
      serviceLiquidFunExtract();
    },
    setParticleTuning(phase, a, b, c, d) {
      const p = phase | 0;
      if (p === 0) {
        pendingParticleTuning.dampingStrength = a;
        pendingParticleTuning.pressureStrength = b;
        pendingParticleTuning.viscousStrength = c;
        pendingParticleTuning.tensileStrength = d;
      } else if (p === 1) {
        pendingParticleTuning.powderStrength = a;
        pendingParticleTuning.springStrength = b;
        pendingParticleTuning.staticPressureStrength = c;
        pendingParticleTuning.staticPressureRelaxation = d;
      } else if (p === 2) {
        pendingParticleTuning.staticPressureIterations = a | 0;
      } else if (p === 3) {
        pendingParticleTuning.ejectionStrength = a;
        pendingParticleTuning.colorMixingStrength = b;
        pendingParticleTuning.repulsiveStrength = c;
        if (world && typeof world.setParticleTuning === 'function') {
          world.setParticleTuning(pendingParticleTuning);
        }
      }
    },
    setGroupViscousScale(groupId, scale) {
      if (!world || typeof world.setGroupViscousScale !== 'function') return;
      world.setGroupViscousScale(groupId, scale);
    },
    joinParticleGroups(groupA, groupB) {
      if (!world || typeof world.joinParticleGroups !== 'function') return;
      world.joinParticleGroups(groupA, groupB);
      followLiquidFunReorder();
    },
    splitParticleGroup(groupId) {
      if (!world || typeof world.splitParticleGroup !== 'function') return;
      splitLitGroup(groupId);
      followLiquidFunReorder();
    },
    particleApplyForce(index, fx, fy) {
      if (!world || typeof world.particleApplyForce !== 'function') return;
      world.particleApplyForce(index, fx, fy);
    },
    setRadialGravity(x, y, accel) {
      radialGravityX = x;
      radialGravityY = y;
      radialGravityAccel = accel;
    },
    particleApplyImpulse(index, ix, iy) {
      if (!world || typeof world.particleApplyLinearImpulse !== 'function') return;
      world.particleApplyLinearImpulse(index, ix, iy);
    },
    groupApplyForce(groupId, fx, fy) {
      if (!world || typeof world.particleGroupApplyForce !== 'function') return;
      world.particleGroupApplyForce(groupId, fx, fy);
    },
    groupApplyImpulse(groupId, ix, iy) {
      if (!world || typeof world.particleGroupApplyLinearImpulse !== 'function') return;
      world.particleGroupApplyLinearImpulse(groupId, ix, iy);
    },
    createParticleSystem(systemId, radius, maxCount, subSteps, strictContactCheck) {
      if (!world) return;
      clearLiquidFunRenderState();
      liquidFunXFloatOffset = 0;
      liquidFunYFloatOffset = 0;
      liquidFunAlphaFloatOffset = 0;
      world.createParticleSystem(
        radius || 10,
        maxCount || 10000,
        liquidFunDensity,
        subSteps > 0 ? subSteps : 1,
        !!strictContactCheck,
      );
      if (typeof world.setParticleTuning === 'function') {
        world.setParticleTuning(pendingParticleTuning);
      }
      publishLiquidFunHeap();
    },
    createParticleGroupBox(flags, posX, posY, halfWidth, halfHeight) {
      if (!world) return;
      const emit = takePendingLiquidFunEmit();
      const oldCount = world.getParticleCount();
      const gid = world.createParticleGroupBox(
        posX,
        posY,
        halfWidth,
        halfHeight,
        emit.spacing,
        flags || 0,
        emit.strength,
        emit.lifetimeMin,
        emit.lifetimeMax,
        emit.fadeToAlpha0,
        emit.viscousScale,
        emit.trackGroup,
        emit.groupFlags || 0,
        emit.vx || 0,
        emit.vy || 0,
        emit.omega || 0,
        emit.userData >>> 0,
        packedEmitColor(emit),
      );
      paintNewLiquidFunParticles(oldCount, emit);
      stampGroupLightIntensity(gid, emit.lightIntensity);
    },
    createParticleGroupCircle(systemId, posX, posY, radius, flags) {
      if (!world) return;
      const emit = takePendingLiquidFunEmit();
      const oldCount = world.getParticleCount();
      const gid = world.createParticleGroupCircle(
        posX,
        posY,
        radius,
        emit.spacing,
        flags || 0,
        emit.strength,
        emit.lifetimeMin,
        emit.lifetimeMax,
        emit.fadeToAlpha0,
        emit.viscousScale,
        emit.trackGroup,
        emit.groupFlags || 0,
        emit.vx || 0,
        emit.vy || 0,
        emit.omega || 0,
        emit.userData >>> 0,
        packedEmitColor(emit),
      );
      paintNewLiquidFunParticles(oldCount, emit);
      stampGroupLightIntensity(gid, emit.lightIntensity);
    },
    destroyParticleGroup(systemId, groupId) {
      if (!world) return;
      stampGroupLightIntensity(groupId, 0);
      world.destroyParticleGroup(groupId);
    },
    destroyParticleSystem(systemId) {
      if (!world) return;
      clearLiquidFunRenderState();
      liquidFunXFloatOffset = 0;
      liquidFunYFloatOffset = 0;
      liquidFunAlphaFloatOffset = 0;
      world.destroyParticleSystem();
    },
    clearLiquidFunParticles(systemId) {
      clearAllLiquidFunParticles();
    },
  };

  function drainCommands() {
    if (!cmdI32 || !cmdF32) return 0;
    return drainBox2dCommandRing(cmdI32, cmdF32, cmdHandlers, linkLife);
  }

  // query-services-start
  // E-257: the services' query callbacks are made once, here, not by each service* call: those ran six times a
  // doStep and six times a chain-query wake, each making its closure (and serviceLiquidFunQuery a context) before
  // the impl found nothing pending, about 65 KB/s of physics' garbage once Box2D's clock was quiet (R-1103). They read
  // `world` when they run. A query's filter goes in one reused object: the world's queries read it and keep nothing.
  var queryFilterScratch = { categoryBits: 1, maskBits: 1 };

  function queryFilter(categoryBits, maskBits) {
    queryFilterScratch.categoryBits = categoryBits;
    queryFilterScratch.maskBits = maskBits;
    return queryFilterScratch;
  }

  function overlapAabbQuery(x0, y0, x1, y1, categoryBits, maskBits, results, cap) {
    var n = world.overlapAABB(x0, y0, x1, y1, world._querySlots, queryFilter(categoryBits, maskBits));
    return Box2dQueryAabb.copyQuerySlots(world._querySlots, n, results, cap, 'queryAABB');
  }

  function overlapCircleQuery(cx, cy, radius, categoryBits, maskBits, results, cap) {
    var n = world.overlapCircle(cx, cy, radius, queryFilter(categoryBits, maskBits));
    return Box2dQueryAabb.copyQuerySlots(world._querySlots, n, results, cap, 'overlapCircle');
  }

  function serviceQueryAabb() {
    if (!world || !world._querySlots) return;
    if (typeof Box2dQueryAabb.servicePendingQuery === 'function') {
      Box2dQueryAabb.servicePendingQuery(overlapAabbQuery);
    }
  }

  function serviceOverlapCircle() {
    if (!world || !world._querySlots) return;
    if (typeof Box2dOverlapCircle !== 'undefined' && Box2dOverlapCircle.servicePendingOverlapCircle) {
      Box2dOverlapCircle.servicePendingOverlapCircle(overlapCircleQuery);
    }
  }

  function fillRayAllHits(ox, oy, dx, dy, categoryBits, maskBits, hits, cap) {
    var n = world.castRayAll(ox, oy, dx, dy, queryFilter(categoryBits, maskBits));
    // WASM query hits are 8 floats; gameplay SAB keeps 4 (entity, fraction, hitX, hitY).
    var srcStride = (world._queryHitStride | 0) || 8;
    var dstStride = 4;
    var src = world._queryHits;
    var write = n < cap ? n : cap;
    var maxHits = (src.length / srcStride) | 0;
    if (write > maxHits) write = maxHits;
    for (var i = 0; i < write; i++) {
      var s = i * srcStride;
      var d = i * dstStride;
      hits[d] = src[s];
      hits[d + 1] = src[s + 1];
      hits[d + 2] = src[s + 2];
      hits[d + 3] = src[s + 3];
    }
    return n | 0;
  }

  function serviceCastRayAll() {
    if (!world || !world._queryHits) return;
    if (typeof Box2dCastRayAll !== 'undefined' && Box2dCastRayAll.servicePendingCastRayAll) {
      Box2dCastRayAll.servicePendingCastRayAll(fillRayAllHits);
    }
  }

  var rayHitScratch = {
    hit: false,
    entityIndex: -1,
    fraction: 0,
    hitX: 0,
    hitY: 0,
  };

  function serviceRayCastClosest(ox, oy, dx, dy, categoryBits, maskBits) {
    var n = world.castRayClosestBits(ox, oy, dx, dy, categoryBits, maskBits);
    return Box2dRayCast.fillRayCastHit(n, world._queryHits, rayHitScratch);
  }

  function serviceRayCast() {
    if (!world || typeof Box2dRayCast === 'undefined') return;
    // Burst: sync logic can post many single-flight casts per its tick.
    if (typeof Box2dRayCast.servicePendingRayCastBurst === 'function') {
      Box2dRayCast.servicePendingRayCastBurst(serviceRayCastClosest, 1024);
    } else {
      Box2dRayCast.servicePendingRayCast(serviceRayCastClosest);
    }
  }

  function liquidFunQuery(op, a, b, c, d, results, cap) {
    var n;
    if ((op | 0) === LiquidFunQuery.OP_AABB) {
      n = world.fillParticleQueryAabb(a, b, c, d, results, cap);
    } else {
      n = world.fillParticleRayCast(a, b, c, d, results, cap);
    }
    return n | 0;
  }

  function serviceLiquidFunQuery() {
    if (!world || typeof LiquidFunQuery === 'undefined') return;
    if (typeof LiquidFunQuery.servicePendingLiquidFunQueryBurst === 'function') {
      LiquidFunQuery.servicePendingLiquidFunQueryBurst(liquidFunQuery, 1024);
    } else {
      LiquidFunQuery.servicePendingLiquidFunQuery(liquidFunQuery);
    }
  }

  function liquidFunExtract(groupId, indices, count, groupFlags, trackGroup) {
    if (typeof world.fillExtractIndices === 'function') {
      world.fillExtractIndices(indices, count | 0);
    }
    const made = world.extractParticles(groupId, count | 0, groupFlags, trackGroup) | 0;
    lightGroupAs(made, groupId);
    followLiquidFunReorder();
    return made;
  }

  function serviceLiquidFunExtract() {
    if (!world || typeof LiquidFunExtract === 'undefined') return;
    if (typeof LiquidFunExtract.servicePendingLiquidFunExtractBurst === 'function') {
      LiquidFunExtract.servicePendingLiquidFunExtractBurst(liquidFunExtract, 1024);
    } else {
      LiquidFunExtract.servicePendingLiquidFunExtract(liquidFunExtract);
    }
  }
  // query-services-end

  /**
   * W28. The dense body list in Box2D's heap when the RigidBody columns are in Box2D's memory (the engine block,
   * Phase 4), so bodies_apply_accelerations reads both; a JS array otherwise, and the JS loop.
   */
  /**
   * Whether `buffer` is Box2D's memory. A SharedArrayBuffer posted to this worker is another object than
   * Module's own even when it is the same memory, so: a byte of our own in Box2D's heap, two markers written
   * through the heap, both read back through `buffer` at that offset.
   */
  function aliasesHeap(buffer, heap) {
    if (!buffer || !heap) return false;
    if (buffer === heap) return true;
    if (buffer.byteLength !== heap.byteLength || typeof Module._malloc !== 'function') return false;
    let ptr = 0;
    try {
      ptr = Module._malloc(1);
      if (!ptr) return false;
      const probe = new Uint8Array(buffer, ptr, 1);
      const own = new Uint8Array(heap, ptr, 1);
      own[0] = 0x5a;
      const first = probe[0] === 0x5a;
      own[0] = 0xa5;
      return first && probe[0] === 0xa5;
    } catch (_) {
      return false;
    } finally {
      if (ptr) Module._free(ptr);
    }
  }

  // dense-list-start
  /**
   * N-253: the most entities whose indices the dense list holds in 16 bits (a 16-bit id width). A larger scene lists
   * its bodies in 32 bits, and the batch is bodies_apply_accelerations_u32: a 16-bit scene keeps its 2-byte list.
   */
  const DENSE_LIST_U16_MAX_ENTITIES = 65535;

  function allocDenseList(entityCount) {
    applyAccelerationsFn = null;
    if (denseListPtr && typeof Module !== 'undefined' && typeof Module._free === 'function') Module._free(denseListPtr);
    denseListPtr = 0;
    const wide = entityCount > DENSE_LIST_U16_MAX_ENTITIES;
    const ListType = wide ? Uint32Array : Uint16Array;
    const batch = typeof Module === 'undefined'
      ? null
      : wide ? Module._bodies_apply_accelerations_u32 : Module._bodies_apply_accelerations;
    // The build exports HEAPF32 and HEAP32 on Module, not HEAPU8.
    const heap = typeof Module !== 'undefined' && Module.HEAPF32 ? Module.HEAPF32.buffer : null;
    const v = views;
    const inHeap = (a) => !a || aliasesHeap(a.buffer, heap);
    if (
      !heap ||
      !(entityCount > 0) ||
      typeof batch !== 'function' ||
      typeof Module._malloc !== 'function' ||
      !v ||
      !inHeap(v.ax) || !inHeap(v.ay) || !inHeap(v.angularAccel) || !inHeap(v.mass) ||
      !inHeap(v.inertia) || !inHeap(v.rbStatic) || !inHeap(v.fixedRotation)
    ) {
      return new ListType(entityCount);
    }
    let ptr = 0;
    try {
      ptr = Module._malloc(entityCount * ListType.BYTES_PER_ELEMENT);
    } catch (_) {
      ptr = 0;
    }
    if (!ptr) return new ListType(entityCount);
    denseListPtr = ptr;
    const list = new ListType(heap, ptr, entityCount);
    list.fill(0);
    accelBytes[0] = list.byteOffset;
    accelBytes[1] = v.ax.byteOffset;
    accelBytes[2] = v.ay.byteOffset;
    accelBytes[3] = v.angularAccel.byteOffset;
    accelBytes[4] = v.mass.byteOffset;
    accelBytes[5] = v.inertia ? v.inertia.byteOffset : 0;
    accelBytes[6] = v.rbStatic.byteOffset;
    accelBytes[7] = v.fixedRotation ? v.fixedRotation.byteOffset : 0;
    applyAccelerationsFn = batch;
    return list;
  }
  // dense-list-end

  /** W28: the force pass, one call into Box2D when the columns are there, else applyForcesAndTorque. */
  function applyAccelerations() {
    if (applyAccelerationsFn) {
      const b = accelBytes;
      applyAccelerationsFn(b[0], denseCount, b[1], b[2], b[3], b[4], b[5], b[6], b[7]);
      return;
    }
    applyForcesAndTorque();
  }

  // angular-mass-start
  /**
   * What RigidBody.angularAccel is multiplied by to make a torque (N-4): the
   * body's rotational inertia, so angularAccel is an angular acceleration
   * (rad/s²). A body without inertia (no collider shape) keeps the mass, as
   * every body did before.
   */
  function angularMass(inertiaView, i, mass) {
    const inertia = inertiaView ? inertiaView[i] : 0;
    return inertia > 0 ? inertia : mass;
  }
  // angular-mass-end

  function applyForcesAndTorque() {
    for (let n = 0; n < denseCount; n++) {
      const i = denseList[n];
      if (views.rbStatic[i]) {
        views.ax[i] = 0;
        views.ay[i] = 0;
        views.angularAccel[i] = 0;
        continue;
      }
      const m = views.mass[i];
      const mass = m > 0 ? m : 1;
      const ax = views.ax[i];
      const ay = views.ay[i];
      if (ax !== 0 || ay !== 0) {
        bodyApplyForceCenterFn(i, ax * mass, ay * mass, 1);
      }
      const aa = views.angularAccel[i];
      if (aa !== 0 && !isFixedRotation(i)) {
        bodyApplyTorqueFn(i, aa * angularMass(views.inertia, i, mass), 1);
      }
      // Keep ax/ay/angularAccel: logic replaces them on the entity's next tick.
    }
  }

  function entityGen(i) {
    return bodyGeneration ? Atomics.load(bodyGeneration, i) | 0 : 0;
  }

  function publishPairBuffer(buf, count, kind, stride) {
    if (!buf || !(count > 0) || !contactRingI32) return;
    for (let i = 0; i < count; i++) {
      const a = buf[i * stride] | 0;
      const b = buf[i * stride + 1] | 0;
      publishBox2dContactEvent(kind, a, b, entityGen(a), entityGen(b));
    }
  }

  function publishContactRingFromWasm() {
    if (!publishContactRing) return;
    if (!world || !contactRingI32) return;
    const hdr = world._eventHeader;
    if (!hdr) return;
    const stride = 2;
    const beginCount = hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT] | 0;
    const endCount = hdr[EVENT_HEADER.CONTACT_END_COUNT] | 0;
    const sensorBeginCount = hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT] | 0;
    const sensorEndCount = hdr[EVENT_HEADER.SENSOR_END_COUNT] | 0;
    // Ends before begins so logic can drop pairs before re-enter same frame
    publishPairBuffer(world._contactEnd, endCount, CONTACT_KIND.CONTACT_END, stride);
    publishPairBuffer(world._sensorEnd, sensorEndCount, CONTACT_KIND.SENSOR_END, stride);
    publishPairBuffer(world._contactBegin, beginCount, CONTACT_KIND.CONTACT_BEGIN, stride);
    publishPairBuffer(world._sensorBegin, sensorBeginCount, CONTACT_KIND.SENSOR_BEGIN, stride);
  }

  function publishHitsFromWasm() {
    if (!publishContactRing) return;
    if (!world || !hitRingBound) return;
    const hdr = world._eventHeader;
    const hits = world._contactHit;
    if (!hdr || !hits) return;
    const stride = world._contactHitStride || 8;
    const count = hdr[EVENT_HEADER.CONTACT_HIT_COUNT] | 0;
    for (let i = 0; i < count; i++) {
      const base = i * stride;
      const a = hits[base] | 0;
      const b = hits[base + 1] | 0;
      publishContactHit(
        a,
        b,
        entityGen(a),
        entityGen(b),
        hits[base + 2],
        hits[base + 3],
        hits[base + 4],
        hits[base + 5],
        hits[base + 6],
      );
    }
  }

  /**
   * A joint that passed its threshold: Box2D's goes now, the game's when a logic worker reads this (Joint._removeMade).
   * Until then the slot holds no joint (-2), whatever the game changes on it. One the game removed meanwhile is not told.
   */
  function publishJointBreaksFromWasm() {
    if (!world || !jointBreakRingBound || !jointViews) return;
    const hdr = world._eventHeader;
    const events = world._jointEvents;
    if (!hdr || !events) return;
    const count = hdr[EVENT_HEADER.JOINT_EVENT_COUNT] | 0;
    const jv = jointViews;
    for (let i = 0; i < count; i++) {
      const idx = events[i] | 0;
      if (idx < 0 || idx >= maxJoints) continue;
      const entityA = jointEntityA(jv, idx);
      const entityB = jointEntityB(jv, idx);
      const rev = jointSeenRev[idx];
      destroyJointAt(idx);
      jointHandle[idx] = -2;
      jointSeenRev[idx] = rev;
      if (jointMadeSince(idx, jointRevision(idx))) continue;
      publishJointBreak(idx, entityA, entityB, entityGen(entityA), entityGen(entityB), rev);
    }
    // N-476: the glue's joint event buffer grows to a step's events while Box2D's memory keeps as much again free (it
    // held 256 and dropped the rest, uncounted); what it still had no room for is counted, and said once.
    if (!jointEventCapWarned && (hdr[EVENT_HEADER.JOINT_DROPPED_COUNT] | 0) > 0) {
      jointEventCapWarned = true;
      console.warn(
        '[weedjs-box2d] Box2D\'s memory had no room for all of one step\'s joint events: the joints past the room did ' +
          'not break in that step (nor reach onJointBreak), and break later only if still pulled past their threshold. ' +
          'Raise physics.wasmMemoryMB in the scene config.',
      );
    }
  }

  function resetLiquidFunEmit(e) {
    e.spacing = 0;
    e.strength = 0.5;
    e.tintBits = 0;
    e.textureId = 0;
    e.viscousScale = 1;
    e.trackGroup = 0;
    e.groupFlags = 0;
    e.lifetimeMin = 0;
    e.lifetimeMax = 0;
    e.fadeToAlpha0 = 0;
    e.scaleSet = 0;
    e.scaleMin = 1;
    e.scaleMax = 1;
    e.alphaMin = 1;
    e.alphaMax = 1;
    e.layerMask = 0;
    e.layerMaskSet = 0;
    e.lightIntensity = 0;
    e.userData = 0;
    e.color = 0;
    e.vx = 0;
    e.vy = 0;
    e.omega = 0;
    e.pending = false;
  }

  const pendingLiquidFunEmitB = {
    spacing: 0,
    strength: 0.5,
    tintBits: 0,
    textureId: 0,
    viscousScale: 1,
    trackGroup: 0,
    groupFlags: 0,
    lifetimeMin: 0,
    lifetimeMax: 0,
    fadeToAlpha0: 0,
    scaleSet: 0,
    scaleMin: 1,
    scaleMax: 1,
    alphaMin: 1,
    alphaMax: 1,
    layerMask: 0,
    layerMaskSet: 0,
    lightIntensity: 0,
    userData: 0,
    color: 0,
    vx: 0,
    vy: 0,
    omega: 0,
    pending: false,
  };

  function takePendingLiquidFunEmit() {
    const emit = pendingLiquidFunEmit;
    pendingLiquidFunEmit = emit === pendingLiquidFunEmitB ? pendingLiquidFunEmitA : pendingLiquidFunEmitB;
    resetLiquidFunEmit(pendingLiquidFunEmit);
    return emit;
  }

  function packedEmitColor(emit) {
    if (emit.color) return emit.color >>> 0;
    const t = emit.tintBits >>> 0;
    if (!t) return 0;
    if ((t >>> 24) === 0) return (0xff000000 | t) >>> 0;
    return t;
  }

  function paintNewLiquidFunParticles(oldCount, emit) {
    if (!world) return;
    const count = world.getParticleCount();
    const maxP = Math.min(count, liquidFunMaxCount || 0);
    if (liquidFunViews) {
      const tint = liquidFunViews.tint;
      const textureId = liquidFunViews.textureId;
      const scaleX = liquidFunViews.scaleX;
      const scaleY = liquidFunViews.scaleY;
      const rotC = liquidFunViews.rotC;
      const rotS = liquidFunViews.rotS;
      const baseAlpha = liquidFunViews.baseAlpha;
      const layerMask = liquidFunViews.layerMask;
      const scaleLo = emit.scaleSet ? emit.scaleMin : 1;
      const scaleHi = emit.scaleSet ? emit.scaleMax : 1;
      const alphaLo = emit.scaleSet ? emit.alphaMin : 1;
      const alphaHi = emit.scaleSet ? emit.alphaMax : 1;
      const mask = emit.layerMaskSet ? emit.layerMask & 0xffff : 0;
      // Without a tint, its own colour (createParticle sends its tint as one); without either, the default blue.
      const rgb = emit.tintBits >>> 0 || emit.color & 0xffffff || 0x3399ff;
      for (let i = oldCount; i < maxP; i++) {
        tint[i] = rgb;
        textureId[i] = emit.textureId | 0;
        const s = scaleHi === scaleLo ? scaleLo : scaleLo + self.rng() * (scaleHi - scaleLo);
        scaleX[i] = s;
        scaleY[i] = s;
        if (rotC) rotC[i] = 1.0;
        if (rotS) rotS[i] = 0.0;
        if (baseAlpha) {
          baseAlpha[i] =
            alphaHi === alphaLo ? alphaLo : alphaLo + self.rng() * (alphaHi - alphaLo);
        }
        if (layerMask) layerMask[i] = mask;
      }
    }
    if (maxP > liquidFunPaintedHighWater) liquidFunPaintedHighWater = maxP;
    if (emit.fadeToAlpha0 && emit.lifetimeMax > 0) liquidFunFading = true;
    bumpLiquidFunStatics();
    // Native SoA pose is written at CreateParticle; no AoS→SoA seed needed.
  }

  /**
   * E-194: the render statics changed (or may have: a fading group's alpha moves every step). Pre-render's emit reads
   * its records of them only after this counter moved, so every writer of the statics calls it.
   */
  function bumpLiquidFunStatics() {
    if (liquidFunViews && liquidFunViews.staticsEpoch) Atomics.add(liquidFunViews.staticsEpoch, 0, 1);
  }

  function resolveLiquidFunHeapPoseOffsets() {
    if (!world || typeof world.getParticleXByteOffset !== 'function') return false;
    if (!liquidFunXFloatOffset || !liquidFunYFloatOffset) {
      const xByteOffset = world.getParticleXByteOffset() | 0;
      const yByteOffset = world.getParticleYByteOffset() | 0;
      if (!xByteOffset || !yByteOffset) return false;
      liquidFunXFloatOffset = xByteOffset >> 2;
      liquidFunYFloatOffset = yByteOffset >> 2;
    }
    if (!liquidFunAlphaFloatOffset && typeof world.getParticleAlphaByteOffset === 'function') {
      const alphaByteOffset = world.getParticleAlphaByteOffset() | 0;
      if (alphaByteOffset) liquidFunAlphaFloatOffset = alphaByteOffset >> 2;
    }
    return !!(liquidFunXFloatOffset && liquidFunYFloatOffset);
  }

  /** Park cleared HEAP pose slots far off-screen (and alpha 0). */
  function wipeLiquidFunHeapPose(hi) {
    const n = hi | 0;
    if (n <= 0) return;
    if (!resolveLiquidFunHeapPoseOffsets()) return;
    if (typeof Module === 'undefined' || !Module.HEAPF32) return;
    const heap = Module.HEAPF32;
    const xBase = liquidFunXFloatOffset;
    const yBase = liquidFunYFloatOffset;
    const aBase = liquidFunAlphaFloatOffset;
    for (let i = 0; i < n; i++) {
      heap[xBase + i] = LF_CLEARED_XY;
      heap[yBase + i] = LF_CLEARED_XY;
      if (aBase) heap[aBase + i] = 0;
    }
  }

  /**
   * N-142: LiquidFun moves particles to other indices (a compaction when particles die, a join's rotation, an
   * extraction, a split) and its own buffers follow them; the render buffer's statics, painted once by index when a
   * particle is made, are moved the same way here, from each particle's origin index (where it was at the last reset).
   * Without it a particle that slid down took the tint, texture, scale and base alpha of the one that was there.
   */
  function followLiquidFunReorder() {
    if (!world || !liquidFunViews || typeof world.particleReordered !== 'function') return;
    if (!world.particleReordered()) return;
    if (liquidFunViews.reorders) Atomics.add(liquidFunViews.reorders, 0, 1);
    const n = Math.min(world.getParticleCount() | 0, liquidFunMaxCount | 0);
    const off = typeof world.getParticleOriginByteOffset === 'function' ? world.getParticleOriginByteOffset() | 0 : 0;
    if (off && n > 0 && typeof Module !== 'undefined' && Module.HEAP32) {
      const origin = Module.HEAP32.subarray(off >> 2, (off >> 2) + n);
      // A compaction only moves particles down (origin >= index), so each array is gathered in place, in index order;
      // a rotation or an extraction may move one up, and is gathered from a copy.
      let down = true;
      for (let i = 0; i < n; i++) {
        if (origin[i] < i) {
          down = false;
          break;
        }
      }
      const v = liquidFunViews;
      const arrays = [v.tint, v.textureId, v.scaleX, v.scaleY, v.rotC, v.rotS, v.baseAlpha, v.layerMask];
      for (let k = 0; k < arrays.length; k++) {
        const a = arrays[k];
        if (!a) continue;
        const src = down ? a : a.slice(0, a.length);
        for (let i = 0; i < n; i++) {
          const o = origin[i];
          if (o !== i && o >= 0 && o < src.length) a[i] = src[o];
        }
      }
      bumpLiquidFunStatics();
    }
    world.resetParticleOrigins();
  }

  function fillLiquidFunRange(arr, start, end, value) {
    if (!arr || end <= start) return;
    if (typeof arr.fill === 'function') {
      arr.fill(value, start, end);
      return;
    }
    for (let i = start; i < end; i++) arr[i] = value;
  }

  // group-light-start
  function stampGroupLightIntensity(gid, intensity) {
    const arr = liquidFunGroupsViews && liquidFunGroupsViews.lightIntensity;
    if (!arr) return;
    const maxG = liquidFunGroupsViews.maxGroups | 0;
    const id = gid | 0;
    if (id < 0 || id >= maxG) return;
    const I = intensity > 0 ? intensity : 0;
    arr[id] = I;
    const sqrtArr = liquidFunGroupsViews.sqrtLightIntensity;
    if (sqrtArr) sqrtArr[id] = I > 0 ? Math.sqrt(I) : 0;
  }

  /**
   * A group made out of another one (an extraction, the parts of a split) gives the other one's light. LiquidFun gives
   * it the first free id, which may be a dead group's, whose light is still in the column.
   */
  function lightGroupAs(gid, fromGid) {
    const arr = liquidFunGroupsViews && liquidFunGroupsViews.lightIntensity;
    if (arr) stampGroupLightIntensity(gid, arr[fromGid | 0]);
  }

  /** splitParticleGroup, its parts lit as the whole was: it does not say their ids, so the ones alive since are they. */
  function splitLitGroup(groupId) {
    const alive = new Uint8Array(liquidFunGroupsViews ? liquidFunGroupsViews.maxGroups | 0 : 0);
    const before = Math.min(world.getParticleGroupSlotCount() | 0, alive.length);
    for (let gid = 0; gid < before; gid++) alive[gid] = world.getParticleGroupAlive(gid);
    world.splitParticleGroup(groupId);
    const after = Math.min(world.getParticleGroupSlotCount() | 0, alive.length);
    for (let gid = 0; gid < after; gid++) {
      if (alive[gid] === 0 && world.getParticleGroupAlive(gid)) lightGroupAs(gid, groupId);
    }
  }
  // group-light-end

  function refillGroupLightSqrt() {
    const I = liquidFunGroupsViews && liquidFunGroupsViews.lightIntensity;
    const s = liquidFunGroupsViews && liquidFunGroupsViews.sqrtLightIntensity;
    if (!I || !s) return;
    const n = I.length < s.length ? I.length : s.length;
    for (let i = 0; i < n; i++) {
      const v = I[i];
      s[i] = v > 0 ? Math.sqrt(v) : 0;
    }
  }

  function clearLiquidFunRenderState() {
    const hi = liquidFunPaintedHighWater | 0;
    wipeLiquidFunHeapPose(hi);
    if (liquidFunViews) {
      if (liquidFunViews.count) liquidFunViews.count[0] = 0;
      if (hi > 0) {
        fillLiquidFunRange(liquidFunViews.tint, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.textureId, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.scaleX, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.scaleY, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.rotC, 0, hi, 1);
        fillLiquidFunRange(liquidFunViews.rotS, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.baseAlpha, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.layerMask, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.x, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.y, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.alpha, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.px, 0, hi, 0);
        fillLiquidFunRange(liquidFunViews.py, 0, hi, 0);
      }
      bumpLiquidFunStatics();
    }
    if (liquidFunGroupsViews?.count) liquidFunGroupsViews.count[0] = 0;
    if (liquidFunGroupsViews?.lightIntensity) {
      fillLiquidFunRange(
        liquidFunGroupsViews.lightIntensity,
        0,
        liquidFunGroupsViews.maxGroups | 0,
        0,
      );
    }
    if (liquidFunGroupsViews?.sqrtLightIntensity) {
      fillLiquidFunRange(
        liquidFunGroupsViews.sqrtLightIntensity,
        0,
        liquidFunGroupsViews.maxGroups | 0,
        0,
      );
    }
    liquidFunPaintedHighWater = 0;
  }

  function publishLiquidFunCleared() {
    if (typeof globalThis.weedjsOnLiquidFunCleared === 'function') {
      globalThis.weedjsOnLiquidFunCleared();
    } else if (typeof postMessage === 'function') {
      postMessage({ type: 'LIQUIDFUN_CLEARED' });
    }
  }

  function clearAllLiquidFunParticles() {
    if (!world || typeof world.getParticleCount !== 'function') {
      clearLiquidFunRenderState();
      publishLiquidFunCleared();
      return;
    }
    // Prefer live count for HEAP wipe if paint high-water lagged (e.g. no thin SAB).
    const live = world.getParticleCount() | 0;
    if (live > liquidFunPaintedHighWater) liquidFunPaintedHighWater = live;
    if (typeof world.getParticleGroupSlotCount === 'function') {
      const slots = world.getParticleGroupSlotCount() | 0;
      for (let gid = 0; gid < slots; gid++) {
        if (!(world.getParticleGroupAlive(gid) | 0)) continue;
        world.destroyParticleGroup(gid);
      }
    }
    const left = world.getParticleCount() | 0;
    if (
      left > 0 &&
      typeof world.getParticleFlagsByteOffset === 'function' &&
      typeof Module !== 'undefined' &&
      Module.HEAPF32
    ) {
      const flagsOff = world.getParticleFlagsByteOffset() | 0;
      if (flagsOff > 0) {
        const flags = new Uint32Array(Module.HEAPF32.buffer, flagsOff, left);
        for (let i = 0; i < left; i++) flags[i] = (flags[i] | LF_ZOMBIE) >>> 0;
      }
    } else if (left > 0) {
      console.warn('[weedjs] clearLiquidFunParticles: cannot mark zombies (no HEAP)');
    }
    clearLiquidFunRenderState();
    publishLiquidFunCleared();
  }

  function buildLiquidFunHeap(sab) {
    if (!world || !(liquidFunMaxCount > 0)) return null;
    if (typeof world.getParticleXByteOffset !== 'function') return null;
    const xByteOffset = world.getParticleXByteOffset() | 0;
    if (!xByteOffset) return null;
    const buf =
      sab ||
      (typeof world.getSharedBuffer === 'function' ? world.getSharedBuffer() : Module.HEAPF32.buffer);
    return {
      sab: buf,
      countByteOffset: world.getParticleCountByteOffset() | 0,
      xByteOffset,
      yByteOffset: world.getParticleYByteOffset() | 0,
      vxByteOffset: (world.getParticleVxByteOffset && world.getParticleVxByteOffset()) || 0,
      vyByteOffset: (world.getParticleVyByteOffset && world.getParticleVyByteOffset()) || 0,
      alphaByteOffset:
        (world.getParticleAlphaByteOffset && world.getParticleAlphaByteOffset()) || 0,
      weightByteOffset:
        (world.getParticleWeightByteOffset && world.getParticleWeightByteOffset()) || 0,
      flagsByteOffset:
        (world.getParticleFlagsByteOffset && world.getParticleFlagsByteOffset()) || 0,
      viscousScaleByteOffset:
        (world.getParticleViscousScaleByteOffset && world.getParticleViscousScaleByteOffset()) || 0,
      groupIndexByteOffset:
        (world.getParticleGroupIndexByteOffset && world.getParticleGroupIndexByteOffset()) || 0,
      userDataByteOffset:
        (world.getParticleUserDataByteOffset && world.getParticleUserDataByteOffset()) || 0,
      colorByteOffset:
        (world.getParticleColorByteOffset && world.getParticleColorByteOffset()) || 0,
      maxCount: liquidFunMaxCount | 0,
    };
  }

  function bindLiquidFunUserDataHeap(heap) {
    if (!heap || !heap.sab || !(heap.userDataByteOffset > 0) || !(heap.maxCount > 0)) {
      liquidFunUserDataU32 = null;
      return;
    }
    liquidFunUserDataU32 = new Uint32Array(
      heap.sab,
      heap.userDataByteOffset | 0,
      heap.maxCount | 0,
    );
  }

  function publishLiquidFunHeap() {
    const heap = buildLiquidFunHeap();
    if (!heap) return;
    bindLiquidFunUserDataHeap(heap);
    if (typeof globalThis.weedjsOnLiquidFunHeap === 'function') {
      globalThis.weedjsOnLiquidFunHeap(heap);
    } else if (typeof postMessage === 'function') {
      postMessage({ type: 'LIQUIDFUN_HEAP', liquidFunHeap: heap });
    }
  }

  function syncLiquidFunParticlesToSharedBuffers() {
    // Pose (x/y/alpha/count) lives on the WASM HEAP SAB and is bound zero-copy
    // via LiquidFun.bindHeapPose on box2dReady. Thin SAB keeps emit-only
    // fields (scale/tint/texture/layer). Interpolation prev pose is latched in
    // pre_render (_prevLfX), not copied here.
    if (!world || typeof world.getParticleCount !== 'function') return;
    const live = world.getParticleCount() | 0;
    if (live <= 0 && liquidFunViews?.count) {
      liquidFunViews.count[0] = 0;
    }
    resolveLiquidFunHeapPoseOffsets();
  }

  let lfSyncGroupsI32 = 0;
  let lfSyncStride = 0;

  function syncLiquidFunGroupsToSharedBuffers() {
    if (!world || !liquidFunGroupsViews || typeof world.syncActiveParticleGroups !== 'function') {
      return;
    }
    const maxG = liquidFunGroupsViews.maxGroups | 0;
    const n = world.syncActiveParticleGroups(maxG) | 0;
    liquidFunGroupsViews.count[0] = n;
    if (n <= 0) return;
    if (!lfSyncGroupsI32) {
      const off = world.getSyncParticleGroupsByteOffset() | 0;
      if (!off) return;
      lfSyncGroupsI32 = off >> 2;
      lfSyncStride = world.getSyncParticleGroupsMax() | 0;
    }
    const base = lfSyncGroupsI32;
    const stride = lfSyncStride;
    const heap32 = Module.HEAP32;
    const heapF32 = Module.HEAPF32;
    const id = liquidFunGroupsViews.id;
    const pc = liquidFunGroupsViews.particleCount;
    const first = liquidFunGroupsViews.firstIndex;
    const last = liquidFunGroupsViews.lastIndex;
    const vs = liquidFunGroupsViews.viscousScale;
    const gx = liquidFunGroupsViews.x;
    const gy = liquidFunGroupsViews.y;
    const gvx = liquidFunGroupsViews.vx;
    const gvy = liquidFunGroupsViews.vy;
    const ang = liquidFunGroupsViews.angularVelocity;
    const angle = liquidFunGroupsViews.angle;
    const gFlags = liquidFunGroupsViews.groupFlags;
    for (let i = 0; i < n; i++) {
      id[i] = heap32[base + i];
      pc[i] = heap32[base + stride + i];
      if (first) first[i] = heap32[base + stride * 2 + i];
      if (last) last[i] = heap32[base + stride * 3 + i];
      vs[i] = heapF32[base + stride * 4 + i];
      gx[i] = heapF32[base + stride * 5 + i];
      gy[i] = heapF32[base + stride * 6 + i];
      gvx[i] = heapF32[base + stride * 7 + i];
      gvy[i] = heapF32[base + stride * 8 + i];
      ang[i] = heapF32[base + stride * 9 + i];
      angle[i] = heapF32[base + stride * 10 + i];
      if (gFlags) gFlags[i] = heap32[base + stride * 11 + i];
    }
  }

  function applyLiquidFunTuningFromConfig(lf) {
    if (!lf) return;
    for (const key of LF_TUNING_KEYS) {
      const v = lf[key];
      if (v != null) pendingParticleTuning[key] = key === 'staticPressureIterations' ? v | 0 : v;
    }
  }

  /** Mark particles whose centers leave scene world AABB so SolveZombie compact removes them this step. */
  function cullLiquidFunOutsideWorld() {
    const w = liquidFunWorldW;
    const h = liquidFunWorldH;
    if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return;
    if (!world || typeof world.cullParticlesOutsideBounds !== 'function') return;
    world.cullParticlesOutsideBounds(0, 0, w, h);
  }

  // b7-steps-start
  /**
   * B7. The world steps of one frame. A frame longer than the stable step
   * (Time.scale above 2, fixedFps under 30) is hostSteps ordinary steps of dt.
   * Box2D clears forces after a step and reports only its last step's events,
   * so forces go in again before each step and contact, hit and joint-break
   * events come out after each one; moved-body events are gathered. Poses,
   * moved bodies and LiquidFun are published once, after the last (afterStep).
   */
  function stepWorld(dt, solverSteps) {
    const steps = hostSteps > 1 ? hostSteps : 1;
    for (let k = 0; k < steps; k++) {
      if (k > 0) {
        applyAccelerations();
        cullLiquidFunOutsideWorld();
      }
      if (radialGravityAccel !== 0) applyRadialGravity(dt);
      world.step(dt, solverSteps);
      if (k < steps - 1) {
        publishContactRingFromWasm();
        publishHitsFromWasm();
        publishJointBreaksFromWasm();
        gatherMovedFromStep();
      }
    }
  }

  /** Add this step's moved bodies to the frame's list; the latest fell-asleep flag wins. */
  function gatherMovedFromStep() {
    if (!world) return;
    const n = typeof world._getBodyMoveCount === 'function' ? world._getBodyMoveCount() | 0 : 0;
    const slots = world._bodyMoved;
    if (!slots || n <= 0) return;
    const asleep = world._bodyFellAsleep;
    if (!gatherMovedSlots || gatherMovedAt.length < hostEntityCount) {
      const cap = Math.max(hostEntityCount | 0, 1);
      gatherMovedSlots = new Int32Array(cap);
      gatherMovedAsleep = new Uint8Array(cap);
      gatherMovedAt = new Int32Array(cap).fill(-1);
      gatherMovedCount = 0;
    }
    for (let i = 0; i < n; i++) {
      const slot = slots[i] | 0;
      if (slot < 0 || slot >= gatherMovedAt.length) continue;
      let at = gatherMovedAt[slot];
      if (at < 0) {
        at = gatherMovedCount++;
        gatherMovedAt[slot] = at;
        gatherMovedSlots[at] = slot;
      }
      gatherMovedAsleep[at] = asleep ? asleep[i] | 0 : 0;
    }
  }
  // b7-steps-end

  // radial-gravity-start
  /**
   * N-17. Pull every LiquidFun particle toward (radialGravityX, radialGravityY):
   * accel × dt is added to its velocity before each world step, as gravity is,
   * on the WASM heap. One setting replaces a command per particle per tick.
   */
  function applyRadialGravity(dt) {
    if (!world || typeof world.getParticleCount !== 'function') return;
    const n = world.getParticleCount() | 0;
    if (n <= 0 || typeof Module === 'undefined' || !Module.HEAPF32) return;
    const xs = world.getParticleXByteOffset() >> 2;
    const ys = world.getParticleYByteOffset() >> 2;
    const vxs = world.getParticleVxByteOffset() >> 2;
    const vys = world.getParticleVyByteOffset() >> 2;
    if (!xs || !ys || !vxs || !vys) return;
    const heap = Module.HEAPF32;
    const cx = radialGravityX;
    const cy = radialGravityY;
    const dv = radialGravityAccel * dt;
    for (let i = 0; i < n; i++) {
      const dx = cx - heap[xs + i];
      const dy = cy - heap[ys + i];
      const len = Math.sqrt(dx * dx + dy * dy);
      if (!(len > 0)) continue;
      const k = dv / len;
      heap[vxs + i] += dx * k;
      heap[vys + i] += dy * k;
    }
  }
  // radial-gravity-end

  function afterStep() {
    publishContactRingFromWasm();
    publishHitsFromWasm();
    publishJointBreaksFromWasm();
    publishMovedSabFromStep();
    followLiquidFunReorder();
    if (liquidFunFading) bumpLiquidFunStatics();
    syncLiquidFunParticlesToSharedBuffers();
    syncLiquidFunGroupsToSharedBuffers();
  }

  function publishMovedSabFromStep() {
    if (!world || typeof publishMovedBodies !== 'function') return;
    if (gatherMovedCount > 0) {
      // B7: a frame of several steps publishes every body any of them moved.
      gatherMovedFromStep();
      publishMovedBodies(
        gatherMovedSlots,
        gatherMovedAsleep,
        gatherMovedCount,
        pendingTeleportList,
        pendingTeleportCount,
        pendingTeleportBits,
      );
      for (let i = 0; i < gatherMovedCount; i++) gatherMovedAt[gatherMovedSlots[i]] = -1;
      gatherMovedCount = 0;
    } else {
      const wasmCount =
        typeof world._getBodyMoveCount === 'function'
          ? world._getBodyMoveCount() | 0
          : 0;
      publishMovedBodies(
        world._bodyMoved,
        world._bodyFellAsleep,
        wasmCount,
        pendingTeleportList,
        pendingTeleportCount,
        pendingTeleportBits,
      );
    }
    if (pendingTeleportCount > 0 && pendingTeleportBits) {
      for (let i = 0; i < pendingTeleportCount; i++) {
        pendingTeleportBits[pendingTeleportList[i]] = 0;
      }
      pendingTeleportCount = 0;
    }
  }

  /**
   * DX-CONFIGCHECK: what the step dropped, said once each: commands past physics.commandRingCapacity (the ring's overflow
   * total), contact events a logic worker's drain fell a whole ring behind on (physics.contactRingCapacity; the ring's
   * header word 2), and contact, sensor or hit events the glue had no room for (N-474: its event buffers grow to a step's
   * events while Box2D's memory, physics.wasmMemoryMB, keeps as much again free; they were fixed at 10 000 of a kind).
   * Three loads a step until each has been said.
   */
  function warnLostEventsOnce() {
    if (!commandOverflowWarned && cmdI32 && readBox2dCommandRingOverflow(cmdI32) > 0) {
      commandOverflowWarned = true;
      console.warn(
        '[weedjs-box2d] the physics command ring overflowed: commands sent past its room were lost (forces, impulses, ' +
          'teleports, body changes). Raise physics.commandRingCapacity in the scene config.',
      );
    }
    if (!contactRingWarned && contactRingI32 && Atomics.load(contactRingI32, 2) > 0) {
      contactRingWarned = true;
      console.warn(
        '[weedjs-box2d] a logic worker fell a whole contact ring behind: the contact events it had not read were lost ' +
          '(onCollision callbacks never called). Raise physics.contactRingCapacity in the scene config.',
      );
    }
    // Only where the events go to logic: a scene that does not publish them loses nothing.
    const hdr = world && world._eventHeader;
    if (
      !eventCapWarned && publishContactRing && hdr &&
      (hdr[EVENT_HEADER.CONTACT_DROPPED_COUNT] | 0) + (hdr[EVENT_HEADER.SENSOR_DROPPED_COUNT] | 0) > 0
    ) {
      eventCapWarned = true;
      console.warn(
        '[weedjs-box2d] Box2D\'s memory had no room for all of one step\'s contact or sensor events: the ones past the ' +
          'room were dropped, so onCollision and the sensor callbacks miss them. Raise physics.wasmMemoryMB in the scene ' +
          'config.',
      );
    }
  }

  function writePhysicsStats(
    bodySyncMs,
    jointSyncMs,
    commandMs,
    forceMs,
    box2dMs,
    postMs,
    bodySyncChanges,
    jointSyncChanges,
    commandCount,
  ) {
    if (!statsF32) return;
    statsF32[PS.BODY_COUNT] = denseCount;
    const movedViewsEarly =
      typeof Box2dMovedBodies !== 'undefined' && Box2dMovedBodies.getMovedBodiesViews
        ? Box2dMovedBodies.getMovedBodiesViews()
        : null;
    statsF32[PS.BODY_MOVED_COUNT] = movedViewsEarly ? movedViewsEarly.count | 0 : 0;
    if (world && typeof world._getAwakeBodyCount === 'function') {
      statsF32[PS.AWAKE_COUNT] = world._getAwakeBodyCount(world.worldId) | 0;
    } else {
      statsF32[PS.AWAKE_COUNT] = 0;
    }
    if (typeof weedjsHeapBytesUsed === 'function') {
      if (--stepsUntilHeapRead <= 0) {
        stepsUntilHeapRead = HEAP_READ_STEPS;
        heapUsedKb = ((weedjsHeapBytesUsed() | 0) / 1024) | 0;
        if (heapUsedKb > heapHighWaterKb) heapHighWaterKb = heapUsedKb;
      }
      statsF32[PS.HEAP_USED_KB] = heapUsedKb;
      statsF32[PS.HEAP_HIGH_WATER_KB] = heapHighWaterKb;
    } else {
      statsF32[PS.HEAP_USED_KB] = 0;
      statsF32[PS.HEAP_HIGH_WATER_KB] = heapHighWaterKb;
    }
    // The break reaches 2 GB at most, which the i32 export returns negative: >>> 0.
    const peakKb =
      typeof weedjsMemoryPeakBytes === 'function' ? ((weedjsMemoryPeakBytes() >>> 0) / 1024) | 0 : 0;
    statsF32[PS.MEMORY_PEAK_KB] = peakKb;
    if (peakKb > memoryWarnKb && memoryWarnKb > 0 && !memoryWarned) {
      memoryWarned = true;
      console.warn(
        `[weedjs-box2d] Box2D's memory is ${Math.round((peakKb / memoryWarnKb) * 90)} % full: peak ` +
          `${Math.round(peakKb / 1024)} MB of ${Math.round(memoryWarnKb / 0.9 / 1024)} MB. Raise ` +
          'physics.wasmMemoryMB in the scene config; running out stops physics.',
      );
    }
    warnLostEventsOnce();
    if (!collectDetailedStats) return;
    statsF32[PS.JOINT_COUNT] = world ? world.getJointCount() : 0;
    statsF32[PS.BODY_SYNC_MS] = bodySyncMs;
    statsF32[PS.JOINT_SYNC_MS] = jointSyncMs;
    statsF32[PS.COMMAND_MS] = commandMs;
    statsF32[PS.FORCE_MS] = forceMs;
    statsF32[PS.BOX2D_MS] = box2dMs;
    statsF32[PS.LIQUIDFUN_MS] =
      world && typeof world.getLiquidFunStepMs === 'function'
        ? world.getLiquidFunStepMs()
        : 0;
    statsF32[PS.POST_MS] = postMs;
    statsF32[PS.BODY_SYNC_CHANGES] = bodySyncChanges;
    statsF32[PS.BODY_SYNC_VISITED] = lastBodySyncVisited;
    statsF32[PS.JOINT_SYNC_CHANGES] = jointSyncChanges;
    statsF32[PS.COMMAND_COUNT] = commandCount;
    statsF32[PS.COMMAND_OVERFLOW_TOTAL] = readBox2dCommandRingOverflow(cmdI32);
    const hdr = world && world._eventHeader;
    if (hdr) {
      statsF32[PS.CONTACT_BEGIN] = hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT] | 0;
      statsF32[PS.CONTACT_END] = hdr[EVENT_HEADER.CONTACT_END_COUNT] | 0;
      statsF32[PS.SENSOR_BEGIN] = hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT] | 0;
      statsF32[PS.SENSOR_END] = hdr[EVENT_HEADER.SENSOR_END_COUNT] | 0;
      const wasmContactDrop = hdr[EVENT_HEADER.CONTACT_DROPPED_COUNT] | 0;
      const wasmSensorDrop = hdr[EVENT_HEADER.SENSOR_DROPPED_COUNT] | 0;
      const ringDrop = contactRingI32
        ? Atomics.load(contactRingI32, 2) | 0
        : 0;
      statsF32[PS.CONTACT_DROPPED] = wasmContactDrop + ringDrop;
      statsF32[PS.SENSOR_DROPPED] = wasmSensorDrop;
    } else {
      statsF32[PS.CONTACT_BEGIN] = 0;
      statsF32[PS.CONTACT_END] = 0;
      statsF32[PS.SENSOR_BEGIN] = 0;
      statsF32[PS.SENSOR_END] = 0;
      statsF32[PS.CONTACT_DROPPED] = 0;
      statsF32[PS.SENSOR_DROPPED] = 0;
    }
    if (jointViews && jointViews.activeCount) {
      statsF32[PS.WEED_JOINTS] = Atomics.load(jointViews.activeCount, 0) | 0;
    } else {
      statsF32[PS.WEED_JOINTS] = 0;
    }

    const profile = world && world._profile;
    if (profile && profile.length >= 5) {
      statsF32[PS.PROFILE_STEP_MS] = profile[0];
      statsF32[PS.PROFILE_COLLIDE_MS] = profile[1];
      statsF32[PS.PROFILE_SOLVE_MS] = profile[2];
      statsF32[PS.PROFILE_SLEEP_MS] = profile[3];
      statsF32[PS.PROFILE_SENSORS_MS] = profile[4];
    } else {
      statsF32[PS.PROFILE_STEP_MS] = 0;
      statsF32[PS.PROFILE_COLLIDE_MS] = 0;
      statsF32[PS.PROFILE_SOLVE_MS] = 0;
      statsF32[PS.PROFILE_SLEEP_MS] = 0;
      statsF32[PS.PROFILE_SENSORS_MS] = 0;
    }

    const counters = world && world._counters;
    if (counters && counters.length >= 7) {
      statsF32[PS.COUNTER_CONTACTS] = counters[2] | 0;
      statsF32[PS.COUNTER_ISLANDS] = counters[4] | 0;
      statsF32[PS.COUNTER_AWAKE_CONTACTS] = counters[5] | 0;
      statsF32[PS.COUNTER_TREE_HEIGHT] = counters[6] | 0;
    } else {
      statsF32[PS.COUNTER_CONTACTS] = 0;
      statsF32[PS.COUNTER_ISLANDS] = 0;
      statsF32[PS.COUNTER_AWAKE_CONTACTS] = 0;
      statsF32[PS.COUNTER_TREE_HEIGHT] = 0;
    }
  }

  // chain-wait-start (tests/node/physicsChainWait.test.js runs this block as shipped)
  /**
   * E-198: wait until every logic worker has finished a frame since the last step (each adds one to the chain at its
   * frame's end), at most the frame period less this step's average and 6 ms for pre-render and Pixi. Physics starts
   * on the same vsync as logic, so it stepped the forces logic wrote a vsync earlier; waiting the 2 or 3 ms logic
   * takes steps them the same vsync. The wait goes into WAIT_MS. A timeout (logic slower than the frame allows, or
   * paused) turns the waits off for 120 steps.
   */
  function waitForLogic() {
    chainWaited = 0;
    if (chainI32 === null || !(chainLogicWorkers > 0)) return;
    const now = performance.now();
    if (chainLastStart === chainLastStart) {
      const gap = now - chainLastStart;
      if (gap > 0 && gap < 100) chainPeriodMs = chainPeriodMs === chainPeriodMs ? chainPeriodMs * 0.9 + gap * 0.1 : gap;
    }
    chainLastStart = now;
    chainSteps++;
    // The workers wake together, so the logic frames done at this step's start are a vsync old: wait for each logic
    // worker to finish this vsync's.
    let cur = Atomics.load(chainI32, 0);
    const target = cur + chainLogicWorkers;
    if (cur < target && chainSteps >= chainOffUntil) {
      const period = chainPeriodMs === chainPeriodMs ? chainPeriodMs : 1000 / 60;
      const step = chainStepMs === chainStepMs ? chainStepMs : period;
      const budget = Math.min(period - step - 6, period * 0.4);
      if (budget > 0.5) {
        const end = now + budget;
        // N-146: asleep on the chain's bell ([2]), answering the sync queries each time it rings: a logic worker rings
        // it at its frame's end and when it posts a query (a ray, an AABB: it finishes its frame only once physics
        // answers, and the idle wake, Atomics.waitAsync, cannot run under this wait). The bell is read before each
        // service pass, so a ring after it ends the next wait at once. This waited in 0.25 ms slices, and below 1 ms
        // V8's Atomics.wait spins on Windows: physics burned a core for as long as it waited.
        let bell = Atomics.load(chainI32, 2);
        serviceChainQueries();
        cur = Atomics.load(chainI32, 0);
        let blocked = false;
        while (cur < target) {
          const left = end - performance.now();
          if (!(left > 0)) break;
          blocked = true;
          Atomics.wait(chainI32, 2, bell, left);
          bell = Atomics.load(chainI32, 2);
          serviceChainQueries();
          cur = Atomics.load(chainI32, 0);
        }
        // Past the budget: a timeout, or logic's ring during the time Windows adds to one (its timer rounds a wait of a
        // millisecond or more up to its period, about 15 ms). Either way the chain did not fit the frame.
        if (performance.now() > end) chainOffUntil = chainSteps + 120;
        chainWaited = performance.now() - now;
        const meter = globalThis.__weedWaitMeter || (globalThis.__weedWaitMeter = { ms: 0 });
        meter.ms += chainWaited;
        // E-581: waitMeter.js noteWaitEnd, by hand (this classic script cannot import it): a wait that blocked, and
        // whether it ended past its budget (by more than 0.05 ms), by how much, and by 1 ms or more.
        if (blocked) {
          const t = globalThis.__weedWaitTotals || (globalThis.__weedWaitTotals = new Float64Array(4));
          t[0] += 1;
          const over = chainWaited - budget;
          if (over > 0.05) {
            t[1] += 1;
            t[2] += over;
            if (over >= 1) t[3] += 1;
          }
        }
      }
    }
    chainSeen = cur;
  }

  /**
   * N-146: the sync queries a logic worker may be blocked on while physics waits for its frame. Their bursts end on
   * the short spin, as in the idle wake: the bell wakes this wait for a later request, and a step burst's timed wait for
   * one more sleeps on the query's own word, through logic's ring (on Windows up to its timer period, about 15 ms).
   */
  function serviceChainQueries() {
    const slot = globalThis.Box2dSyncSlot;
    if (slot) slot.setWakeService(true);
    try {
      serviceQueryAabb();
      serviceOverlapCircle();
      serviceRayCast();
      serviceCastRayAll();
      serviceLiquidFunQuery();
      serviceLiquidFunExtract();
    } finally {
      if (slot) slot.setWakeService(false);
    }
  }

  // chain-wait-end

  /** E-198: this step's own time (its wait for logic left out), for the next wait's budget. */
  function noteChainStep(stepStart) {
    const own = performance.now() - stepStart - chainWaited;
    if (own > 0) chainStepMs = chainStepMs === chainStepMs ? chainStepMs * 0.9 + own * 0.1 : own;
  }

  function doStep() {
    const stepStart = performance.now();
    waitForLogic();
    // E-197: the newest input logic had acted on before this step reads its bodies.
    if (latencyI32 !== null) poseStamp = Atomics.load(latencyI32, 3);
    const entityCount = hostEntityCount | 0;
    // Honor scene physics.subStepCount (BallsScene = 4) — do not inflate
    const solverSteps = Math.max(1, hostSubSteps | 0);
    const dt = hostDt;
    if (!world) {
      return;
    }
    // Service even when dt==0 / paused so sync query callers do not hang.
    if (!(dt > 0)) {
      serviceQueryAabb();
      serviceOverlapCircle();
      serviceRayCast();
      serviceCastRayAll();
      serviceLiquidFunQuery();
      serviceLiquidFunExtract();
      return;
    }
    if (!collectDetailedStats) {
      syncBodies(entityCount);
      drainCommands();
      syncJoints();
      serviceQueryAabb();
      serviceOverlapCircle();
      serviceRayCast();
      serviceCastRayAll();
      serviceLiquidFunQuery();
      serviceLiquidFunExtract();
      // DX-KINEMATIC: moveKinematicTo's targets, as velocities for this frame's steps; then the kinematic children,
      // driven to where their parents will be (a parent moved by moveKinematicTo has its velocity by then).
      driveKinematicTargets(dt * (hostSteps > 1 ? hostSteps : 1));
      prepareChildLinks(dt * (hostSteps > 1 ? hostSteps : 1));
      snapshotPrevPose(entityCount);
      applyAccelerations();
      cullLiquidFunOutsideWorld();
      stepWorld(dt, solverSteps);
      stopKinematicTargets();
      writeChildPoses();
      maybePublishPose(entityCount);
      afterStep();
      noteChainStep(stepStart);
      writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);
      return;
    }
    const t0 = performance.now();
    const bodySyncChanges = syncBodies(entityCount);
    const t1 = performance.now();
    const commandCount = drainCommands();
    const t2 = performance.now();
    const jointSyncChanges = syncJoints();
    const t3 = performance.now();
    serviceQueryAabb();
    serviceOverlapCircle();
    serviceRayCast();
    serviceCastRayAll();
    serviceLiquidFunQuery();
    serviceLiquidFunExtract();
    driveKinematicTargets(dt * (hostSteps > 1 ? hostSteps : 1));
    prepareChildLinks(dt * (hostSteps > 1 ? hostSteps : 1));
    snapshotPrevPose(entityCount);
    applyAccelerations();
    const t4 = performance.now();
    cullLiquidFunOutsideWorld();
    stepWorld(dt, solverSteps);
    stopKinematicTargets();
    const t5 = performance.now();
    writeChildPoses();
    maybePublishPose(entityCount);
    afterStep();
    const t6 = performance.now();
    noteChainStep(stepStart);
    writePhysicsStats(
      t1 - t0,
      t3 - t2,
      t2 - t1,
      t4 - t3,
      t5 - t4,
      t6 - t5,
      bodySyncChanges,
      jointSyncChanges,
      commandCount,
    );
  }

  function handleInit(data) {
    const physicsApi = createPhysicsApi(Module);
    const { PhysicsWorld } = physicsApi;
    bodyCreators = physicsApi.bodyCreators;
    const maxBodies = data.maxBodies | 0;
    verdletSubSteps = Math.max(1, data.subSteps | 0 || 4);
    sleepingEnabled = data.sleeping !== false;
    publishContactRing = data.publishContactRing !== false;
    liquidFunWorldW = data.worldWidth | 0;
    liquidFunWorldH = data.worldHeight | 0;
    world = new PhysicsWorld(data.gravityX || 0, data.gravityY || 0, {
      lengthUnitsPerMeter: data.lengthUnitsPerMeter,
      contactHertz: data.contactHertz,
      contactDampingRatio: data.contactDampingRatio,
      contactSpeed: data.contactSpeed,
      maximumLinearSpeed: data.maximumLinearSpeed,
      numberOfPhysicsWorkers: data.numberOfPhysicsWorkers,
    });
    world.enableSleeping(sleepingEnabled);
    world.setStepSpin(data.stepSpin !== false);
    // E-322: Box2D's awake bodies back in body id order every this many steps (0: never; results are the same).
    world.setAwakeReorderInterval(data.awakeReorderInterval | 0);
    // E-353: RigidBody.speed from Box2D's exports, before any body is made (a registered type sets deriveSpeed).
    world.setBodySpeedExport(data.deriveSpeed === true);
    const slots = world.getMaxBodySlots();
    if (maxBodies <= 0 || maxBodies > slots) {
      throw new Error(
        `bindBuffers: maxBodies ${maxBodies} exceeds max slots ${slots}`,
      );
    }
    // N-310: Box2D's joint table holds the scene's physics.maxJoints (0 without joints).
    world.bindBuffers(maxBodies, data.maxJoints | 0);

    bodyApplyForceCenterFn = Module.cwrap('body_apply_force_center', null, [
      'number',
      'number',
      'number',
      'number',
    ]);
    bodyApplyLinearImpulseFn = Module.cwrap('body_apply_linear_impulse', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    bodyApplyLinearImpulseCenterFn = Module.cwrap('body_apply_linear_impulse_center', null, [
      'number',
      'number',
      'number',
      'number',
    ]);
    bodyApplyAngularImpulseFn = Module.cwrap('body_apply_angular_impulse', null, [
      'number',
      'number',
      'number',
    ]);
    bodyApplyTorqueFn = Module.cwrap('body_apply_torque', null, [
      'number',
      'number',
      'number',
    ]);
    bodySetLinearVelocityFn = Module.cwrap(
      'body_set_linear_velocity',
      null,
      ['number', 'number', 'number'],
    );
    bodySetTransformFn = Module.cwrap('body_set_transform', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    bodySetAwakeFn = Module.cwrap('body_set_awake', null, ['number', 'number']);
    updateMotorJointFn = Module.cwrap('update_motor_joint');
    updateDistanceJointFn = Module.cwrap('update_distance_joint');
    updateWeldJointFn = Module.cwrap('update_weld_joint');
    bodySetAngularVelocityFn = Module.cwrap(
      'body_set_angular_velocity',
      null,
      ['number', 'number'],
    );
    bodySetFixedRotationFn = Module.cwrap('body_set_fixed_rotation', null, [
      'number',
      'number',
    ]);
    bodySetTypeFn = Module.cwrap('body_set_type', null, ['number', 'number']);
    bodySetLinearDampingFn = Module.cwrap('body_set_linear_damping', null, [
      'number',
      'number',
    ]);
    bodySetAngularDampingFn = Module.cwrap('body_set_angular_damping', null, [
      'number',
      'number',
    ]);
    bodySetFilterFn = Module.cwrap('body_set_filter', null, [
      'number',
      'number',
      'number',
      'number',
    ]);
    bodySetFrictionFn = Module.cwrap('body_set_friction', null, [
      'number',
      'number',
    ]);
    bodySetRestitutionFn = Module.cwrap('body_set_restitution', null, [
      'number',
      'number',
    ]);
    bodySetSleepThresholdFn = Module.cwrap('body_set_sleep_threshold', null, [
      'number',
      'number',
    ]);
    bodySetDensityFn = Module.cwrap('body_set_density', null, [
      'number',
      'number',
    ]);
    bodySetShapeBoxFn = Module.cwrap('body_set_shape_box', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    bodySetShapeCircleFn = Module.cwrap('body_set_shape_circle', null, [
      'number',
      'number',
      'number',
      'number',
    ]);
    bodySetShapePolygonFn = Module.cwrap('body_set_shape_polygon', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    ensurePolygonVertexScratch();
    bodyAddShapePolygonFn = Module.cwrap('body_add_shape_polygon', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    bodyClearShapesFn = Module.cwrap('body_clear_shapes', null, ['number']);
    bodySetChainFn = Module.cwrap('body_set_chain', null, [
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
      'number',
    ]);
    weedjsHeapBytesUsed =
      typeof Module._weedjs_heap_bytes_used === 'function'
        ? Module._weedjs_heap_bytes_used
        : null;
    weedjsMemoryPeakBytes =
      typeof Module._weedjs_memory_peak_bytes === 'function'
        ? Module._weedjs_memory_peak_bytes
        : null;
    memoryWarnKb = Module.HEAPF32 ? (Module.HEAPF32.buffer.byteLength / 1024) * 0.9 : 0;
    memoryWarned = false;
    heapHighWaterKb = 0;
    heapUsedKb = 0;
    stepsUntilHeapRead = 0;
    hostEntityCount = data.entityCount | 0;
    hostSubSteps = Math.max(1, data.subSteps | 0 || 4);
    if (data.commandSab) {
      cmdI32 = new Int32Array(data.commandSab);
      cmdF32 = new Float32Array(data.commandSab);
    }
    if (data.queryAabbSab) {
      Box2dQueryAabb.bindQueryAabbSab(data.queryAabbSab);
    }
    if (data.overlapCircleSab && typeof Box2dOverlapCircle !== 'undefined') {
      Box2dOverlapCircle.bindOverlapCircleSab(data.overlapCircleSab);
    }
    if (data.rayCastSab) {
      Box2dRayCast.bindRayCastSab(data.rayCastSab);
    }
    if (data.castRayAllSab && typeof Box2dCastRayAll !== 'undefined') {
      Box2dCastRayAll.bindCastRayAllSab(data.castRayAllSab);
    }
    if (data.liquidFunQuerySab) {
      LiquidFunQuery.bindLiquidFunQuerySab(data.liquidFunQuerySab);
    }
    if (data.liquidFunExtractSab && typeof LiquidFunExtract !== 'undefined') {
      LiquidFunExtract.bindLiquidFunExtractSab(data.liquidFunExtractSab);
    }
    if (data.liquidFunUserDataListSab && typeof LiquidFunUserDataList !== 'undefined') {
      LiquidFunUserDataList.bindLiquidFunUserDataListSab(data.liquidFunUserDataListSab);
    }
    if (data.contactSab) {
      Box2dContactRing.bindContactRing(data.contactSab);
      contactRingI32 = new Int32Array(data.contactSab);
    } else {
      contactRingI32 = null;
    }
    if (data.movedSab) {
      bindMovedBodies(data.movedSab);
    }
    if (data.hitSab) {
      Box2dContactHitRing.bindContactHitRing(data.hitSab);
      hitRingBound = true;
    }
    if (data.jointBreakSab) {
      Box2dJointBreakRing.bindJointBreakRing(data.jointBreakSab);
      jointBreakRingBound = true;
    }
    if (data.hitEventThreshold > 0) {
      world.setHitEventThreshold(data.hitEventThreshold);
    }
    if (data.liquidFun && data.liquidFun.enabled) {
      const lf = data.liquidFun;
      liquidFunDensity = lf.density != null ? lf.density : 1.0;
      applyLiquidFunTuningFromConfig(lf);
      world.createParticleSystem(
        lf.radius || 10,
        lf.maxCount || 10000,
        liquidFunDensity,
        lf.subSteps > 0 ? lf.subSteps : 1,
        !!lf.strictContactCheck,
      );
      if (typeof world.setParticleTuning === 'function') {
        world.setParticleTuning(pendingParticleTuning);
      }
    }

    bindWeedViews(data.views);
    bindPosePublish(data.posePublish);
    bindBodySyncViews(data.bodySync);
    if (!bodyDirtyFlags || !bodyDirtyWords) {
      throw new Error('[weedjs-box2d] WEEDJS_INIT missing bodySync dirty buffers');
    }
    bindJointViews(data.jointViews, data.maxJoints | 0);
    bindFixtureViews(data.fixtureViews, data.maxFixturePoolSize | 0);
    bindChainViews(data.chainViews, data.maxChainPoints | 0);
    if (data.liquidFunViews) {
      liquidFunViews = data.liquidFunViews;
      liquidFunMaxCount = data.liquidFunMaxCount | 0;
      liquidFunXFloatOffset = 0;
      liquidFunYFloatOffset = 0;
      liquidFunAlphaFloatOffset = 0;
      liquidFunPaintedHighWater = 0;
    }
    if (data.liquidFunGroupsViews) {
      liquidFunGroupsViews = data.liquidFunGroupsViews;
    } else {
      liquidFunGroupsViews = null;
    }
    statsF32 = data.stats || null;
    collectDetailedStats = !!data.collectDetailedStats;
    const entityCount = data.entityCount | 0;
    hasBody = new Uint8Array(entityCount);
    multiShape = new Uint8Array(entityCount);
    createFailed = new Uint8Array(entityCount);
    denseList = allocDenseList(entityCount);
    densePositions = new Int32Array(entityCount);
    densePositions.fill(-1);
    denseRuns = 0;
    seenBodyGeneration = new Int32Array(entityCount);
    bornSlot = new Int32Array(entityCount);
    bornCount = 0;
    pendingTeleportBits = new Uint8Array(entityCount);
    pendingTeleportList = new Uint32Array(entityCount);
    pendingTeleportCount = 0;
    bindChildLinks(data.links, entityCount);

    const ready = world.getReadyPayload();
    bindStateChannels(ready, entityCount);

    const liquidFunHeap = buildLiquidFunHeap(ready.sab);

    const readyMsg = {
      type: 'WEEDJS_READY',
      sab: ready.sab,
      bodyCapacity: ready.bodyCapacity,
      channelOffsets: ready.channelOffsets,
      sleepingByteOffset: ready.sleepingByteOffset,
      eventHeaderBaseIndex: ready.eventHeaderBaseIndex,
      contactBeginBaseIndex: ready.contactBeginBaseIndex,
      contactEndBaseIndex: ready.contactEndBaseIndex,
      sensorBeginBaseIndex: ready.sensorBeginBaseIndex,
      sensorEndBaseIndex: ready.sensorEndBaseIndex,
      contactEventCapacity: ready.contactEventCapacity,
      sensorEventCapacity: ready.sensorEventCapacity,
      contactPairIntStride: ready.contactPairIntStride,
      eventHeaderIntCount: ready.eventHeaderIntCount,
      movedSab: data.movedSab || null,
      liquidFunHeap,
    };
    if (typeof globalThis.weedjsOnReady === 'function') {
      globalThis.weedjsOnReady(readyMsg);
    } else {
      postMessage(readyMsg);
    }
  }

  function notifyModuleReady() {
    if (moduleReady) return;
    moduleReady = true;
    while (moduleReadyWaiters.length) {
      moduleReadyWaiters.shift()();
    }
  }

  /**
   * In-process step for classic physics host.
   * @param {number} dtSec
   * @param {number} [subSteps]
   */
  function weedjsDoStep(dtSec, subSteps, steps) {
    if (subSteps != null) {
      hostSubSteps = Math.max(1, subSteps | 0);
    }
    hostDt = dtSec;
    hostSteps = steps > 1 ? steps | 0 : 1;
    doStep();
  }

  /**
   * SST-15: the bodies, joints and commands the scene's spawns left, made now (before the start), so the first step
   * after it has only its own work: Predator by night made 18 248 bodies (91 ms) and drained 52 696 commands (47 ms) in
   * it. No step, no time: what the first step would do before stepping, in the same order.
   * The final prime (final true, not SST-18's loop) also runs the step's pair update and narrow phase with no solver and
   * no time (world.collide): in the first step every contact was new (Predator by night's first step 46 ms warm, 87 ms
   * cold; later ones 10-15). The begin-touch events of bodies spawned touching go out now, once; moved bodies and
   * teleports stay for the first step's publish (afterStep).
   * @param {boolean} [final] the last prime before the start
   * @returns {number} the bodies whose state changed
   */
  function weedjsPrime(final) {
    if (!world) return 0;
    const changes = syncBodies(hostEntityCount | 0);
    drainCommands();
    syncJoints();
    if (final === true) {
      world.collide();
      publishContactRingFromWasm();
      publishHitsFromWasm();
    }
    return changes;
  }

  // paused-sync-start
  /**
   * N-81: a frame at a time scale of 0 (a game's hitstop, the editor's held world) steps nothing, and the host used to
   * skip it whole: what logic spawned, despawned, teleported or joined in it reached Box2D only at the next step, so the
   * ray, AABB and overlap queries missed it, and the spatial grid's movers path missed its teleports. This does what a
   * step does around stepping, with no step: the bodies, commands and joints synced, then the queries answered. When
   * any of them changed something, the previous pose (nothing moves while paused), the children, the pose and the moved
   * list go out. The moved list holds the teleports only: no body moved by itself. With an entity tree they go out on
   * every paused frame: a body-less parent that logic moved or despawned is no change of Box2D's.
   * @returns {number} the body changes, commands and joint changes made
   */
  function weedjsSyncPaused() {
    if (!world) return 0;
    const entityCount = hostEntityCount | 0;
    const changes = syncBodies(entityCount) + drainCommands() + syncJoints();
    serviceQueryAabb();
    serviceOverlapCircle();
    serviceRayCast();
    serviceCastRayAll();
    serviceLiquidFunQuery();
    serviceLiquidFunExtract();
    // DX-KINEMATIC: no time passes: a kinematic body's target places it (a teleport the moved list carries).
    driveKinematicTargets(0);
    if (changes === 0 && pendingTeleportCount === 0 && !childLinksLive()) return 0;
    // No time passes: a kinematic child is placed where its parent puts it (a teleported parent's moved it).
    prepareChildLinks(0);
    snapshotPrevPose(entityCount);
    writeChildPoses();
    maybePublishPose(entityCount);
    if (typeof publishMovedBodies === 'function') {
      publishMovedBodies(null, null, 0, pendingTeleportList, pendingTeleportCount, pendingTeleportBits);
    }
    if (pendingTeleportCount > 0 && pendingTeleportBits) {
      for (let i = 0; i < pendingTeleportCount; i++) pendingTeleportBits[pendingTeleportList[i]] = 0;
      pendingTeleportCount = 0;
    }
    return changes;
  }
  // paused-sync-end

  function weedjsEnableHostMode() {
    hostMode = true;
  }

  function weedjsWhenModuleReady(cb) {
    if (typeof cb !== 'function') return;
    if (moduleReady) {
      cb();
      return;
    }
    moduleReadyWaiters.push(cb);
  }

  function weedjsApplyConfig(data) {
    if (!data) return;
    if (data.sleeping !== undefined) {
      sleepingEnabled = data.sleeping !== false;
      if (world) world.enableSleeping(sleepingEnabled);
    }
    if (data.subSteps != null) {
      hostSubSteps = Math.max(1, data.subSteps | 0);
    }
    if (data.entityCount != null) {
      hostEntityCount = data.entityCount | 0;
    }
    if (data.hitEventThreshold != null && world) {
      world.setHitEventThreshold(data.hitEventThreshold);
    }
    if (data.publishContactRing !== undefined) {
      publishContactRing = data.publishContactRing !== false;
    }
    if (data.awakeReorderInterval != null && world) {
      world.setAwakeReorderInterval(data.awakeReorderInterval | 0);
    }
  }


  function weedjsSnapshotLiquidFun() {
    if (!world || typeof world.snapshotParticles !== "function") {
      return { count: 0, radius: 0, maxCount: 0, x: null, y: null, vx: null, vy: null, flags: null, render: null, groups: null, pairs: null };
    }
    const snap = world.snapshotParticles();
    if (!snap) {
      return { count: 0, radius: 0, maxCount: 0, x: null, y: null, vx: null, vy: null, flags: null, render: null, groups: null, pairs: null };
    }
    const n = snap.count | 0;
    let render = null;
    if (liquidFunViews && n > 0) {
      render = {
        tint: new Uint32Array(liquidFunViews.tint.subarray(0, n)),
        textureId: new Uint16Array(liquidFunViews.textureId.subarray(0, n)),
        scaleX: new Float32Array(liquidFunViews.scaleX.subarray(0, n)),
        scaleY: new Float32Array(liquidFunViews.scaleY.subarray(0, n)),
        alpha: new Float32Array(liquidFunViews.baseAlpha
          ? liquidFunViews.baseAlpha.subarray(0, n)
          : (liquidFunViews.alpha ? liquidFunViews.alpha.subarray(0, n) : new Float32Array(n).fill(1))),
        rotC: liquidFunViews.rotC ? new Float32Array(liquidFunViews.rotC.subarray(0, n)) : null,
        rotS: liquidFunViews.rotS ? new Float32Array(liquidFunViews.rotS.subarray(0, n)) : null,
        layerMask: liquidFunViews.layerMask ? new Uint16Array(liquidFunViews.layerMask.subarray(0, n)) : null,
      };
    }
    let groupsLightIntensity = null;
    if (liquidFunGroupsViews?.lightIntensity) {
      groupsLightIntensity = new Float32Array(liquidFunGroupsViews.lightIntensity);
    }
    return {
      count: n,
      radius: snap.radius,
      maxCount: snap.maxCount,
      x: snap.x,
      y: snap.y,
      vx: snap.vx,
      vy: snap.vy,
      flags: snap.flags,
      userData: snap.userData || null,
      color: snap.color || null,
      remainingLife: snap.remainingLife,
      totalLife: snap.totalLife,
      groupIndex: snap.groupIndex || null,
      restOffset: snap.restOffset || null,
      groups: snap.groups || null,
      pairs: snap.pairs || null,
      render,
      groupsLightIntensity,
    };
  }

  function weedjsRestoreLiquidFun(payload) {
    if (!world || typeof world.restoreParticles !== "function") return { ok: false, reason: "no-world" };
    if (!payload) return { ok: false, reason: "no-payload" };
    // Materialize queued floors/walls/boxes before injecting settled particles.
    // Bodies normally appear on the first doStep syncBodies; if particles are
    // restored first, that same first step also builds contacts against brand-new
    // geometry and can amplify the cold-start kick.
    const entityCount = hostEntityCount | 0;
    if (entityCount > 0) {
      try {
        syncBodies(entityCount);
      } catch (_) {
        /* dirty buffers may not be bound yet during very early restore */
      }
    }
    drainCommands();
    const n = payload.count | 0;
    const x = payload.x instanceof Float32Array ? payload.x : new Float32Array(payload.x || []);
    const y = payload.y instanceof Float32Array ? payload.y : new Float32Array(payload.y || []);
    const vx = payload.vx instanceof Float32Array ? payload.vx : new Float32Array(payload.vx || []);
    const vy = payload.vy instanceof Float32Array ? payload.vy : new Float32Array(payload.vy || []);
    const flags = payload.flags instanceof Uint32Array ? payload.flags : new Uint32Array(payload.flags || []);
    const userData = payload.userData instanceof Uint32Array ? payload.userData : payload.userData ? new Uint32Array(payload.userData) : null;
    const color = payload.color instanceof Uint32Array ? payload.color : payload.color ? new Uint32Array(payload.color) : null;
    const r = world.restoreParticles(n, x, y, vx, vy, flags, userData, color, payload.remainingLife, payload.totalLife);
    if (r < 0) return { ok: false, reason: "wasm", code: r };
    // E-194: a restored particle that fades changes its alpha every step, as one just emitted does.
    liquidFunFading = payload.totalLife.some((life) => life > 0);

    const hasGroups =
      (payload.groupIndex && payload.groupIndex.length) ||
      (payload.groups && (payload.groups.slotCount | 0) > 0) ||
      (payload.pairs && (payload.pairs.count | 0) > 0);
    if (hasGroups && typeof world.restoreParticleGroupsAndPairs === "function") {
      const gr = world.restoreParticleGroupsAndPairs({
        groupIndex: payload.groupIndex,
        restOffset: payload.restOffset,
        groups: payload.groups,
        pairs: payload.pairs,
      });
      if (gr < 0) return { ok: false, reason: "groups", code: gr };
      const slots = payload.groups;
      if (slots && world.setGroupViscousScale) {
        const nSlots = slots.slotCount | 0;
        const alive = slots.alive;
        const scales = slots.viscousScale;
        for (let i = 0; i < nSlots; i++) {
          if (alive && !alive[i]) continue;
          const scale = scales ? scales[i] : 1;
          if (scale > 0 && scale !== 1) world.setGroupViscousScale(i, scale);
        }
      }
    }

    if (liquidFunGroupsViews?.lightIntensity) {
      const src = payload.groupsLightIntensity;
      const dst = liquidFunGroupsViews.lightIntensity;
      dst.fill(0);
      if (src && src.length) {
        const nCopy = src.length < dst.length ? src.length : dst.length;
        dst.set(src.subarray ? src.subarray(0, nCopy) : src, 0);
      }
      refillGroupLightSqrt();
    }

    if (liquidFunViews) {
      if (liquidFunViews.count) liquidFunViews.count[0] = n;
      const render = payload.render || null;
      if (render && n > 0) {
        if (liquidFunViews.tint && render.tint) liquidFunViews.tint.set(render.tint.subarray ? render.tint.subarray(0, n) : render.tint, 0);
        if (liquidFunViews.textureId && render.textureId) liquidFunViews.textureId.set(render.textureId.subarray ? render.textureId.subarray(0, n) : render.textureId, 0);
        if (liquidFunViews.scaleX && render.scaleX) liquidFunViews.scaleX.set(render.scaleX.subarray ? render.scaleX.subarray(0, n) : render.scaleX, 0);
        if (liquidFunViews.scaleY && render.scaleY) liquidFunViews.scaleY.set(render.scaleY.subarray ? render.scaleY.subarray(0, n) : render.scaleY, 0);
        const alphaSrc = render.alpha || render.baseAlpha;
        if (alphaSrc) {
          if (liquidFunViews.baseAlpha) liquidFunViews.baseAlpha.set(alphaSrc.subarray ? alphaSrc.subarray(0, n) : alphaSrc, 0);
          if (liquidFunViews.alpha) liquidFunViews.alpha.set(alphaSrc.subarray ? alphaSrc.subarray(0, n) : alphaSrc, 0);
        }
        if (liquidFunViews.rotC && render.rotC) liquidFunViews.rotC.set(render.rotC.subarray ? render.rotC.subarray(0, n) : render.rotC, 0);
        if (liquidFunViews.rotS && render.rotS) liquidFunViews.rotS.set(render.rotS.subarray ? render.rotS.subarray(0, n) : render.rotS, 0);
        if (liquidFunViews.layerMask) {
          if (render.layerMask) {
            liquidFunViews.layerMask.set(
              render.layerMask.subarray ? render.layerMask.subarray(0, n) : render.layerMask,
              0,
            );
          } else {
            liquidFunViews.layerMask.fill(0);
            const layerId = render.layerId;
            const feed = render.feedLayerId;
            if (layerId || feed) {
              for (let i = 0; i < n; i++) {
                let m = 0;
                const lid = layerId ? layerId[i] | 0 : 0;
                if (lid > 0 && lid < 16) m |= 1 << lid;
                const fid = feed ? feed[i] | 0 : 255;
                if (fid !== 255 && fid >= 0 && fid < 16) m |= 1 << fid;
                liquidFunViews.layerMask[i] = m;
              }
            }
          }
        }
      }
      liquidFunPaintedHighWater = Math.max(liquidFunPaintedHighWater | 0, n);
      if (typeof publishLiquidFunHeap === "function") publishLiquidFunHeap();
      bumpLiquidFunStatics();
    }
    return { ok: true, count: n };
  }


  function weedjsBindPoseBench(state) {
    poseSync = state.poseSync;
    poseBuffers = state.poseBuffers;
    denseList = state.denseList;
    denseCount = state.denseCount | 0;
    if (state.densePositions) {
      densePositions = state.densePositions;
      denseRuns = 0;
      for (let i = 0; i < densePositions.length; i++) {
        if (densePositions[i] >= 0 && (i === 0 || densePositions[i - 1] < 0)) denseRuns++;
      }
    }
    views = state.views;
    bodyGeneration = state.bodyGeneration;
    seenBodyGeneration = state.seenBodyGeneration;
    poseFrame = state.poseFrame | 0;
    poseGenEpoch = state.poseGenEpoch || null;
    seenPoseGenEpoch = state.seenPoseGenEpoch | 0;
    // E-327: the bench's rotation stamps and epoch as Box2D's (state.rotationStamps, rotationEpoch, rotationBlockShift),
    // or none: every publish copies every rotation.
    const n = views.x ? views.x.length : 0;
    if (state.rotationStamps && state.rotationEpoch) {
      rotationStamps = state.rotationStamps;
      rotationEpoch = state.rotationEpoch;
      rotationBlockShift = state.rotationBlockShift | 0 || 6;
      rotationTracked = true;
    } else {
      rotationBlockShift = 6;
      rotationStamps = new Int32Array((n + 63) >> 6);
      rotationEpoch = new Int32Array(1);
      rotationTracked = false;
    }
    poseRotationSince[0] = -1;
    poseRotationSince[1] = -1;
  }

  globalThis.weedjsPublishPose = publishPose;
  globalThis.weedjsSnapshotPrevPose = snapshotPrevPose;
  globalThis.weedjsBindPoseBench = weedjsBindPoseBench;
  globalThis.weedjsSnapshotLiquidFun = weedjsSnapshotLiquidFun;
  globalThis.weedjsRestoreLiquidFun = weedjsRestoreLiquidFun;
  globalThis.weedjsEnableHostMode = weedjsEnableHostMode;
  globalThis.weedjsDoStep = weedjsDoStep;
  globalThis.weedjsPrime = weedjsPrime;
  globalThis.weedjsSyncPaused = weedjsSyncPaused;
  // Between steps (the physics host's wake, review N-24): every sync kind.
  globalThis.weedjsServiceQueries = function () {
    serviceQueryAabb();
    serviceOverlapCircle();
    serviceRayCast();
    serviceCastRayAll();
    serviceLiquidFunQuery();
    serviceLiquidFunExtract();
  };
  globalThis.weedjsWhenModuleReady = weedjsWhenModuleReady;
  globalThis.weedjsHandleInit = handleInit;
  globalThis.weedjsApplyConfig = weedjsApplyConfig;

  const pending = [];
  let inited = false;

  self.onmessage = function (event) {
    const data = event.data;
    if (!data || !data.type) return;
    if (!inited && data.type !== 'WEEDJS_INIT') {
      pending.push(data);
      return;
    }
    if (data.type === 'WEEDJS_INIT') {
      try {
        handleInit(data);
        inited = true;
        while (pending.length) {
          self.onmessage({ data: pending.shift() });
        }
      } catch (err) {
        console.error('[weedjs-box2d] init failed', err);
        postMessage({
          type: 'WEEDJS_ERROR',
          message: err?.message ?? String(err),
        });
      }
      return;
    }
    if (data.type === 'WEEDJS_CONFIG') {
      weedjsApplyConfig(data);
    }
  };

  Module.onRuntimeInitialized = notifyModuleReady;
  // Defer so weedjsPost can importScripts(physicsHostImpl) and set hostMode first.
  if (typeof Module !== 'undefined' && Module.calledRun) {
    setTimeout(notifyModuleReady, 0);
  }
})();
