// DX-CASTER (DX_LIGHT3D_PLAN.md §5.5) on real code: a class lists ShadowCaster alone, and its setters give the entity a volume
// (shadowCaster.setBox, addLevel, setHull: the internal VolumeShadowCaster) where the scene keeps room for volumes, and a wall
// (setWall: the internal LightOccluder's columns) where the scene has walls (config.lighting.walls, OL-4).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { MeshGeometry } from '../../src/core/meshGeometry.js';
import { Layer } from '../../src/core/layer.js';
import { noteEntityType, setEntityClassLookup } from '../../src/core/entityTypes.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { LightOccluder } from '../../src/components/lightOccluder.js';
import {
  CAST_KIND,
  ShadowCaster,
  resetCasterWall,
  resetShadowCasterWarns,
  restoreCasterWall,
} from '../../src/components/shadowCaster.js';
import { VolumeShadowCaster, holdsVolume, resetVolumeShadowCasterWarns } from '../../src/components/volumeShadowCaster.js';
import { DEFAULT_LAYERS, LAYER_KIND, VOLUME_LAYER, VOLUME_LAYER_Z } from '../../src/util/configDefaults.js';

const ENTITIES = 6;

/**
 * The columns a scene with room for volumes binds (`volumes` false: one without, lighting.maxVolumes 0), and in a scene with
 * walls (config.lighting.walls) LightOccluder's (`walls`).
 */
function setup({ volumes = true, walls = false } = {}) {
  if (walls) {
    LightOccluder.initializeArrays(new SharedArrayBuffer(LightOccluder.getBufferSize(ENTITIES)), ENTITIES);
    LightOccluder.block.fill(1);
  } else {
    LightOccluder.clearArrays();
  }
  Layer.reset();
  MeshGeometry.reset();
  MeshRenderer.initializeArrays(new SharedArrayBuffer(MeshRenderer.getBufferSize(ENTITIES)), ENTITIES);
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(ENTITIES)), ENTITIES);
  ShadowCaster.initializeArrays(new SharedArrayBuffer(ShadowCaster.getBufferSize(ENTITIES)), ENTITIES);
  ShadowCaster.active.fill(1);
  ShadowCaster.opacity.fill(1);
  ShadowCaster.heightMultiplier.fill(1);
  if (volumes) {
    MeshGeometry.initializeArrays(new SharedArrayBuffer(MeshGeometry.getBufferSize(256, 1024, ENTITIES)), 256, 1024, ENTITIES);
    VolumeShadowCaster.initializeArrays(new SharedArrayBuffer(VolumeShadowCaster.getBufferSize(ENTITIES)), ENTITIES);
    VolumeShadowCaster.defaultFloorScaleY = 1;
    Layer.initializeFromConfig({ [VOLUME_LAYER]: { kind: LAYER_KIND.MESH, zIndex: VOLUME_LAYER_Z, sunProjected: true, volumeFloor: true } }, DEFAULT_LAYERS);
  } else {
    VolumeShadowCaster.clearArrays();
    Layer.initializeFromConfig({}, DEFAULT_LAYERS);
  }
  resetShadowCasterWarns();
  resetVolumeShadowCasterWarns();
}

/** Entity types: one whose class lists MeshRenderer beside the ShadowCaster, one whose class lists the ShadowCaster alone. */
const TYPE_WITH_MESH = 1;
const TYPE_CASTER_ONLY = 2;
noteEntityType(TYPE_WITH_MESH, class MeshCaster { static components = [ShadowCaster, MeshRenderer]; });
noteEntityType(TYPE_CASTER_ONLY, class Caster { static components = [ShadowCaster]; });

/**
 * The entity's ShadowCaster as the entity makes it: `has.MeshRenderer` when its class lists one too (E-533: the caster reads
 * that from the entity's type; E-540: it holds no owner).
 */
function caster(index, has = {}) {
  Transform.entityType[index] = has.MeshRenderer === true ? TYPE_WITH_MESH : TYPE_CASTER_ONLY;
  return new ShadowCaster(index);
}

function warnings(run) {
  const seen = [];
  const warn = console.warn;
  console.warn = (m) => seen.push(String(m));
  try {
    run();
  } finally {
    console.warn = warn;
  }
  return seen;
}

beforeEach(() => setup());
afterEach(() => {
  ShadowCaster.clearArrays();
  LightOccluder.clearArrays();
  VolumeShadowCaster.clearArrays();
  Transform.clearArrays();
  MeshRenderer.clearArrays();
  MeshGeometry.reset();
  Layer.reset();
});

test('setBox with ShadowCaster alone listed: a volume for every light, the sprite rows off', () => {
  const c = caster(1);
  assert.deepEqual(warnings(() => c.setBox(176, 72, 104, { offsetY: -36 })), []);
  assert.equal(holdsVolume(1), true);
  assert.equal(MeshGeometry.vertCount[1], 8);
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.BOX);
  assert.equal(ShadowCaster.lampKind[1], CAST_KIND.BOX);
  assert.equal(ShadowCaster.active[1], 0, 'no sprite rows: the volume is the shadow');
  assert.ok(MeshRenderer.layerMask[1] & Layer.bit(Layer.get(VOLUME_LAYER).id));
  c.addLevel([-10, -5, 10, -5, 10, 5, -10, 5], 104, 140);
  assert.equal(MeshGeometry.vertCount[1], 16, 'a tank on the roof');
  c.setHull([0, 0, 0, 20, 0, 0, 20, 10, 0, 0, 10, 0, 0, 0, 30, 20, 0, 30, 20, 10, 30, 0, 10, 30]);
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.HULL);
  assert.equal(MeshGeometry.vertCount[1], 8);
});

test('the last setter wins: a card after the volume clears the volume and brings the sprite rows back', () => {
  const c = caster(2);
  c.setBox(10, 10, 10);
  c.setSprite();
  assert.equal(holdsVolume(2), false);
  assert.equal(MeshGeometry.vertOffset[2], -1);
  assert.equal(ShadowCaster.sunKind[2], CAST_KIND.SPRITE);
  assert.equal(ShadowCaster.active[2], 1);
  c.setBox(10, 10, 10);
  c.sun.setSprite();
  assert.equal(holdsVolume(2), true, 'the lamps still cast the volume');
  c.lamps.clear();
  assert.equal(holdsVolume(2), false, 'no light casts it any more');
});

test('a class without a MeshRenderer: the volume turns the row on once the entity is live', () => {
  Transform.active[3] = 1;
  caster(3).setBox(10, 10, 10);
  assert.equal(MeshRenderer.active[3], 1);
  Transform.active[4] = 0;
  caster(4).setBox(10, 10, 10);
  assert.equal(MeshRenderer.active[4], 0, 'in onSpawned: the spawn turns it on');
  MeshRenderer.active[5] = 1;
  const own = caster(5, { MeshRenderer: true });
  own.setBox(10, 10, 10);
  own.clear();
  assert.equal(MeshRenderer.active[5], 1, 'its own row stays as the spawn left it');
});

test('a scene without room for volumes: the setters warn once, naming lighting.maxVolumes, and change nothing', () => {
  setup({ volumes: false });
  const c = caster(1);
  const seen = warnings(() => {
    c.setBox(10, 10, 10);
    c.addLevel([0, 0, 1, 0, 1, 1], 0, 9);
  });
  assert.equal(seen.length, 2, seen.join(' | '));
  assert.ok(seen.every((m) => m.includes('lighting.maxVolumes')), seen.join(' | '));
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.AUTO);
  assert.equal(ShadowCaster.active[1], 1, 'it keeps its sprite\'s shadow');
  assert.equal(holdsVolume(1), false);
});

test('the lamps have no volume of their own: lamps.setBox warns and changes nothing', () => {
  const c = caster(1);
  const seen = warnings(() => c.lamps.setBox(10, 10, 10));
  assert.equal(seen.length, 1);
  assert.equal(holdsVolume(1), false);
  assert.equal(ShadowCaster.lampKind[1], CAST_KIND.AUTO);
});

test('a refused shape warns and leaves the kinds as they were', () => {
  const c = caster(1);
  warnings(() => c.setBox(10, 10, -1));
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.AUTO);
  assert.equal(holdsVolume(1), false);
});

test('setWall with ShadowCaster alone listed, in a scene with walls: the wall on, the caster\'s opacity', () => {
  setup({ walls: true });
  const c = caster(1);
  c.opacity = 0.6;
  assert.deepEqual(warnings(() => c.setWall()), []);
  assert.equal(LightOccluder.active[1], 1);
  assert.equal(LightOccluder.block[1], Math.fround(0.6));
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.WALL);
  assert.equal(ShadowCaster.lampKind[1], CAST_KIND.WALL);
  assert.equal(ShadowCaster.active[1], 0, 'the sun casts nothing from a wall');
  c.opacity = 0.25;
  assert.equal(LightOccluder.block[1], 0.25, 'opacity is the wall\'s block');
  c.clear();
  assert.equal(LightOccluder.active[1], 0, 'no light kind is a wall: the wall goes');
});

test('lamps.setWall keeps the sun\'s shadow; a later setter that leaves no wall turns it off', () => {
  setup({ walls: true });
  const c = caster(2);
  c.lamps.setWall();
  assert.equal(LightOccluder.active[2], 1);
  assert.equal(ShadowCaster.sunKind[2], CAST_KIND.AUTO);
  assert.equal(ShadowCaster.active[2], 1, 'the sun still casts its sprite');
  c.setSprite();
  assert.equal(LightOccluder.active[2], 0);
  c.setBox(10, 10, 10);
  c.lamps.setWall();
  assert.equal(LightOccluder.active[2], 1, 'a box for the sun, a wall for the lamps');
  assert.equal(holdsVolume(2), true);
});

test('setWall in a scene without walls warns once and changes nothing; the sun casts no wall', () => {
  const c = caster(1);
  const seen = warnings(() => {
    c.setWall();
    c.lamps.setWall();
  });
  assert.equal(seen.length, 1, seen.join(' | '));
  assert.equal(
    seen[0],
    'WeedJS: shadowCaster.setWall: a wall stops lamps and headlights in a scene that asks for walls (config.lighting.walls: ' +
      'true, with lighting enabled), which this scene does not; the entity casts as it did',
  );
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.AUTO);
  assert.equal(ShadowCaster.lampKind[1], CAST_KIND.AUTO);
  setup({ walls: true });
  const s = caster(2);
  assert.equal(warnings(() => s.sun.setWall()).length, 1);
  assert.equal(LightOccluder.active[2], 0);
});

test('a spawn drops the wall of the slot\'s last entity, and a restored save brings back the one its kinds say', () => {
  setup({ walls: true });
  const c = caster(3);
  c.opacity = 0.25;
  c.setWall();
  resetCasterWall(3);
  assert.equal(LightOccluder.active[3], 0);
  assert.equal(LightOccluder.block[3], 1, 'blocking all the light again');
  // onSpawned set a wall; the save says the box was burning (clear) when it was saved, at opacity 0.5.
  c.setWall();
  ShadowCaster.sunKind[3] = CAST_KIND.NONE;
  ShadowCaster.lampKind[3] = CAST_KIND.NONE;
  restoreCasterWall(3);
  assert.equal(LightOccluder.active[3], 0);
  ShadowCaster.lampKind[3] = CAST_KIND.WALL;
  ShadowCaster.opacity[3] = 0.5;
  restoreCasterWall(3);
  assert.equal(LightOccluder.active[3], 1);
  assert.equal(LightOccluder.block[3], 0.5);
});

test('type with nothing set says what the sheet casts: heightMap for a render that casts its solid, else sprite', () => {
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(ENTITIES)), ENTITIES);
  SpriteSheetRegistry.clearForSceneUnload();
  try {
    // Scene._installBigAtlas marks castsSolid on the proxy of a sheet that casts its solid (sheetCastsSolid).
    SpriteSheetRegistry.registerProxy('barn', { isProxy: true, targetSheet: 'bigAtlas', prefix: 'barn_', castsSolid: true });
    SpriteSheetRegistry.registerProxy('civil', { isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil_' });
    SpriteRenderer.spritesheetId[1] = SpriteSheetRegistry.getSpritesheetId('barn');
    SpriteRenderer.spritesheetId[2] = SpriteSheetRegistry.getSpritesheetId('civil');
    SpriteRenderer.spritesheetId[3] = 0;
    assert.equal(caster(1).type, 'heightMap');
    assert.equal(caster(2).type, 'sprite');
    assert.equal(caster(3).type, 'sprite', 'no sheet');
    const barn = caster(1);
    barn.sun.setSprite();
    assert.equal(barn.type, 'sprite', 'what was set wins');
    barn.lamps.setHeightMap();
    assert.equal(barn.type, 'sprite', 'type reads the sun');
    barn.clear();
    assert.equal(barn.type, 'none');
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
    SpriteRenderer.clearArrays();
  }
});

test('the members that left (heightMultiplier, anchorOffsetX/Y, setTexture, clearTexture) warn once, naming what replaces them', () => {
  const c = caster(1);
  const seen = warnings(() => {
    c.heightMultiplier = 1.5;
    c.heightMultiplier = 2;
    assert.equal(c.heightMultiplier, undefined);
    c.anchorOffsetY = 0.17;
    assert.equal(c.setTexture('tree', { anchorX: 0.5 }), c);
    assert.equal(c.clearTexture(), c);
  });
  assert.equal(ShadowCaster.heightMultiplier[1], 1, 'the column is left alone');
  assert.equal(ShadowCaster.anchorOffsetY[1], 0);
  assert.equal(ShadowCaster.textureId[1], 0);
  assert.equal(seen.length, 4, seen.join(' | '));
  assert.match(seen[0], /heightMultiplier is gone: setSprite\(\{ heightScale \}\)/);
  assert.match(seen[1], /anchorOffsetY is gone: baseRadius/);
  assert.match(seen[2], /setTexture is gone: setSprite\(\{ frame/);
  assert.match(seen[3], /clearTexture is gone: setSprite\(\)/);
  c.setSprite({ heightScale: 1.5 });
  assert.equal(ShadowCaster.heightMultiplier[1], 1.5, 'setSprite({ heightScale }) is the way');
});

// N-487 (R-2263): a character of layers (a class that lists LpcAnimComponent or AdobeAnimComponent) casts its layers'
// card, which takes the kinds, opacity, setSprite({ heightScale }) and baseRadius; what it cannot cast (a height map, a
// frame of its own, a fixed card) throws at the call, every form of the setter, and writes nothing.
const TYPE_LPC = 3;
const TYPE_ADOBE = 4;
class LpcPerson { static components = [LpcAnimComponent, ShadowCaster]; }
class AdobePerson { static components = [AdobeAnimComponent, ShadowCaster]; }
noteEntityType(TYPE_LPC, LpcPerson);
noteEntityType(TYPE_ADOBE, AdobePerson);

/** Entity i's ShadowCaster on a character of `type`. */
function character(index, type) {
  Transform.entityType[index] = type;
  return new ShadowCaster(index);
}

/** The columns a refused call must leave as they were. */
function casterColumns(i) {
  return [
    ShadowCaster.sunKind[i], ShadowCaster.lampKind[i], ShadowCaster.orient[i], ShadowCaster.textureId[i],
    ShadowCaster.heightMultiplier[i], ShadowCaster.active[i], ShadowCaster.anchorOffsetX[i], ShadowCaster.anchorOffsetY[i],
  ];
}

test('N-487: on a character of layers, setHeightMap, setSprite({ frame }) and orient fixed throw at the call', (t) => {
  // The message names the entity's class, as a scene's class table (GameObject's) gives it.
  setEntityClassLookup((type) => (type === TYPE_LPC ? LpcPerson : type === TYPE_ADOBE ? AdobePerson : undefined));
  t.after(() => setEntityClassLookup(null));
  for (const [type, name] of [[TYPE_LPC, 'LpcPerson'], [TYPE_ADOBE, 'AdobePerson']]) {
    const c = character(2, type);
    const before = casterColumns(2);
    const calls = [
      ['shadowCaster.setHeightMap()', () => c.setHeightMap()],
      ['shadowCaster.sun.setHeightMap()', () => c.sun.setHeightMap()],
      ['shadowCaster.lamps.setHeightMap()', () => c.lamps.setHeightMap()],
      ['shadowCaster.setHeightMap()', () => ShadowCaster.setHeightMap(2)],
      ['shadowCaster.lamps.setHeightMap()', () => ShadowCaster.lamps.setHeightMap(2)],
      ['shadowCaster.setSprite({ frame })', () => c.setSprite({ frame: 'treeSilhouette' })],
      ['shadowCaster.sun.setSprite({ frame })', () => c.sun.setSprite({ frame: 'treeSilhouette', anchorX: 0.5 })],
      ["shadowCaster.setSprite({ orient: 'fixed' })", () => c.setSprite({ orient: 'fixed' })],
      ["shadowCaster.lamps.setSprite({ orient: 'fixed' })", () => ShadowCaster.lamps.setSprite(2, { orient: 'fixed', heightScale: 2 })],
    ];
    for (const [call, run] of calls) {
      assert.throws(run, (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.startsWith(`WeedJS: ${call} on ${name}, a character of layers (.lpc or Adobe Animate): `), err.message);
        assert.match(err.message, /clear\(\) \(sun\., lamps\.\), opacity, setSprite\(\{ heightScale, view \}\) and baseRadius/);
        return true;
      }, `${name}: ${call}`);
      assert.deepEqual(casterColumns(2), before, `${name}: ${call} writes nothing`);
    }
  }
});

test('N-487: on a character of layers, setSprite({ anchorX, anchorY }) without a frame throws at the call, every form', (t) => {
  setEntityClassLookup((type) => (type === TYPE_LPC ? LpcPerson : type === TYPE_ADOBE ? AdobePerson : undefined));
  t.after(() => setEntityClassLookup(null));
  for (const [type, name] of [[TYPE_LPC, 'LpcPerson'], [TYPE_ADOBE, 'AdobePerson']]) {
    const c = character(5, type);
    c.setSprite({ heightScale: 1.25 });
    const before = casterColumns(5);
    const calls = [
      ['shadowCaster.setSprite({ anchorX })', () => c.setSprite({ anchorX: 0.3 })],
      ['shadowCaster.setSprite({ anchorY })', () => c.setSprite({ anchorY: 0.2, heightScale: 2 })],
      ['shadowCaster.setSprite({ anchorX, anchorY })', () => c.setSprite({ anchorX: 0.3, anchorY: 0.2 })],
      ['shadowCaster.sun.setSprite({ anchorX })', () => c.sun.setSprite({ anchorX: -0.1 })],
      ['shadowCaster.lamps.setSprite({ anchorY })', () => c.lamps.setSprite({ anchorY: 0.4, orient: 'light' })],
      ['shadowCaster.setSprite({ anchorX, anchorY })', () => ShadowCaster.setSprite(5, { anchorX: 0.3, anchorY: 0.2 })],
      ['shadowCaster.sun.setSprite({ anchorY })', () => ShadowCaster.sun.setSprite(5, { anchorY: 0.17, heightScale: 2 })],
      ['shadowCaster.lamps.setSprite({ anchorX })', () => ShadowCaster.lamps.setSprite(5, { anchorX: 0.3 })],
    ];
    for (const [call, run] of calls) {
      assert.throws(run, (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.startsWith(`WeedJS: ${call} on ${name}, a character of layers (.lpc or Adobe Animate): `), err.message);
        assert.match(err.message, /card stands on its feet \(a frame's tilt lays it down\), and no anchor moves it/);
        assert.match(err.message, /opacity, setSprite\(\{ heightScale, view \}\) and baseRadius/);
        return true;
      }, `${name}: ${call}`);
      assert.deepEqual(casterColumns(5), before, `${name}: ${call} writes nothing`);
    }
    // A frame's own anchors still meet the frame's refusal first; options without anchors are written.
    assert.throws(() => c.setSprite({ frame: 'treeSilhouette', anchorY: 1 }), /setSprite\(\{ frame \}\)/);
    c.setSprite({ heightScale: 0.5, anchorX: undefined });
    assert.equal(ShadowCaster.heightMultiplier[5], 0.5);
  }
  // A sprite's class still moves its foot with them.
  const sprite = caster(4);
  sprite.lamps.setSprite({ anchorX: 0.25, anchorY: -0.5 });
  assert.deepEqual([ShadowCaster.anchorOffsetX[4], ShadowCaster.anchorOffsetY[4]], [0.25, -0.5]);
});

test('N-487: on a character of layers, the kinds, opacity, heightScale and baseRadius are written as on a sprite', () => {
  for (const type of [TYPE_LPC, TYPE_ADOBE]) {
    const c = character(3, type);
    assert.deepEqual(warnings(() => c.setSprite({ heightScale: 1.6, orient: 'light' })), []);
    assert.equal(ShadowCaster.heightMultiplier[3], Math.fround(1.6));
    assert.equal(ShadowCaster.sunKind[3], CAST_KIND.SPRITE);
    c.sun.clear();
    assert.deepEqual([ShadowCaster.sunKind[3], ShadowCaster.lampKind[3], ShadowCaster.active[3]], [CAST_KIND.NONE, CAST_KIND.SPRITE, 1]);
    c.lamps.clear();
    assert.deepEqual([ShadowCaster.lampKind[3], ShadowCaster.active[3]], [CAST_KIND.NONE, 0], 'no light casts it: no rows');
    c.lamps.setSprite();
    assert.equal(ShadowCaster.active[3], 1);
    c.opacity = 0.4;
    assert.equal(ShadowCaster.opacity[3], Math.fround(0.4));
    c.baseRadius = 9;
    assert.equal(ShadowCaster.baseRadius[3], 9);
    c.clear();
    assert.deepEqual([ShadowCaster.sunKind[3], ShadowCaster.lampKind[3], ShadowCaster.active[3]], [CAST_KIND.NONE, CAST_KIND.NONE, 0]);
  }
  // A sprite's class takes all of them.
  const sprite = caster(4);
  sprite.setSprite({ orient: 'fixed' });
  assert.equal(ShadowCaster.orient[4], 1);
  warnings(() => sprite.setSprite({ frame: 'treeSilhouette' }));
  sprite.lamps.setHeightMap();
  assert.equal(ShadowCaster.lampKind[4], CAST_KIND.HEIGHT_MAP);
});

// DX-LATHE: setLathe casts the round volume a frame's picture implies, from the sprite rows (kind 7, the 3-bit kind's last
// value, which the caster record and the cast programs read); alphaCut is the entity's, written by whichever light kind
// set it last; a character of layers throws, as for setHeightMap.
test('DX-LATHE: setLathe writes the lathe kind for its lights, alphaCut and the sprite rows; type says lathe', () => {
  const c = caster(1);
  c.setBox(10, 10, 10);
  assert.deepEqual(warnings(() => c.setLathe()), []);
  assert.equal(CAST_KIND.LATHE, 7);
  assert.deepEqual([ShadowCaster.sunKind[1], ShadowCaster.lampKind[1]], [CAST_KIND.LATHE, CAST_KIND.LATHE]);
  assert.equal(ShadowCaster.active[1], 1, 'the lathe is cast from the sprite rows');
  assert.equal(holdsVolume(1), false, 'it replaces the volume');
  assert.equal(ShadowCaster.latheAlphaCut[1], 0, 'the full lathe by default');
  assert.equal(c.type, 'lathe');
  c.sun.setSprite();
  c.lamps.setLathe({ alphaCut: true });
  assert.deepEqual([ShadowCaster.sunKind[1], ShadowCaster.lampKind[1]], [CAST_KIND.SPRITE, CAST_KIND.LATHE]);
  assert.equal(ShadowCaster.latheAlphaCut[1], 1);
  assert.equal(c.type, 'sprite', 'type reads the sun');
  ShadowCaster.sun.setLathe(1, { alphaCut: false });
  assert.equal(ShadowCaster.sunKind[1], CAST_KIND.LATHE);
  assert.equal(ShadowCaster.latheAlphaCut[1], 0, 'the last call says the cut');
  const seen = warnings(() => c.setLathe({ alphaCut: 'yes' }));
  assert.equal(seen.length, 1);
  assert.match(seen[0], /setLathe: alphaCut is true or false, not yes/);
  assert.equal(ShadowCaster.latheAlphaCut[1], 0, 'only true cuts');
  ShadowCaster.heightMultiplier[2] = 0;
  caster(2).setLathe();
  assert.equal(ShadowCaster.heightMultiplier[2], 1, 'a caster at height 0 casts its picture\'s height');
});

test('DX-LATHE: on a character of layers, setLathe throws at the call, every form, and writes nothing', (t) => {
  setEntityClassLookup((type) => (type === TYPE_LPC ? LpcPerson : type === TYPE_ADOBE ? AdobePerson : undefined));
  t.after(() => setEntityClassLookup(null));
  for (const [type, name] of [[TYPE_LPC, 'LpcPerson'], [TYPE_ADOBE, 'AdobePerson']]) {
    const c = character(2, type);
    const before = [...casterColumns(2), ShadowCaster.latheAlphaCut[2]];
    const calls = [
      ['shadowCaster.setLathe()', () => c.setLathe({ alphaCut: true })],
      ['shadowCaster.sun.setLathe()', () => c.sun.setLathe()],
      ['shadowCaster.lamps.setLathe()', () => ShadowCaster.lamps.setLathe(2)],
    ];
    for (const [call, run] of calls) {
      assert.throws(run, (err) => {
        assert.ok(err.message.startsWith(`WeedJS: ${call} on ${name}, a character of layers (.lpc or Adobe Animate): `), err.message);
        return true;
      }, `${name}: ${call}`);
      assert.deepEqual([...casterColumns(2), ShadowCaster.latheAlphaCut[2]], before, `${name}: ${call} writes nothing`);
    }
  }
});
