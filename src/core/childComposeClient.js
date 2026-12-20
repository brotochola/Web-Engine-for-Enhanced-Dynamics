// N-711: logic's walk of the entity trees in WebAssembly (wasm/childCompose.c), the logic workers' only one. The kernel
// reads and writes Transform's columns where every scene keeps them, the engine block, and walks the child list in the
// block's childWalk region (childWalkLayout.js), which every logic worker shares; its table there holds the columns' byte
// offsets, written by each worker with the same values. Without the block, or with one of the columns outside it,
// nothing walks (ChildLinks says so once). E-698: the columns include the marks for logic's capture (Transform._poseMoved
// and _poseTurned), which the kernel sets where it changes a pose: a ChildLinks bound without them does not walk.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { CHILD_COMPOSE_SLOTS } from '../wasm/kernelTables.js';
import { childWalkViews } from './childWalkLayout.js';

const WALKS = ['compose_children', 'compose_children_mixed', 'compose_children_u32', 'compose_children_mixed_u32'];

/**
 * The kernel on the engine block's memory and the childWalk region's views, at the end of a logic worker's init; null
 * when the scene has no engine block (a load that failed).
 * @param {WebAssembly.Memory | null} memory
 * @param {{ childWalkByte: number, entities: number } | null} collect its layout (renderQueueMemory.js collectLayout)
 */
export async function loadChildComposeKernel(memory, collect) {
  if (!memory || !collect || !(collect.childWalkByte > 0)) return null;
  return childComposeKernelOf(await loadWasmKernel('childCompose', engineWasmUrl, memory, WALKS), memory, collect);
}

/**
 * The kernel on an instance's walks in `memory` (its exports, by name: loadChildComposeKernel's, or one a harness makes
 * at once), its list in collect's childWalk region.
 * @param {Record<string, Function>} k
 * @param {WebAssembly.Memory} memory
 * @param {{ childWalkByte: number, entities: number }} collect
 */
export function childComposeKernelOf(k, memory, collect) {
  const region = childWalkViews(memory.buffer, collect.childWalkByte, collect.entities | 0);
  // No list built yet in this scene (a memory kept from another scene must not lend it one of the same link version):
  // at worst a logic worker already composing builds its list once more.
  region.built.fill(0);
  return {
    buffer: memory.buffer,
    walk16: k[WALKS[0]],
    walkMixed16: k[WALKS[1]],
    walk32: k[WALKS[2]],
    walkMixed32: k[WALKS[3]],
    region,
  };
}

/**
 * `links` on the kernel: its list in the shared region and the kernel's table written for the columns it is bound to
 * now (bind, bindPose); no walk when one of those columns is not in the kernel's memory. Again whenever a
 * column moves (logic binds Transform's pose on Box2D's memory at box2dReady).
 * @param {import('./childLinks.js').ChildLinks} links
 * @param {NonNullable<Awaited<ReturnType<typeof loadChildComposeKernel>>>} kernel
 * @returns {boolean} whether the kernel walks
 */
export function connectChildKernel(links, kernel) {
  if (!links.shared) links.bindWalk(kernel.region);
  const table = columnTable(links, kernel);
  if (table === null) {
    links.dropKernel();
    return false;
  }
  // Whole, over the same values: another logic worker composes with it on other frames.
  kernel.region.table.set(table);
  // The parent column's width: 32-bit entity ids, or 16.
  const wide = links.parent.BYTES_PER_ELEMENT === 4;
  links.bindKernel(wide ? kernel.walk32 : kernel.walk16, wide ? kernel.walkMixed32 : kernel.walkMixed16, kernel.region.tableByte);
  return true;
}

/** The kernel's table for links' columns, in CHILD_COMPOSE_SLOTS order; null when one is not in kernel.buffer. */
function columnTable(links, kernel) {
  if (!links.shared) return null;
  const columns = {
    list: links.list,
    kind: links.kind,
    turn: links.turn,
    cos: links.cos,
    sin: links.sin,
    queued: links.queued,
    parent: links.parent,
    active: links.active,
    life: links.life,
    parentLife: links.parentLife,
    x: links.x,
    y: links.y,
    rotation: links.rotation,
    rotC: links.rotC,
    rotS: links.rotS,
    localX: links.localX,
    localY: links.localY,
    localRot: links.localRot,
    z: links.z,
    localZ: links.localZ,
    moved: links.moved,
    turned: links.turned,
  };
  const n = links.entityCount;
  const table = new Uint32Array(CHILD_COMPOSE_SLOTS.length);
  for (let s = 0; s < CHILD_COMPOSE_SLOTS.length; s++) {
    const name = CHILD_COMPOSE_SLOTS[s];
    if (name === 'none') {
      table[s] = links.none >>> 0;
      continue;
    }
    const column = columns[name];
    if (!column || column.buffer !== kernel.buffer || column.length < n) return null;
    table[s] = column.byteOffset;
  }
  return table;
}
