import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVE_MAGIC,
  SAVE_FORMAT_VERSION,
  isEntityClassSerializable,
  shouldSaveEntity,
  encodeSaveUncompressed,
  decodeSaveUncompressed,
  encodeSave,
  decodeSave,
  applyEntitySaveRestore,
  componentSchemaFingerprint,
} from '../../src/core/save/entitySaveSnapshot.js';
import { Component } from '../../src/core/component.js';
import { entityTable, tableField } from '../helpers/saveTable.mjs';

class FakeSerializable extends Component {
  static ARRAY_SCHEMA = {
    active: Uint8Array,
    hp: Float32Array,
  };
}

class FakeStatic extends Component {
  static ARRAY_SCHEMA = {
    active: Uint8Array,
  };
}

class FakeEntity {
  static serializable = true;
  static name = 'FakeEntity';
  static _componentClassMap = {
    FakeSerializable,
  };
}

class OtherEntity {
  static name = 'OtherEntity';
  static _componentClassMap = {
    FakeStatic,
  };
}

function samplePayload(overrides = {}) {
  return {
    sceneName: 'TestScene',
    engineVersion: '0.0.0-test',
    camera: [1, 2, 3, 4, 5, 6],
    sun: null,
    entities: [
      entityTable('FakeEntity', [7], {
        FakeSerializable: { fingerprint: 1, fields: { active: Uint8Array.of(1), hp: Float32Array.of(42.5) } },
      }),
    ],
    joints: [],
    liquidFun: null,
    decals: null,
    ...overrides,
  };
}

test('isEntityClassSerializable respects static flag', () => {
  assert.equal(isEntityClassSerializable(FakeEntity), true);
  assert.equal(isEntityClassSerializable(OtherEntity), false);
});

test('shouldSaveEntity requires serializable + active', () => {
  const active = new Uint8Array([0, 1, 1]);
  assert.equal(shouldSaveEntity(FakeEntity, 0, { active }), false);
  assert.equal(shouldSaveEntity(FakeEntity, 1, { active }), true);
  assert.equal(shouldSaveEntity(OtherEntity, 1, { active }), false);
});

test('a serializable class can leave some of its entities out of a save (N-5)', () => {
  class Chunk {
    static serializable = true;
    static shouldSaveEntity(i) {
      return i !== 1;
    }
  }
  const active = new Uint8Array([1, 1, 1]);
  assert.equal(shouldSaveEntity(Chunk, 0, { active }), true);
  assert.equal(shouldSaveEntity(Chunk, 1, { active }), false);
  assert.equal(shouldSaveEntity(Chunk, 2, { active }), true);
});

test('SAVE_FORMAT_VERSION is 12 (DX-GPUDECALS: decal tiles premultiplied, read back from the GPU; N-546: the .lpc columns and z of v0.18.0; DX-ONEPATH decision 2: u16 sprite ids; N-303 CR-33: META without the layout hint; N-329: the sim clock; N-314: decal tiles deflated; E-539: entities by columns)', () => {
  assert.equal(SAVE_FORMAT_VERSION, 12);
});

test('binary uncompressed roundtrip', () => {
  const payload = samplePayload();
  const bytes = encodeSaveUncompressed(payload);
  const decoded = decodeSaveUncompressed(bytes);
  assert.equal(decoded.magic, SAVE_MAGIC);
  assert.equal(decoded.formatVersion, 12);
  assert.equal(decoded.sceneName, 'TestScene');
  assert.equal(decoded.entities.length, 1);
  assert.deepEqual([...decoded.entities[0].indices], [7]);
  const hp = tableField(decoded.entities[0], 'FakeSerializable', 'hp');
  assert.ok(hp instanceof Float32Array, 'a column comes back as its own kind');
  assert.equal(hp[0], 42.5);
  assert.equal(decoded.entities[0].components[0].fingerprint, 1);
  assert.deepEqual(decoded.camera, [1, 2, 3, 4, 5, 6]);
});

test('binary deflate roundtrip', async () => {
  const payload = samplePayload({
    entities: [entityTable('A', [0])],
    camera: null,
  });
  const compressed = await encodeSave(payload);
  assert.ok(compressed.byteLength > 0);
  const decoded = await decodeSave(compressed);
  assert.equal(decoded.entities[0].typeName, 'A');
  assert.equal(decoded.formatVersion, 12);
});

test('applyEntitySaveRestore writes a row of SoA fields', () => {
  const sab = new SharedArrayBuffer(FakeSerializable.getBufferSize(4));
  FakeSerializable.initializeArrays(sab, 4);
  FakeSerializable.active[2] = 0;
  FakeSerializable.hp[2] = 0;

  const table = entityTable('FakeEntity', [5, 6], {
    FakeSerializable: {
      fingerprint: componentSchemaFingerprint(FakeSerializable),
      fields: { active: Uint8Array.of(0, 1), hp: Float32Array.of(7, 99) },
    },
  });
  applyEntitySaveRestore(2, FakeEntity, { table, row: 1 });

  assert.equal(FakeSerializable.active[2], 1);
  assert.equal(FakeSerializable.hp[2], 99);
});

test('decode rejects bad magic', () => {
  assert.throws(() => decodeSaveUncompressed(new Uint8Array([1, 2, 3, 4])), /magic/);
});

test('decode rejects wrong format version', () => {
  const good = encodeSaveUncompressed(samplePayload());
  // Flip version u32 after magic
  const bad = good.slice();
  const magicLen = new TextEncoder().encode(SAVE_MAGIC).length;
  new DataView(bad.buffer, bad.byteOffset, bad.byteLength).setUint32(magicLen, 2, true);
  assert.throws(() => decodeSaveUncompressed(bad), /this save is format 2; this build loads format 12 only/);
  // DX-GPUDECALS: format 11 (straight-alpha decal tiles) and 10 (v0.17.0) are older formats: rejected, saying so.
  new DataView(bad.buffer, bad.byteOffset, bad.byteLength).setUint32(magicLen, 11, true);
  assert.throws(() => decodeSaveUncompressed(bad), /this save is format 11; this build loads format 12 only \(a save made by another build/);
  new DataView(bad.buffer, bad.byteOffset, bad.byteLength).setUint32(magicLen, 10, true);
  assert.throws(() => decodeSaveUncompressed(bad), /this save is format 10; this build loads format 12 only \(a save made by another build/);
});

test('isEntityClassSerializable own false wins over ancestor true', () => {
  class Parent {
    static serializable = true;
  }
  class GhostChild extends Parent {
    static serializable = false;
  }
  assert.equal(isEntityClassSerializable(Parent), true);
  assert.equal(isEntityClassSerializable(GhostChild), false);
});

test('joints + entityIndex binary roundtrip', () => {
  const payload = samplePayload({
    camera: null,
    entities: [entityTable('MachineBox', [7]), entityTable('MachineWheel', [9])],
    joints: [
      {
        type: 4,
        entityA: 7,
        entityB: 9,
        localAnchorAX: 0,
        localAnchorAY: 0,
        localAnchorBX: 0,
        localAnchorBY: 0,
        forceThreshold: Infinity,
        torqueThreshold: Infinity,
        enableMotor: 1,
        motorSpeed: 10,
        maxMotorTorque: 100,
      },
    ],
  });
  const bytes = encodeSaveUncompressed(payload);
  const decoded = decodeSaveUncompressed(bytes);
  assert.equal(decoded.formatVersion, 12);
  assert.deepEqual([...decoded.entities[0].indices], [7]);
  assert.equal(decoded.joints.length, 1);
  assert.equal(decoded.joints[0].entityA, 7);
  assert.equal(decoded.joints[0].type, 4);
  assert.equal(decoded.joints[0].motorSpeed, 10);
});

test('liquidFun typed-array pack + binary roundtrip', async () => {
  const { packLiquidFunSnapshot } = await import('../../src/core/save/liquidFunSave.js');
  const snap = {
    count: 2,
    radius: 8,
    maxCount: 100,
    x: new Float32Array([1, 3]),
    y: new Float32Array([2, 4]),
    vx: new Float32Array([0.1, 0.3]),
    vy: new Float32Array([0.2, 0.4]),
    flags: new Uint32Array([1, 2]),
    userData: new Uint32Array([0x80000001, 42]),
    color: new Uint32Array([0xff112233, 0xff445566]),
    remainingLife: new Float32Array([0.5, 0]),
    totalLife: new Float32Array([-2, 0]),
    viscousScale: new Float32Array([1, 2.5]),
    groupIndex: new Int32Array([0, 0]),
    restOffset: new Float32Array([0.5, -0.5, -0.5, 0.5]),
    groups: {
      slotCount: 1,
      alive: new Uint8Array([1]),
      flags: new Uint32Array([16]),
      groupFlags: new Uint32Array([0]),
      strength: new Float32Array([0.55]),
      viscousScale: new Float32Array([1]),
      firstIndex: new Int32Array([0]),
      lastIndex: new Int32Array([2]),
    },
    pairs: {
      count: 1,
      a: new Uint16Array([0]),
      b: new Uint16Array([1]),
      flags: new Uint32Array([64]),
      distance: new Float32Array([12]),
      strength: new Float32Array([0.25]),
    },
    render: {
      tint: new Uint32Array([0xff0000, 0x00ff00]),
      textureId: new Uint16Array([1, 2]),
      scaleX: new Float32Array([1, 1]),
      scaleY: new Float32Array([1, 1]),
      alpha: new Float32Array([1, 0.5]),
      layerMask: new Uint16Array([1 << 3, 0]),
    },
    groupsLightIntensity: new Float32Array(256),
  };
  snap.groupsLightIntensity[7] = 5000;
  const packed = packLiquidFunSnapshot(snap);
  assert.ok(packed.x instanceof Float32Array);

  const payload = samplePayload({
    entities: [],
    camera: null,
    liquidFun: packed,
  });
  const decoded = decodeSaveUncompressed(encodeSaveUncompressed(payload));
  assert.equal(decoded.liquidFun.count, 2);
  assert.ok(decoded.liquidFun.x instanceof Float32Array);
  assert.deepEqual([...decoded.liquidFun.x], [1, 3]);
  assert.deepEqual([...decoded.liquidFun.y], [2, 4]);
  assert.deepEqual([...decoded.liquidFun.vx], [...new Float32Array([0.1, 0.3])]);
  assert.deepEqual([...decoded.liquidFun.vy], [...new Float32Array([0.2, 0.4])]);
  assert.deepEqual([...decoded.liquidFun.groupIndex], [0, 0]);
  assert.deepEqual([...decoded.liquidFun.userData], [0x80000001, 42]);
  assert.deepEqual([...decoded.liquidFun.color], [0xff112233, 0xff445566]);
  assert.deepEqual([...decoded.liquidFun.remainingLife], [0.5, 0]);
  assert.deepEqual([...decoded.liquidFun.totalLife], [-2, 0]);
  assert.deepEqual([...decoded.liquidFun.viscousScale], [1, 2.5]);
  assert.equal(decoded.liquidFun.groups.slotCount, 1);
  assert.ok(Math.abs(decoded.liquidFun.groups.strength[0] - 0.55) < 1e-6);
  assert.equal(decoded.liquidFun.pairs.count, 1);
  assert.deepEqual([...decoded.liquidFun.render.tint], [0xff0000, 0x00ff00]);
  assert.deepEqual([...decoded.liquidFun.render.layerMask], [1 << 3, 0]);
  assert.equal(decoded.liquidFun.groupsLightIntensity[7], 5000);
});

test('a payload can be loaded as often as a game likes: the physics worker gets a copy of its liquid', async () => {
  const { requestLiquidFunRestore } = await import('../../src/core/save/liquidFunSave.js');
  const liquidFun = () => ({
    count: 2,
    x: new Float32Array([1, 3]),
    flags: new Uint32Array([1, 2]),
    groups: { slotCount: 1, alive: new Uint8Array([1]) },
    pairs: { count: 1, a: new Uint16Array([0]) },
    render: { tint: new Uint32Array([5, 6]) },
    groupsLightIntensity: new Float32Array([7]),
  });
  const received = [];
  const worker = {
    addEventListener(_, listener) { this.listener = listener; },
    removeEventListener() {},
    postMessage(message, transfer) {
      const { requestId, payload } = structuredClone(message, { transfer });
      received.push(payload);
      queueMicrotask(() => this.listener({ data: { msg: 'liquidFunRestoreComplete', requestId, result: { ok: true } } }));
    },
  };
  const checkpoint = liquidFun();
  for (let load = 0; load < 3; load++) {
    assert.deepEqual(await requestLiquidFunRestore(worker, checkpoint), { ok: true });
    assert.deepEqual(received[load], liquidFun(), `load ${load + 1}`);
  }
  assert.deepEqual(checkpoint, liquidFun());
});


/** A tile of the floor: every pixel one colour, premultiplied RGBA8. */
function floorTile(bytesPerTile, rgba) {
  const tile = new Uint8Array(bytesPerTile);
  for (let i = 0; i < bytesPerTile; i += 4) tile.set(rgba, i);
  return tile;
}

/** A scene as Decal's snapshots see it: its decal settings, the tile grid and the Pixi worker's handle. */
function decalScene(renderer, { tilesX = 2, tilesY = 2, tilePixelSize = 4 } = {}) {
  return {
    config: { particle: { decals: true, decalsTileSize: 256, decalsTilePixelSize: tilePixelSize } },
    workers: { renderer },
    decalsTilesX: tilesX,
    decalsTilesY: tilesY,
    decalsTotalTiles: tilesX * tilesY,
  };
}

test('decal pack/apply: the used tiles read back from the Pixi worker (empty ones left out), deflated (N-314) or raw, premultiplied, through the binary codec', async () => {
  const { Decal } = await import('../../src/core/decal.js');
  const { fakeDecalRenderer } = await import('../helpers/fakeDecalRenderer.mjs');

  assert.equal(await Decal.packSnapshot({ config: { particle: { decals: false } }, workers: {} }), null, 'decals off');
  assert.equal(await Decal.packSnapshot({ config: { particle: { decals: true } }, workers: {} }), null, 'no Pixi worker');

  const tilePixelSize = 4;
  const bytesPerTile = tilePixelSize * tilePixelSize * 4;
  const tile1 = floorTile(bytesPerTile, [200, 10, 10, 255]);
  const floor = fakeDecalRenderer({
    tilePixelSize,
    // Tile 2 was stamped and wiped (every alpha 0): the readback leaves it out, so the save does.
    tiles: new Map([[1, tile1], [2, new Uint8Array(bytesPerTile)]]),
  });
  const scene = decalScene(floor.port);

  const packed = await Decal.packSnapshot(scene);
  assert.ok(packed);
  assert.deepEqual(floor.received.map((m) => m.msg), ['decalReadback']);
  assert.equal(floor.port.listenerCount, 0, 'no listener is left on the worker');
  assert.equal(packed.premultiplied, true);
  assert.deepEqual([packed.tilesX, packed.tilesY, packed.tilePixelSize, packed.tileSize], [2, 2, tilePixelSize, 256]);
  assert.equal(packed.tiles.length, 1, 'the empty tile is not saved');
  assert.equal(packed.tiles[0].i, 1);
  assert.equal(packed.tiles[0].fmt, 'deflate');
  assert.ok(packed.tiles[0].bytes instanceof Uint8Array);

  // The load: a new floor takes the tiles, as the pages' upload gives them slots.
  const floor2 = fakeDecalRenderer({ tilePixelSize });
  const result = await Decal.applySnapshot(decalScene(floor2.port), packed);
  assert.deepEqual(result, { ok: true, restored: 1 });
  assert.equal(floor2.received[0].msg, 'decalUpload');
  assert.deepEqual([...floor2.received[0].indices], [1]);
  assert.deepEqual([...floor2.state.tiles.keys()], [1]);
  assert.deepEqual([...floor2.state.tiles.get(1)], [...tile1], 'the tile comes back byte for byte');
  assert.equal(floor2.port.listenerCount, 0);

  const decoded = decodeSaveUncompressed(
    encodeSaveUncompressed(samplePayload({ entities: [], camera: null, decals: packed }))
  );
  assert.equal(decoded.decals.premultiplied, true, 'a stored save says so: format 12 holds nothing else');
  assert.equal(decoded.decals.tiles[0].i, 1);
  assert.equal(decoded.decals.tiles[0].fmt, 'deflate');
  assert.deepEqual([...decoded.decals.tiles[0].bytes], [...packed.tiles[0].bytes]);
  const floor3 = fakeDecalRenderer({ tilePixelSize });
  assert.equal((await Decal.applySnapshot(decalScene(floor3.port), decoded.decals)).restored, 1);
  assert.deepEqual([...floor3.state.tiles.get(1)], [...tile1]);

  // A save kept in memory: the tile's bytes as they came.
  const raw = await Decal.packSnapshot(scene, { compress: false });
  assert.equal(raw.tiles[0].fmt, 'raw');
  const rawDecoded = decodeSaveUncompressed(
    encodeSaveUncompressed(samplePayload({ entities: [], camera: null, decals: raw }))
  );
  assert.equal(rawDecoded.decals.tiles[0].fmt, 'raw');
  assert.ok(rawDecoded.decals.tiles[0].bytes instanceof Uint8Array);
  assert.equal(rawDecoded.decals.tiles[0].bytes[0], 200);
  assert.equal(rawDecoded.decals.tiles[0].bytes.byteLength, bytesPerTile);
  const floor4 = fakeDecalRenderer({ tilePixelSize });
  assert.equal((await Decal.applySnapshot(decalScene(floor4.port), raw)).restored, 1);
  assert.deepEqual([...floor4.state.tiles.get(1)], [...tile1]);
});

test('decal pack: an empty floor saves no decals, a failed readback throws, a silent worker times out', async () => {
  const { Decal } = await import('../../src/core/decal.js');
  const { fakeDecalRenderer } = await import('../helpers/fakeDecalRenderer.mjs');
  const tilePixelSize = 4;

  const blank = fakeDecalRenderer({ tilePixelSize, tiles: new Map([[0, new Uint8Array(64)]]) });
  assert.equal(await Decal.packSnapshot(decalScene(blank.port)), null, 'nothing stamped');

  const broken = fakeDecalRenderer({ tilePixelSize, readError: 'the pages are gone' });
  await assert.rejects(Decal.packSnapshot(decalScene(broken.port)), /the readback failed: the pages are gone/);
  assert.equal(broken.port.listenerCount, 0);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const mute = fakeDecalRenderer({ tilePixelSize, mute: true });
    const pending = Decal.packSnapshot(decalScene(mute.port));
    const outcome = assert.rejects(pending, /Decal readback timeout/);
    mock.timers.tick(20000);
    await outcome;
    assert.equal(mute.port.listenerCount, 0, 'the wait ended with its listener');
  } finally {
    mock.timers.reset();
  }
});

test('decal apply: a layout that is not the scene\'s, tiles that are not premultiplied, and a worker that fails are skipped with a reason', async () => {
  const { Decal } = await import('../../src/core/decal.js');
  const { fakeDecalRenderer } = await import('../helpers/fakeDecalRenderer.mjs');
  const tilePixelSize = 4;
  const bytesPerTile = tilePixelSize * tilePixelSize * 4;
  const blob = (over = {}) => ({
    tilesX: 2,
    tilesY: 2,
    tilePixelSize,
    tileSize: 256,
    premultiplied: true,
    tiles: [{ i: 3, fmt: 'raw', bytes: floorTile(bytesPerTile, [1, 2, 3, 255]) }],
    ...over,
  });
  const quiet = mock.method(console, 'warn', () => {});
  try {
    const floor = fakeDecalRenderer({ tilePixelSize });
    const scene = decalScene(floor.port);
    assert.deepEqual(await Decal.applySnapshot(scene, null), { ok: true, restored: 0 });
    assert.deepEqual(await Decal.applySnapshot(scene, blob({ tiles: [] })), { ok: true, restored: 0 });
    assert.equal((await Decal.applySnapshot(scene, blob({ tilesX: 3 }))).reason, 'layout-mismatch');
    assert.equal((await Decal.applySnapshot(scene, blob({ premultiplied: undefined }))).reason, 'not-premultiplied');
    assert.equal((await Decal.applySnapshot({ ...scene, config: { particle: { decals: false } } }, blob())).reason, 'decals-disabled');
    assert.equal((await Decal.applySnapshot({ ...scene, workers: {} }, blob())).reason, 'no-renderer');
    assert.deepEqual(
      await Decal.applySnapshot(scene, blob({ tiles: [{ i: 9, fmt: 'raw', bytes: new Uint8Array(bytesPerTile) }, { i: 1, fmt: 'raw', bytes: new Uint8Array(3) }] })),
      { ok: true, restored: 0 },
      'a tile off the grid and a tile of the wrong size are dropped, and nothing is sent for none',
    );
    assert.equal(floor.received.length, 0, 'none of those reached the worker');
    floor.state.tiles.clear();
    assert.equal((await Decal.applySnapshot(scene, blob())).restored, 1);

    // The pages refuse the upload: the worker says so, and the load goes on without the floor.
    const refusing = fakeDecalRenderer({ tilePixelSize });
    refusing.decalPages.writeTiles = async () => {
      throw new Error('no page for the tile');
    };
    assert.deepEqual(await Decal.applySnapshot(decalScene(refusing.port), blob()), { ok: false, restored: 0, reason: 'upload-failed' });
  } finally {
    quiet.mock.restore();
  }
});
