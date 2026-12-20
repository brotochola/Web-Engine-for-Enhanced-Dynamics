// E-691: columns and regions a cache line apart (nextColumnByte, E-113's rule). Laid back to back, a component's columns
// of 1 024·k entities started a multiple of 4 KB apart: a store to one and a later load of another waited on each other
// (4K aliasing) and a row's columns shared one L1 set (R-2991). Every component's columns, the render-queue memory's
// regions and Transform's pose channels without physics now start apart mod 4 KB; a block lies the same from any byte it
// is bound at (each worker binds it where its buffer holds it, the physics host with its own walk); a count of 0 and a
// region of 0 bytes take no room.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { LightOccluder } from '../../src/components/lightOccluder.js';
import { bindPhysicsComponents } from '../../src/box2d/physicsHost.js';
import { createWeedPosePayload } from '../../src/box2d/box2dHotFields.js';
import { computeBufferSize } from '../../src/render/renderQueueLayout.js';
import { laySchema, nextColumnByte } from '../../src/util/schemaLayout.js';
import { alignToLine, layoutRegions, renderQueueMemoryRegions } from '../../src/util/wasmMemoryMap.js';

const COMPONENTS = [
  Transform, SpriteRenderer, RigidBody, Collider, ShadowCaster, DecorationComponent, BulletComponent, LightEmitter,
  AdobeAnimComponent, LpcAnimComponent, DirectionalSprite, MeshRenderer, LightOccluder,
];

/** C's columns laid from `at` for `count` entities: [name, byteOffset, byteLength] in schema order. */
function columnsOf(C, count, at) {
  C.getBufferSize(count); // the entity id columns take the scene's width
  const out = [];
  const bytes = laySchema(C.ARRAY_SCHEMA, (spec) => C._schemaEntry(spec), count, 0, null, null);
  laySchema(C.ARRAY_SCHEMA, (spec) => C._schemaEntry(spec), count, at, new ArrayBuffer(at + bytes), (name, view) => {
    out.push([name, view.byteOffset, view.byteLength]);
  });
  return { columns: out, bytes };
}

/** The most columns (or regions) that start at one address mod 4 KB, and which. */
function mostAtOneOffset(starts) {
  const at = new Map();
  for (const [name, byte] of starts) at.set(byte & 4095, [...(at.get(byte & 4095) || []), name]);
  return [...at.values()].sort((a, b) => b.length - a.length)[0];
}

test('nextColumnByte: a cache line past the next line boundary', () => {
  assert.deepEqual([0, 1, 63, 64, 65, 4096, 4097].map(nextColumnByte), [64, 128, 128, 128, 192, 4160, 4224]);
  // Past 2 GB too (N-685: int32 math turned a block's size negative).
  assert.equal(nextColumnByte(2 ** 31 - 1), 2 ** 31 + 64);
});

for (const C of COMPONENTS) {
  test(`${C.name}: its columns start apart mod 4 KB, in their block, one after another`, () => {
    for (const count of [1024, 3072, 4096, 8192, 65536, 4000, 65535]) {
      const { columns, bytes } = columnsOf(C, count, 0);
      let end = 0;
      for (const [name, byte, length] of columns) {
        assert.ok(byte >= end, `${C.name}.${name} after the column before it (${count})`);
        assert.equal(byte % 64, 0, `${C.name}.${name} on a line of its block (${count})`);
        end = byte + length;
      }
      assert.equal(end, bytes, `${C.name}: the block ends with its last column (${count})`);
      // A multiple of 4 096 entries: every column's size a multiple of 4 KB, each 64 B on from the one before.
      const most = mostAtOneOffset(columns.map(([name, byte]) => [name, byte]));
      if (count % 4096 === 0) assert.equal(most.length, 1, `${C.name} at ${count}: ${most} at one address mod 4 KB`);
      if (count % 1024 !== 0) continue;
      // 1 024·k: a byte column's 1 KB can bring the 64 B steps round 4 KB again, for columns 16 or more apart only.
      for (let i = 0; i < columns.length; i++) {
        for (let j = i + 1; j < i + 16 && j < columns.length; j++) {
          assert.notEqual(columns[i][1] & 4095, columns[j][1] & 4095, `${C.name} at ${count}: ${columns[i][0]} and ${columns[j][0]}`);
        }
      }
    }
  });
}

test('a block lies the same from any multiple of 8 (every worker binds it at its own byte)', () => {
  for (const C of COMPONENTS) {
    const from0 = columnsOf(C, 4096, 0);
    for (const at of [8, 64 * 7, 4104]) {
      const fromAt = columnsOf(C, 4096, at);
      assert.equal(fromAt.bytes, from0.bytes, `${C.name}: the same size from ${at}`);
      assert.deepEqual(fromAt.columns.map(([name, byte, length]) => [name, byte - at, length]), from0.columns, `${C.name} from ${at}`);
    }
  }
});

test('a count of 0 lays every column at the block\'s byte and takes no room', () => {
  for (const C of [RigidBody, Collider, ShadowCaster, LightOccluder]) {
    assert.equal(C.getBufferSize(0), 0, C.name);
    const { columns } = columnsOf(C, 0, 64);
    for (const [name, byte] of columns) assert.equal(byte, 64, `${C.name}.${name}`);
  }
});

test('Component.initializeArrays and the physics host bind the same columns at the same bytes', () => {
  const count = 4096;
  const at = { Transform: 64, RigidBody: 64 * 3, Collider: 64 * 5 };
  const data = {};
  for (const C of [Transform, RigidBody, Collider]) {
    data[C.name] = new SharedArrayBuffer(at[C.name] + C.getBufferSize(count));
    C.initializeArrays(data[C.name], count, at[C.name]);
  }
  const bound = bindPhysicsComponents(data, at, count, 16);
  for (const [C, views] of [[Transform, bound.transform], [RigidBody, bound.rigidBody], [Collider, bound.collider]]) {
    assert.deepEqual(Object.keys(views), Object.keys(C.ARRAY_SCHEMA), `${C.name}: the same columns`);
    for (const name of Object.keys(views)) {
      assert.equal(views[name].byteOffset, C[name].byteOffset, `${C.name}.${name} at the same byte`);
      assert.equal(views[name].length, C[name].length, `${C.name}.${name} the same length`);
    }
  }
  assert.equal(bound.transformLinks.life.byteOffset, Transform.life.byteOffset, 'the link region at the same byte');
});

test('layoutRegions: the first region at 0, each next a line past the line after the one before, empty ones in no room', () => {
  const map = layoutRegions([
    { name: 'a', owner: 't', bytes: 100 },
    { name: 'none', owner: 't', bytes: 0 },
    { name: 'b', owner: 't', bytes: 4096 },
    { name: 'c', owner: 't', bytes: 4096 },
    { name: 'last', owner: 't', bytes: 0 },
  ]);
  assert.deepEqual(
    Object.fromEntries(Object.entries(map.regions).map(([name, r]) => [name, r.byte])),
    { a: 0, none: 128, b: 192, c: 4352, last: 8448 },
  );
  assert.equal(map.bytes, alignToLine(4352 + 4096));
  assert.ok(map.regions.last.byte <= map.bytes, 'an empty region past the rest stays inside the memory');
  // Twenty regions of 4 096·k bytes: each at an address of its own mod 4 KB.
  const columns = layoutRegions(Array.from({ length: 20 }, (_, i) => ({ name: `r${i}`, owner: 't', bytes: 16384 * (1 + (i % 3)) })));
  assert.equal(mostAtOneOffset(Object.entries(columns.regions).map(([name, r]) => [name, r.byte])).length, 1);
});

test('the render-queue memory: its per-entity regions of 1 024·k entities start apart mod 4 KB', () => {
  for (const e of [4096, 65536]) {
    const map = renderQueueMemoryRegions(computeBufferSize(e), 0, e, 256,
      { entities: e, spriteBytes: SpriteRenderer.getBufferSize(e), casterBytes: ShadowCaster.getBufferSize(e) },
      null, 0, { entities: e, transformBytes: Transform.getBufferSize(e), colliderBytes: Collider.getBufferSize(e) }, null);
    const regions = Object.entries(map.regions).sort((p, q) => p[1].byte - q[1].byte);
    let end = 0;
    for (const [name, r] of regions) {
      assert.equal(r.byte % 64, 0, `${name} on a line`);
      assert.ok(r.byte >= end, `${name} after the region before it`);
      if (r.bytes > 0) end = r.byte + r.bytes;
    }
    // Back to back, eight of them started at one address mod 4 KB (the emit's collector, its warnings, ShadowCaster's block).
    const big = regions.filter(([, r]) => r.bytes >= 4096).map(([name, r]) => [name, r.byte]);
    const most = mostAtOneOffset(big);
    assert.ok(most.length <= 2, `${e} entities: ${most} at one address mod 4 KB`);
  }
});

test('Transform\'s pose without physics: five channels a line apart, in the region the render-queue memory gives them', () => {
  for (const e of [1024, 4096, 65536, 4000]) {
    const map = renderQueueMemoryRegions(computeBufferSize(e), 0, e, 256, null, null, 0,
      { entities: e, transformBytes: Transform.getBufferSize(e), colliderBytes: Collider.getBufferSize(e) }, null);
    const region = map.regions.transformPose;
    const memory = new SharedArrayBuffer(map.bytes);
    const payload = createWeedPosePayload(e, memory, region.byte);
    const starts = payload.channelOffsets.map((word) => word * 4);
    for (let c = 0; c < starts.length; c++) {
      assert.ok(starts[c] >= region.byte && starts[c] + e * 4 <= region.byte + region.bytes, `channel ${c} in the region (${e})`);
      if (c > 0) assert.equal(starts[c], region.byte + nextColumnByte(starts[c - 1] + e * 4 - region.byte), `channel ${c} (${e})`);
    }
    if (e % 1024 === 0) assert.equal(mostAtOneOffset(starts.map((s, c) => [c, s])).length, 1, `${e}: one address mod 4 KB a channel`);
    // On a buffer of its own: the same channels from 0, as every worker binds them (bindWeedPoseFields).
    const own = createWeedPosePayload(e);
    assert.deepEqual(own.channelOffsets.map((word) => word * 4), starts.map((s) => s - region.byte));
    assert.equal(own.sab.byteLength, region.bytes);
  }
});
