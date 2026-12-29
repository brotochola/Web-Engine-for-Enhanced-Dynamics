// Hot swap: put a changed game module's code into the running game, with no
// reload. Every thread that runs the module (the page and each worker) imports
// its new version and copies the new methods onto the classes already running,
// so pooled instances run the new code from their next call. Shared memory,
// entities, workers, instance fields and module state outside the changed
// module stay as they are.
//
// The new classes become aliases of the running ones: they share the engine's
// statics (pool, lists, component views) and `instanceof` answers for the
// running class, so new code that names a class from its own module (Coin.spawn,
// GameObject.is(other, Coin)) still reaches the registered one.
//
// What the engine built from a class's shape cannot change in place, and the
// caller falls back to the full save/reload/restore: components, ARRAY_SCHEMA,
// pools and scene config, which hooks a class defines (it decides who ticks and
// who gets callbacks), tickInterval, logic-worker pins, an entity's instance
// fields (the running instances were built without a new one), and exports
// that are not classes when their value changed (other modules keep the old
// binding).

import { isEngineAccessor } from '../engineAccessors.js';
import { ENGINE_INSTANCE_KEYS } from '../save/instanceFields.js';
import { ENTITY_HOOKS } from '../entityHooks.js';
import { CustomWorker } from '../customWorker.js';

/** Statics the engine writes on registered classes; the running class keeps them. */
const ENGINE_STATICS = new Set([
  'prototype',
  'length',
  'name',
  'entityType',
  'startIndex',
  'poolSize',
  'endIndex',
  'instances',
  'freeList',
  'freeListTop',
  'freeListTops',
  '_living',
  '_componentClassMap',
  '_componentList',
  '_sharedHasComponents',
  // E-164: the class's component slots. The probe that lists a new version's fields leaves 0 and [] on it (it is not
  // registered), and a running class given those threw on its next first read of a component.
  '_componentSlotCount',
  '_componentSlotSpecs',
  'entityIndices',
  'componentId',
  'sharedBuffer',
  'clearValue',
  'scriptUrl',
  // DX-CUSTOMWORKER: a custom worker class's copies, set on every thread from the scene's declaration.
  'workerCount',
]);

/** Flags the engine writes on game classes' prototypes; the running class keeps them (`_hasComponents`: E-167). */
const ENGINE_PROTO_KEYS = new Set(['constructor', '_componentAccessorsCreated', '_hasComponents', '_propertiesCreated']);

/** Statics the engine builds buffers, pools or dispatch from: a change needs a reload. */
const SHAPE_STATICS = [
  'components',
  'ARRAY_SCHEMA',
  'entities',
  'config',
  'assets',
  'sharedResources',
  'customWorkers',
  'queries',
  'tickInterval',
  'forceProcessOnLogicWorker',
];

/** Hooks whose presence the engine reads once (tick lists, listener gates, inboxes): the ticks and the hook table's. */
const SHAPE_HOOKS = ['tick', 'tickOnAllScreens', ...ENTITY_HOOKS.filter((hook) => hook.presenceReadOnce).map((hook) => hook.name)];

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The URL that loads a new copy of a module: browsers cache modules by URL. */
export function hotModuleUrl(url, version) {
  return `${url}${url.includes('?') ? '&' : '?'}weedHot=${version}`;
}

/** Resource records a thread keeps: the default 250 fills with an engine run from its sources (~160 files). */
const SCRIPT_RECORDS = 4096;

/** Keep this thread's record of every file it fetches, so a swap can tell the game's scripts. Call before they load. */
export function keepScriptRecords() {
  if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
    performance.setResourceTimingBufferSize(SCRIPT_RECORDS);
  }
}

/**
 * The URL this thread loaded a file under, its query included, from the thread's own record of what it fetched
 * (resource timing). Game files never import the engine, so nothing parses imports: the browser's record decides.
 * @param {string} url the file's URL, without a query
 * @param {string|null} [known] a URL the thread loaded that may be this file (the scene's, which may carry a query)
 * @returns {string|null} null: this thread never loaded it
 */
export function loadedScriptUrl(url, known = null) {
  const file = withoutQuery(url);
  if (typeof known === 'string' && withoutQuery(known) === file) return known;
  if (typeof performance === 'undefined') return null;
  const records = performance.getEntriesByType('resource');
  for (let i = 0; i < records.length; i++) {
    if (withoutQuery(records[i].name) === file) return records[i].name;
  }
  return null;
}

function withoutQuery(url) {
  const cut = url.search(/[?#]/);
  return cut < 0 ? url : url.slice(0, cut);
}

function isClass(value) {
  return typeof value === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(value));
}

/** An object literal (or Object.create(null)): an FSM's states, for one. */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** JSON of a value with classes and functions by name: compares shapes, not identities. */
function shapeOf(value) {
  try {
    return JSON.stringify(value, (key, v) => (typeof v === 'function' ? `fn:${v.name}` : v)) ?? 'undefined';
  } catch {
    return `unserializable:${String(value)}`;
  }
}

/**
 * Pair each running class with its new version: the module's exports, then
 * what they reach (superclasses, scene entities, components, shared resources,
 * other statics holding classes). Pairs need the same name.
 * @returns {Map<Function, Function>} running → new
 */
function pairClasses(oldNs, freshNs) {
  const pairs = new Map();
  const visit = (o, f) => {
    if (o === f || !isClass(o) || !isClass(f) || o.name !== f.name || pairs.has(o)) return;
    pairs.set(o, f);
    visit(Object.getPrototypeOf(o), Object.getPrototypeOf(f));
    for (const key of Object.getOwnPropertyNames(f)) {
      if (ENGINE_STATICS.has(key) || !hasOwn(o, key)) continue;
      const ov = o[key];
      const fv = f[key];
      if (Array.isArray(ov) && Array.isArray(fv)) {
        const n = Math.min(ov.length, fv.length);
        for (let i = 0; i < n; i++) {
          if (Array.isArray(ov[i]) && Array.isArray(fv[i])) visit(ov[i][0], fv[i][0]);
          else visit(ov[i], fv[i]);
        }
      } else if (isPlainObject(ov) && isPlainObject(fv)) {
        // N-168: an FSM's states ({ IDLE, RUN }) pair through it when the module does not export them, so they keep
        // their state numbers (patchClass copies stateIndex onto the new classes the FSM's states then hold).
        for (const name of Object.keys(fv)) if (hasOwn(ov, name)) visit(ov[name], fv[name]);
      } else {
        visit(ov, fv);
      }
    }
  };
  for (const name of Object.keys(freshNs)) visit(oldNs[name], freshNs[name]);
  return pairs;
}

/** Why `fresh` cannot replace `old` in place, or null when it can. */
export function shapeChange(old, fresh) {
  for (const key of SHAPE_STATICS) {
    const a = hasOwn(old, key) ? shapeOf(old[key]) : 'none';
    const b = hasOwn(fresh, key) ? shapeOf(fresh[key]) : 'none';
    if (a !== b) return `${old.name}.${key} changed`;
  }
  // E-528: a hook's static form counts as its method does; moving a hook from one form to the other swaps in place.
  const definesOwn = (C, hook) => hasOwn(C.prototype, hook) || hasOwn(C, hook);
  for (const hook of SHAPE_HOOKS) {
    if (definesOwn(old, hook) !== definesOwn(fresh, hook)) {
      return `${old.name}: ${hook}() was ${definesOwn(fresh, hook) ? 'added' : 'removed'}`;
    }
  }
  for (const all of ['tickAll', 'tickAllOnAllScreens']) {
    if ((typeof old[all] === 'function') !== (typeof fresh[all] === 'function')) return `${old.name}: ${all} was added or removed`;
  }
  // DX-CUSTOMWORKER: a custom worker's host reads once whether its class has update() (its frames) and onMessage.
  if (old.prototype instanceof CustomWorker) {
    for (const hook of ['update', 'onMessage']) {
      if ((typeof old.prototype[hook] === 'function') !== (typeof fresh.prototype[hook] === 'function')) {
        return `${old.name}: ${hook}() was added or removed`;
      }
    }
  }
  // A field the new class declares would be missing on the running instances
  // (or start undefined instead of at its initializer).
  const fields = instanceFields(old);
  if (fields !== null && fields !== instanceFields(fresh)) {
    return `${old.name}: its instance fields changed`;
  }
  return null;
}

/** An entity class's instance fields, from one detached instance; null for other classes. */
function instanceFields(C) {
  if (typeof C.prototype?.bindToEntitySlot !== 'function') return null;
  try {
    // A page instance: it builds the fields, writes no shared memory, joins no pool.
    // No config and no worker: the realm keeps the ones its entities share (E-167). The engine's own fields are left
    // out: how many component fields a probe declares depends on whether its class is registered (E-164b), and the
    // new version never is.
    const probe = new C(0, undefined, null, { page: true });
    return Object.keys(probe).filter((key) => !ENGINE_INSTANCE_KEYS.has(key)).sort().join(',');
  } catch {
    return 'unbuildable';
  }
}

/** Why a non-class export cannot be swapped (other modules keep its old binding), or null. */
function exportChange(name, a, b) {
  if (a === b) return null;
  if (typeof a !== typeof b) return `export ${name} changed`;
  if (typeof a === 'function') {
    return Function.prototype.toString.call(a) === Function.prototype.toString.call(b)
      ? null
      : `export ${name} is not a class and changed`;
  }
  if (typeof a === 'object' && a !== null && b !== null) {
    return shapeOf(a) === shapeOf(b) ? null : `export ${name} is not a class and changed`;
  }
  return `export ${name} changed`;
}

/** Copy `fresh`'s code onto `old`, and make `fresh` an alias of `old`. */
export function patchClass(old, fresh) {
  // Methods and accessors: the new version's code replaces the running class's, members named like a component
  // included (registration leaves those in place). The engine's own keys stay: its flags, and the accessors it made
  // (an entity's component getters, a component's field accessors), which the new version, never registered or
  // initialized, lacks or has only from the probe that listed its fields (N-90).
  const op = old.prototype;
  const fp = fresh.prototype;
  for (const key of Reflect.ownKeys(fp)) {
    if (ENGINE_PROTO_KEYS.has(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(fp, key);
    if (isEngineAccessor(descriptor)) continue;
    Object.defineProperty(op, key, descriptor);
  }
  for (const key of Reflect.ownKeys(op)) {
    if (ENGINE_PROTO_KEYS.has(key) || hasOwn(fp, key)) continue;
    if (isEngineAccessor(Object.getOwnPropertyDescriptor(op, key))) continue;
    delete op[key];
  }

  // The class's own statics (methods, values), except what the engine owns or built from.
  for (const key of Reflect.ownKeys(fresh)) {
    if (typeof key === 'string' && (ENGINE_STATICS.has(key) || SHAPE_STATICS.includes(key))) continue;
    if (key === Symbol.hasInstance) continue;
    Object.defineProperty(old, key, Object.getOwnPropertyDescriptor(fresh, key));
  }
  // E-528: a static hook the new version no longer has (it moved to a method) leaves the running class, or it would
  // keep winning over the method.
  for (const hook of ENTITY_HOOKS) {
    if (hasOwn(old, hook.name) && !hasOwn(fresh, hook.name)) delete old[hook.name];
  }

  // The new class stands for the running one.
  for (const key of Reflect.ownKeys(old)) {
    if (key === 'prototype' || key === 'length' || key === 'name') continue;
    if (typeof key === 'string' && !ENGINE_STATICS.has(key) && hasOwn(fresh, key)) continue;
    Object.defineProperty(fresh, key, Object.getOwnPropertyDescriptor(old, key));
  }
  Object.defineProperty(fresh, Symbol.hasInstance, {
    configurable: true,
    value: (value) => value instanceof old,
  });
}

/**
 * Swap a module: pair its classes, check nothing the engine built from changed,
 * then patch every pair. Nothing is patched when the answer is a reload.
 * @param {object} oldNs the module as the game loaded it
 * @param {object} freshNs its new version
 * @returns {{ swapped: string[], reload: string|null }}
 */
export function swapModule(oldNs, freshNs) {
  for (const name of new Set([...Object.keys(oldNs), ...Object.keys(freshNs)])) {
    if (!(name in oldNs)) return { swapped: [], reload: `export ${name} was added` };
    if (!(name in freshNs)) return { swapped: [], reload: `export ${name} was removed` };
    if (isClass(oldNs[name]) && isClass(freshNs[name])) continue;
    const why = exportChange(name, oldNs[name], freshNs[name]);
    if (why) return { swapped: [], reload: why };
  }
  const pairs = pairClasses(oldNs, freshNs);
  for (const [old, fresh] of pairs) {
    const why = shapeChange(old, fresh);
    if (why) return { swapped: [], reload: why };
  }
  const swapped = [];
  let fsm = null;
  for (const [old, fresh] of pairs) {
    patchClass(old, fresh);
    swapped.push(old.name);
    fsm ??= linkedFsm(old);
  }
  // An FSM reads its states' hooks from arrays it filled when it linked (fsm.js): without this the patched states'
  // old onUpdate, onEnter and onExit would keep running.
  if (fsm) fsm._refreshStateHooks();
  return { swapped, reload: null };
}

/** The FSM class itself, or the FSM a state class is linked to; null for other classes. */
function linkedFsm(C) {
  if (typeof C._refreshStateHooks === 'function') return C;
  const link = Object.getOwnPropertyDescriptor(C, 'fsm');
  return link && typeof link.value?._refreshStateHooks === 'function' ? link.value : null;
}
