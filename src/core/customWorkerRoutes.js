// customWorkerRoutes.js — how `RoutingWorker.send(data, workerIndex)` reaches a game's own worker (DX-CUSTOMWORKER).
//
// The scene declares `static customWorkers = [[RoutingWorker, { count: 2 }]]`; each copy runs in a worker of its own
// (workers/customWorkerHost.js). Every thread that runs game code (the page, each logic worker, each custom worker
// copy) holds a MessagePort to every copy, and this module's routes say which port reaches which copy, by class name.
//
// The engine's choice of copy (no workerIndex): the copy with the fewest unfinished messages, counted in one small
// SharedArrayBuffer, an Int32 per copy. The sender adds 1 before it posts; the copy subtracts 1 when its onMessage
// returns. Ties go round robin: each sender scans from the copy after the one it chose last, and keeps the first copy
// with the fewest. A copy busy with a long message counts that one too, so it is skipped while idle ones exist.

import { MAX_CUSTOM } from '../util/frameClock.js';
import { onSceneReset } from '../util/sceneReset.js';

/** A send() to a custom worker travels as { msg, data }: its own name, read only where the host reads its ports. */
export const CUSTOM_SEND_ENVELOPE = 'weedCustomSend';

/** The options a `static customWorkers` row takes. */
const CUSTOM_WORKER_OPTIONS = Object.freeze(['count', 'fixedFps', 'noLimitFPS']);

/**
 * The copy that gets a message the sender left to the engine: the fewest unfinished messages, the first such from
 * `start` on (wrapping), so ties go round robin when the caller passes the copy after its last pick.
 * @param {Int32Array} counters - one unfinished-message counter per copy of every custom worker class
 * @param {number} base - this class's first counter
 * @param {number} count - its copies
 * @param {number} start - the copy the scan starts from (0 … count - 1)
 * @returns {number} the copy
 */
export function leastBusyCopy(counters, base, count, start) {
  let best = start;
  let fewest = Atomics.load(counters, base + start);
  for (let k = 1; k < count; k++) {
    let copy = start + k;
    if (copy >= count) copy -= count;
    const n = Atomics.load(counters, base + copy);
    if (n < fewest) {
      best = copy;
      fewest = n;
    }
  }
  return best;
}

function rowError(sceneName, what) {
  return new Error(`WeedJS: ${sceneName}.customWorkers: ${what}`);
}

/**
 * A scene's `static customWorkers`, checked: each row `[Class]` or `[Class, { count, fixedFps, noLimitFPS }]`, the class
 * a named subclass of CustomWorker, the options known, `count` a whole number from 1, no class twice, and the copies of
 * every row together within the frame clock's MAX_CUSTOM. Each row's counters start at `base` (copies in row order).
 * @param {*} rows - the scene's static customWorkers (undefined: none)
 * @param {Function} CustomWorkerBase - CustomWorker
 * @param {string} [sceneName]
 * @returns {{ Class: Function, name: string, count: number, fixedFps: number, noLimitFPS: boolean, base: number }[]}
 */
export function parseCustomWorkers(rows, CustomWorkerBase, sceneName = 'Scene') {
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) {
    throw rowError(sceneName, 'write an array of rows: static customWorkers = [[WeatherWorker, { fixedFps: 2 }]].');
  }
  const out = [];
  const names = new Set();
  let base = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const Class = Array.isArray(row) ? row[0] : row;
    const shown = typeof Class === 'function' && Class.name ? Class.name : 'a row';
    if (!Array.isArray(row) || row.length < 1 || row.length > 2) {
      throw rowError(sceneName, `row ${r} (${shown}) is [Class] or [Class, { count, fixedFps, noLimitFPS }].`);
    }
    if (typeof Class !== 'function' || !(Class.prototype instanceof CustomWorkerBase)) {
      throw rowError(sceneName, `row ${r} (${shown}): the class extends WEED.CustomWorker (class ${shown} extends CustomWorker).`);
    }
    if (!Class.name) throw rowError(sceneName, `row ${r}: the class needs a name (the engine finds it by name in its worker).`);
    if (names.has(Class.name)) {
      throw rowError(sceneName, `${Class.name} is declared twice: one row a class, with { count } for more copies.`);
    }
    names.add(Class.name);
    const options = row.length > 1 ? row[1] : {};
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw rowError(sceneName, `${Class.name}'s options are an object: { count, fixedFps, noLimitFPS }.`);
    }
    for (const key of Object.keys(options)) {
      if (!CUSTOM_WORKER_OPTIONS.includes(key)) {
        throw rowError(sceneName, `${Class.name}: unknown option '${key}' (the options: ${CUSTOM_WORKER_OPTIONS.join(', ')}).`);
      }
    }
    const count = options.count === undefined ? 1 : options.count;
    if (!Number.isInteger(count) || count < 1) {
      throw rowError(sceneName, `${Class.name}: count is a whole number from 1 (got ${String(count)}).`);
    }
    const fixedFps = options.fixedFps === undefined ? 0 : options.fixedFps;
    if (typeof fixedFps !== 'number' || !(fixedFps >= 0) || fixedFps === Infinity) {
      throw rowError(sceneName, `${Class.name}: fixedFps is a number of steps a second (0.5 is one every 2 s; got ${String(fixedFps)}).`);
    }
    const noLimitFPS = options.noLimitFPS === undefined ? false : options.noLimitFPS;
    if (typeof noLimitFPS !== 'boolean') {
      throw rowError(sceneName, `${Class.name}: noLimitFPS is true or false (got ${String(noLimitFPS)}).`);
    }
    out.push({ Class, name: Class.name, count, fixedFps, noLimitFPS, base });
    base += count;
  }
  if (base > MAX_CUSTOM) {
    throw rowError(
      sceneName,
      `${base} copies in all; a scene runs at most ${MAX_CUSTOM} custom worker copies (the frame clock's MAX_CUSTOM).`,
    );
  }
  return out;
}

/**
 * The MessagePorts send() travels on, made on the page: one channel from the page, from each logic worker and from
 * each other copy to each copy. A copy's port to itself is its own loopback (the host makes it), null here.
 * @param {number} logicWorkerCount
 * @param {{ name: string, count: number }[]} rows - parseCustomWorkers' rows
 * @returns {{ page: Object<string, MessagePort[]>, logic: Object<string, MessagePort[]>[],
 *   copies: { to: Object<string, (MessagePort|null)[]>, heard: MessagePort[] }[] }}
 */
export function createCustomWorkerPorts(logicWorkerCount, rows) {
  const copies = [];
  for (const row of rows) {
    for (let c = 0; c < row.count; c++) copies.push({ name: row.name, copy: c, to: {}, heard: [] });
  }
  const page = {};
  const logic = [];
  for (let w = 0; w < logicWorkerCount; w++) logic.push({});
  for (const row of rows) {
    page[row.name] = [];
    for (let w = 0; w < logicWorkerCount; w++) logic[w][row.name] = [];
    for (const sender of copies) sender.to[row.name] = [];
  }
  for (const target of copies) {
    const fromPage = new MessageChannel();
    page[target.name].push(fromPage.port1);
    target.heard.push(fromPage.port2);
    for (let w = 0; w < logicWorkerCount; w++) {
      const fromLogic = new MessageChannel();
      logic[w][target.name].push(fromLogic.port1);
      target.heard.push(fromLogic.port2);
    }
    for (const sender of copies) {
      if (sender === target) {
        sender.to[target.name].push(null);
        continue;
      }
      const fromCopy = new MessageChannel();
      sender.to[target.name].push(fromCopy.port1);
      target.heard.push(fromCopy.port2);
    }
  }
  return { page, logic, copies: copies.map((c) => ({ to: c.to, heard: c.heard })) };
}

/** Every port in a { name: ports[] } table (a thread's ports to the copies), for a transfer list. */
export function customPortsOf(table) {
  const out = [];
  if (!table) return out;
  for (const name of Object.keys(table)) for (const port of table[name]) if (port) out.push(port);
  return out;
}

/**
 * One thread's routes to the custom workers. Each thread has one (the module's `customWorkerRoutes`); a test may make
 * more, one for each thread it plays.
 */
export class CustomWorkerRoutes {
  constructor() {
    /** One unfinished-message counter per copy, every class's (the scene's SharedArrayBuffer). */
    this.counters = new Int32Array(0);
    /** Class name → { count, base, ports (this thread's port to each copy, null where it has none), next }. */
    this.routes = new Map();
    /** The classes whose workerCount this thread set (cleared by unbind). */
    this.classes = [];
    /** The running scene's class name, for the messages. */
    this.sceneName = '';
    this._warnedNoPort = false;
  }

  /**
   * @param {{ counters: SharedArrayBuffer, scene: string, rows: { name: string, count: number, base: number }[] } | null} table
   * @param {Object<string, (MessagePort|null)[]> | null} ports - this thread's port to each copy, by class name
   * @param {(name: string) => Function | undefined} [classOf] - the class of a name on this thread, to set its workerCount
   */
  bind(table, ports, classOf = null) {
    this.unbind();
    if (!table) return;
    this.counters = new Int32Array(table.counters);
    this.sceneName = table.scene || '';
    for (const row of table.rows) {
      const own = ports && ports[row.name] ? ports[row.name].slice() : [];
      while (own.length < row.count) own.push(null);
      this.routes.set(row.name, { count: row.count, base: row.base, ports: own, next: 0 });
      const Class = classOf ? classOf(row.name) : undefined;
      if (typeof Class === 'function') {
        Class.workerCount = row.count;
        this.classes.push(Class);
      }
    }
  }

  unbind() {
    for (const route of this.routes.values()) for (const port of route.ports) if (port) port.close();
    for (const Class of this.classes) Class.workerCount = 0;
    this.routes = new Map();
    this.classes = [];
    this.counters = new Int32Array(0);
    this.sceneName = '';
    this._warnedNoPort = false;
  }

  /** Put this thread's port to copy `copy` of `name` (the host's loopback to itself). */
  setPort(name, copy, port) {
    const route = this.routes.get(name);
    if (route !== undefined && copy >= 0 && copy < route.count) route.ports[copy] = port;
  }

  /**
   * RoutingWorker.send(data, workerIndex).
   * @param {Function} Class - the custom worker class send was called on
   * @param {*} data - anything structured-cloneable
   * @param {number} [workerIndex] - the copy; left out, the one with the fewest unfinished messages
   * @returns {boolean} false when nothing was sent (this thread has no port to the copy)
   */
  send(Class, data, workerIndex) {
    const name = typeof Class === 'function' ? Class.name : String(Class);
    const route = this.routes.get(name);
    if (route === undefined) {
      const scene = this.sceneName ? `${this.sceneName}'s` : "the running scene's";
      throw new Error(
        `WeedJS: ${name}.send(): ${name} is not in ${scene} static customWorkers. Declare it there: ` +
          `static customWorkers = [[${name}, { count: 1 }]] (and import it into the scene's module).`,
      );
    }
    let copy;
    if (workerIndex === undefined) {
      copy = route.count === 1 ? 0 : leastBusyCopy(this.counters, route.base, route.count, route.next);
      route.next = copy + 1 === route.count ? 0 : copy + 1;
    } else {
      if (!Number.isInteger(workerIndex) || workerIndex < 0 || workerIndex >= route.count) {
        throw new RangeError(
          `WeedJS: ${name}.send(data, ${String(workerIndex)}): workerIndex is 0 to ${route.count - 1} ` +
            `(${name} runs ${route.count} ${route.count === 1 ? 'copy' : 'copies'}), or left out for the least busy.`,
        );
      }
      copy = workerIndex;
    }
    const port = route.ports[copy];
    if (port === null) {
      if (!this._warnedNoPort) {
        this._warnedNoPort = true;
        console.warn(
          `WeedJS: ${name}.send(): a custom worker hears the page, the logic workers and the custom workers; nothing was sent.`,
        );
      }
      return false;
    }
    const counters = this.counters;
    const at = route.base + copy;
    Atomics.add(counters, at, 1);
    try {
      port.postMessage({ msg: CUSTOM_SEND_ENVELOPE, data });
    } catch (error) {
      // Not structured-cloneable (a function, a DOM node): nothing went, so nothing is unfinished.
      Atomics.sub(counters, at, 1);
      throw error;
    }
    return true;
  }
}

/** This thread's routes. */
export const customWorkerRoutes = new CustomWorkerRoutes();

onSceneReset(() => customWorkerRoutes.unbind());
