// netSync.js: which classes the other players see (`static networkSync`), checked when the scene loads, and what a page's
// scene is made of, so two pages know they have the same one before a unit's index means the same on both.

import { nearestKey } from '../../util/configKeys.js';
import { onSceneReset } from '../../util/sceneReset.js';
import { componentSchemaFingerprint } from '../save/entitySaveSnapshot.js';
import { GameObject } from '../gameObject.js';
import { SharedResource } from '../sharedResource.js';
import { Network } from './network.js';

/** Whether the host's entities of this class are on the client too. */
export function isNetworkSynced(EntityClass) {
  return Boolean(EntityClass.networkSync);
}

function hint(name, names) {
  const nearest = nearestKey(name, names);
  return nearest ? ` Did you mean ${nearest}?` : ` It has: ${names.join(', ')}.`;
}

const FIELD_OPTIONS = ['tolerance', 'smooth', 'width'];

/**
 * What a networkSync says of its fields, as [name, options]: a list of names, or an object of each one's options (or true).
 * @returns {[string, { tolerance?: number, smooth?: boolean | 'angle', width?: number }][]}
 */
function fieldsOf(fields, at, example) {
  if (Array.isArray(fields)) return fields.map((name) => [String(name), {}]);
  if (typeof fields !== 'object' || fields === null) throw new TypeError(`${at}: a list of field names or their options, as ${example}`);
  return Object.entries(fields).map(([name, options]) => {
    if (options === true) return [name, {}];
    if (typeof options !== 'object' || options === null) throw new TypeError(`${at}.${name}: true, or its options: { tolerance: 0.5 }`);
    for (const key of Object.keys(options)) {
      if (!FIELD_OPTIONS.includes(key)) throw new Error(`${at}.${name}: no option ${key}.${hint(key, FIELD_OPTIONS)}`);
    }
    const { tolerance = 0, smooth = false } = options;
    if (!(tolerance >= 0)) throw new RangeError(`${at}.${name}.tolerance: a number from 0, not ${tolerance}`);
    if (![false, true, 'angle'].includes(smooth)) throw new TypeError(`${at}.${name}.smooth: true, or 'angle' for radians that go round`);
    return [name, options];
  });
}

/**
 * A class's networkSync as [component class, its fields]; none for `true`. Throws on what is not a component of the
 * class, or a field of it.
 * @returns {[Function, { name: string, tolerance: number, smooth: boolean | 'angle' }[]][]}
 */
export function networkSyncFields(EntityClass) {
  const sync = EntityClass.networkSync;
  const at = `${EntityClass.name}.networkSync`;
  if (sync === true || !sync) return [];
  if (typeof sync !== 'object' || Array.isArray(sync)) {
    throw new TypeError(`${at}: true, or the fields of each component: { Health: ['hp'] }`);
  }
  const components = GameObject._collectComponents(EntityClass);
  return Object.entries(sync).map(([name, fields]) => {
    const Component = components.find((c) => c.name === name);
    if (!Component) throw new Error(`${at}: ${EntityClass.name} has no component ${name}.${hint(name, components.map((c) => c.name))}`);
    const schema = Component.ARRAY_SCHEMA || {};
    return [Component, fieldsOf(fields, `${at}.${name}`, `{ ${name}: ['hp'] }`).map(([field, { tolerance = 0, smooth = false }]) => {
      if (!(field in schema)) throw new Error(`${at}.${name}: ${name} has no field ${field}.${hint(field, Object.keys(schema))}`);
      const { type, length } = Component._schemaEntry(schema[field]);
      if (smooth && (length !== 1 || !(type === Float32Array || type === Float64Array))) {
        throw new TypeError(`${at}.${name}.${field}.smooth: for a field that is a Float32Array or a Float64Array`);
      }
      return { name: field, tolerance, smooth };
    })];
  });
}

/**
 * A SharedResource's networkSync: its fields that go, `width` the cells of a row in one that is a grid.
 * @param {Function} Resource
 * @param {object} schema the scene's
 * @returns {{ name: string, tolerance: number, width: number }[]}
 */
export function resourceSyncFields(Resource, schema) {
  const sync = Resource.networkSync;
  const at = `${Resource.name}.networkSync`;
  if (!sync) return [];
  if (sync === true) throw new TypeError(`${at}: which of its fields: { ${Object.keys(schema)[0]}: { width: 128 } }`);
  return fieldsOf(sync, at, `{ ${Object.keys(schema)[0]}: { width: 128 } }`).map(([name, { tolerance = 0, smooth = false, width = 0 }]) => {
    if (!(name in schema)) throw new Error(`${at}: ${Resource.name} has no field ${name}.${hint(name, Object.keys(schema))}`);
    if (smooth) throw new TypeError(`${at}.${name}.smooth: a component's fields may be smooth, not a SharedResource's`);
    if (!Number.isInteger(width) || width < 0) throw new RangeError(`${at}.${name}.width: the cells of a row, not ${width}`);
    return { name, tolerance, width };
  });
}

/** A class's fields that travel: its networkSync's, and who drives each one, which nobody has to say. */
function fieldsThatGo(EntityClass) {
  const fields = networkSyncFields(EntityClass).flatMap(([component, all]) => all.map((field) => ({ component, ...field })));
  const input = playerInputOf(EntityClass);
  if (input !== null && !fields.some((f) => f.component === input)) fields.push({ component: input, name: 'playerId', tolerance: 0, smooth: false });
  return fields;
}

/**
 * What travels of a scene besides where its units are, for netFields.js stripsOf: every synced class's fields and every
 * SharedResource's.
 * @param {{ startIndex: number, endIndex: number }[]} registered
 * @param {(info: any) => Function} classOf
 * @param {{ class: Function, schema: object }[]} resources
 */
export function syncedFields(registered, classOf, resources) {
  const classes = registered
    .map((info) => [info, classOf(info)])
    .filter(([info, C]) => C && isNetworkSynced(C) && info.endIndex > info.startIndex)
    .map(([{ startIndex, endIndex }, C]) => ({ startIndex, endIndex, fields: fieldsThatGo(C) }));
  return {
    classes: classes.filter((c) => c.fields.length > 0),
    resources: resources.map(({ class: resource, schema }) => ({ resource, fields: resourceSyncFields(resource, schema) })).filter((r) => r.fields.length > 0),
  };
}

/**
 * The index spans of the synced classes among `registered` ({ name, startIndex, endIndex }), neighbours as one.
 * @param {{ startIndex: number, endIndex: number }[]} registered
 * @param {(info: any) => Function} classOf
 * @param {(info: any) => boolean} [of] only the classes it says yes to: a span has one kind of them
 * @returns {Int32Array} [first, end) pairs
 */
export function syncedSpans(registered, classOf, of = () => true) {
  const spans = [];
  for (const info of registered) {
    const EntityClass = classOf(info);
    if (!EntityClass || !isNetworkSynced(EntityClass) || info.endIndex <= info.startIndex || !of(info)) continue;
    if (spans.length > 0 && spans[spans.length - 1] === info.startIndex) spans[spans.length - 1] = info.endIndex;
    else spans.push(info.startIndex, info.endIndex);
  }
  return Int32Array.from(spans);
}

/** The rows of sceneFingerprint before the classes'. */
const BEFORE_CLASSES = 2;

/**
 * What must be the same on both pages for an index to name the same unit and a packet's bytes the same place: the world,
 * the scale of what goes, and each class's name, place, pool, components and networkSync, in their order.
 * @param {import('../scene.js').Scene} scene
 * @returns {[string, string][]} [what, its value]
 */
export function sceneFingerprint(scene) {
  const { worldWidth, worldHeight, entityIdWidth } = scene._rawConfig || scene.config;
  const { tolerance, maxSpeed, players, predictOnClient = true } = scene.config.network ?? {};
  const out = [
    ['the world', `${worldWidth} x ${worldHeight}, ${entityIdWidth}-bit ids`],
    ['config.network', `a tolerance of ${tolerance} px, a maxSpeed of ${maxSpeed} px a second, ${players} players at most, predictOnClient ${predictOnClient}`],
  ];
  for (const { class: EntityClass, count, startIndex, components } of scene.registeredClasses) {
    const parts = components.map((c) => `${c.name}:${componentSchemaFingerprint(c).toString(36)}`);
    const sync = networkSyncFields(EntityClass).map(([c, fields]) => `${c.name}(${fields.map(sayField).join(',')})`);
    out.push([EntityClass.name, `${count} from ${startIndex}; ${parts.join(' ')}; ${isNetworkSynced(EntityClass) ? `synced ${sync.join(' ')}` : 'not synced'}`]);
  }
  for (const { class: Resource, name, schema } of SharedResource.parseRows(scene.constructor.sharedResources)) {
    const fields = resourceSyncFields(Resource, schema);
    if (fields.length > 0) out.push([name, `${JSON.stringify(SharedResource.serializeSchema(schema))}; synced ${fields.map(sayField).join(',')}`]);
  }
  return out;
}

const sayField = ({ name, tolerance, smooth = false }) => `${name}${tolerance > 0 ? ` within ${tolerance}` : ''}${smooth ? ' smooth' : ''}`;

/** The first thing the two pages do not have the same, said to a person; '' when there is none. */
export function fingerprintDifference(host, client) {
  const said = (value) => (value === undefined ? 'nothing' : value);
  for (let i = 0; i < Math.max(host.length, client.length); i++) {
    const a = host[i] || [];
    const b = client[i] || [];
    if (a[0] !== b[0]) return `the host's class or resource ${i - BEFORE_CLASSES + 1} is ${said(a[0])} and the client's ${said(b[0])}`;
    if (a[1] !== b[1]) return `${a[0]}: the host has ${said(a[1])}; the client, ${said(b[1])}`;
  }
  return '';
}

// --- The client's ticks ---

/** @type {Map<Function, { tick?: PropertyDescriptor, tickAll?: PropertyDescriptor, owner?: PropertyDescriptor, predicted: boolean }>} */
const hostTicks = new Map();

function put(target, name, descriptor) {
  if (descriptor) Object.defineProperty(target, name, descriptor);
  else delete target[name];
}

/** A class's PlayerInput, which says who drives each of its entities; null for a class without one. */
export function playerInputOf(EntityClass) {
  return GameObject._collectComponents(EntityClass).find((c) => c.name === 'PlayerInput') ?? null;
}

/**
 * Whether the entities of a class run their tick() on the page of the player who drives them too, at once (netPredict.js): those
 * with a PlayerInput, unless the scene says no (config.network.predictOnClient). Not with a RigidBody: a client has no physics, so
 * what a body does comes from the host.
 * @param {Function} EntityClass
 * @param {{ predictOnClient?: boolean }} network the scene's config.network
 */
export function isPredicted(EntityClass, network) {
  const bound = hostTicks.get(EntityClass);
  if (bound !== undefined) return bound.predicted; // as it was before its tick was taken out
  if (network.predictOnClient === false || !isNetworkSynced(EntityClass) || playerInputOf(EntityClass) === null) return false;
  if (GameObject._collectComponents(EntityClass).some((c) => c.name === 'RigidBody')) return false;
  return EntityClass.prototype.tick !== GameObject.prototype.tick || typeof EntityClass.tickAll === 'function';
}

/** On a client's logic0: whether entity i goes by itself there (netPredict.js Prediction.has). */
const NONE = () => false;
export const driven = { here: NONE };

/** A class's `one` (tick or clientTick), or its `all` (tickAll or clientTickAll) for one entity where it has no `one`. */
function tickOf(EntityClass, one, all, plain) {
  if (one !== plain || typeof all !== 'function') return one;
  const list = new Int32Array(1);
  return function tickOne(dtRatio) {
    list[0] = this.index;
    all.call(EntityClass, list, 1, dtRatio);
  };
}

/**
 * What a class ticks on a client: its clientTickAll or its clientTick, or nothing. Of a class that isPredicted, the entities that
 * this page's player drives run the host's, with its controls and at once (netPredict.js), one by one, and the others that.
 * @returns {{ tick: Function, tickAll: Function | undefined }}
 */
function clientTicks(EntityClass, plain, predicted) {
  const { tick, clientTick = plain } = EntityClass.prototype;
  const { tickAll, clientTickAll } = EntityClass;
  if (!predicted) {
    return { tick: clientTick, tickAll: clientTick === plain ? clientTickAll : undefined };
  }
  const own = tickOf(EntityClass, tick, tickAll, plain);
  const theirs = tickOf(EntityClass, clientTick, clientTickAll, plain);
  return {
    tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
      if (!driven.here(this.index)) {
        theirs.call(this, dtRatio, deltaTime, accumulatedTime, frameNumber);
        return;
      }
      Network._predicting = true;
      try {
        own.call(this, dtRatio, deltaTime, accumulatedTime, frameNumber);
      } finally {
        Network._predicting = false;
      }
    },
    tickAll: undefined,
  };
}

/**
 * On a client, the synced classes of `classes` run their clientTick() or clientTickAll() in place of tick() and tickAll(), or
 * nothing: the host thinks for them. A scene change gives the classes their ticks back, on the page and in every worker kept for the next scene.
 * @param {Function[]} classes
 * @param {{ predictOnClient?: boolean } | null} network a client's config.network; null on the host and on a page alone
 */
export function bindNetworkTicks(classes, network) {
  unbindNetworkTicks();
  if (network === null) return;
  const plain = GameObject.prototype.tick;
  const synced = classes.filter((C) => C && isNetworkSynced(C));
  // Every class's own first: a subclass must not read its parent's as already bound.
  const predicted = synced.map((C) => isPredicted(C, network));
  const ticks = synced.map((C, i) => clientTicks(C, plain, predicted[i]));
  synced.forEach((C, i) => {
    hostTicks.set(C, {
      tick: Object.getOwnPropertyDescriptor(C.prototype, 'tick'),
      tickAll: Object.getOwnPropertyDescriptor(C, 'tickAll'),
      owner: Object.getOwnPropertyDescriptor(C, 'forceProcessOnLogicWorker'),
      predicted: predicted[i],
    });
    // Those this page drives tick on logic0, which moves them where the host says besides.
    if (predicted[i]) Object.defineProperty(C, 'forceProcessOnLogicWorker', { value: 0, configurable: true, writable: true });
    Object.defineProperty(C.prototype, 'tick', { value: ticks[i].tick, configurable: true, writable: true });
    Object.defineProperty(C, 'tickAll', { value: ticks[i].tickAll, configurable: true, writable: true });
    GameObject.networkPuppets.add(C);
  });
}

/**
 * On a client, in each realm once the scene's create() is over there: the synced classes' entities are the host's from now on
 * (GameObject._puppetsClosed). Their places have no free list here: the host's says which is whose.
 */
export function closeNetworkPuppets() {
  for (const EntityClass of GameObject.networkPuppets) EntityClass.freeList = EntityClass.freeListTop = null;
  GameObject._puppetsClosed = true;
}

function unbindNetworkTicks() {
  driven.here = NONE;
  for (const [EntityClass, was] of hostTicks) {
    if (typeof EntityClass !== 'function') continue; // sceneResetComplete.test.js's marker
    put(EntityClass.prototype, 'tick', was.tick);
    put(EntityClass, 'tickAll', was.tickAll);
    put(EntityClass, 'forceProcessOnLogicWorker', was.owner);
    GameObject.networkPuppets.delete(EntityClass);
  }
  hostTicks.clear();
}
onSceneReset(unbindNetworkTicks);
