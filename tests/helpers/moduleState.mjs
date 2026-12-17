// N-666 (the outside review's F5): the engine's module state, seen from outside. A worker kept for the next scene
// (GameEngine keepWorkers) and the page keep their realms, so whatever a module holds at its top level (a `let`, a Map,
// a class's static) outlives the scene unless the module's reset (onSceneReset, sceneReset.js) puts it back. This helper
// loads every module of an engine realm into the test's realm, as the harness loads a worker, and reads each module's
// top-level bindings through V8's inspector (the scopes of its functions), private `let`s included.
//
// - snapshot(): every module's own bindings and every class's statics, as comparable signatures, a few levels deep.
// - perturb(): puts a marker in every piece of state a reset must put back: the statics and the containers from here,
//   the `let`s from inside the module (a breakpoint on its functions: the first time its code runs in the reset).
//
// Only the test uses it (sceneResetComplete.test.js, sceneResetCycle.test.js).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from 'node:inspector';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** src files that are no module of a realm a scene change keeps (workerPool.js KEPT_WORKER_SCRIPTS, and the page's). */
export const NOT_KEPT_REALMS = {
  'src/box2d/box2dWasm.js': "Emscripten's glue: the physics worker's, which a scene change does not keep",
  'src/box2d/physicsWorker.js': "the physics worker's entry",
  'src/box2d/physicsHost.js': 'a module only the physics worker imports',
  'src/box2d/weedjsPost.js': 'a module only the physics worker imports',
  'src/box2d/physicsApi.js': 'a module only the physics worker imports',
  'src/workers/audioMixerProcessor.js': "the audio worklet's module, in the worklet's own realm",
  'src/workers/isolationServiceWorker.js': "the service worker's script, in its own realm",
  'src/workers/atlasWorker.js': 'the atlas worker, ended when the atlas is built',
  'src/workers/tilemapWorker.js': 'the tilemap worker, ended when the tilemaps are built',
  'src/workers/customWorkerHost.js': "a game's custom worker, which a scene change does not keep",
};

/** Every src module of a kept realm (not vendor, not debug), as 'src/…' paths. */
export function engineModuleFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== 'vendor' && name !== 'debug') walk(path);
      } else if (name.endsWith('.js')) {
        const file = relative(ROOT, path).split('\\').join('/');
        if (!(file in NOT_KEPT_REALMS)) out.push(file);
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out.sort();
}

/**
 * Import every engine module into this realm: first the kept workers' entry modules, as a worker realm runs them (each
 * puts its instance on `self`), then the rest. Returns the namespaces by file.
 */
export async function loadEngineModules() {
  for (const [file, key] of [['spatialWorker.js', 'spatialWorker'], ['logicWorker.js', 'logicWorker'],
    ['miscWorker.js', 'miscWorker'], ['preRenderWorker.js', 'preRenderWorker'], ['lightingWorker.js', 'lightingWorker'], ['pixiWorker.js', 'pixiRenderer']]) {
    await loadWorker(file, key);
  }
  const namespaces = new Map();
  for (const file of engineModuleFiles()) {
    namespaces.set(file, await quietly(() => import(pathToFileURL(join(ROOT, file)).href)));
  }
  return namespaces;
}

const IDENT = /^[A-Za-z_$][\w$]*/;
/** A constant's name (UPPER_CASE, `_` first or not): what it names is not reassigned. */
const UPPER = /^_*[A-Z][A-Z0-9_]*$/;

/** The names a module imports: they are another module's bindings. */
function importedNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/(?:^|\n)\s*import\s+([^'";]*?)\s+from\s+['"][^'"]+['"]/g)) {
    const clause = m[1];
    const star = clause.match(/\*\s+as\s+([\w$]+)/);
    if (star) names.add(star[1]);
    const braces = clause.match(/\{([^}]*)\}/s);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const p = part.trim();
        if (p) names.add(p.split(/\s+as\s+/).pop().trim());
      }
    }
    const def = clause.replace(/\{[^}]*\}/s, '').replace(/\*\s+as\s+[\w$]+/, '').split(',')[0].trim();
    if (def) names.add(def);
  }
  return names;
}

/**
 * The names a module declares with `let` or `var` at its top level (column 0, as Prettier writes them), or, for a
 * classic script in an IIFE, at the IIFE's top level (two spaces): the bindings its code can reassign. A `const` binding
 * is not reassigned; what it holds is seen as a container. A `var` named in capitals is a constant too: the box2d
 * modules (classic scripts until CR-39) declare theirs with `var`, as an IIFE's are.
 */
function mutableNames(src, iife) {
  const names = new Set();
  const head = iife ? /^ {2}(let|var)\s+/gm : /^(?:export\s+)?(let|var)\s+/gm;
  for (const m of src.matchAll(head)) {
    let depth = 0;
    let start = m.index + m[0].length;
    let i = start;
    const parts = [];
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "'" || c === '"' || c === '`') {
        const q = c;
        for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++;
      } else if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0 && (c === ',' || c === ';' || c === '\n')) {
        parts.push(src.slice(start, i));
        start = i + 1;
        if (c !== ',') break;
      }
    }
    for (const part of parts) {
      const name = part.trim().match(IDENT);
      if (name && !((iife || m[1] === 'var') && UPPER.test(name[0]))) names.add(name[0]);
    }
  }
  return names;
}

/** A callable stand-in for an object a reset must replace: any read, call or write on it works and changes nothing. */
function makeMarker() {
  const marker = new Proxy(function sceneResetMarker() {}, {
    get: (target, key) => (key === Symbol.toPrimitive ? () => NaN : key === 'then' ? undefined : marker),
    apply: () => marker,
    construct: () => marker,
    set: () => true,
    defineProperty: () => true,
    deleteProperty: () => true,
    has: () => false,
  });
  return marker;
}

const MARKER = makeMarker();
const GROUP = 'moduleState';
const MARKER_KEY = Symbol('sceneResetMarker');
const MARKER_OBJECT = { sceneResetMarker: true };

function isTypedArray(v) {
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

function plainOrInstance(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !isTypedArray(v) && !(v instanceof Map) &&
    !(v instanceof Set) && !(v instanceof WeakMap) && !(v instanceof WeakSet) && !(v instanceof Promise);
}

export class ModuleStateProbe {
  /** @param {Map<string, object>} namespaces what loadEngineModules returned */
  constructor(namespaces) {
    this.session = new Session();
    this.session.connect();
    /** @type {Map<string, string>} scriptId → file */
    this._fileOfScript = new Map();
    this.session.on('Debugger.scriptParsed', ({ params }) => {
      if (params.url.startsWith('file:')) {
        this._fileOfScript.set(params.scriptId, relative(ROOT, fileURLToPath(params.url)).split('\\').join('/'));
      }
    });
    this._post('Debugger.enable');
    this._post('Debugger.disable');
    this.files = [...namespaces.keys()];
    /** @type {Map<string, Function[]>} the functions each file defines that are reachable from outside it */
    this.functions = new Map(this.files.map((f) => [f, []]));
    this._collectFunctions(namespaces);
    /**
     * Each module's state scope, found through one of its functions (V8 copies a scope's values when it is read: it is
     * read again each time).
     * @type {Map<string, { fn: Function, kind: 'module'|'closure', mutable: Set<string>, imported: Set<string> }>}
     */
    this.modules = new Map();
    for (const file of this.files) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      for (const fn of this.functions.get(file)) {
        const scope = this._stateScope(fn);
        if (scope === null) continue;
        this.modules.set(file, { fn, kind: scope.kind, mutable: mutableNames(src, scope.kind === 'closure'), imported: importedNames(src) });
        break;
      }
    }
    /** @type {Map<string, Array<{ name: string, C: Function }>>} the classes each file defines */
    this._classes = new Map();
    for (const file of this.files) {
      const out = [];
      for (const b of this.bindings(file)) {
        const C = b.value;
        if (out.some((c) => c.C === C)) continue; // one class under two names: once
        if (typeof C === 'function' && C.prototype && /^class[\s{]/.test(Function.prototype.toString.call(C)) && this.fileOf(C) === file) {
          out.push({ name: b.name, C });
        }
      }
      this._classes.set(file, out);
    }
    this._release();
  }

  _release() {
    this._post('Runtime.releaseObjectGroup', { objectGroup: GROUP });
  }

  _post(method, params = {}) {
    let result;
    let error;
    this.session.post(method, params, (e, r) => {
      error = e;
      result = r;
    });
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  }

  _remote(value) {
    globalThis.__moduleStateProbe = value;
    const { result } = this._post('Runtime.evaluate', { expression: 'globalThis.__moduleStateProbe', objectGroup: GROUP });
    globalThis.__moduleStateProbe = undefined;
    return result;
  }

  _pull(remote) {
    if (remote.type === 'undefined') return undefined;
    if ('unserializableValue' in remote) {
      const u = remote.unserializableValue;
      return remote.type === 'bigint' ? BigInt(u.slice(0, -1)) : Number(u);
    }
    if (!remote.objectId) return remote.value;
    this._post('Runtime.callFunctionOn', {
      objectId: remote.objectId,
      functionDeclaration: 'function () { globalThis.__moduleStateProbe = this; }',
    });
    const value = globalThis.__moduleStateProbe;
    globalThis.__moduleStateProbe = undefined;
    return value;
  }

  _internal(fn) {
    const { internalProperties = [] } = this._post('Runtime.getProperties', { objectId: this._remote(fn).objectId, ownProperties: true });
    const location = internalProperties.find((p) => p.name === '[[FunctionLocation]]');
    const scopes = internalProperties.find((p) => p.name === '[[Scopes]]');
    return { location: location ? location.value.value : null, scopes: scopes ? scopes.value : null };
  }

  /** The file a function is defined in, or null. */
  fileOf(fn) {
    const { location } = this._internal(fn);
    return location ? this._fileOfScript.get(location.scriptId) || null : null;
  }

  _collectFunctions(namespaces) {
    const seen = new Set();
    const add = (fn) => {
      if (typeof fn !== 'function' || seen.has(fn)) return;
      seen.add(fn);
      const file = this.fileOf(fn);
      if (file !== null && this.functions.has(file)) this.functions.get(file).push(fn);
      // A class's methods and accessors, static and not: functions of its file the reset may run first.
      for (const holder of [fn, fn.prototype]) {
        if (!holder || (holder === fn.prototype && Object.getPrototypeOf(holder) === Object.prototype && !Object.getOwnPropertyNames(holder).length)) continue;
        for (const key of Object.getOwnPropertyNames(holder)) {
          if (key === 'prototype' || key === 'constructor' || key === 'caller' || key === 'arguments') continue;
          const d = Object.getOwnPropertyDescriptor(holder, key);
          if (typeof d.value === 'function' && !seen.has(d.value)) add(d.value);
          if (d.get) add(d.get);
          if (d.set) add(d.set);
        }
      }
    };
    const fromObject = (o) => {
      if (!o || typeof o !== 'object') return;
      for (const key of Object.keys(o)) {
        const d = Object.getOwnPropertyDescriptor(o, key);
        if (d && typeof d.value === 'function') add(d.value);
      }
    };
    for (const ns of namespaces.values()) {
      for (const key of Object.keys(ns)) {
        const v = ns[key];
        if (typeof v === 'function') add(v);
        else fromObject(v);
      }
    }
    // What a module puts on the realm's global: a worker's instance (its class), a classic script's API object.
    for (const key of Object.keys(globalThis)) {
      const v = globalThis[key];
      if (typeof v === 'function') add(v);
      else if (v && typeof v === 'object') {
        fromObject(v);
        if (typeof v.constructor === 'function' && v.constructor !== Object) add(v.constructor);
      }
    }
    for (const key of Object.keys(globalThis.self || {})) {
      const v = globalThis.self[key];
      if (v && typeof v === 'object' && typeof v.constructor === 'function') add(v.constructor);
    }
    // The resets the modules registered (sceneReset.js): code of their modules, which a reset runs first.
    const sceneReset = namespaces.get('src/util/sceneReset.js');
    const scope = sceneReset ? this._stateScope(sceneReset.onSceneReset) : null;
    if (scope !== null) {
      for (const v of this._post('Runtime.getProperties', { objectId: scope.scope, ownProperties: true }).result) {
        if (v.name === 'resets' && v.value) for (const fn of this._pull(v.value)) add(fn);
      }
    }
  }

  /** The scope a function's module keeps its top-level state in: its module scope, or a classic IIFE's closure. */
  _stateScope(fn) {
    const { scopes } = this._internal(fn);
    if (!scopes) return null;
    const list = this._post('Runtime.getProperties', { objectId: scopes.objectId, ownProperties: true }).result;
    const kinds = list.map((s) => s.value && s.value.description);
    const m = kinds.indexOf('Module');
    if (m < 0) {
      // A classic script's IIFE in a module with no binding of its own: V8 makes no module scope, and the IIFE's
      // closure, the outermost, holds the state.
      let c = -1;
      for (let i = 0; i < kinds.length; i++) if (/^Closure/.test(kinds[i])) c = i;
      return c >= 0 ? { scope: list[c].value.objectId, kind: 'closure' } : null;
    }
    // A classic script's IIFE: its closure, the one right inside the module scope, holds its state; the module scope
    // itself is empty.
    const own = this._post('Runtime.getProperties', { objectId: list[m].value.objectId, ownProperties: true }).result;
    if (own.length === 0 && m > 0 && /^Closure/.test(kinds[m - 1])) return { scope: list[m - 1].value.objectId, kind: 'closure' };
    return { scope: list[m].value.objectId, kind: 'module' };
  }

  /**
   * A module's own top-level bindings (no imports), read now.
   * @returns {Array<{ name: string, value: any, mutable: boolean }>}
   */
  bindings(file) {
    const mod = this.modules.get(file);
    if (!mod) return [];
    const out = [];
    for (const v of this._post('Runtime.getProperties', { objectId: this._stateScope(mod.fn).scope, ownProperties: true }).result) {
      if (mod.imported.has(v.name) || !v.value) continue;
      out.push({ name: v.name, value: this._pull(v.value), mutable: mod.mutable.has(v.name) });
    }
    return out;
  }

  /** The classes a file defines (its top-level bindings that are classes of that file). */
  classes(file) {
    return this._classes.get(file) || [];
  }

  /**
   * Every module's state as signatures: `file name` for a binding, `file Class.key` for a class's static (its own
   * enumerable data properties: the fields and what code assigned, not its methods).
   * @returns {Map<string, string>}
   */
  snapshot() {
    const out = new Map();
    for (const file of this.files) {
      const classes = new Set();
      for (const { name, C } of this.classes(file)) {
        classes.add(C);
        for (const key of staticKeys(C)) out.set(`${file} ${name}.${key}`, signature(C[key], 2));
        for (const key of prototypeKeys(C)) out.set(`${file} ${name}.prototype.${key}`, signature(C.prototype[key], 2));
      }
      for (const b of this.bindings(file)) {
        if (classes.has(b.value)) continue;
        if (typeof b.value === 'function' && !b.mutable) continue; // a function declaration: code, not state
        out.set(`${file} ${b.name}`, signature(b.value, 3));
      }
      this._release();
    }
    return out;
  }

  /**
   * Run `reset` with a marker in every piece of state it must put back, and say what it did not put back.
   * Markers: a class's static (not a constant: an UPPER_CASE name, a frozen value, a function) and a `let` are replaced by
   * a marked value of their kind (a copy of a container with one entry more, a typed array with another first element,
   * an object with every field changed, another number…), so a reset that assigns them and one that clears them in place
   * both pass; a `const` container (Map, Set, WeakMap, WeakSet; an Array or plain object empty at load) gets an entry
   * where it is. The statics are marked from here; the `let`s from inside their module, the first time its code runs in
   * the reset (a breakpoint on its functions), so a reset that only another module's code runs counts too.
   * @param {() => (void|Promise<void>)} reset
   * @param {(key: string) => boolean} kept whether a key ('file name' or 'file Class.key') is meant to survive
   * @returns {Promise<{ stale: Array<{ id: string, fresh: string, now: string }>, neverRan: string[] }>} what the reset
   *   did not put back as a fresh realm has it; the `let`s of modules whose code never ran in it
   */
  async perturb(reset, kept) {
    const checks = [];
    const lets = new Map();
    for (const file of this.files) {
      const classes = new Set();
      for (const { name, C } of this.classes(file)) {
        classes.add(C);
        for (const key of staticKeys(C)) {
          const id = `${file} ${name}.${key}`;
          const before = C[key];
          if (UPPER.test(key) || typeof before === 'function' || (before !== null && typeof before === 'object' && Object.isFrozen(before)) || kept(id)) continue;
          checks.push({ id, fresh: signature(before, 2), read: () => C[key] });
          C[key] = markedCopy(before);
        }
        // What code put on the class's prototype, for every instance to read (a field's default, a realm's binding).
        const proto = C.prototype;
        for (const key of prototypeKeys(C)) {
          const id = `${file} ${name}.prototype.${key}`;
          const before = proto[key];
          if (UPPER.test(key) || (before !== null && typeof before === 'object' && Object.isFrozen(before)) || kept(id)) continue;
          checks.push({ id, fresh: signature(before, 2), read: () => proto[key] });
          proto[key] = markedCopy(before);
        }
      }
      for (const b of this.bindings(file)) {
        const id = `${file} ${b.name}`;
        if (classes.has(b.value) || kept(id)) continue;
        if (b.mutable) {
          if (!lets.has(file)) lets.set(file, []);
          lets.get(file).push({ name: b.name, fresh: signature(b.value, 2), value: markedCopy(b.value) });
        } else if (b.value instanceof WeakMap || b.value instanceof WeakSet ||
          // A container empty at load is filled as the realm runs; a full one is a table its module built.
          ((b.value instanceof Map || b.value instanceof Set) && b.value.size === 0) ||
          (Array.isArray(b.value) && !Object.isFrozen(b.value) && b.value.length === 0) ||
          (plainOrInstance(b.value) && !Object.isFrozen(b.value) && Object.getPrototypeOf(b.value) === Object.prototype && Object.keys(b.value).length === 0)) {
          checks.push({ id, fresh: signature(b.value, 2), read: () => this._read(file, b.name) });
          markInPlace(b.value);
        }
      }
    }

    // The `let`s: a breakpoint on every function of their module; the first hit marks them all, from that frame.
    const marked = new Set();
    const breakpoints = new Map();
    this._post('Debugger.enable');
    for (const file of lets.keys()) {
      const ids = [];
      for (const fn of this.functions.get(file)) {
        const { location } = this._internal(fn);
        if (!location) continue;
        try {
          ids.push(this._post('Debugger.setBreakpoint', { location }).breakpointId);
        } catch {
          // Two functions at one location (a class and its constructor): one breakpoint does.
        }
      }
      breakpoints.set(file, ids);
    }
    const markerIds = new Map();
    for (const [file, list] of lets) {
      for (const l of list) {
        const remote = this._remote(l.value);
        markerIds.set(`${file} ${l.name}`, remote.objectId ? { objectId: remote.objectId } : argumentOf(l.value));
      }
    }
    const errors = [];
    const onPaused = ({ params }) => {
      try {
        const frame = params.callFrames[0];
        const file = this._fileOfScript.get(frame.location.scriptId);
        if (file && lets.has(file) && !marked.has(file)) {
          marked.add(file);
          const kind = this.modules.get(file).kind;
          const chain = frame.scopeChain;
          // The module's scope, or a classic IIFE's closure: the outermost closure.
          let at = chain.findIndex((s) => s.type === 'module');
          if (kind === 'closure') at = chain.map((s) => s.type).lastIndexOf('closure');
          for (const l of lets.get(file)) {
            this._post('Debugger.setVariableValue', {
              scopeNumber: at, variableName: l.name, newValue: markerIds.get(`${file} ${l.name}`), callFrameId: frame.callFrameId,
            });
            checks.push({ id: `${file} ${l.name}`, fresh: l.fresh, read: () => this._read(file, l.name) });
          }
          for (const id of breakpoints.get(file)) this._post('Debugger.removeBreakpoint', { breakpointId: id });
          breakpoints.set(file, []);
        }
      } catch (e) {
        errors.push(e);
      } finally {
        this._post('Debugger.resume');
      }
    };
    this.session.on('Debugger.paused', onPaused);
    try {
      await reset();
    } finally {
      this.session.off('Debugger.paused', onPaused);
      for (const ids of breakpoints.values()) for (const id of ids) this._post('Debugger.removeBreakpoint', { breakpointId: id });
      this._post('Debugger.disable');
    }
    if (errors.length) throw errors[0];
    const stale = [];
    for (const c of checks) {
      const now = signature(c.read(), 2);
      if (now !== c.fresh) stale.push({ id: c.id, fresh: c.fresh, now });
    }
    this._release();
    const neverRan = [];
    for (const [file, list] of lets) if (!marked.has(file)) for (const l of list) neverRan.push(`${file} ${l.name}`);
    return { stale, neverRan };
  }

  _read(file, name) {
    for (const v of this._post('Runtime.getProperties', { objectId: this._stateScope(this.modules.get(file).fn).scope, ownProperties: true }).result) {
      if (v.name === name) return v.value ? this._pull(v.value) : undefined;
    }
    return undefined;
  }

  close() {
    this.session.disconnect();
  }
}

/** A class's own enumerable data properties (its static fields and what code assigned on it), not its methods. */
function staticKeys(C) {
  const out = [];
  for (const key of Object.keys(C)) {
    const d = Object.getOwnPropertyDescriptor(C, key);
    if (d && 'value' in d) out.push(key);
  }
  return out;
}

/** A class's prototype's own enumerable data properties that hold no function: what code assigned there, not methods. */
function prototypeKeys(C) {
  const proto = C.prototype;
  const out = [];
  if (!proto) return out;
  for (const key of Object.keys(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (d && 'value' in d && typeof d.value !== 'function') out.push(key);
  }
  return out;
}

/** Put a marker into a `const` container where it is (a `const` is not reassigned: a reset clears it in place). */
function markInPlace(v) {
  if (v instanceof Map) v.set(MARKER_KEY, MARKER);
  else if (v instanceof WeakMap) v.set(MARKER_OBJECT, MARKER);
  else if (v instanceof Set) v.add(MARKER);
  else if (v instanceof WeakSet) v.add(MARKER_OBJECT);
  else if (Array.isArray(v)) v.push(MARKER);
  else v[MARKER_KEY] = MARKER;
}

/** A primitive no reset would make in place of `v`. */
function markedPrimitive(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v + 0.5 : 0.5;
  if (typeof v === 'boolean') return !v;
  if (typeof v === 'string') return `${v}~sceneResetMarker`;
  if (typeof v === 'bigint') return v + 1n;
  return MARKER;
}

/**
 * What replaces a static or a `let` while the reset runs: a value of its kind that no reset makes, so that a reset that
 * assigns the load value and one that clears or rewrites the value in place both put it back as it was.
 */
function markedCopy(v) {
  if (v === null || v === undefined || typeof v === 'function') return MARKER;
  if (typeof v !== 'object') return markedPrimitive(v);
  if (isTypedArray(v)) {
    // A short one's content is part of its signature: another first element. A long one's is not: one element more.
    if (v.length === 0 || v.length > TYPED_HASH_MAX) return new v.constructor(v.length + 1);
    const copy = v.slice();
    copy[0] = typeof copy[0] === 'bigint' ? (copy[0] === 1n ? 2n : 1n) : copy[0] === 1 ? 2 : 1;
    return copy;
  }
  if (Array.isArray(v)) return [...v, MARKER];
  if (v instanceof Map) return new Map([...v, [MARKER_KEY, MARKER]]);
  if (v instanceof Set) return new Set([...v, MARKER]);
  if (v instanceof WeakMap) return new WeakMap([[MARKER_OBJECT, MARKER]]);
  if (v instanceof WeakSet) return new WeakSet([MARKER_OBJECT]);
  const proto = Object.getPrototypeOf(v);
  if (proto === Object.prototype || proto === null) {
    const copy = Object.create(proto);
    const keys = Object.keys(v);
    for (const k of keys) copy[k] = markedPrimitive(v[k] !== null && typeof v[k] === 'object' ? null : v[k]);
    if (keys.length === 0) copy[MARKER_KEY] = MARKER;
    return copy;
  }
  return MARKER;
}

function argumentOf(v) {
  if (typeof v === 'number' && !Number.isFinite(v)) return { unserializableValue: String(v) };
  if (typeof v === 'bigint') return { unserializableValue: `${v}n` };
  return { value: v };
}

/** A short, stable hash of a function's text: two functions with the same code compare equal. */
function textHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const ROW_CAP = 24;
/** Typed arrays up to this length are compared by their content too (a hash). */
const TYPED_HASH_MAX = 4096;

function typedHash(v) {
  let h = 0x811c9dc5;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    h = Math.imul(h ^ (typeof x === 'bigint' ? Number(x & 0xffffffffn) : Math.fround(x) * 4096 | 0), 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * A value as a string two snapshots can compare, `depth` levels deep: null and undefined alike ('unset'); a function by
 * its code; a typed array by its kind and length (and its elements, up to 16); a container by its size and its first
 * entries; an object by its keys and their values.
 * @param {any} v
 * @param {number} depth
 */
export function signature(v, depth, seen = new Set()) {
  if (v === null || v === undefined) return 'unset';
  switch (typeof v) {
    case 'number': return Object.is(v, -0) ? '-0' : String(v);
    case 'string': return JSON.stringify(v.length > 120 ? `${v.slice(0, 120)}…${v.length}` : v);
    case 'boolean': return String(v);
    case 'bigint': return `${v}n`;
    case 'symbol': return v.toString();
    case 'function': return `fn ${v.name}#${textHash(Function.prototype.toString.call(v))}`;
    default: break;
  }
  if (seen.has(v)) return 'cycle';
  seen.add(v);
  try {
    if (isTypedArray(v)) {
      const shared = typeof SharedArrayBuffer !== 'undefined' && v.buffer instanceof SharedArrayBuffer ? ' shared' : '';
      if (v.length <= 16) return `${v.constructor.name}(${v.length})${shared}[${Array.from(v, (x) => signature(x, 0)).join(',')}]`;
      return `${v.constructor.name}(${v.length})${shared}${v.length <= TYPED_HASH_MAX ? `#${typedHash(v)}` : ''}`;
    }
    if (v instanceof ArrayBuffer) return `ArrayBuffer(${v.byteLength})`;
    if (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer) return `SharedArrayBuffer(${v.byteLength})`;
    if (v instanceof DataView) return `DataView(${v.byteLength})`;
    if (v instanceof WeakMap) return `WeakMap${v.has(MARKER_OBJECT) ? ' marked' : ''}`;
    if (v instanceof WeakSet) return `WeakSet${v.has(MARKER_OBJECT) ? ' marked' : ''}`;
    if (v instanceof Promise) return 'Promise';
    if (v instanceof RegExp) return String(v);
    if (typeof WebAssembly !== 'undefined' && v instanceof WebAssembly.Memory) return `Memory(${v.buffer.byteLength})`;
    if (typeof URLSearchParams !== 'undefined' && v instanceof URLSearchParams) return `URLSearchParams(${v})`;
    if (Array.isArray(v)) {
      if (depth <= 0) return `Array(${v.length})`;
      const head = v.slice(0, ROW_CAP).map((x) => signature(x, depth - 1, seen));
      return `[${v.length}: ${head.join(', ')}]`;
    }
    if (v instanceof Map) {
      if (depth <= 0) return `Map(${v.size})`;
      const head = [];
      for (const [k, x] of v) {
        if (head.length === ROW_CAP) break;
        head.push(`${signature(k, 0)} => ${signature(x, depth - 1, seen)}`);
      }
      return `Map(${v.size}){${head.join(', ')}}`;
    }
    if (v instanceof Set) {
      if (depth <= 0) return `Set(${v.size})`;
      const head = [];
      for (const x of v) {
        if (head.length === ROW_CAP) break;
        head.push(signature(x, depth - 1, seen));
      }
      return `Set(${v.size}){${head.join(', ')}}`;
    }
    const name = (Object.getPrototypeOf(v) === null ? 'null' : v.constructor && v.constructor.name) || 'Object';
    const keys = [...Object.keys(v), ...Object.getOwnPropertySymbols(v)];
    if (depth <= 0) return `${name}{${keys.length}}`;
    const head = [];
    for (const k of keys.slice(0, ROW_CAP + 8)) {
      let x;
      try {
        x = v[k];
      } catch {
        x = 'unreadable';
      }
      head.push(`${String(k)}: ${signature(x, depth - 1, seen)}`);
    }
    return `${name}{${head.join(', ')}}`;
  } finally {
    seen.delete(v);
  }
}
