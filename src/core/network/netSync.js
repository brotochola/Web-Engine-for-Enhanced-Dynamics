// netSync.js: which classes the other players see (`static networkSync`), checked when the scene loads, and what a page's
// scene is made of, so two pages know they have the same one before a unit's index means the same on both.

import { nearestKey } from '../../util/configKeys.js';
import { onSceneReset } from '../../util/sceneReset.js';
import { componentSchemaFingerprint } from '../save/entitySaveSnapshot.js';
import { GameObject } from '../gameObject.js';

/** Whether the host's entities of this class are on the client too. */
export function isNetworkSynced(EntityClass) {
  return Boolean(EntityClass.networkSync);
}

function hint(name, names) {
  const nearest = nearestKey(name, names);
  return nearest ? ` Did you mean ${nearest}?` : ` It has: ${names.join(', ')}.`;
}

/**
 * A class's networkSync as [component class, its fields]; none for `true`. Throws on what is not a component of the
 * class, or a field of it.
 * @returns {[Function, string[]][]}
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
    if (!Array.isArray(fields)) throw new TypeError(`${at}.${name}: a list of field names, as { ${name}: ['hp'] }`);
    const known = Object.keys(Component.ARRAY_SCHEMA || {});
    for (const field of fields) {
      if (!known.includes(field)) throw new Error(`${at}.${name}: ${name} has no field ${field}.${hint(String(field), known)}`);
    }
    return [Component, fields];
  });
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
  const { tolerance, maxSpeed, players } = scene.config.network ?? {};
  const out = [
    ['the world', `${worldWidth} x ${worldHeight}, ${entityIdWidth}-bit ids`],
    ['config.network', `a tolerance of ${tolerance} px, a maxSpeed of ${maxSpeed} px a second, ${players} players at most`],
  ];
  for (const { class: EntityClass, count, startIndex, components } of scene.registeredClasses) {
    const parts = components.map((c) => `${c.name}:${componentSchemaFingerprint(c).toString(36)}`);
    const sync = networkSyncFields(EntityClass).map(([c, fields]) => `${c.name}(${fields.join(',')})`);
    out.push([EntityClass.name, `${count} from ${startIndex}; ${parts.join(' ')}; ${isNetworkSynced(EntityClass) ? `synced ${sync.join(' ')}` : 'not synced'}`]);
  }
  return out;
}

/** The first thing the two pages do not have the same, said to a person; '' when there is none. */
export function fingerprintDifference(host, client) {
  const said = (value) => (value === undefined ? 'nothing' : value);
  for (let i = 0; i < Math.max(host.length, client.length); i++) {
    const a = host[i] || [];
    const b = client[i] || [];
    if (a[0] !== b[0]) return `the host's class ${i - BEFORE_CLASSES + 1} is ${said(a[0])} and the client's ${said(b[0])}`;
    if (a[1] !== b[1]) return `${a[0]}: the host has ${said(a[1])}; the client, ${said(b[1])}`;
  }
  return '';
}

// --- The client's ticks ---

/** @type {Map<Function, { tick: PropertyDescriptor | undefined, tickAll: PropertyDescriptor | undefined }>} */
const hostTicks = new Map();

function put(target, name, descriptor) {
  if (descriptor) Object.defineProperty(target, name, descriptor);
  else delete target[name];
}

/**
 * On a client, the synced classes of `classes` run their clientTick() in place of tick(), or nothing: the host thinks for
 * them. A scene change gives the classes their ticks back, on the page and in every worker kept for the next scene.
 * @param {Function[]} classes
 * @param {boolean} client
 */
export function bindNetworkTicks(classes, client) {
  unbindNetworkTicks();
  if (!client) return;
  const plain = GameObject.prototype.tick;
  const synced = classes.filter((C) => C && isNetworkSynced(C));
  // Every class's own first: a subclass must not read its parent's as already bound.
  const ticks = synced.map((C) => (typeof C.prototype.clientTick === 'function' ? C.prototype.clientTick : plain));
  synced.forEach((C, i) => {
    hostTicks.set(C, {
      tick: Object.getOwnPropertyDescriptor(C.prototype, 'tick'),
      tickAll: Object.getOwnPropertyDescriptor(C, 'tickAll'),
    });
    Object.defineProperty(C.prototype, 'tick', { value: ticks[i], configurable: true, writable: true });
    Object.defineProperty(C, 'tickAll', { value: undefined, configurable: true, writable: true });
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
  for (const [EntityClass, was] of hostTicks) {
    if (typeof EntityClass !== 'function') continue; // sceneResetComplete.test.js's marker
    put(EntityClass.prototype, 'tick', was.tick);
    put(EntityClass, 'tickAll', was.tickAll);
    GameObject.networkPuppets.delete(EntityClass);
  }
  hostTicks.clear();
}
onSceneReset(unbindNetworkTicks);
