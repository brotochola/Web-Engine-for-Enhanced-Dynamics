// A tree of plain values (objects, lists, strings, numbers) and typed arrays, in shared memory and in a file. In memory its
// typed arrays are views of one SharedArrayBuffer, equal arrays one view, so a postMessage carries references. In a file it
// is the same block as it lies in memory beside a small JSON that says where each view starts: reading it back is one copy
// and a JSON.parse of names, with no loop over the values.
//
// A file, little-endian: 4 bytes of its kind, u32 its version, then one gzip stream: u32 the JSON's bytes, u32 the block's,
// the JSON, zeros to 8 bytes, the block. In the JSON a view is { "$": [type, byte, length] }, and an object or list that the
// tree holds in several places is written once and is { "=": its place in the JSON's `repeated` }.

const TYPES = Object.fromEntries(
  [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array]
    .map((type) => [type.name, type]),
);
const HEADER_BYTES = 8;

const aligned = (bytes) => Math.ceil(bytes / 8) * 8;
const isTree = (value) => value !== null && typeof value === 'object';
const bytesOf = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

function hashBytes(bytes) {
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h;
}

function equalBytes(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Each value that is an object or a list, once: `visit(value)` before its children, which it may replace. */
function walk(value, visit, seen = new Set()) {
  if (!isTree(value) || ArrayBuffer.isView(value) || seen.has(value)) return;
  seen.add(value);
  visit(value);
  for (const key of Object.keys(value)) walk(value[key], visit, seen);
}

/**
 * The tree's typed arrays moved, in place, into one SharedArrayBuffer: every one a view of it, equal ones the same view.
 * @template T
 * @param {T} tree
 * @param {(key: string) => boolean} [ownArray] the fields whose array is never shared with an equal one (written later)
 * @returns {T}
 */
export function shareTree(tree, ownArray = () => false) {
  /** Each distinct array, its byte in the block and the places that read it. */
  const distinct = [];
  const byHash = new Map();
  let bytes = 0;
  walk(tree, (node) => {
    for (const key of Object.keys(node)) {
      const view = node[key];
      if (!ArrayBuffer.isView(view)) continue;
      const content = bytesOf(view);
      let alike = [];
      if (!ownArray(key)) {
        const hash = `${view.constructor.name}:${view.length}:${hashBytes(content)}`;
        alike = byHash.get(hash) ?? [];
        byHash.set(hash, alike);
      }
      let entry = alike.find((e) => equalBytes(bytesOf(e.view), content));
      if (entry === undefined) {
        entry = { view, byte: bytes, readers: [] };
        bytes += aligned(view.byteLength);
        alike.push(entry);
        distinct.push(entry);
      }
      entry.readers.push([node, key]);
    }
  });
  const block = new SharedArrayBuffer(Math.max(8, bytes));
  for (const { view, byte, readers } of distinct) {
    const shared = new view.constructor(block, byte, view.length);
    shared.set(view);
    for (const [node, key] of readers) node[key] = shared;
  }
  return tree;
}

/** The objects and lists the tree holds in more than one place. */
function repeatedIn(tree) {
  const places = new Map();
  walk(tree, (node) => {
    for (const child of Object.values(node)) {
      if (isTree(child) && !ArrayBuffer.isView(child)) places.set(child, (places.get(child) ?? 0) + 1);
    }
  });
  return [...places].filter(([, count]) => count > 1).map(([value]) => value);
}

async function pipe(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}

/**
 * A tree as a file's bytes.
 * @param {string} kind four ASCII characters
 * @param {number} version
 * @param {object} tree shareTree's (one block), or any whose arrays it may move into one
 * @returns {Promise<Uint8Array>}
 */
export async function encodeTree(kind, version, tree) {
  const blocks = new Set();
  walk(tree, (node) => { for (const v of Object.values(node)) if (ArrayBuffer.isView(v)) blocks.add(v.buffer); });
  if (blocks.size > 1) throw new Error('encodeTree: the tree\'s arrays are in several buffers (shareTree puts them in one)');
  const [block = new ArrayBuffer(0)] = blocks;
  const repeated = repeatedIn(tree);
  const placeOf = new Map(repeated.map((value, i) => [value, i]));
  const written = (value) => {
    if (!isTree(value)) return value;
    if (ArrayBuffer.isView(value)) return { $: [value.constructor.name, value.byteOffset, value.length] };
    if (placeOf.has(value)) return { '=': placeOf.get(value) };
    return children(value);
  };
  const children = (value) => (Array.isArray(value)
    ? value.map(written)
    : Object.fromEntries(Object.entries(value).map(([key, v]) => [key, written(v)])));
  const json = new TextEncoder().encode(JSON.stringify({ tree: children(tree), repeated: repeated.map(children) }));
  const body = new Uint8Array(aligned(8 + json.length) + block.byteLength);
  new DataView(body.buffer).setUint32(0, json.length, true);
  new DataView(body.buffer).setUint32(4, block.byteLength, true);
  body.set(json, 8);
  body.set(new Uint8Array(block), aligned(8 + json.length));
  const packed = await pipe(body, new CompressionStream('gzip'));
  const file = new Uint8Array(HEADER_BYTES + packed.length);
  file.set(new TextEncoder().encode(kind).subarray(0, 4));
  new DataView(file.buffer).setUint32(4, version, true);
  file.set(packed, HEADER_BYTES);
  return file;
}

/** The version of a file of this kind, or null for other bytes. */
export function treeFileVersion(kind, bytes) {
  const file = ArrayBuffer.isView(bytes) ? bytesOf(bytes) : new Uint8Array(bytes);
  if (file.length < HEADER_BYTES || String.fromCharCode(...file.subarray(0, 4)) !== kind) return null;
  return new DataView(file.buffer, file.byteOffset).getUint32(4, true);
}

/**
 * The tree of a file whose kind and version the caller has checked (treeFileVersion), its arrays views of one new
 * SharedArrayBuffer, one view for what was one array.
 * @param {ArrayBuffer | ArrayBufferView} bytes
 * @returns {Promise<object>}
 */
export async function decodeTree(bytes) {
  const file = ArrayBuffer.isView(bytes) ? bytesOf(bytes) : new Uint8Array(bytes);
  const body = await pipe(file.subarray(HEADER_BYTES), new DecompressionStream('gzip'));
  const head = new DataView(body.buffer, body.byteOffset);
  const jsonBytes = head.getUint32(0, true);
  const blockBytes = head.getUint32(4, true);
  const { tree, repeated } = JSON.parse(new TextDecoder().decode(body.subarray(8, 8 + jsonBytes)));
  const block = new SharedArrayBuffer(Math.max(8, blockBytes));
  const at = aligned(8 + jsonBytes);
  new Uint8Array(block).set(body.subarray(at, at + blockBytes));
  const views = new Map();
  const viewAt = (type, byte, length) => {
    const key = `${type}:${byte}:${length}`;
    if (!views.has(key)) views.set(key, new TYPES[type](block, byte, length));
    return views.get(key);
  };
  const read = (value) => {
    if (!isTree(value)) return value;
    if (value.$ !== undefined) return viewAt(...value.$);
    if (value['='] !== undefined) return repeated[value['=']];
    return children(value);
  };
  const children = (value) => {
    for (const key of Object.keys(value)) value[key] = read(value[key]);
    return value;
  };
  for (const value of repeated) children(value);
  return children(tree);
}
