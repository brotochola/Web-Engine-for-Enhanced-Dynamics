/**
 * How a heap grew between two snapshots of the same isolate: each class's net growth (its objects and bytes now, less
 * those of before), and for a class the references that keep its new objects alive, up to the root. The tool behind a
 * growth that soak.mjs reports (its --snapshots saves the pairs); a snapshot saved from DevTools works the same.
 *
 *   node tests/bench/heapSnapshotDiff.mjs <before.heapsnapshot> <after.heapsnapshot> [--top 25]
 *     [--retainers "<class name>"] [--paths 5]
 *
 * An object alive in both keeps its id, so --retainers takes the objects made after the first snapshot and still held at
 * the second. Those are not a leak by themselves: a scene loaded again is all new objects. The net growth is.
 */
import fs from 'node:fs';

import { isCli, parseArgs } from './microbenchHelpers.mjs';

export const readSnapshot = (file) => snapshotOf(fs.readFileSync(file, 'utf8'));

/** A snapshot's tables with the field offsets its header names. */
export function snapshotOf(text) {
  const raw = JSON.parse(text);
  const { meta } = raw.snapshot;
  const at = (fields, name) => fields.indexOf(name);
  return {
    nodes: raw.nodes,
    edges: raw.edges,
    strings: raw.strings,
    nodeTypes: meta.node_types[0],
    edgeTypes: meta.edge_types[0],
    nodeSize: meta.node_fields.length,
    edgeSize: meta.edge_fields.length,
    type: at(meta.node_fields, 'type'),
    name: at(meta.node_fields, 'name'),
    id: at(meta.node_fields, 'id'),
    size: at(meta.node_fields, 'self_size'),
    edgeCount: at(meta.node_fields, 'edge_count'),
    edgeType: at(meta.edge_fields, 'type'),
    edgeName: at(meta.edge_fields, 'name_or_index'),
    edgeTo: at(meta.edge_fields, 'to_node'),
  };
}

const typeOf = (s, n) => s.nodeTypes[s.nodes[n + s.type]];

/** A node's class: an object's constructor name; a string, a piece of code and the like by their kind. */
function classOf(s, n) {
  const type = typeOf(s, n);
  const name = s.strings[s.nodes[n + s.name]];
  if (type === 'object' || type === 'native' || type === 'closure') return `${type === 'object' ? '' : `${type} `}${name || '(anonymous)'}`.slice(0, 90);
  if (type === 'hidden' || type === 'code' || type === 'array' || type === 'object shape') return `(${type}) ${name}`.slice(0, 90);
  return `(${type})`;
}

/**
 * The buffers' bytes that the isolate holds on to, each buffer once however many objects show it: { own, shared }.
 * V8's own count of them (Runtime.getHeapUsage) leaves the shared ones out. A buffer that another thread sent is one of the
 * browser's objects ('native'), one made here is not.
 */
export function bufferBytesOf(s) {
  const out = { own: 0, shared: 0 };
  const seen = new Set();
  const kinds = new Map([['ArrayBuffer', 'own'], ['native ArrayBuffer', 'own'], ['SharedArrayBuffer', 'shared'], ['native SharedArrayBuffer', 'shared']]);
  for (let n = 0, e = 0; n < s.nodes.length; n += s.nodeSize) {
    const last = e + s.nodes[n + s.edgeCount] * s.edgeSize;
    const kind = kinds.get(classOf(s, n));
    if (kind) {
      for (let i = e; i < last; i += s.edgeSize) {
        const to = s.edges[i + s.edgeTo];
        if (s.strings[s.edges[i + s.edgeName]] !== 'backing_store' || seen.has(to)) continue;
        seen.add(to);
        out[kind] += s.nodes[to + s.size];
      }
    }
    e = last;
  }
  return out;
}

/** How many live objects each class has: name -> { count, bytes }. The browser's own objects (a WebGLTexture) are `native `. */
export function classesOf(s) {
  const rows = new Map();
  for (let n = 0; n < s.nodes.length; n += s.nodeSize) {
    const name = classOf(s, n);
    const row = rows.get(name) ?? { count: 0, bytes: 0 };
    row.count++;
    row.bytes += s.nodes[n + s.size];
    rows.set(name, row);
  }
  return rows;
}

/** The new nodes of `after` (their offsets), by id. */
function newNodes(before, after) {
  const old = new Set();
  for (let n = 0; n < before.nodes.length; n += before.nodeSize) old.add(before.nodes[n + before.id]);
  const out = [];
  for (let n = 0; n < after.nodes.length; n += after.nodeSize) if (!old.has(after.nodes[n + after.id])) out.push(n);
  return out;
}

/** [{ name, count, bytes }], each class's net growth from `before` to `after`, the most bytes first. */
export function growthByClass(before, after) {
  const [was, is] = [classesOf(before), classesOf(after)];
  const none = { count: 0, bytes: 0 };
  return [...new Set([...is.keys(), ...was.keys()])].map((name) => {
    const [b, a] = [was.get(name) ?? none, is.get(name) ?? none];
    return { name, count: a.count - b.count, bytes: a.bytes - b.bytes };
  }).sort((x, y) => y.bytes - x.bytes);
}

/**
 * The shortest chain of references from the root to each new object of class `name`, joined as text and counted:
 * [{ path, count }]. Weak references hold nothing and are left out.
 */
export function retainersOf(before, after, name) {
  const s = after;
  const parent = new Int32Array(s.nodes.length / s.nodeSize).fill(-1);
  const via = new Int32Array(parent.length).fill(-1);
  const firstEdge = new Int32Array(parent.length);
  for (let i = 0, e = 0; i < parent.length; i++) {
    firstEdge[i] = e;
    e += s.nodes[i * s.nodeSize + s.edgeCount] * s.edgeSize;
  }
  const queue = [0];
  parent[0] = 0;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    const last = firstEdge[i] + s.nodes[i * s.nodeSize + s.edgeCount] * s.edgeSize;
    for (let e = firstEdge[i]; e < last; e += s.edgeSize) {
      if (s.edgeTypes[s.edges[e + s.edgeType]] === 'weak') continue;
      const to = s.edges[e + s.edgeTo] / s.nodeSize;
      if (parent[to] !== -1) continue;
      parent[to] = i;
      via[to] = e;
      queue.push(to);
    }
  }
  const edgeText = (e) => {
    const type = s.edgeTypes[s.edges[e + s.edgeType]];
    const v = s.edges[e + s.edgeName];
    // Two objects of one array are one path, so its index is left out.
    return type === 'element' ? '[]' : type === 'hidden' ? `{${v}}` : `.${s.strings[v]}`;
  };
  const paths = new Map();
  for (const n of newNodes(before, after)) {
    if (classOf(s, n) !== name) continue;
    const steps = [];
    let i = n / s.nodeSize;
    if (parent[i] === -1) steps.push('(held by weak references only)');
    for (let guard = 0; parent[i] !== -1 && i !== 0 && guard < 60; guard++) {
      steps.push(`${edgeText(via[i])} → ${classOf(s, i * s.nodeSize)}`);
      i = parent[i];
    }
    const path = steps.reverse().join('\n      ');
    paths.set(path, (paths.get(path) || 0) + 1);
  }
  return [...paths].map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count);
}

if (isCli(import.meta.url)) {
  const files = process.argv.slice(2).filter((a) => a.endsWith('.heapsnapshot'));
  const args = parseArgs();
  if (files.length !== 2) {
    console.error('usage: heapSnapshotDiff.mjs <before.heapsnapshot> <after.heapsnapshot> [--top N] [--retainers "<class>"] [--paths N]');
    process.exit(2);
  }
  const [before, after] = files.map(readSnapshot);
  if (args.retainers) {
    const rows = retainersOf(before, after, String(args.retainers));
    console.log(`${rows.reduce((n, r) => n + r.count, 0)} new ${args.retainers}, ${rows.length} paths`);
    for (const r of rows.slice(0, Number(args.paths ?? 5))) console.log(`\n  x${r.count}\n      ${r.path}`);
  } else {
    const rows = growthByClass(before, after);
    console.log(`net growth: ${rows.reduce((n, r) => n + r.count, 0)}, ${(rows.reduce((n, r) => n + r.bytes, 0) / 1024).toFixed(0)} KB`);
    for (const r of rows.slice(0, Number(args.top ?? 25))) console.log(`${(r.bytes / 1024).toFixed(1).padStart(9)} KB ${String(r.count).padStart(7)}  ${r.name}`);
  }
}
