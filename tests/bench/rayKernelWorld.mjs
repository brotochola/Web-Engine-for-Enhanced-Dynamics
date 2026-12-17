/**
 * Ray's kernels on a world that a bench or a test laid out in plain arrays (the columns of Transform, Collider,
 * ColliderFixture and ChainPoints, and the grid): copies them into one shared memory, as the engine block holds them,
 * points the classes at the copies and connects the kernels there, as a logic worker does. Columns the world left out are
 * made as a spawn leaves them (no turn, no polygon, no pieces).
 */
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Grid } from '../../src/core/grid.js';
import { loadRayKernel } from '../../src/core/rayClient.js';
import { Ray } from '../../src/core/ray.js';
import { RAY_TABLE_BYTES } from '../../src/util/wasmMemoryMap.js';

const VERTS = 8;

/** Each column: its class, its name, what it is when the world left it out, and its values an entity. */
const ENTITY_COLUMNS = [
  [Transform, 'active', Uint8Array], [Transform, 'x', Float32Array], [Transform, 'y', Float32Array],
  [Transform, 'rotC', Float32Array, 1, 1], [Transform, 'rotS', Float32Array],
  [Collider, 'active', Uint8Array], [Collider, 'shapeType', Uint8Array], [Collider, 'collisionLayer', Uint8Array],
  [Collider, 'offsetX', Float32Array], [Collider, 'offsetY', Float32Array], [Collider, 'radius', Float32Array],
  [Collider, 'width', Float32Array], [Collider, 'height', Float32Array], [Collider, 'polyCount', Uint8Array],
  [Collider, 'fixtureCount', Uint16Array],
  [Collider, 'collisionMask', Uint32Array, 1, 0xffffffff],
  [Collider, 'polyVertexX', Float32Array, VERTS], [Collider, 'polyVertexY', Float32Array, VERTS],
  [Collider, 'polyNormalX', Float32Array, VERTS], [Collider, 'polyNormalY', Float32Array, VERTS],
];
const POOL_COLUMNS = [
  ...['active', 'next', 'vertCount', 'vertexX', 'vertexY', 'normalX', 'normalY', 'head'].map((name) => [ColliderFixture, name]),
  ...['xy', 'begin', 'count', 'loop'].map((name) => [ChainPoints, name]),
];

export async function connectRays() {
  const n = Transform.active.length;
  const columns = ENTITY_COLUMNS.map(([of, name, Ctor, each = 1, value = 0]) => [of, name, of[name] ?? new Ctor(n * each).fill(value)]);
  columns.push(...POOL_COLUMNS.filter(([of, name]) => of[name]).map(([of, name]) => [of, name, of[name]]));
  columns.push([Grid, '_gridCounts', Grid._gridCounts]);
  let bytes = 64 + RAY_TABLE_BYTES;
  const at = columns.map(([, , from]) => {
    const byte = bytes;
    bytes = (bytes + from.byteLength + 63) & ~63;
    return byte;
  });
  const pages = Math.ceil(bytes / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  columns.forEach(([of, name, from], k) => {
    of[name] = new from.constructor(memory.buffer, at[k], from.length);
    of[name].set(from);
  });
  const { _gridCounts: cells, _gridEntities: ids } = Grid;
  Grid._gridEntities = new ids.constructor(memory.buffer, cells.byteOffset, ids.length);
  await loadRayKernel(memory, { rayTableByte: 64 });
  if (Ray._sightKernel === null) throw new Error('rayKernelWorld: the kernels are not connected');
}
