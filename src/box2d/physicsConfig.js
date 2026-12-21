// Physics config: the simulation defaults, the worker-count clamp and the
// validator. The physics worker (physicsHost.js) and the engine (configDefaults.js,
// utils.js) both import it. Review N-15: the host and utils.js each had their own
// copy, and they had drifted.

/** Box2D B2_MAX_WORKERS. */
const BOX2D_MAX_WORKERS = 32;
/** Standalone fallback when validatePhysicsConfig runs outside a Scene. */
const CONTACT_RING_FALLBACK_CAPACITY = 65536;
const CONTACT_RING_MIN_CAPACITY = 256;

/**
 * E-663: Box2D's threads (the physics worker among them) when the game does not choose: half the logical CPUs, the
 * physical cores where each runs two threads, from 1 to 4. All the engine's workers start on the vsync, so a pool
 * thread takes a core another worker needs. On a 2-core / 4-thread laptop (i7-7500U) 2 threads held Predator's crowd
 * 0.75 where 4 held 0.7 (4 broke on physics' tail), and tied with 4 in ballsHeavy and freeBodies (R-3039, R-3040). On a
 * 16-thread Ryzen 7 4800H fewer than 4 lowered Predator's capacity (R-2873). `logicalCpus` 0 (unknown) gives 4.
 * @param {number} logicalCpus navigator.hardwareConcurrency
 * @returns {number}
 */
function defaultPhysicsWorkerCount(logicalCpus) {
  var cpus = logicalCpus | 0;
  if (cpus <= 0) return 4;
  var half = cpus >> 1;
  return half < 1 ? 1 : half > 4 ? 4 : half;
}

/**
 * What the physics worker simulates with. configDefaults.js PHYSICS_DEFAULTS
 * documents these keys and adds the engine-side ones (enabled, pools, fps).
 */
const PHYSICS_SIM_DEFAULTS = Object.freeze({
  subStepCount: 4,
  contactHertz: 30,
  contactDampingRatio: 0.7,
  gravity: Object.freeze({ x: 0, y: 0 }),
  lengthUnitsPerMeter: 100,
  contactSpeed: 1000,
  maximumLinearSpeed: 50000,
  // This machine's (defaultPhysicsWorkerCount): every realm of one page reads the same count.
  numberOfPhysicsWorkers: defaultPhysicsWorkerCount(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0),
  contactRingCapacity: 'auto',
  // DX-QUERYHOOK: the physics queries a logic worker may ask a frame with the ...NextFrame calls ('auto': 1024 when a
  // type defines onPhysicsQuery, else none; the scene resolves it).
  queryRingCapacity: 'auto',
  commandRingCapacity: 4096,
  sleeping: true,
  hitEventThreshold: 0,
  // E-426: whether Box2D's pool threads spin through a step: false, 'auto' (E-298's rule, stepSpinPays) or true. False
  // since R-2879: with no wait between the workers the spin bought nothing on a 16-thread PC (Predator's capacity
  // 2.75 either way, physics's p99 no lower with it) and cost 11 % of the CPU a frame.
  stepSpin: false,
  // E-322: every this many steps Box2D puts the awake bodies back in body id order (0: never). Predator crowd 2.5:
  // physics -11.9 % at 30, its p95 and p99 lower too (the reorder spread over steps on the workers).
  awakeReorderInterval: 30,
  liquidFun: Object.freeze({
    enabled: false, // scene sets true to auto-create the system at physics init
    radius: 10, // particle radius, world px
    maxCount: 10000,
    subSteps: 1, // particle solver only; not Box2D subStepCount
    density: 1,
    // liquidfun-c / Google default is false. RemoveSpuriousBodyContacts (qsort,
    // drops floor+wall corner false-positives) only runs when this is true.
    strictContactCheck: false,
    // System def coeffs (lfParticleSystemDef). Solvers read these each step.
    dampingStrength: 1.0,
    pressureStrength: 0.05,
    viscousStrength: 0.25,
    tensileStrength: 0.2,
    powderStrength: 0.5,
    springStrength: 0.25,
    staticPressureStrength: 0.2,
    staticPressureRelaxation: 0.2,
    staticPressureIterations: 8,
    ejectionStrength: 0.5,
    colorMixingStrength: 0.5,
    repulsiveStrength: 1,
  }),
});

var warnedWorkerCountAlias = false;

/** The first of a, b, c that is not null or undefined. */
function pick(a, b, c) {
  return a != null ? a : b != null ? b : c;
}

/** v when it is a finite number, otherwise fallback. */
function num(v, fallback) {
  return typeof v === 'number' && isFinite(v) ? v : fallback;
}

/**
 * numberOfPhysicsWorkers, clamped to 1..B2_MAX_WORKERS. The key was
 * box2dWorkerCount before a585e598; that name still works, with a warning,
 * instead of being ignored.
 */
function physicsWorkerCount(n, base) {
  var v = n.numberOfPhysicsWorkers;
  if (v == null && n.box2dWorkerCount != null) {
    if (!warnedWorkerCountAlias) {
      warnedWorkerCountAlias = true;
      console.warn('[weedjs-box2d] physics.box2dWorkerCount is now numberOfPhysicsWorkers');
    }
    v = n.box2dWorkerCount;
  }
  v = pick(v, base.numberOfPhysicsWorkers, PHYSICS_SIM_DEFAULTS.numberOfPhysicsWorkers) | 0;
  return v < 1 ? 1 : v > BOX2D_MAX_WORKERS ? BOX2D_MAX_WORKERS : v;
}

/**
 * E-298: whether Box2D's pool threads should spin through a step instead of sleeping between its phases. Spinning
 * saves the ~1.5 ms a wake takes on Windows, but a spinner holds its CPU: it pays only where every engine thread has
 * a logical CPU of its own. On a 2-core / 4-thread laptop the spinners starved the other workers and the physics
 * thread itself. `logicalCpus` 0 (unknown) keeps the spin.
 * @param {number} logicalCpus navigator.hardwareConcurrency
 * @param {number} engineThreads every engine worker plus Box2D's pool threads
 */
function stepSpinPays(logicalCpus, engineThreads) {
  var cpus = logicalCpus | 0;
  return cpus <= 0 || cpus >= (engineThreads | 0);
}

/**
 * E-426: physics.stepSpin as the host takes it: true or false forces the pool's spin on or off; anything else is
 * 'auto' (stepSpinPays decides from the logical CPUs and the engine's threads).
 * @param {unknown} v
 * @returns {'auto' | boolean}
 */
function stepSpinSetting(v) {
  return v === true || v === false ? v : 'auto';
}

/**
 * E-322: physics.awakeReorderInterval as Box2D takes it, a whole number of steps, 0 (never) or more. Sleeping,
 * waking and contacts starting to touch scramble the order of Box2D's awake bodies and of its contacts; every
 * this many steps, at the start of the step, Box2D puts the bodies back in body id order, and in the next few steps
 * the contacts in body order, which changes no result. The reorder runs on the physics workers: at 38 000 awake
 * bodies about 1.3 ms in its first step and 0.5 ms in each of the next four.
 * Anything that is not a finite number of 1 or more is 0.
 */
function awakeReorderSteps(v) {
  return typeof v === 'number' && v >= 1 && v <= 0x7fffffff ? Math.floor(v) : 0;
}

/**
 * N-478: what physics.contactRingCapacity 'auto' becomes, from the scene's body pools (the pool slots of the types
 * with RigidBody or Collider) and whether any registered type has CollisionListener. Without one, weedjsPost
 * publishes nothing into the contact or hit ring (publishContactRing is false), so both get the minimum. With one,
 * 4 events a body slot: a fresh Predator battle, its bodies spawned touching, put 1.0 (crowd 2.5) to 1.6 (crowd 5)
 * events a slot in the ring before logic's first drain (R-2185), so 4 leaves 2.5x that at the densest. Rounded up in
 * steps of 4 096 to 65 536 and of 65 536 past it, at least 8 192.
 */
function defaultContactRingCapacity(bodyPoolCount, hasCollisionListener) {
  if (!hasCollisionListener) return CONTACT_RING_MIN_CAPACITY;
  var bodies = bodyPoolCount > 0 ? bodyPoolCount | 0 : 0;
  var target = Math.max(8192, bodies * 4);
  var step = target <= 65536 ? 4096 : 65536;
  return Math.ceil(target / step) * step;
}

/**
 * DX-QUERYHOOK: what physics.queryRingCapacity 'auto' becomes: 1024 requests a logic worker a frame when a registered
 * type defines onPhysicsQuery (about 540 KB of rings a logic worker, 8 hits a request), none otherwise.
 */
function defaultQueryRingCapacity(anyQueryHook) {
  return anyQueryHook ? 1024 : 0;
}

/** A number of requests (0 or more, at most 1 << 20); 'auto' or anything else unresolved is none. */
function resolveQueryRingCapacity(v) {
  if (typeof v === 'number' && v >= 0 && isFinite(v)) return Math.min(1 << 20, Math.floor(v));
  return 0;
}

function resolveContactRingCapacity(v, fallback) {
  if (v === 'auto' || v == null) return fallback;
  if (typeof v === 'number' && isFinite(v)) {
    return Math.max(CONTACT_RING_MIN_CAPACITY, v | 0);
  }
  return fallback;
}

/**
 * Merge `next` over `current` (or the defaults) and clamp each value to what
 * Box2D accepts. A key missing from both falls back to the default.
 */
function validatePhysicsConfig(current, next) {
  var d = PHYSICS_SIM_DEFAULTS;
  var base = current || d;
  var n = next || {};
  var g = n.gravity || {};
  var bg = base.gravity || d.gravity;
  var ringFallback = resolveContactRingCapacity(base.contactRingCapacity, CONTACT_RING_FALLBACK_CAPACITY);
  return {
    subStepCount: Math.max(1, pick(n.subStepCount, base.subStepCount, d.subStepCount) | 0),
    contactHertz: Math.max(0, num(pick(n.contactHertz, base.contactHertz, d.contactHertz), d.contactHertz)),
    contactDampingRatio: Math.max(
      0,
      num(pick(n.contactDampingRatio, base.contactDampingRatio, d.contactDampingRatio), d.contactDampingRatio),
    ),
    gravity: { x: num(g.x, num(bg.x, 0)), y: num(g.y, num(bg.y, 0)) },
    lengthUnitsPerMeter: Math.max(
      1e-6,
      num(pick(n.lengthUnitsPerMeter, base.lengthUnitsPerMeter, d.lengthUnitsPerMeter), d.lengthUnitsPerMeter),
    ),
    contactSpeed: Math.max(0, num(pick(n.contactSpeed, base.contactSpeed, d.contactSpeed), d.contactSpeed)),
    maximumLinearSpeed: Math.max(
      1,
      num(pick(n.maximumLinearSpeed, base.maximumLinearSpeed, d.maximumLinearSpeed), d.maximumLinearSpeed),
    ),
    numberOfPhysicsWorkers: physicsWorkerCount(n, base),
    contactRingCapacity: resolveContactRingCapacity(
      pick(n.contactRingCapacity, base.contactRingCapacity, d.contactRingCapacity),
      ringFallback,
    ),
    queryRingCapacity: resolveQueryRingCapacity(pick(n.queryRingCapacity, base.queryRingCapacity, d.queryRingCapacity)),
    commandRingCapacity: Math.max(64, pick(n.commandRingCapacity, base.commandRingCapacity, d.commandRingCapacity) | 0),
    sleeping: !!pick(n.sleeping, base.sleeping, d.sleeping),
    hitEventThreshold: Math.max(
      0,
      num(pick(n.hitEventThreshold, base.hitEventThreshold, d.hitEventThreshold), d.hitEventThreshold),
    ),
    stepSpin: stepSpinSetting(pick(n.stepSpin, base.stepSpin, d.stepSpin)),
    awakeReorderInterval: awakeReorderSteps(
      pick(n.awakeReorderInterval, base.awakeReorderInterval, d.awakeReorderInterval),
    ),
    liquidFun: mergeLiquidFunConfig(base.liquidFun, n.liquidFun),
  };
}

function mergeLiquidFunConfig(currentLf, newLf) {
  var d = PHYSICS_SIM_DEFAULTS.liquidFun;
  var src = Object.assign({}, d, currentLf || {}, newLf || {});
  return {
    enabled: !!src.enabled,
    radius: Math.max(1e-6, src.radius > 0 ? src.radius : d.radius),
    maxCount: Math.min(65535, Math.max(1, pick(src.maxCount, d.maxCount) | 0)),
    subSteps: Math.max(1, pick(src.subSteps, d.subSteps) | 0),
    density: num(src.density, d.density),
    strictContactCheck: !!src.strictContactCheck,
    dampingStrength: num(src.dampingStrength, d.dampingStrength),
    pressureStrength: num(src.pressureStrength, d.pressureStrength),
    viscousStrength: num(src.viscousStrength, d.viscousStrength),
    tensileStrength: num(src.tensileStrength, d.tensileStrength),
    powderStrength: num(src.powderStrength, d.powderStrength),
    springStrength: num(src.springStrength, d.springStrength),
    staticPressureStrength: num(src.staticPressureStrength, d.staticPressureStrength),
    staticPressureRelaxation: num(src.staticPressureRelaxation, d.staticPressureRelaxation),
    staticPressureIterations: Math.max(1, pick(src.staticPressureIterations, d.staticPressureIterations) | 0),
    ejectionStrength: num(src.ejectionStrength, d.ejectionStrength),
    colorMixingStrength: num(src.colorMixingStrength, d.colorMixingStrength),
    repulsiveStrength: num(src.repulsiveStrength, d.repulsiveStrength),
  };
}

export {
  BOX2D_MAX_WORKERS,
  PHYSICS_SIM_DEFAULTS,
  defaultContactRingCapacity,
  defaultPhysicsWorkerCount,
  defaultQueryRingCapacity,
  physicsWorkerCount,
  stepSpinPays,
  stepSpinSetting,
  validatePhysicsConfig,
};
