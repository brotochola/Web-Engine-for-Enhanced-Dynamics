// N-666 (the outside review's F5): the engine's module state of one scene, reset where it is declared. A worker kept for
// the next scene (GameEngine keepWorkers) and the page keep their realms, so whatever a module holds for a scene (a
// binding, a class's static, a cache) outlives it unless its module puts it back. Each module that holds some registers
// its reset here, once, beside that state; resetEngineModules (engineModuleReset.js) runs them when a scene ends, on the
// page and in each kept worker. tests/node/sceneResetComplete.test.js checks that every piece of module state is reset
// or named as kept on purpose.

/** @type {Array<() => void>} */
const resets = [];

/**
 * Register `reset`, which puts back what its module keeps for one scene as a realm that never ran a scene has it. Call
 * it once, at the module's top level, beside that state.
 * @param {() => void} reset
 */
export function onSceneReset(reset) {
  resets.push(reset);
}

/**
 * Every registered reset, the last registered first: a module's runs before those of the modules it imports (they
 * loaded, and registered, before it), so a reset may still use what it imports; and in one module, a reset registered
 * after onSceneResetStatics runs before that restore, with the scene's statics still in place.
 */
export function runSceneResets() {
  for (let i = resets.length - 1; i >= 0; i--) resets[i]();
}

/** A typed array that held only zeros at load: filled with zeros again, no copy kept. */
const ZEROS = { zeros: true };
/** A value with no content to put back: a primitive, null, a function, a frozen object, a WeakMap or a DataView. */
const NO_CONTENT = { none: true };
const NO_KEYS = Object.freeze([]);
/** A constant's name (UPPER_CASE, maybe after underscores): no scene's state. */
const CONSTANT_NAME = /^_*[A-Z][A-Z0-9_]*$/;

/**
 * Register the restore of a class's statics: each own static field takes back the value it had when the module loaded,
 * and a container in it (an array, a typed array, a Map, a Set, an object's fields) its content from then, in place: a
 * static a scene binds, counts or fills goes back to its load value without a list to forget it from (a constant, named
 * in UPPER_CASE, is left alone). Call it once, after the class (and after the statics its module assigns at load). The
 * copies are made here; the reset allocates nothing. A static assigned only later, by code (not declared on the class),
 * is not restored: declare it.
 * @param {Function} C
 * @param {string[]} [keep] statics the realm keeps on purpose from one scene to the next (each with its reason, there)
 */
export function onSceneResetStatics(C, keep = NO_KEYS) {
  const keys = [];
  const values = [];
  const contents = [];
  for (const key of Object.keys(C)) {
    const d = Object.getOwnPropertyDescriptor(C, key);
    if (!d || !('value' in d) || CONSTANT_NAME.test(key) || keep.includes(key)) continue;
    keys.push(key);
    values.push(d.value);
    contents.push(contentOf(d.value));
  }
  onSceneReset(() => {
    for (let i = 0; i < keys.length; i++) {
      const v = values[i];
      C[keys[i]] = v;
      if (contents[i] !== NO_CONTENT) putBack(v, contents[i]);
    }
  });
}

function isTypedArray(v) {
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

/** What putBack needs to restore `v`'s content as it is now. */
function contentOf(v) {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v) || v instanceof WeakMap || v instanceof WeakSet ||
    v instanceof DataView) return NO_CONTENT;
  if (isTypedArray(v)) {
    for (let i = 0; i < v.length; i++) if (v[i] != 0) return v.slice(); // eslint-disable-line eqeqeq -- 0 and 0n
    return ZEROS;
  }
  if (Array.isArray(v)) return v.slice();
  if (v instanceof Map) return v.size === 0 ? NO_KEYS : [...v];
  if (v instanceof Set) return v.size === 0 ? NO_KEYS : [...v];
  const fields = Object.keys(v);
  const values = fields.map((k) => v[k]);
  return { fields, values };
}

function putBack(v, content) {
  if (isTypedArray(v)) {
    if (content === ZEROS) v.fill(typeof v[0] === 'bigint' ? 0n : 0);
    else v.set(content);
  } else if (Array.isArray(v)) {
    v.length = content.length;
    for (let i = 0; i < content.length; i++) v[i] = content[i];
  } else if (v instanceof Map) {
    v.clear();
    for (let i = 0; i < content.length; i++) v.set(content[i][0], content[i][1]);
  } else if (v instanceof Set) {
    v.clear();
    for (let i = 0; i < content.length; i++) v.add(content[i]);
  } else {
    // An object's fields: those it had at load take their values back; one added since goes.
    for (const k in v) if (Object.hasOwn(v, k) && !content.fields.includes(k)) delete v[k];
    for (let i = 0; i < content.fields.length; i++) v[content.fields[i]] = content.values[i];
  }
}
