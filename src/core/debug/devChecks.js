/**
 * DX-GUARDS: the run-time checks of the debug build. Each names a mistake a game makes while it runs, once per class
 * (or emitter, or key) and rule, in one line: what, where, how to fix it. The production bundle takes
 * stubs/devChecks.js, whose functions do nothing (webpack.bundle.config.js, debugStubAliases), so none of this is in it.
 *
 * On by default from source and in the debug bundle; `config.debug.checks: false` turns them off (the bench page
 * does, so a measurement does not time them). Every thread that runs game code turns them on or off from the
 * scene's config: the page (Scene) and each worker (AbstractWorker).
 */
import { warnOnce } from '../../util/dxWarn.js';
import { keyDistance } from '../../util/configKeys.js';
import { ENGINE_INSTANCE_KEYS } from '../save/instanceFields.js';
import { ARG_DIR_X, ARG_VZ, ARG_Z, EMIT_ARGS } from '../emitArgs.js';
import { GPU_MAX_FRAMES } from '../../util/gpuParticleLayout.js';
import { CAPTURE_SYNC, captureSlotOf } from '../../util/logicCapture.js';

let on = false;
/** (entity index) → its class's name; gameObject.js sets it (this module cannot import it: a cycle). */
let classNameOf = () => 'An entity';
/** (entity index) → its Box2D body is made, no creation waiting; gameObject.js sets it. */
let bodyMade = () => false;
/** (entity index) → its class, or undefined; gameObject.js sets it. */
let classOf = () => undefined;
/** Turn the checks on or off in this thread. */
export function setDevChecks(enabled) {
  on = enabled === true;
  // DX-STATICSGEN: a scene booted again compares against copies of its own.
  staticsPass = 0;
  staticsMissPass.clear();
  // E-692: and its pose window starts again.
  poseNext = 0;
  posePass = 0;
  poseMissAt = new Uint32Array(0);
}

/** True while the checks are on in this thread. */
export function devChecksOn() {
  return on;
}

/** gameObject.js gives the lookups from an entity index to its class's name, to whether its body is made, to its class. */
export function setDevLookups(className, isBodyMade, entityClass) {
  classNameOf = typeof className === 'function' ? className : () => 'An entity';
  bodyMade = typeof isBodyMade === 'function' ? isBodyMade : () => false;
  classOf = typeof entityClass === 'function' ? entityClass : () => undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// DX-MESSAGES decision 4: a message addressed to a class the receiver is not.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * MySoldier.send(data, i) or sendFast with an entity i that is not a MySoldier (nor a subclass): throws, naming the
 * class it is. GameObject.send / sendFast take any entity (the caller does not check them).
 * @param {Function} Sender - the class send was called on
 * @param {number} index
 * @param {string} call - 'send' or 'sendFast'
 */
export function checkMessageTarget(Sender, index, call) {
  if (!on) return;
  const C = classOf(index);
  if (typeof C !== 'function' || C === Sender || C.prototype instanceof Sender) return;
  throw new Error(
    `WeedJS: ${Sender.name}.${call}(…, ${index}): entity ${index} is a ${C.name}, not a ${Sender.name}. Send through ` +
      `${C.name}.${call}, or GameObject.${call} when the class is not known.`
  );
}

/**
 * PredatorsScene.send(data) while the running scene is not a PredatorsScene (nor a subclass): throws, naming the scene
 * that runs. Scene.send takes any scene.
 * @param {Function} Sender - the scene class send was called on
 * @param {Function} Running - the running scene's class
 */
export function checkSceneTarget(Sender, Running) {
  if (!on || typeof Running !== 'function' || Running === Sender || Running.prototype instanceof Sender) return;
  throw new Error(
    `WeedJS: ${Sender.name}.send(data): the running scene is a ${Running.name}, not a ${Sender.name}. Send through ` +
      `${Running.name}.send, or Scene.send.`
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// E1: a class field named like an accessor (`health = 3` hides `this.health`).
// ---------------------------------------------------------------------------------------------------------------------

const firstSeen = new Set();

/**
 * The first instance of each class in this thread: an own property with the name of an accessor on its prototype
 * chain (a component's, or the engine's: x, rotation, …) hides the accessor from every method of the class.
 * @param {object} instance
 */
export function checkFirstInstance(instance) {
  if (!on || !instance) return;
  const C = instance.constructor;
  if (firstSeen.has(C)) return;
  firstSeen.add(C);
  for (const key of Object.keys(instance)) {
    for (let p = Object.getPrototypeOf(instance); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, key);
      if (!d) continue;
      if (d.get || d.set) {
        // A component's accessor is on the class's own prototype (GameObject._ensureComponentAccessors puts it there).
        const component = C._componentClassMap?.[key];
        const text = component
          ? `${C.name} has a field named ${key}, which hides its ${component.name} component: this.${key} is the ` +
            'field, never the component. Rename the field.'
          : `${C.name} has a field named ${key}, which hides ${p.constructor?.name || 'its prototype'}'s ${key}: on a ` +
            `${C.name}, this.${key} is the field, not the engine's ${key}. If the field is meant, a name of its own ` +
            'keeps both: rename it.';
        warnOnce(C.name, `field-hides-${key}`, text);
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// E2: a field first written after onSpawned.
// ---------------------------------------------------------------------------------------------------------------------

/** class → the own property names its first instance had right after its first onSpawned here. */
const spawnedKeys = new Map();
let lastAuditMs = -Infinity;
const AUDIT_EVERY_MS = 1000;

/**
 * After onSpawned: what the class's instances hold by then is their shape. A field first written later reshapes the
 * object (every method that saw the old shape deoptimizes) and lives only in the worker that wrote it. E-540: noted
 * once per class, at its first spawn in this thread: a walk of every own key at every spawn cost the debug build some
 * 27 keys a spawn. A field only some spawns write gives the class a second shape too, and the audit names it as well.
 * N-471 looks at the same first spawn (spawnFieldsPerWorker), so neither adds anything to the spawns after it.
 * @param {object} instance
 * @param {number} [forcedLogicWorker] the logic worker this spawn is pinned to (its class's or its config's
 *   forceProcessOnLogicWorker, resolved), -1 for none
 * @param {number} [logicWorkers] the scene's logic workers
 */
export function noteSpawned(instance, forcedLogicWorker, logicWorkers) {
  if (!on || !instance) return;
  const C = instance.constructor;
  if (spawnedKeys.has(C)) return;
  const keys = Object.keys(instance);
  spawnedKeys.set(C, new Set(keys));
  if (forcedLogicWorker < 0 && logicWorkers > 1 && C.poolSize > 1) spawnFieldsPerWorker(instance, keys, logicWorkers);
}

// ---------------------------------------------------------------------------------------------------------------------
// N-471: a plain field the spawn sets, on a class whose entities another logic worker may tick.
// ---------------------------------------------------------------------------------------------------------------------

/** A value with no identity of its own: a field holding one reads the same wherever it was written. */
const isPrimitive = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');

/**
 * The class's first spawn in this logic worker, unpinned, its pool over one, two or more logic workers: its instance
 * after onSpawned against one freshly built. An own primitive field the spawn set (onSpawned, or a key of the spawn's
 * config) is on this worker's object only, and the worker that ticks the entity is the one whose block of its class's
 * active list holds it (logicBlockRange over the list's count), which moves as entities of the class spawn and
 * despawn: there, the tick reads that worker's object, the constructor's value or an earlier spawn's. Objects are left
 * out (a buffer each worker makes for itself is not state), and so are the engine's own fields.
 * @param {object} instance
 * @param {string[]} keys its own keys
 * @param {number} logicWorkers
 */
function spawnFieldsPerWorker(instance, keys, logicWorkers) {
  const C = instance.constructor;
  const index = instance.index;
  // The realm's tables hold the entity's instance at its index. A constructor that does not pass the options on makes
  // the probe a pooled instance, which takes the entity's place there (bindToEntitySlot): the entity's goes back.
  const all = C._instanceTable();
  const own = C._classInstanceTable(C);
  const at = index - C.startIndex;
  const inAll = all[index];
  const inOwn = own[at];
  let fresh = null;
  try {
    // A page instance: its fields as the constructor makes them, no shared memory written, no pool joined (hotSwap's
    // probe). At the same index, so a field the constructor derives from it compares equal.
    fresh = new C(index, undefined, null, { page: true });
  } catch {
    // Nothing to compare against.
  }
  if (all[index] !== inAll) all[index] = inAll;
  if (own[at] !== inOwn) own[at] = inOwn;
  if (fresh === null) return;
  const set = [];
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    if (ENGINE_INSTANCE_KEYS.has(key)) continue;
    const v = instance[key];
    if (!isPrimitive(v)) continue;
    const was = Object.prototype.hasOwnProperty.call(fresh, key) ? fresh[key] : undefined;
    if (v === was || (v !== v && was !== was)) continue;
    set.push(`this.${key}`);
  }
  if (set.length === 0) return;
  const named = set.length === 1 ? `${set[0]}, a plain field` : `${set.slice(0, -1).join(', ')} and ${set[set.length - 1]}, plain fields`;
  warnOnce(
    C.name,
    'spawn-fields-per-worker',
    `${C.name}'s onSpawned (or its spawn config) sets ${named}: with ${logicWorkers} logic workers each worker has its ` +
      'own, and the worker that ticks an entity changes as entities of its class spawn and despawn, so a tick on ' +
      "another worker reads the constructor's value or an earlier spawn's. Keep that state in a component column, or " +
      'pin the class to one worker (static forceProcessOnLogicWorker = 0).',
  );
}

/**
 * Once a second (called every frame): one live instance of each class seen spawning, its own names against those it
 * had after onSpawned.
 * @param {(C: Function) => object|null} liveInstanceOf one live instance of the class, or null
 * @param {number} [nowMs] the clock (tests)
 */
export function auditFields(liveInstanceOf, nowMs) {
  if (!on) return;
  const now = nowMs === undefined ? performance.now() : nowMs;
  if (now - lastAuditMs < AUDIT_EVERY_MS) return;
  lastAuditMs = now;
  for (const [C, keys] of spawnedKeys) {
    const instance = liveInstanceOf(C);
    if (!instance) continue;
    for (const key of Object.keys(instance)) {
      if (keys.has(key)) continue;
      keys.add(key);
      warnOnce(
        C.name,
        `late-field-${key}`,
        `${C.name}'s field ${key} is first written after onSpawned (or by some spawns only): the object changes ` +
          `shape, every method that saw the old one deoptimizes, and the field lives only in this worker. Declare it ` +
          `in the constructor (this.${key} = …).`,
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// E3: a body flag written after the body exists.
// ---------------------------------------------------------------------------------------------------------------------

/** What to do instead, by property. */
const BODY_FLAG_FIX = {
  'rigidBody.fixedRotation': 'Use this.setFixedRotation(v) (or this.fixedRotation = v), which updates the body',
};

/**
 * A component property Box2D reads only when it makes the body, written when the body is already made.
 * @param {number} index the entity
 * @param {string} what 'rigidBody.fixedRotation'
 */
export function lateBodyWrite(index, what) {
  if (!on || !bodyMade(index)) return;
  const name = classNameOf(index);
  warnOnce(
    name,
    `late-${what}`,
    `${name} writes ${what} after its Box2D body exists, so the body does not change. ${BODY_FLAG_FIX[what] || ''}.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// N-325: grid cells over spatial.maxEntitiesPerCell.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A spatial worker's frame left `entries` entities past their cell's cap: they are in no cell there and in nobody's
 * neighbour list (Predator at crowd 2.5 lost 6.8 % of its entities that way, silently).
 */
export function cellOverflow(entries, cap) {
  if (!on || !(entries > 0)) return;
  warnOnce(
    'spatial',
    'cell-overflow',
    `${entries} times in a frame an entity did not fit a full spatial grid cell (spatial.maxEntitiesPerCell ${cap}): there it ` +
      'is in no neighbour list and no query of the cell finds it. Raise spatial.maxEntitiesPerCell, or make spatial.cellSize smaller.',
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// DX-CONFIGCHECK: neighbour lists cut at spatial.maxNeighbors.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A spatial worker's frame rebuilt `rows` neighbour lists whose candidates passed spatial.maxNeighbors: each keeps the
 * first `cap` the grid scan met, in cell order, not the nearest, so neighbours in range go missing, silently.
 */
export function neighborCapHit(rows, cap) {
  if (!on || !(rows > 0)) return;
  warnOnce(
    'spatial',
    'neighbor-cap',
    `${rows} neighbour lists in a frame reached spatial.maxNeighbors (${cap}): each holds the first ${cap} candidates the ` +
      'grid scan met, in cell order, not the nearest, so some neighbours in range are missing from it. Raise ' +
      'spatial.maxNeighbors, or give those entities a smaller range (visualRange or their light\'s reach).',
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// DX-STATICSGEN: a sprite's statics written without renderDirty and keyedDirty.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The statics every setter marks (SpriteRenderer's, tweens, flips, the spawn's reset): renderDirty for pre-render's
 * persist path, keyedDirty's bit 1 for the keyed frames. Not the texture: an animation moves it, and pre-render marks
 * that itself.
 */
const STATICS = ['scaleX', 'scaleY', 'alpha', 'tint', 'anchorX', 'anchorY', 'repeatX', 'repeatY', 'tileMode', 'tileOffsetU', 'tileOffsetV'];
/** Collector rows a frame compares and copies: the check costs the same however many sprites a scene draws. */
const STATICS_ROWS_A_FRAME = 4096;
/** Unmarked changes a compare keeps for its second look. */
const STATICS_MISSES = 16;
/** One copy per static, of its column's own class, by entity (staticsAfterEmit writes them). */
let staticsShadow = [];
/** The copy (staticsAfterEmit's count) that last took each entity's statics; 0: none. */
let staticsStamp = new Uint32Array(0);
let staticsPass = 0;
/** The collector rows the last copy took (the next compare's), and where the next copy starts. */
let staticsFrom = 0;
let staticsTo = 0;
let staticsNext = 0;
const staticsMissEntity = new Int32Array(STATICS_MISSES);
const staticsMissColumn = new Uint8Array(STATICS_MISSES);
/** class name → the copy whose compare last found it writing a static unmarked. */
const staticsMissPass = new Map();

/** Both marks set: renderDirty, and keyedDirty's statics bit (pre-render's own texture bit is 2). */
function staticsMarked(dirty, keyed, e) {
  return dirty[e] !== 0 && (keyed[e] & 1) !== 0;
}

/**
 * Before pre-render's emit, which takes the marks (a full emit clears renderDirty, a keyed one keyedDirty): the sprite
 * rows the last staticsAfterEmit copied, against the copy. A static that changed with either mark clear was written
 * without its setter, and a frame that keeps last frame's rows draws the old value (N-103). Logic writes beside this, a
 * setter's value before its marks, so the marks of a change are read after its value and again after the whole compare,
 * and a class is named only once its unmarked changes showed on two frames.
 * @param {object} SpriteRenderer the component (its columns)
 * @param {Uint8Array} types the collector's row types (0: a sprite)
 * @param {Int32Array} entities the collector's row entities
 * @param {number} rows the collector rows the emit takes
 * @param {(entity: number) => string} className the entity's class's name
 */
export function staticsBeforeEmit(SpriteRenderer, types, entities, rows, className) {
  if (!on || staticsPass === 0) return;
  const dirty = SpriteRenderer.renderDirty;
  const keyed = SpriteRenderer.keyedDirty;
  if (!dirty || !keyed) return;
  const stamp = staticsStamp;
  const pass = staticsPass;
  const from = staticsFrom;
  const to = staticsTo < rows ? staticsTo : rows;
  let misses = 0;
  for (let c = 0; c < STATICS.length; c++) {
    const col = SpriteRenderer[STATICS[c]];
    const shadow = staticsShadow[c];
    if (!col || !shadow) continue;
    for (let k = from; k < to; k++) {
      if (types[k] !== 0) continue;
      const e = entities[k];
      if (e < 0 || e >= stamp.length || stamp[e] !== pass) continue;
      const v = col[e];
      const was = shadow[e];
      if (v === was || (v !== v && was !== was)) continue;
      if (staticsMarked(dirty, keyed, e) || misses === STATICS_MISSES) continue;
      staticsMissEntity[misses] = e;
      staticsMissColumn[misses] = c;
      misses++;
    }
  }
  for (let m = 0; m < misses; m++) {
    const e = staticsMissEntity[m];
    if (staticsMarked(dirty, keyed, e)) continue;
    const name = className(e);
    const seen = staticsMissPass.get(name);
    staticsMissPass.set(name, pass);
    if (seen === undefined || seen === pass) continue;
    const column = STATICS[staticsMissColumn[m]];
    warnOnce(
      name,
      'unmarked-statics',
      `${name} changed a sprite's ${column} without marking it (SpriteRenderer.renderDirty and keyedDirty): a frame that ` +
        "keeps last frame's rows (pre-render's persist path, Pixi's keyed frames) draws the old value until something " +
        `else marks the sprite. Set it with the setters (setAlpha, setScale, setTint, setAnchor, a tween), or call ` +
        `markDirty() after writing SpriteRenderer.${column}[i] directly.`,
    );
  }
}

/**
 * After pre-render's emit: the next window of sprite rows copied, for the next frame's staticsBeforeEmit. After the emit,
 * so a change whose marks it took is in the copy.
 * @param {object} SpriteRenderer
 * @param {Uint8Array} types
 * @param {Int32Array} entities
 * @param {number} rows
 * @param {number} entityCount the entities' count (the copies' length)
 */
export function staticsAfterEmit(SpriteRenderer, types, entities, rows, entityCount) {
  if (!on) return;
  if (staticsStamp.length < entityCount) {
    staticsStamp = new Uint32Array(entityCount);
    staticsShadow = STATICS.map((name) => {
      const col = SpriteRenderer[name];
      return col ? new col.constructor(entityCount) : null;
    });
  }
  staticsPass = (staticsPass + 1) >>> 0 || 1;
  const from = staticsNext < rows ? staticsNext : 0;
  const to = rows - from > STATICS_ROWS_A_FRAME ? from + STATICS_ROWS_A_FRAME : rows;
  staticsNext = to < rows ? to : 0;
  staticsFrom = from;
  staticsTo = to;
  const stamp = staticsStamp;
  for (let c = 0; c < STATICS.length; c++) {
    const col = SpriteRenderer[STATICS[c]];
    const shadow = staticsShadow[c];
    if (!col || !shadow) continue;
    for (let k = from; k < to; k++) {
      const e = entities[k];
      if (types[k] === 0 && e >= 0 && e < stamp.length) shadow[e] = col[e];
    }
  }
  for (let k = from; k < to; k++) {
    const e = entities[k];
    if (types[k] === 0 && e >= 0 && e < stamp.length) stamp[e] = staticsPass;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// E-692: a pose written into Transform's columns by index, without the method that marks it.
// ---------------------------------------------------------------------------------------------------------------------

/** The share of the entities a capture's check looks at (a window that turns: every entity each POSE_WINDOWS captures). */
const POSE_WINDOWS = 16;
const POSE_NAMES = ['x', 'y', 'rotC', 'rotS', 'z'];
/** E-699: POSE_NAMES from here on are the turned mark's group (rotC, rotS, z); before it, the moved mark's (x, y). */
const TURNED_FROM = 2;
let poseNext = 0;
/** Turns of the window: an entity's class is named once the entity showed unmarked on two turns in a row. */
let posePass = 0;
/** Entity → the turn that last found its pose written unmarked (0 none). */
let poseMissAt = new Uint32Array(0);

/** The pose column of POSE_NAMES [from, to) whose live value is not the slot's copy for entity e, or -1. */
function poseDiffers(Transform, slot, e, from, to) {
  for (let c = from; c < to; c++) {
    const live = Transform[POSE_NAMES[c]];
    if (!live || e >= live.length) continue;
    const v = live[e];
    const was = slot[POSE_NAMES[c]][e];
    if (v !== was && (v === v || was === was)) return c;
  }
  return -1;
}

/**
 * After logic's capture published a frame (logicWorker.js _captureFrame): a window of its entities copied by marks, live
 * in it, not marked since and with no body made (physics writes those and marks them itself, E-695), against the slot.
 * One that differs was written into Transform's columns without the method that marks it (Transform.x[i] = v), so no
 * capture copies it: it is not drawn where logic has it (E-699: each mark's group of columns against that mark, x and y
 * against _poseMoved, the rest against _poseTurned). A write on another thread may land between its value and its
 * mark, so a class is named once one entity showed on two turns of the window in a row (a write the capture missed
 * stays missed until a method writes it). Not run after a late capture (logicWorker.js): the other logic workers are
 * mid-tick then.
 * @param {object} Transform the component (its columns, _poseMoved and _poseTurned)
 * @param {object} capture logicCapture.js bindCapture's
 */
export function poseWritesAfterCapture(Transform, capture) {
  if (!on) return;
  const moved = Transform._poseMoved;
  const turned = Transform._poseTurned;
  const slot = capture.slots[captureSlotOf(Atomics.load(capture.sync, CAPTURE_SYNC.READY))];
  const n = slot.x.length;
  if (!moved || moved.length !== n || !turned || turned.length !== n) return;
  if (poseMissAt.length !== n) poseMissAt = new Uint32Array(n);
  const from = poseNext < n ? poseNext : 0;
  const step = Math.ceil(n / POSE_WINDOWS);
  const to = from + step < n ? from + step : n;
  poseNext = to < n ? to : 0;
  if (from === 0) posePass = (posePass + 1) >>> 0 || 1;
  const ranges = capture.ranges;
  const whole = capture.rangeWhole;
  let r = 0;
  for (let e = from; e < to; e++) {
    while (r < ranges.length && ranges[r + 1] <= e) r += 2;
    if (r >= ranges.length) break;
    if (whole[r >> 1] !== 0 || slot.active[e] === 0 || (moved[e] !== 0 && turned[e] !== 0)) continue;
    let c = moved[e] === 0 ? poseDiffers(Transform, slot, e, 0, TURNED_FROM) : -1;
    if (c < 0 && turned[e] === 0) c = poseDiffers(Transform, slot, e, TURNED_FROM, POSE_NAMES.length);
    // A mark that landed since the compare: the write was a method's.
    if (c < 0 || (c < TURNED_FROM ? moved[e] : turned[e]) !== 0) continue;
    // E-695: physics writes a body's pose on its own thread and marks it after its step's publish, so a moving body is
    // read between the two on turn after turn. Physics owns a body's pose: bodies are left out.
    if (bodyMade(e)) continue;
    const last = poseMissAt[e];
    poseMissAt[e] = posePass;
    if (last === 0 || last !== posePass - 1) continue;
    const name = classNameOf(e);
    const column = POSE_NAMES[c];
    warnOnce(
      name,
      'pose-written-unmarked',
      `${name} wrote Transform.${column}[i] directly: the frame drawn copies only the poses written with Transform's ` +
        'methods (setPosition, setX, setY, setZ, setRotation, setRotationCS, moveBy) or the entity\'s setters, so this ' +
        'entity is not drawn where its logic has it. Write the pose with them; read it from the columns as before.',
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// E4: a mass set by hand, replaced by the collider's.
// ---------------------------------------------------------------------------------------------------------------------

let handMass = new Uint8Array(0);

/** rigidBody.mass was set: remember it until the slot is released or the mass is synced from the collider. */
export function massSetByHand(index) {
  if (!on) return;
  if (index >= handMass.length) {
    const grown = new Uint8Array(Math.max(index + 1, handMass.length * 2, 1024));
    grown.set(handMass);
    handMass = grown;
  }
  handMass[index] = 1;
}

/**
 * RigidBody.syncMassFromCollider gave the entity its collider's mass (a shape's setter: the spawn's sync keeps a mass
 * set by hand, N-132).
 * @param {number} index
 * @param {number} before the mass before
 * @param {number} after the mass now
 */
export function massFromCollider(index, before, after) {
  if (!on || index >= handMass.length || handMass[index] === 0) return;
  handMass[index] = 0;
  if (before === after) return;
  const name = classNameOf(index);
  const fix = "a change of the collider's shape sets the mass from it again. Set the mass after the shape";
  warnOnce(
    name,
    'mass-shape',
    `${name}'s rigidBody.mass, set by hand to ${+before.toFixed(3)}, was replaced by its collider's ${+after.toFixed(3)}: ${fix}.`,
  );
}

/** The slot is free: its next entity has set no mass. */
export function slotReleased(index) {
  if (index < handMass.length) handMass[index] = 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// E5, E6: particle emits.
// ---------------------------------------------------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && v === v;
/** The largest value a number or a { min, max } range gives; undefined when unset. */
function maxOf(v) {
  if (isNum(v)) return v;
  if (v && typeof v === 'object' && (isNum(v.min) || isNum(v.max))) return Math.max(isNum(v.min) ? v.min : -Infinity, isNum(v.max) ? v.max : -Infinity);
  return undefined;
}
function minOf(v) {
  if (isNum(v)) return v;
  if (v && typeof v === 'object' && (isNum(v.min) || isNum(v.max))) return Math.min(isNum(v.min) ? v.min : Infinity, isNum(v.max) ? v.max : Infinity);
  return undefined;
}
/** The keys of a particle's height and its floor. */
const FLOOR_KEYS = ['z', 'vz', 'bounces', 'bounciness', 'bounceFriction', 'stayOnTheFloor', 'despawnOnGroundContact', 'fadeOnTheFloor'];

const moves = (v) => {
  const lo = minOf(v);
  const hi = maxOf(v);
  return (lo !== undefined && lo !== 0) || (hi !== undefined && hi !== 0);
};

/** The presets already checked. */
const checkedPresets = new WeakSet();

/** checkEmit of a preset, at its first emit: what that emit gives it (EMIT_ARGS) counts. */
export function checkPreset(preset, lights) {
  if (!on || preset.config === null || checkedPresets.has(preset)) return;
  checkedPresets.add(preset);
  checkEmit(preset.config, lights);
}

/**
 * An emit's config, with the arguments and the overrides it was given. E5: particles with height all born on the floor
 * (z ≤ 0, or unset: z is px of height, positive up), with nothing to lift them and a speed along it, stop at once: they
 * landed. E6: a key that does nothing without another. A life no particle has, and a list of textures no emit can use.
 * @param {object} cfg
 * @param {boolean} lights whether the scene's particles light it
 */
export function checkEmit(cfg, lights) {
  if (!on || !cfg) return;
  const subject = `emit:${cfg.texture ?? ''}:${cfg.spritesheet ?? ''}:${cfg.animation ?? ''}`;
  const what = cfg.texture ? ` of ${cfg.texture}` : cfg.spritesheet ? ` of ${cfg.spritesheet}` : '';
  if (cfg.flat === true) {
    const floorKeys = FLOOR_KEYS.filter((key) => cfg[key] !== undefined);
    if (floorKeys.length > 0) {
      warnOnce(
        subject,
        'emit-flat-floor',
        `ParticleEmitter: an emit${what} is flat: true and sets ${floorKeys.join(', ')}, which it ignores: flat particles ` +
          'have no height and no floor. Take flat out, or those keys.',
      );
    }
  } else {
    const zGiven = EMIT_ARGS[ARG_Z] || 0; // an emitPreset's, over the preset's own
    const zMax = cfg.z == null ? zGiven : maxOf(cfg.z) + zGiven;
    const onFloor = zMax <= 0;
    const lifted = moves(cfg.vz) || EMIT_ARGS[ARG_VZ] > 0 || cfg.gravity < 0;
    // speed counts with a direction (dirX and dirY, or angleXY); otherwise vx and vy do.
    const aimed = (cfg.dirX != null && cfg.dirY != null) || cfg.angleXY !== undefined || isNum(EMIT_ARGS[ARG_DIR_X]);
    if (onFloor && !lifted && (aimed ? moves(cfg.speed) : moves(cfg.vx) || moves(cfg.vy))) {
      warnOnce(
        subject,
        'emit-on-floor',
        `ParticleEmitter: an emit${what} has z ${cfg.z == null && zGiven === 0 ? 'unset (0)' : '0 or less'} and no vz: its particles are on ` +
          'the floor, so they stop on their first frame. Give them a z or a vz above 0 (px of height), or flat: true for ' +
          'particles in the screen plane.',
      );
    }
  }
  const longest = cfg.lifespan == null ? 1000 : typeof cfg.lifespan === 'number' ? cfg.lifespan : maxOf(cfg.lifespan);
  if (!(longest > 0)) {
    warnOnce(
      subject,
      'emit-no-life',
      `ParticleEmitter: an emit${what} has a lifespan of ${longest} ms: its particles are over before they are drawn. ` +
        'Give it ms above 0, or Infinity for no end.',
    );
  }
  if (Array.isArray(cfg.texture) && !cfg.spritesheet && (cfg.texture.length === 0 || cfg.texture.length > GPU_MAX_FRAMES)) {
    warnOnce(
      subject,
      'emit-texture-list',
      `ParticleEmitter: an emit's list of textures has ${cfg.texture.length} names and takes 1 to ${GPU_MAX_FRAMES}: ` +
        (cfg.texture.length === 0 ? 'its particles draw no picture of yours.' : `the ones past ${GPU_MAX_FRAMES} are never drawn.`),
    );
  }
  if (!lights && maxOf(cfg.lightRadius) > 0) {
    warnOnce(
      subject,
      'emit-light-off',
      `ParticleEmitter: an emit${what} sets lightRadius, and this scene's particles do not light it: set ` +
        'lighting: { enabled: true, particleLights: true } in its config.',
    );
  }
  // It draws a spritesheet frame only with spritesheet and animation both set; otherwise the texture.
  const drawn = cfg.texture ? `texture ${cfg.texture}` : 'texture id 0';
  if ((cfg.animation !== undefined || cfg.frame !== undefined) && !cfg.spritesheet) {
    warnOnce(
      subject,
      'emit-frame-no-sheet',
      `ParticleEmitter: an emit sets ${cfg.animation !== undefined ? 'animation' : 'frame'} without spritesheet, so it ` +
        `is ignored and the particles draw ${drawn}. Add spritesheet: 'name'.`,
    );
  } else if (cfg.spritesheet && cfg.animation === undefined) {
    warnOnce(
      subject,
      'emit-sheet-no-anim',
      `ParticleEmitter: an emit of ${cfg.spritesheet} sets no animation, so the spritesheet${cfg.frame !== undefined ? ' and frame are' : ' is'} ` +
        `ignored and the particles draw ${drawn}. Add animation: 'name'.`,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// E7: a key name the keyboard map does not have.
// ---------------------------------------------------------------------------------------------------------------------

const keysSaid = new Set();

/**
 * Keyboard.isDown / isPressed with a name the engine's key map does not have: always false.
 * @param {unknown} key what the game asked for
 * @param {Record<string, number>} keyIndexMap the map (' ' is the space bar)
 * @param {Record<string, string>} aliases the names Keyboard also takes (space, ctrl, return, …)
 */
export function unknownKey(key, keyIndexMap, aliases) {
  if (!on || keysSaid.has(key)) return;
  keysSaid.add(key);
  const tracked =
    'It reads the letters, digits, punctuation, arrows (arrowleft …), f1 to f12, space, enter, escape, tab, backspace, ' +
    'delete, shift, control, alt, meta, pageup, pagedown, home and end: KeyboardEvent.key, in any case.';
  if (typeof key !== 'string') {
    warnOnce(`key:${String(key)}`, 'unknown-key', `Keyboard: a key is asked for by ${typeof key} ${String(key)}, never down: it takes a key's name ('a', 'space'). ${tracked}`);
    return;
  }
  const names = [...Object.keys(keyIndexMap).map((k) => (k === ' ' ? 'space' : k)), ...Object.keys(aliases || {})];
  let near = null;
  let best = 3;
  for (const n of names) {
    const d = keyDistance(key, n);
    if (d < best) {
      best = d;
      near = n;
    }
  }
  warnOnce(
    `key:${key}`,
    'unknown-key',
    `Keyboard: "${key}" is not a key the engine reads, so it is never down.${near ? ` Did you mean "${near}"?` : ''} ${tracked}`,
  );
}
