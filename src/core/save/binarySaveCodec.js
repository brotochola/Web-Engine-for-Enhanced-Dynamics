// Binary save body codec — sectioned little-endian payload (sole wire format).

import { TWEEN_RECORD_FIELDS, tweenFieldValue } from './tweenRecord.js';

export const SECTION = Object.freeze({
  META: 1,
  CAMERA: 2,
  SUN: 3,
  /** u8 layout, then one table per entity type: its indices and a typed array per field (E-539). */
  ENTITIES: 4,
  JOINTS: 5,
  LIQUIDFUN: 6,
  DECALS: 7,
  // 8 to 11 and 14 were the forms format 5 replaced (SHARED_RESOURCES, CHAINS, FIXTURES, MESHES, TWEENS): no
  // format 6 save holds them, and they are not reused.
  NAV: 12,
  TIME: 13,
  /** u8 layout version, then the tween records with a u32 entity. */
  TWEENS2: 15,
  /** u8 layout, then records of name, u32 schema fingerprint (0 = unknown), bytes. */
  SHARED_RESOURCES2: 16,
  /** u8 layout, then the CHAINS / FIXTURES / MESHES records. */
  CHAINS2: 17,
  FIXTURES2: 18,
  MESHES2: 19,
  /** u8 layout, then the JSON text of Scene.onSaveGame()'s value. Absent when it returned nothing. */
  CUSTOM: 20,
  /** u8 layout, then JSON: plain JS fields of instances, per logic worker. Hot reload saves only. */
  INSTANCE_FIELDS: 21,
  /** u8 layout, u8 kinds; per kind its name, u32 count and, per number of it the rows hold, f64 id, u8 names, the names
   * (savedNames.js). Format 10 had the sprites' alone here (SPRITE_NAMES). */
  NAMES: 22,
  /** u8 layout, then the entities a spawn's config pinned: their indices and each one's logic worker (spawnPins.js). */
  SPAWN_PINS: 23,
});

/** 2: repeat, doneMsg, flags (DX 4.2). 3: doneMsg gone with Tween.to's onComplete (DX-TWEENEND). */
const TWEENS2_LAYOUT = 3;
/** Record layout of SHARED_RESOURCES2, CHAINS2, FIXTURES2, MESHES2. Bump on any change. */
const SECTION_LAYOUT = 1;

const KIND = Object.freeze({
  F64: 0,
  F64_ARRAY: 1,
  NULL: 2,
});

const TYPED = Object.freeze({
  NONE: 0,
  F32: 1,
  U32: 2,
  U16: 3,
  I32: 4,
  U8: 5,
  I8: 6,
  I16: 7,
  F64: 8,
  U8C: 9,
});

/** A typed array kind by its TYPED code. */
const TYPED_KIND = [null, Float32Array, Uint32Array, Uint16Array, Int32Array, Uint8Array, Int8Array, Int16Array,
  Float64Array, Uint8ClampedArray];

/** Record layout of ENTITIES. Bump on any change. */
const ENTITIES_LAYOUT = 1;

/** A decal tile's bytes: raw premultiplied RGBA, or deflate-raw of them (N-314, format 7; PNG before; premultiplied since format 12). */
const DECAL_FMT = Object.freeze({
  raw: 0,
  deflate: 1,
});

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Component and field names repeat for every saved entity; each is encoded
// once (E-49). Schema names only, so the set stays small; capped anyway.
const _nameBytes = new Map();
const NAME_CACHE_MAX = 4096;

function nameBytes(s) {
  let b = _nameBytes.get(s);
  if (b === undefined) {
    if (_nameBytes.size >= NAME_CACHE_MAX) _nameBytes.clear();
    b = textEncoder.encode(s);
    _nameBytes.set(s, b);
  }
  return b;
}

class Writer {
  constructor(initial = 4096) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
    this.o = 0;
  }

  _grow(need) {
    if (this.o + need <= this.buf.length) return;
    let n = this.buf.length || 1;
    while (n < this.o + need) n *= 2;
    const next = new Uint8Array(n);
    next.set(this.buf.subarray(0, this.o));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v) {
    this._grow(1);
    this.buf[this.o++] = v & 0xff;
  }

  u16(v) {
    this._grow(2);
    this.view.setUint16(this.o, v & 0xffff, true);
    this.o += 2;
  }

  u32(v) {
    this._grow(4);
    this.view.setUint32(this.o, v >>> 0, true);
    this.o += 4;
  }

  f32(v) {
    this._grow(4);
    this.view.setFloat32(this.o, v, true);
    this.o += 4;
  }

  f64(v) {
    this._grow(8);
    this.view.setFloat64(this.o, v, true);
    this.o += 8;
  }

  /** Length-prefixed bytes */
  bytes(u8) {
    const src = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
    this.u32(src.byteLength);
    this.raw(src);
  }

  str(s) {
    this.bytes(textEncoder.encode(s == null ? '' : String(s)));
  }

  /** str() for a schema name: same bytes, encoded once per name. */
  name(s) {
    this.bytes(nameBytes(s));
  }

  /** Zero bytes up to a multiple of n from the section's start (a typed column's bytes start aligned). */
  align(n) {
    const pad = (n - (this.o % n)) % n;
    if (pad === 0) return;
    this._grow(pad);
    this.buf.fill(0, this.o, this.o + pad);
    this.o += pad;
  }

  /** Raw bytes without length prefix */
  raw(u8) {
    const src = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
    if (!src.byteLength) return;
    this._grow(src.byteLength);
    this.buf.set(src, this.o);
    this.o += src.byteLength;
  }

  finish() {
    return this.buf.subarray(0, this.o);
  }
}

class Reader {
  constructor(bytes) {
    this.buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    this.o = 0;
  }

  _need(n) {
    if (this.o + n > this.buf.byteLength) {
      throw new Error('SaveGame: truncated binary body');
    }
  }

  u8() {
    this._need(1);
    return this.buf[this.o++];
  }

  u16() {
    this._need(2);
    const v = this.view.getUint16(this.o, true);
    this.o += 2;
    return v;
  }

  u32() {
    this._need(4);
    const v = this.view.getUint32(this.o, true);
    this.o += 4;
    return v;
  }

  f32() {
    this._need(4);
    const v = this.view.getFloat32(this.o, true);
    this.o += 4;
    return v;
  }

  f64() {
    this._need(8);
    const v = this.view.getFloat64(this.o, true);
    this.o += 8;
    return v;
  }

  bytes() {
    const len = this.u32();
    return this.raw(len);
  }

  str() {
    return textDecoder.decode(this.bytes());
  }

  raw(len) {
    this._need(len);
    const slice = this.buf.subarray(this.o, this.o + len);
    this.o += len;
    return slice.slice();
  }

  /** Skip the writer's align(n) padding. */
  align(n) {
    this.o += (n - (this.o % n)) % n;
  }

  /**
   * `count` elements of kind Kind at the read position: a view of the body's own bytes when they sit aligned for
   * Kind (a decoded section's bytes are its own buffer), a copy otherwise.
   */
  typed(Kind, count) {
    const len = count * Kind.BYTES_PER_ELEMENT;
    this._need(len);
    const at = this.buf.byteOffset + this.o;
    this.o += len;
    if (at % Kind.BYTES_PER_ELEMENT === 0) return new Kind(this.buf.buffer, at, count);
    const out = new Kind(count);
    new Uint8Array(out.buffer).set(new Uint8Array(this.buf.buffer, at, len));
    return out;
  }
}

function writeValue(w, value) {
  if (value == null || Number.isNaN(value)) {
    w.u8(KIND.NULL);
    return;
  }
  if (Array.isArray(value)) {
    w.u8(KIND.F64_ARRAY);
    w.u32(value.length);
    for (let i = 0; i < value.length; i++) w.f64(+value[i]);
    return;
  }
  w.u8(KIND.F64);
  w.f64(+value);
}

function readValue(r) {
  const kind = r.u8();
  if (kind === KIND.NULL) return null;
  if (kind === KIND.F64) return r.f64();
  if (kind === KIND.F64_ARRAY) {
    const n = r.u32();
    const arr = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = r.f64();
    return arr;
  }
  throw new Error(`SaveGame: bad value kind ${kind}`);
}

/** The kinds writeTyped writes: F32, U32, U16, I32 and U8 (a Uint8ClampedArray goes as U8). */
function typedKindOf(code) {
  return code >= TYPED.F32 && code <= TYPED.U8 ? TYPED_KIND[code] : null;
}

function typedCode(arr) {
  if (!arr || !arr.length) return TYPED.NONE;
  const code = arr.constructor === Uint8ClampedArray ? TYPED.U8 : TYPED_KIND.indexOf(arr.constructor);
  if (!typedKindOf(code)) throw new Error(`SaveGame: unsupported typed array ${arr.constructor?.name}`);
  return code;
}

/** An entity column's kind, exactly (a column restores into an array of its own kind). */
function columnCode(arr) {
  const code = TYPED_KIND.indexOf(arr.constructor);
  if (code <= 0) throw new Error(`SaveGame: unsupported column kind ${arr.constructor?.name}`);
  return code;
}

function writeTyped(w, arr) {
  const code = typedCode(arr);
  w.u8(code);
  if (code === TYPED.NONE) {
    w.u32(0);
    return;
  }
  w.u32(arr.length);
  w.raw(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
}

function readTyped(r) {
  const code = r.u8();
  const n = r.u32();
  const Kind = typedKindOf(code);
  if (code === TYPED.NONE || n === 0) return new (Kind || Uint8Array)(0);
  if (!Kind) throw new Error(`SaveGame: bad typed code ${code}`);
  const raw = r.raw(n * Kind.BYTES_PER_ELEMENT);
  const aligned = new ArrayBuffer(raw.byteLength);
  new Uint8Array(aligned).set(raw);
  return new Kind(aligned);
}

/** A typed array that may be missing: a flag byte, then writeTyped's record when it is there. */
function writeOptTyped(w, arr) {
  w.u8(arr ? 1 : 0);
  if (arr) writeTyped(w, arr);
}

/** writeOptTyped's array, or null. */
function readOptTyped(r) {
  return r.u8() ? readTyped(r) : null;
}

function pushSection(sections, tag, buildFn) {
  const inner = new Writer();
  buildFn(inner);
  sections.push({ tag, body: inner.finish() });
}

// META: the scene's name and the engine's version.
function writeMeta(w, payload) {
  w.str(payload.sceneName || 'Scene');
  w.str(payload.engineVersion || '');
}

function readMeta(r) {
  return { sceneName: r.str(), engineVersion: r.str() };
}

function writeCamera(w, camera) {
  if (!camera || !camera.length) {
    w.u32(0);
    return;
  }
  w.u32(camera.length);
  for (let i = 0; i < camera.length; i++) w.f64(+camera[i]);
}

function readCamera(r) {
  const n = r.u32();
  if (!n) return null;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = r.f64();
  return out;
}

function writeSun(w, sun) {
  if (!sun) {
    w.u8(0);
    return;
  }
  w.u8(1);
  w.u8(sun.enabled ? 1 : 0);
  const f32 = sun.f32 || [];
  w.u32(f32.length);
  for (let i = 0; i < f32.length; i++) w.f32(+f32[i]);
  w.u32((sun.color >>> 0) || 0);
}

function readSun(r) {
  if (!r.u8()) return null;
  const enabled = r.u8();
  const n = r.u32();
  const f32 = new Array(n);
  for (let i = 0; i < n; i++) f32[i] = r.f32();
  return { enabled, f32, color: r.u32() };
}

// ENTITIES (E-539): per type, the saved entities' indices and every field's values for all of them, each array's
// bytes as they are in memory, aligned to 8 from the section's start, so a decode makes views of them, not copies.
//   u8 layout, u16 types; per type: str name, u32 count, u32[count] indices, u16 components;
//   per component: name, u32 fingerprint, u16 fields; per field: name, u8 kind, u16 length, u8 flags (1: entity id),
//   kind[count × length] values
function writeEntities(w, tables) {
  const list = tables || [];
  w.u8(ENTITIES_LAYOUT);
  w.u16(list.length);
  for (let t = 0; t < list.length; t++) {
    const table = list[t];
    const indices = table.indices;
    const count = indices.length;
    w.str(table.typeName || '');
    w.u32(count);
    w.align(8);
    w.raw(new Uint8Array(indices.buffer, indices.byteOffset, count * 4));
    const components = table.components || [];
    w.u16(components.length);
    for (let c = 0; c < components.length; c++) {
      const comp = components[c];
      w.name(comp.name);
      w.u32(comp.fingerprint >>> 0);
      const fields = comp.fields || [];
      w.u16(fields.length);
      for (let f = 0; f < fields.length; f++) {
        const field = fields[f];
        const values = field.values;
        const length = field.length | 0 || 1;
        if (values.length !== count * length) {
          throw new Error(`SaveGame: ${table.typeName}.${comp.name}.${field.name} holds ${values.length} values, not ${count * length}`);
        }
        w.name(field.name);
        w.u8(columnCode(values));
        w.u16(length);
        w.u8(field.entityId ? 1 : 0);
        w.align(8);
        w.raw(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
      }
    }
  }
}

function readEntities(r) {
  const layout = r.u8();
  if (layout !== ENTITIES_LAYOUT) throw new Error(`SaveGame: entity section layout ${layout} is not this build's`);
  const typeCount = r.u16();
  const tables = new Array(typeCount);
  for (let t = 0; t < typeCount; t++) {
    const typeName = r.str();
    const count = r.u32();
    r.align(8);
    const indices = r.typed(Uint32Array, count);
    const componentCount = r.u16();
    const components = new Array(componentCount);
    for (let c = 0; c < componentCount; c++) {
      const name = r.str();
      const fingerprint = r.u32();
      const fieldCount = r.u16();
      const fields = new Array(fieldCount);
      for (let f = 0; f < fieldCount; f++) {
        const fieldName = r.str();
        const code = r.u8();
        const length = r.u16();
        const flags = r.u8();
        const Kind = TYPED_KIND[code];
        if (!Kind) throw new Error(`SaveGame: bad column kind ${code}`);
        r.align(8);
        fields[f] = { name: fieldName, length, entityId: (flags & 1) !== 0, values: r.typed(Kind, count * length) };
      }
      components[c] = { name, fingerprint, fields };
    }
    tables[t] = { typeName, indices, components };
  }
  return tables;
}

function writeJoints(w, joints) {
  const list = joints || [];
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const j = list[i] || {};
    const keys = Object.keys(j);
    w.u16(keys.length);
    for (let k = 0; k < keys.length; k++) {
      w.str(keys[k]);
      writeValue(w, j[keys[k]]);
    }
  }
}

function readJoints(r) {
  const n = r.u32();
  const joints = [];
  for (let i = 0; i < n; i++) {
    const fieldCount = r.u16();
    const rec = {};
    for (let f = 0; f < fieldCount; f++) {
      rec[r.str()] = readValue(r);
    }
    joints.push(rec);
  }
  return joints;
}

function writeLiquidFun(w, lf) {
  w.u32(lf.count | 0);
  w.f32(+lf.radius || 0);
  w.u32(lf.maxCount | 0);
  writeTyped(w, lf.x);
  writeTyped(w, lf.y);
  writeTyped(w, lf.vx);
  writeTyped(w, lf.vy);
  writeTyped(w, lf.flags);
  writeTyped(w, lf.remainingLife);
  writeTyped(w, lf.totalLife);
  writeOptTyped(w, lf.viscousScale);
  writeOptTyped(w, lf.groupIndex);
  writeOptTyped(w, lf.restOffset);

  const groups = lf.groups;
  if (!groups || !(groups.slotCount > 0)) {
    w.u8(0);
  } else {
    w.u8(1);
    w.u32(groups.slotCount | 0);
    writeTyped(w, groups.alive);
    writeTyped(w, groups.flags);
    writeTyped(w, groups.groupFlags);
    writeTyped(w, groups.strength);
    writeTyped(w, groups.viscousScale);
    writeTyped(w, groups.firstIndex);
    writeTyped(w, groups.lastIndex);
  }

  const pairs = lf.pairs;
  if (!pairs || !(pairs.count > 0)) {
    w.u8(0);
  } else {
    w.u8(1);
    w.u32(pairs.count | 0);
    writeTyped(w, pairs.a);
    writeTyped(w, pairs.b);
    writeTyped(w, pairs.flags);
    writeTyped(w, pairs.distance);
    writeTyped(w, pairs.strength);
  }

  const render = lf.render;
  if (!render) {
    w.u8(0);
  } else {
    w.u8(1);
    writeTyped(w, render.tint);
    writeTyped(w, render.textureId);
    writeTyped(w, render.scaleX);
    writeTyped(w, render.scaleY);
    writeTyped(w, render.alpha);
    writeOptTyped(w, render.rotC);
    writeOptTyped(w, render.rotS);
    writeOptTyped(w, render.layerMask);
  }

  writeOptTyped(w, lf.groupsLightIntensity);
  writeOptTyped(w, lf.userData);
  writeOptTyped(w, lf.color);
}

function readLiquidFun(r) {
  const count = r.u32();
  const radius = r.f32();
  const maxCount = r.u32();
  const x = readTyped(r);
  const y = readTyped(r);
  const vx = readTyped(r);
  const vy = readTyped(r);
  const flags = readTyped(r);
  const remainingLife = readTyped(r);
  const totalLife = readTyped(r);
  const viscousScale = readOptTyped(r);
  const groupIndex = readOptTyped(r);
  const restOffset = readOptTyped(r);

  let groups = null;
  if (r.u8()) {
    groups = {
      slotCount: r.u32(),
      alive: readTyped(r),
      flags: readTyped(r),
      groupFlags: readTyped(r),
      strength: readTyped(r),
      viscousScale: readTyped(r),
      firstIndex: readTyped(r),
      lastIndex: readTyped(r),
    };
  }

  let pairs = null;
  if (r.u8()) {
    pairs = {
      count: r.u32(),
      a: readTyped(r),
      b: readTyped(r),
      flags: readTyped(r),
      distance: readTyped(r),
      strength: readTyped(r),
    };
  }

  let render = null;
  if (r.u8()) {
    render = {
      tint: readTyped(r),
      textureId: readTyped(r),
      scaleX: readTyped(r),
      scaleY: readTyped(r),
      alpha: readTyped(r),
      rotC: readOptTyped(r),
      rotS: readOptTyped(r),
      layerMask: readOptTyped(r),
    };
  }

  const groupsLightIntensity = readOptTyped(r);
  const userData = readOptTyped(r);
  const color = readOptTyped(r);

  return {
    count,
    radius,
    maxCount,
    x,
    y,
    vx,
    vy,
    flags,
    userData,
    color,
    remainingLife,
    totalLife,
    viscousScale,
    groupIndex,
    restOffset,
    groups,
    pairs,
    render,
    groupsLightIntensity,
  };
}

function writeDecals(w, decals) {
  w.u32(decals.tilesX | 0);
  w.u32(decals.tilesY | 0);
  w.u32(decals.tilePixelSize | 0);
  w.u32(decals.tileSize | 0);
  const tiles = decals.tiles || [];
  w.u32(tiles.length);
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    w.u32(tile.i | 0);
    w.u8(tile.fmt === 'deflate' ? DECAL_FMT.deflate : DECAL_FMT.raw);
    const bytes =
      tile.bytes instanceof Uint8Array ? tile.bytes : new Uint8Array(tile.bytes || []);
    w.bytes(bytes);
  }
}

function readDecals(r) {
  const tilesX = r.u32();
  const tilesY = r.u32();
  const tilePixelSize = r.u32();
  const tileSize = r.u32();
  const n = r.u32();
  const tiles = [];
  for (let i = 0; i < n; i++) {
    const index = r.u32();
    const fmtCode = r.u8();
    tiles.push({
      i: index,
      fmt: fmtCode === DECAL_FMT.deflate ? 'deflate' : 'raw',
      bytes: r.bytes(),
    });
  }
  // Format 12 holds premultiplied tiles only (the GPU's, read back): Decal.applySnapshot asks for the flag.
  return { tilesX, tilesY, tilePixelSize, tileSize, premultiplied: true, tiles };
}

function writeSharedResources(w, records) {
  const list = records || [];
  w.u8(SECTION_LAYOUT);
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    w.str(rec.name || '');
    w.u32(rec.fingerprint >>> 0);
    const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes || []);
    w.bytes(bytes);
  }
}

function readSharedResources(r) {
  const n = r.u32();
  const out = [];
  for (let i = 0; i < n; i++) {
    const name = r.str();
    const fingerprint = r.u32();
    out.push({ name, fingerprint: fingerprint || null, bytes: r.bytes() });
  }
  return out;
}

function writeChains(w, records) {
  const list = records || [];
  w.u8(SECTION_LAYOUT);
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    w.u32(rec.entityIndex | 0);
    w.u8(rec.loop ? 1 : 0);
    w.u32(rec.count | 0);
    writeTyped(w, rec.xy);
  }
}

function readChains(r) {
  const n = r.u32();
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      entityIndex: r.u32(),
      loop: r.u8(),
      count: r.u32(),
      xy: readTyped(r),
    });
  }
  return out;
}

function writeFixtures(w, records) {
  const list = records || [];
  w.u8(SECTION_LAYOUT);
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    w.u32(rec.entityIndex | 0);
    writeTyped(w, rec.counts);
    writeTyped(w, rec.xy);
  }
}

function readFixtures(r) {
  const n = r.u32();
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      entityIndex: r.u32(),
      counts: readTyped(r),
      xy: readTyped(r),
    });
  }
  return out;
}

function writeMeshes(w, records) {
  const list = records || [];
  w.u8(SECTION_LAYOUT);
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    w.u32(rec.entityIndex | 0);
    writeTyped(w, rec.xy);
    writeOptTyped(w, rec.uv);
    writeOptTyped(w, rec.indices);
  }
}

function readMeshes(r) {
  const n = r.u32();
  const out = [];
  for (let i = 0; i < n; i++) {
    const entityIndex = r.u32();
    const xy = readTyped(r);
    const uv = readOptTyped(r);
    const indices = readOptTyped(r);
    out.push({ entityIndex, xy, uv, indices });
  }
  return out;
}

function writeNav(w, nav) {
  w.u32(nav.gridWidth | 0);
  w.u32(nav.gridHeight | 0);
  w.u32(nav.cellSize >>> 0);
  writeTyped(w, nav.walkability);
}

function readNav(r) {
  return {
    gridWidth: r.u32(),
    gridHeight: r.u32(),
    cellSize: r.u32(),
    walkability: readTyped(r),
  };
}

function writeCustom(w, value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (err) {
    throw new Error(`SaveGame: onSaveGame() must return JSON data (${err.message})`);
  }
  w.u8(SECTION_LAYOUT);
  w.str(text);
}

function readCustom(r) {
  return JSON.parse(r.str());
}

function writeInstanceFields(w, value) {
  w.u8(SECTION_LAYOUT);
  w.str(JSON.stringify(value));
}

// NAMES: savedNames.js collectNames' list.
function writeNames(w, kinds) {
  w.u8(SECTION_LAYOUT);
  w.u8(kinds.length);
  for (const { kind, entries } of kinds) {
    w.str(kind);
    w.u32(entries.length);
    for (const { id, names } of entries) {
      w.f64(id);
      w.u8(names.length);
      for (const name of names) w.str(name);
    }
  }
}

function readNames(r) {
  const kinds = new Array(r.u8());
  for (let k = 0; k < kinds.length; k++) {
    const kind = r.str();
    const entries = new Array(r.u32());
    for (let e = 0; e < entries.length; e++) {
      const id = r.f64();
      const names = new Array(r.u8());
      for (let n = 0; n < names.length; n++) names[n] = r.str();
      entries[e] = { id, names };
    }
    kinds[k] = { kind, entries };
  }
  return kinds;
}

function writeSpawnPins(w, pins) {
  w.u8(SECTION_LAYOUT);
  writeTyped(w, pins.indices);
  writeTyped(w, pins.workers);
}

function readSpawnPins(r) {
  return { indices: readTyped(r), workers: readTyped(r) };
}

// TIME: the scale (f32), then the sim clock's time (f64, N-329); NaN for either one the save did not have.
function writeTime(w, scale, simNowMs) {
  w.f32(scale == null ? NaN : +scale);
  w.f64(simNowMs == null ? NaN : +simNowMs);
}

function readTime(r) {
  const scale = r.f32();
  const simNowMs = r.f64();
  return { scale: scale === scale ? scale : null, simNowMs: simNowMs === simNowMs ? simNowMs : null };
}

// TWEENS2. The entity is u32 (entityIdWidth 32 indices exceed 65535). The leading
// layout byte lets the record grow without another tag.
function writeTweens(w, slots) {
  const list = slots || [];
  w.u8(TWEENS2_LAYOUT);
  w.u32(list.length);
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    for (let f = 0; f < TWEEN_RECORD_FIELDS.length; f++) {
      const name = TWEEN_RECORD_FIELDS[f][0];
      const type = TWEEN_RECORD_FIELDS[f][1];
      const v = tweenFieldValue(type, rec[name]);
      if (type === 'f32') w.f32(v);
      else if (type === 'u32') w.u32(v);
      else w.u8(v);
    }
  }
}

/** @param {Reader} r */
function readTweens(r) {
  const layout = r.u8();
  if (layout !== TWEENS2_LAYOUT) {
    console.warn(`[SaveGame] tween section layout ${layout} is not this build's; tweens skipped`);
    return null;
  }
  const n = r.u32();
  const out = [];
  for (let i = 0; i < n; i++) {
    const rec = {};
    for (let f = 0; f < TWEEN_RECORD_FIELDS.length; f++) {
      const name = TWEEN_RECORD_FIELDS[f][0];
      const type = TWEEN_RECORD_FIELDS[f][1];
      if (type === 'f32') rec[name] = r.f32();
      else if (type === 'u32') rec[name] = r.u32();
      else rec[name] = r.u8();
    }
    out.push(rec);
  }
  return out;
}

/**
 * Encode logical save payload to uncompressed binary body (no magic/version/deflate).
 * @param {object} payload
 * @returns {Uint8Array}
 */
export function encodeBinarySaveBody(payload) {
  const sections = [];
  pushSection(sections, SECTION.META, (w) => writeMeta(w, payload));
  pushSection(sections, SECTION.CAMERA, (w) => writeCamera(w, payload.camera));
  pushSection(sections, SECTION.SUN, (w) => writeSun(w, payload.sun));
  pushSection(sections, SECTION.ENTITIES, (w) => writeEntities(w, payload.entities));
  pushSection(sections, SECTION.JOINTS, (w) => writeJoints(w, payload.joints));
  // Present with no particles too (as CHAINS below): a load then clears the liquid create() made.
  if (payload.liquidFun) {
    pushSection(sections, SECTION.LIQUIDFUN, (w) => writeLiquidFun(w, payload.liquidFun));
  }
  if (payload.decals?.tiles?.length) {
    pushSection(sections, SECTION.DECALS, (w) => writeDecals(w, payload.decals));
  }
  if (payload.sharedResources?.length) {
    pushSection(sections, SECTION.SHARED_RESOURCES2, (w) => writeSharedResources(w, payload.sharedResources));
  }
  // Present (even empty) when the pool was bound: a load then clears geometry the
  // saved entities did not have. Absent means "unknown" and a load leaves it alone.
  if (Array.isArray(payload.chains)) {
    pushSection(sections, SECTION.CHAINS2, (w) => writeChains(w, payload.chains));
  }
  if (Array.isArray(payload.fixtures)) {
    pushSection(sections, SECTION.FIXTURES2, (w) => writeFixtures(w, payload.fixtures));
  }
  if (Array.isArray(payload.meshes)) {
    pushSection(sections, SECTION.MESHES2, (w) => writeMeshes(w, payload.meshes));
  }
  if (payload.nav?.walkability) {
    pushSection(sections, SECTION.NAV, (w) => writeNav(w, payload.nav));
  }
  if (payload.timeScale != null || payload.simNowMs != null) {
    pushSection(sections, SECTION.TIME, (w) => writeTime(w, payload.timeScale, payload.simNowMs));
  }
  if (payload.tweens?.length) {
    pushSection(sections, SECTION.TWEENS2, (w) => writeTweens(w, payload.tweens));
  }
  if (payload.custom !== undefined && payload.custom !== null) {
    pushSection(sections, SECTION.CUSTOM, (w) => writeCustom(w, payload.custom));
  }
  if (payload.instanceFields) {
    pushSection(sections, SECTION.INSTANCE_FIELDS, (w) => writeInstanceFields(w, payload.instanceFields));
  }
  if (payload.names?.length) {
    pushSection(sections, SECTION.NAMES, (w) => writeNames(w, payload.names));
  }
  if (payload.spawnPins) {
    pushSection(sections, SECTION.SPAWN_PINS, (w) => writeSpawnPins(w, payload.spawnPins));
  }

  const out = new Writer();
  out.u16(sections.length);
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    out.u16(s.tag);
    out.u32(s.body.byteLength);
    out.raw(s.body);
  }
  return out.finish();
}

/**
 * A section written with a leading layout byte. A layout other than this build's reads as absent, with a warning.
 * @returns {*} read(reader), or null
 */
function readVersioned(map, tag, what, read) {
  if (!map[tag]) return null;
  const r = new Reader(map[tag]);
  const layout = r.u8();
  if (layout !== SECTION_LAYOUT) {
    console.warn(`[SaveGame] ${what} section layout ${layout} is not this build's; skipped`);
    return null;
  }
  return read(r);
}

/**
 * Decode uncompressed binary body into logical save payload.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {object}
 */
export function decodeBinarySaveBody(bytes) {
  const r = new Reader(bytes);
  const sectionCount = r.u16();
  const map = Object.create(null);
  for (let i = 0; i < sectionCount; i++) {
    const tag = r.u16();
    const len = r.u32();
    map[tag] = r.raw(len);
  }
  if (!map[SECTION.META]) throw new Error('SaveGame: missing META section');

  const meta = readMeta(new Reader(map[SECTION.META]));
  const time = map[SECTION.TIME] ? readTime(new Reader(map[SECTION.TIME])) : null;
  return {
    sceneName: meta.sceneName,
    engineVersion: meta.engineVersion,
    camera: map[SECTION.CAMERA] ? readCamera(new Reader(map[SECTION.CAMERA])) : null,
    sun: map[SECTION.SUN] ? readSun(new Reader(map[SECTION.SUN])) : null,
    entities: map[SECTION.ENTITIES] ? readEntities(new Reader(map[SECTION.ENTITIES])) : [],
    joints: map[SECTION.JOINTS] ? readJoints(new Reader(map[SECTION.JOINTS])) : [],
    liquidFun: map[SECTION.LIQUIDFUN]
      ? readLiquidFun(new Reader(map[SECTION.LIQUIDFUN]))
      : null,
    decals: map[SECTION.DECALS] ? readDecals(new Reader(map[SECTION.DECALS])) : null,
    sharedResources: readVersioned(map, SECTION.SHARED_RESOURCES2, 'shared resource', readSharedResources),
    chains: readVersioned(map, SECTION.CHAINS2, 'chain', readChains),
    fixtures: readVersioned(map, SECTION.FIXTURES2, 'fixture', readFixtures),
    meshes: readVersioned(map, SECTION.MESHES2, 'mesh', readMeshes),
    nav: map[SECTION.NAV] ? readNav(new Reader(map[SECTION.NAV])) : null,
    timeScale: time ? time.scale : null,
    simNowMs: time ? time.simNowMs : null,
    tweens: map[SECTION.TWEENS2] ? readTweens(new Reader(map[SECTION.TWEENS2])) : null,
    // A save whose scene had no onSaveGame has no CUSTOM section: null, not an error.
    custom: readVersioned(map, SECTION.CUSTOM, 'custom', readCustom),
    instanceFields: readVersioned(map, SECTION.INSTANCE_FIELDS, 'instance fields', readCustom),
    // Absent: the saved rows hold no number that has a name.
    names: readVersioned(map, SECTION.NAMES, 'names', readNames),
    // Absent: every saved entity goes where its class puts it.
    spawnPins: readVersioned(map, SECTION.SPAWN_PINS, 'spawn pin', readSpawnPins),
  };
}
