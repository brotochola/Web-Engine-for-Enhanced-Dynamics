// SharedResource — one SAB of world data per class (not SoA × entityCount).
// Scene declares the schema; this class is the name + optional helpers.
// Unmarked fields: raw TypedArray, one writer. Pin with forceProcessOnLogicWorker.
// atomic: true / mailbox: true: integer mailbox object (add/load/store/exchange/
// compareExchange). Raw TypedArray on mailbox.view. No FieldView. No [] intercept.
// Workers bind after the scene module import.

import { assertSharedBytes } from './layerTextureUpload.js';
import { laySchema } from '../util/schemaLayout.js';
import { onSceneReset } from '../util/sceneReset.js';
import { WordSpan, nextChange } from '../util/changedWords.js';

const TYPED_ARRAYS = Object.freeze({
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
});

const ATOMIC_TYPES = new Set([
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  BigInt64Array,
  BigUint64Array,
]);

/** @type {Function[]} */
const live = [];

/** @type {Array<{name:string, fields:string[], class:Function}>} */
const bound = [];

/** Integer SAB mailbox. Index last; default 0. */
export class SharedResourceMailbox {
  /**
   * @param {Int8Array|Uint8Array|Int16Array|Uint16Array|Int32Array|Uint32Array|BigInt64Array|BigUint64Array} view
   */
  constructor(view) {
    this.view = view;
    this.length = view.length;
  }

  add(delta, index = 0) {
    return Atomics.add(this.view, index | 0, delta);
  }

  load(index = 0) {
    return Atomics.load(this.view, index | 0);
  }

  store(value, index = 0) {
    return Atomics.store(this.view, index | 0, value);
  }

  exchange(value, index = 0) {
    return Atomics.exchange(this.view, index | 0, value);
  }

  compareExchange(expected, replacement, index = 0) {
    return Atomics.compareExchange(this.view, index | 0, expected, replacement);
  }
}

/** What changed() last saw on this thread: each class's fields, by name. @type {Map<Function, Map<string, Seen>>} */
const seen = new Map();

/** A field as this thread last asked about it, and where it has changed since. */
class Seen {
  constructor(view, width) {
    this.view = view;
    this.width = width > 0 ? width : view.length;
    this.span = new WordSpan(view);
    this.copy = null;
    this.area = { x: 0, y: 0, width: 0, height: 0 };
  }

  look() {
    const { span, view, width } = this;
    if (this.copy === null) {
      this.copy = span.copy();
      return this._area(0, 0, Math.min(width, view.length) - 1, Math.ceil(view.length / width) - 1);
    }
    const { words } = span;
    const { words: had, cells } = this.copy;
    const perWord = span.size < 4 ? 4 / span.size : 1;
    let left = width;
    let top = 0;
    let right = -1;
    let bottom = -1;
    for (let w = nextChange(words, had, 0, words.length); w < words.length; w = nextChange(words, had, w + 1, words.length)) {
      const from = span.cellOf(w);
      for (let c = Math.max(0, from); c < Math.min(view.length, from + perWord); c++) {
        const now = view[c];
        if (now === cells[c - span.base]) continue;
        cells[c - span.base] = now;
        const y = Math.floor(c / width);
        const x = c - y * width;
        if (bottom < 0) top = y;
        bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
      had[w] = words[w];
    }
    return bottom < 0 ? null : this._area(left, top, right, bottom);
  }

  _area(left, top, right, bottom) {
    const { area } = this;
    area.x = left;
    area.y = top;
    area.width = right - left + 1;
    area.height = bottom - top + 1;
    return area;
  }
}

export class SharedResource {
  static sharedBuffer = null;
  static _fieldNames = null;
  static _schema = null;

  /**
   * Resolve a schema entry: TypedArray ctor, ctor name, or `{ type, length, atomic|mailbox }`.
   * Bare ctor / name → length 1, not a mailbox.
   * @returns {{ type: Function, length: number, atomic: boolean }}
   */
  static _schemaEntry(typeOrSpec) {
    if (typeOrSpec && typeof typeOrSpec === 'object' && typeOrSpec.type) {
      return {
        type: SharedResource._resolveType(typeOrSpec.type),
        length: Math.max(0, typeOrSpec.length | 0) || 1,
        atomic: typeOrSpec.atomic === true || typeOrSpec.mailbox === true,
      };
    }
    return { type: SharedResource._resolveType(typeOrSpec), length: 1, atomic: false };
  }

  static _resolveType(typeOrName) {
    if (typeof typeOrName === 'function' && typeOrName.BYTES_PER_ELEMENT) {
      return typeOrName;
    }
    if (typeof typeOrName === 'string' && TYPED_ARRAYS[typeOrName]) {
      return TYPED_ARRAYS[typeOrName];
    }
    throw new TypeError(
      `SharedResource: unknown typed array ${typeOrName && typeOrName.name ? typeOrName.name : typeOrName}`,
    );
  }

  static _assertAtomicType(name, type, atomic) {
    if (!atomic) return;
    if (!ATOMIC_TYPES.has(type)) {
      throw new TypeError(
        `SharedResource: field "${name}" atomic:true needs an integer TypedArray (Atomics), got ${type.name}`,
      );
    }
  }

  static _validateSchema(schema) {
    for (const [name, spec] of Object.entries(schema)) {
      const { type, atomic } = SharedResource._schemaEntry(spec);
      SharedResource._assertAtomicType(name, type, atomic);
    }
  }

  /**
   * Structured-cloneable schema (type names, not ctors) for worker init.
   * @param {Object} schema
   */
  static serializeSchema(schema) {
    SharedResource._validateSchema(schema);
    const out = {};
    for (const [name, spec] of Object.entries(schema)) {
      const { type, length, atomic } = SharedResource._schemaEntry(spec);
      out[name] = atomic
        ? { type: type.name, length, atomic: true }
        : { type: type.name, length };
    }
    return out;
  }

  /**
   * @param {Object} schema
   * @returns {number} bytes, aligned per field
   */
  static getBufferSize(schema) {
    SharedResource._validateSchema(schema);
    const bytes = laySchema(schema, (spec) => SharedResource._schemaEntry(spec), 1, 0, null, null);
    return bytes > 0 ? bytes : 1;
  }

  /**
   * Bind this class's fields to a SAB. Same schema on every thread.
   * Unmarked fields are TypedArrays. Mailbox fields are SharedResourceMailbox.
   * @param {SharedArrayBuffer} buffer
   * @param {Object} schema
   */
  static initialize(buffer, schema) {
    this.reset();
    if (!buffer || !schema) return;
    SharedResource._validateSchema(schema);
    this.sharedBuffer = buffer;
    this._schema = schema;
    this._fieldNames = [];

    laySchema(schema, (spec) => SharedResource._schemaEntry(spec), 1, 0, buffer, (name, view, entry) => {
      this[name] = entry.atomic ? new SharedResourceMailbox(view) : view;
      this._fieldNames.push(name);
    });

    if (live.indexOf(this) < 0) live.push(this);
    SharedResource._noteBound(this);
    SharedResource._stampViews(this);
  }

  static _noteBound(ResourceClass) {
    const name = ResourceClass.name;
    const fields = ResourceClass._fieldNames ? ResourceClass._fieldNames.slice() : [];
    for (let i = 0; i < bound.length; i++) {
      if (bound[i].name === name) {
        bound[i].fields = fields;
        bound[i].class = ResourceClass;
        return;
      }
    }
    bound.push({ name, fields, class: ResourceClass });
  }

  static boundList() {
    return bound;
  }

  /**
   * Match a typed array to a bound shared field.
   * @returns {{resourceIndex:number, fieldIndex:number, bytes:ArrayBufferView}}
   */
  static _stampViews(ResourceClass) {
    let resourceIndex = -1;
    for (let i = 0; i < bound.length; i++) {
      if (bound[i].class === ResourceClass) {
        resourceIndex = i;
        break;
      }
    }
    if (resourceIndex < 0) return;
    const names = ResourceClass._fieldNames;
    if (!names) return;
    for (let f = 0; f < names.length; f++) {
      const raw = fieldBytes(ResourceClass[names[f]]);
      if (!raw) continue;
      raw._weedLoc = { resourceIndex, fieldIndex: f, bytes: raw };
    }
  }

  static locateView(view) {
    const bytes = view && view.view && view.view.buffer ? view.view : view;
    assertSharedBytes(bytes);
    const stamped = bytes._weedLoc;
    if (stamped && stamped.bytes === bytes) return stamped;
    for (let i = 0; i < bound.length; i++) {
      const C = bound[i].class;
      const fields = bound[i].fields;
      for (let f = 0; f < fields.length; f++) {
        const raw = fieldBytes(C[fields[f]]);
        if (!raw) continue;
        if (raw.buffer === bytes.buffer
          && raw.byteOffset === bytes.byteOffset
          && raw.byteLength === bytes.byteLength) {
          return { resourceIndex: i, fieldIndex: f, bytes: raw };
        }
      }
    }
    throw new Error('WeedJS: texture source is not a shared resource field');
  }

  /** @returns {ArrayBufferView|null} */
  static viewAt(resourceIndex, fieldIndex) {
    const rec = bound[resourceIndex | 0];
    if (!rec) return null;
    const name = rec.fields[fieldIndex | 0];
    if (!name) return null;
    return fieldBytes(rec.class[name]);
  }

  /**
   * Where a field has changed since this thread last asked, whoever wrote it (this thread, another, the network): for what
   * is made from it, as a mesh or its bodies. It compares the whole field (a million cells, about a ms), so ask once a
   * frame, in one place; what reads the field itself needs none of this.
   * @param {string} name
   * @param {number} [width] the cells of a row, of one that is a grid; networkSync's when it says it
   * @returns {{ x: number, y: number, width: number, height: number } | null} the cells that hold every change, the same object
   *   every time; the first time, all of it; null when none changed
   */
  static changed(name, width = this.networkSync?.[name]?.width ?? 0) {
    const view = fieldBytes(this[name]);
    if (view === null) throw new Error(`${this.name}.changed('${name}'): ${this._fieldNames ? `it has no such field, but ${this._fieldNames.join(', ')}` : 'it is in no scene now'}`);
    let fields = seen.get(this);
    if (fields === undefined) seen.set(this, (fields = new Map()));
    let field = fields.get(name);
    if (field === undefined || field.view !== view) fields.set(name, (field = new Seen(view, width)));
    return field.look();
  }

  /** Drop views so a later scene cannot read stale arrays. */
  static reset() {
    const names = this._fieldNames;
    if (names) {
      for (let i = 0; i < names.length; i++) {
        const raw = fieldBytes(this[names[i]]);
        if (raw) raw._weedLoc = null;
        this[names[i]] = null;
      }
    }
    this._fieldNames = null;
    this._schema = null;
    this.sharedBuffer = null;
  }

  static resetAll() {
    for (let i = 0; i < live.length; i++) live[i].reset();
    live.length = 0;
    bound.length = 0;
    seen.clear();
  }

  /**
   * Scene.static.sharedResources rows → `{ class, name, schema, scriptUrl }[]`.
   * Each row is `[Class, schema]`.
   */
  static parseRows(rows) {
    const out = [];
    if (!rows || !rows.length) return out;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length < 2) {
        throw new TypeError(
          'Scene.sharedResources rows must be [SharedResourceClass, schema]',
        );
      }
      const ResourceClass = row[0];
      const schema = row[1];
      if (typeof ResourceClass !== 'function') {
        throw new TypeError('Scene.sharedResources: first slot must be a class');
      }
      if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
        throw new TypeError(`SharedResource ${ResourceClass.name}: schema must be an object`);
      }
      SharedResource.getBufferSize(schema);
      out.push({
        class: ResourceClass,
        name: ResourceClass.name,
        schema,
        scriptUrl: ResourceClass.scriptUrl || null,
      });
    }
    return out;
  }

  /**
   * Worker: bind `{ name, sab, schema, scriptUrl }` onto `globalRef[name]` after scene import.
   * Missing class is a hard fail: one writer per field only works if the class loaded.
   */
  static bindFromInit(recs, globalRef = globalThis) {
    if (!recs) return;
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i];
      const C = globalRef[rec.name];
      if (!C || typeof C.initialize !== 'function') {
        if (rec.scriptUrl) {
          throw new Error(
            `SharedResource: class ${rec.name} not loaded after scriptUrl ${rec.scriptUrl}`,
          );
        }
        throw new Error(`SharedResource: class ${rec.name} not loaded`);
      }
      C.initialize(rec.sab, rec.schema);
    }
  }
}

onSceneReset(() => SharedResource.resetAll());

function fieldBytes(value) {
  if (!value) return null;
  const raw = value.view && value.view.buffer ? value.view : value;
  if (!raw || !raw.buffer || typeof raw.byteLength !== 'number') return null;
  return raw;
}
