import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { FSM } from '../../src/core/fsm.js';
import { FSMState } from '../../src/core/fsmState.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { Collider } from '../../src/components/collider.js';
import { DirectionalSprite, MODE_GROUP, MODE_PINNED } from '../../src/components/directionalSprite.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { MeshRenderer, MESH_NO_TEXTURE } from '../../src/components/meshRenderer.js';
import { ShadowCaster, casterFrameIdOf, casterFrameNameOf } from '../../src/components/shadowCaster.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { applySavePayloadToScene, captureSavePayload, decodeSave, encodeSave } from '../../src/core/save/saveGame.js';
import { remapNames } from '../../src/core/save/savedNames.js';

// A save holds characters, clips, actions, layers, sprites, textures and FSM states as their place in the list the game
// declares them in. The owner, 2026-12-10: a save has to survive a game update that reorders those lists, which loaded
// other characters, on other layers, in other states. These tests save in one version of a game and load in another that
// lists everything in another order (tests/node/saveSpriteNames.test.js has a re-baked atlas alone).

class Idle extends FSMState {}
class Chase extends FSMState {}
class Flee extends FSMState {}

class MoodFSM extends FSM {
  static states = { IDLE: Idle, CHASE: Chase, FLEE: Flee };
  static initial = Idle;
}

/** A .lpc character with a mood. */
class Citizen extends GameObject {
  static serializable = true;
  static components = [LpcAnimComponent, MoodFSM];
}

/** An Adobe Animate character. */
class Puppet extends GameObject {
  static serializable = true;
  static components = [AdobeAnimComponent];
}

/** Everything else that names a picture or a layer. */
class Prop extends GameObject {
  static serializable = true;
  static components = [SpriteRenderer, DirectionalSprite, Collider, MeshRenderer, ShadowCaster, LightEmitter];
}

const BUILT_IN = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
const namesToIds = (names) => Object.fromEntries(names.map((name, k) => [name, k]));
const reversed = (list) => list.slice().reverse();

/** bigAtlas with these animations: { name: how many frames }, the frames listed in the same order. */
function atlasJson(animations) {
  const json = { frames: {}, animations: {}, meta: {} };
  for (const [name, count] of Object.entries(animations)) {
    const frames = Array.from({ length: count }, (_, k) => (count === 1 ? name : `${name}_${k}`));
    for (const frame of frames) json.frames[frame] = { frame: { x: 0, y: 0, w: 8, h: 8 } };
    json.animations[name] = frames;
  }
  return json;
}

/** One version of the game: each list as it declares it. */
function install({ atlas, sheets, characters, layers, states }) {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  DirectionalSprite._tables = [];
  const json = atlasJson(atlas);
  for (const [sheet, names] of Object.entries(sheets)) {
    SpriteSheetRegistry.registerProxy(sheet, {
      isProxy: true,
      targetSheet: 'bigAtlas',
      prefix: `${sheet}_`,
      animations: Object.fromEntries(names.map((name, index) => [name, { index, frameCount: 1, prefixedName: `${sheet}_${name}` }])),
      indexToName: { ...names },
      directions: buildDirectionTable(sheet, undefined, names, []),
    });
  }
  SpriteSheetRegistry.register('bigAtlas', json);
  const animations = Object.keys(atlas);
  SpriteSheetRegistry.setDecalFrameMapping(
    Object.fromEntries(Object.keys(json.frames).map((frame, k) => [frame, animations.length + k])),
  );

  AdobeAnimRegistry.clearForSceneUnload();
  for (const [name, { clips, actions }] of Object.entries(characters)) {
    AdobeAnimRegistry.register(name, {
      clipNames: clips,
      clipNameToId: namesToIds(clips),
      ...(actions && { kind: 'lpc', lpcActions: actions, lpcActionIndex: namesToIds(actions), lpcActionClips: [] }),
    });
  }

  Layer.reset();
  Layer.initializeFromConfig(Object.fromEntries(layers.map((name) => [name, {}])), BUILT_IN);

  MoodFSM.states = Object.fromEntries(states.map((name) => [name, { IDLE: Idle, CHASE: Chase, FLEE: Flee }[name]]));
  MoodFSM._statesLinked = false;
  MoodFSM._linkStates();
}

const ATLAS = { _empty: 1, brick: 1, fire: 3, dog_walk_left: 1, dog_walk_right: 1, dog_sit_left: 1, dog_sit_right: 1, dog_bark: 1, sand: 1 };
const DOG = ['walk_left', 'walk_right', 'sit_left', 'sit_right', 'bark'];
const CLIPS = ['idle_down', 'walk_down', 'hurt_down'];
const ACTIONS = ['idle', 'walk', 'hurt'];

const V1 = {
  atlas: ATLAS,
  sheets: { cat: ['nap'], dog: DOG },
  characters: {
    ana: { clips: CLIPS, actions: ACTIONS },
    beto: { clips: CLIPS, actions: ACTIONS },
    robot: { clips: ['stand', 'run', 'jump'] },
    crane: { clips: ['lift', 'drop'] },
  },
  layers: ['water', 'fog', 'fireflies'],
  states: ['IDLE', 'CHASE', 'FLEE'],
};

/** The update: every list backwards, with something new ahead. */
const V2 = {
  atlas: Object.fromEntries([['_empty', 1], ['logo', 4], ...reversed(Object.entries(ATLAS).slice(1))]),
  sheets: { bird: ['fly'], dog: reversed(DOG), cat: ['nap'] },
  characters: {
    carla: { clips: ['idle_down'], actions: ['idle'] },
    crane: { clips: ['park', 'drop', 'lift'] },
    robot: { clips: reversed(['stand', 'run', 'jump']) },
    beto: { clips: ['blink_down', ...reversed(CLIPS)], actions: ['blink', ...reversed(ACTIONS)] },
    ana: { clips: reversed(CLIPS), actions: reversed(ACTIONS) },
  },
  layers: ['smoke', 'fireflies', 'fog', 'water'],
  states: ['FLEE', 'CHASE', 'IDLE'],
};

const layersOf = (mask) => Layer.getAll().filter((layer) => (mask >>> layer.id) & 1).map((layer) => layer.name).sort();
const maskOf = (...names) => names.reduce((mask, name) => mask | (1 << Layer.getId(name)), 0);

function putCitizen(i, { character, action, clip, layers, state, next }) {
  const asset = AdobeAnimRegistry.getAsset(character);
  LpcAnimComponent.assetId[i] = asset.id;
  LpcAnimComponent.actionId[i] = action === null ? 0xffff : asset.lpcActions.indexOf(action);
  LpcAnimComponent.clipId[i] = asset.clipNames.indexOf(clip);
  LpcAnimComponent.layerMask[i] = maskOf(...layers);
  MoodFSM.state[i] = MoodFSM._stateNameToIndex.get(state);
  MoodFSM.nextState[i] = next === null ? -1 : MoodFSM._stateNameToIndex.get(next);
}

function seeCitizen(i) {
  const asset = AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[i]);
  const next = MoodFSM.nextState[i];
  return {
    character: asset?.name ?? null,
    action: asset?.lpcActions[LpcAnimComponent.actionId[i]] ?? null,
    clip: asset?.clipNames[LpcAnimComponent.clipId[i]] ?? null,
    layers: layersOf(LpcAnimComponent.layerMask[i]),
    state: MoodFSM._stateNames[MoodFSM.state[i]],
    next: next < 0 ? null : MoodFSM._stateNames[next],
  };
}

function putPuppet(i, { character, clip, layers }) {
  AdobeAnimComponent.assetId[i] = AdobeAnimRegistry.getAssetId(character);
  AdobeAnimComponent.clipId[i] = AdobeAnimRegistry.getClipId(character, clip);
  AdobeAnimComponent.layerMask[i] = maskOf(...layers);
}

function seePuppet(i) {
  const id = AdobeAnimComponent.assetId[i];
  return {
    character: AdobeAnimRegistry.getAsset(id)?.name ?? null,
    clip: AdobeAnimRegistry.getClipName(id, AdobeAnimComponent.clipId[i]),
    layers: layersOf(AdobeAnimComponent.layerMask[i]),
  };
}

/** `sprite` is [sheet, animation]; `dir` a directionless animation of the sheet, or one pinned. */
function putProp(i, { sprite, dir, pinned, mesh, shadow, layers, glow }) {
  const [sheet, animation] = sprite;
  SpriteRenderer.spritesheetId[i] = SpriteSheetRegistry.getSpritesheetId(sheet);
  SpriteRenderer.animationState[i] = SpriteSheetRegistry.getAnimationData(sheet, animation).index;
  SpriteRenderer.renderVisible[i] = 1;
  const id = SpriteRenderer.spritesheetId[i];
  DirectionalSprite.mode[i] = dir ? MODE_GROUP : pinned ? MODE_PINNED : 0;
  DirectionalSprite.animation[i] = dir ? DirectionalSprite._groupIndexOf(id, dir) : pinned ? SpriteSheetRegistry.getAnimationData(sheet, pinned).index : 0;
  MeshRenderer.textureId[i] = mesh === null ? MESH_NO_TEXTURE : SpriteSheetRegistry._textureIdOf(mesh);
  ShadowCaster.textureId[i] = shadow === null ? 0 : casterFrameIdOf(shadow);
  for (const C of [SpriteRenderer, MeshRenderer]) C.layerMask[i] = maskOf(...layers);
  Collider.layerMask[i] = 0;
  LightEmitter.glowLayerId[i] = glow === null ? 0 : Layer.getId(glow);
}

function seeProp(i) {
  const sheetId = SpriteRenderer.spritesheetId[i];
  const sheet = SpriteSheetRegistry.getSpritesheetName(sheetId);
  const mode = DirectionalSprite.mode[i];
  const asked = DirectionalSprite.animation[i];
  const mesh = MeshRenderer.textureId[i];
  const shadow = ShadowCaster.textureId[i];
  const glow = LightEmitter.glowLayerId[i];
  assert.equal(MeshRenderer.layerMask[i], SpriteRenderer.layerMask[i]);
  return {
    sprite: sheet && [sheet, SpriteSheetRegistry.getAnimationName(sheet, SpriteRenderer.animationState[i])],
    dir: sheet && mode === MODE_GROUP ? DirectionalSprite._groupNameOf(sheetId, asked) : null,
    pinned: sheet && mode === MODE_PINNED ? SpriteSheetRegistry.getAnimationName(sheet, asked) : null,
    mesh: mesh === MESH_NO_TEXTURE ? null : SpriteSheetRegistry._textureNameOf(mesh),
    shadow: shadow === 0 ? null : casterFrameNameOf(shadow),
    layers: layersOf(SpriteRenderer.layerMask[i]),
    glow: glow === 0 ? null : Layer.getName(glow),
  };
}

const CITIZENS = [
  { character: 'ana', action: 'walk', clip: 'walk_down', layers: ['entities'], state: 'CHASE', next: null },
  { character: 'beto', action: 'hurt', clip: 'hurt_down', layers: ['entities', 'fog'], state: 'IDLE', next: 'FLEE' },
  { character: 'beto', action: null, clip: 'idle_down', layers: [], state: 'FLEE', next: 'IDLE' },
];
const PUPPETS = [
  { character: 'robot', clip: 'jump', layers: ['water'] },
  { character: 'crane', clip: 'lift', layers: ['fireflies', 'water'] },
];
const PROPS = [
  { sprite: ['bigAtlas', 'fire'], dir: null, pinned: null, mesh: null, shadow: null, layers: ['entities'], glow: null },
  { sprite: ['dog', 'sit_right'], dir: 'sit', pinned: null, mesh: 'sand', shadow: 'fire', layers: ['fog'], glow: 'fireflies' },
  { sprite: ['dog', 'bark'], dir: null, pinned: 'bark', mesh: 'fire_2', shadow: 'brick', layers: ['fog', 'entities', 'water'], glow: 'water' },
];

/** A world in version 1 with the entities above in it. */
async function worldInV1() {
  const { scene } = await buildSaveWorld([
    { class: Citizen, pool: 8, live: CITIZENS.length },
    { class: Puppet, pool: 8, live: PUPPETS.length },
    { class: Prop, pool: 8, live: PROPS.length },
  ]);
  // After the world, whose shared buffers set up layers of its own.
  install(V1);
  const rows = [
    [Citizen, CITIZENS, putCitizen, seeCitizen],
    [Puppet, PUPPETS, putPuppet, seePuppet],
    [Prop, PROPS, putProp, seeProp],
  ];
  /** Each saved entity's index when saved, and how to see it. */
  const saved = new Map();
  for (const [C, list, put, see] of rows) {
    liveIndicesOf(C).forEach((i, k) => {
      put(i, list[k]);
      saved.set(i, { see, was: { ...list[k], layers: list[k].layers.slice().sort() } });
    });
  }
  return { scene, saved };
}

const save = async (scene) => encodeSave(await captureSavePayload(scene, { staysPaused: true }));

/** [was, is] of each entity after a load. */
function loaded(result, saved) {
  const out = [];
  for (let k = 0; k < result.idPairs.length; k += 2) {
    const entity = saved.get(result.idPairs[k]);
    out.push([entity.was, entity.see(result.idPairs[k + 1])]);
  }
  return out;
}

async function withWarnings(run) {
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    return { result: await run(), warnings: warnings.filter((w) => w.includes('[SaveGame]')) };
  } finally {
    console.warn = warn;
  }
}

test('an update that reorders characters, clips, actions, layers, sprites, textures and states loads a save as it was', async () => {
  const { scene, saved } = await worldInV1();
  for (const [i, { see, was }] of saved) assert.deepEqual(see(i), was, `entity ${i} before the save`);
  const bytes = await save(scene);

  install(V2);
  const payload = await decodeSave(bytes);
  // The same payload twice (a lost GPU's restart keeps its save in memory): the second load moves nothing again.
  for (let pass = 0; pass < 2; pass++) {
    const { result, warnings } = await withWarnings(() => applySavePayloadToScene(scene, payload));
    assert.equal(result.restored, saved.size);
    for (const [was, is] of loaded(result, saved)) assert.deepEqual(is, was, `pass ${pass}`);
    assert.deepEqual(warnings, []);
  }
});

test('what the update dropped is not swapped for another thing, and one warning names it', async () => {
  const { scene, saved } = await worldInV1();
  const bytes = await save(scene);

  const { ana, ...characters } = V2.characters;
  const { brick, sand, ...atlas } = V2.atlas;
  assert.ok(ana && brick && sand);
  characters.robot = { clips: ['stand', 'run'] };
  characters.beto = { clips: ['idle_down', 'walk_down'], actions: ['idle', 'walk'] };
  install({
    atlas,
    sheets: { dog: ['walk_left', 'walk_right'] },
    characters,
    layers: ['smoke', 'water'],
    states: ['CHASE', 'IDLE'],
  });
  MoodFSM.initial = Idle;
  const payload = await decodeSave(bytes);
  const expected = new Map([
    [CITIZENS[0], { character: null, action: null, clip: null, layers: ['entities'], state: 'CHASE', next: null }],
    [CITIZENS[1], { character: 'beto', action: null, clip: 'idle_down', layers: ['entities'], state: 'IDLE', next: null }],
    [CITIZENS[2], { character: 'beto', action: null, clip: 'idle_down', layers: [], state: 'IDLE', next: 'IDLE' }],
    [PUPPETS[0], { character: 'robot', clip: 'stand', layers: ['water'] }],
    [PUPPETS[1], { character: 'crane', clip: 'lift', layers: ['water'] }],
    [PROPS[0], { ...PROPS[0] }],
    [PROPS[1], { sprite: null, dir: null, pinned: null, mesh: null, shadow: 'fire', layers: [], glow: null }],
    [PROPS[2], { sprite: null, dir: null, pinned: null, mesh: 'fire_2', shadow: null, layers: ['entities', 'water'], glow: 'water' }],
  ]);
  const all = [...CITIZENS, ...PUPPETS, ...PROPS];
  for (let pass = 0; pass < 2; pass++) {
    const { result, warnings } = await withWarnings(() => applySavePayloadToScene(scene, payload));
    const ids = [...saved.keys()];
    for (let k = 0; k < result.idPairs.length; k += 2) {
      const at = ids.indexOf(result.idPairs[k]);
      const i = result.idPairs[k + 1];
      assert.deepEqual(saved.get(ids[at]).see(i), expected.get(all[at]), `pass ${pass}: entity ${at}`);
      // No sprite left: hidden until the game gives it one, as a spawn before its setSprite.
      if (at >= 5) assert.equal(SpriteRenderer.renderVisible[i], at === 5 ? 1 : 0, `pass ${pass}: entity ${at} drawn`);
    }
    if (pass === 1) {
      assert.deepEqual(warnings, [], 'told once for a payload');
      continue;
    }
    assert.equal(warnings.length, 1, warnings.join('\n'));
    for (const name of ['clip "hurt_down" of "beto"', 'clip "jump" of "robot"', 'action "hurt" of "beto"', 'character "ana"', 'sprite "dog:']) {
      assert.ok(warnings[0].includes(name), `${name} in: ${warnings[0]}`);
    }
  }
});

test("the liquid's picture and layers follow their names", async () => {
  install(V1);
  const mask = maskOf('water', 'fog');
  const render = {
    tint: Uint32Array.of(1, 2, 3),
    textureId: Uint16Array.of(0, SpriteSheetRegistry._textureIdOf('sand'), SpriteSheetRegistry._textureIdOf('fire_1')),
    scaleX: new Float32Array(3),
    scaleY: new Float32Array(3),
    alpha: new Float32Array(3),
    layerMask: Uint16Array.of(mask, mask, maskOf('fireflies')),
  };
  const scene = { registeredClasses: [] };
  const { collectNames } = await import('../../src/core/save/savedNames.js');
  const payload = { entities: [], liquidFun: { render } };
  payload.names = collectNames(payload, scene);

  install(V2);
  for (let pass = 0; pass < 2; pass++) {
    assert.equal(remapNames(payload, scene) > 0, pass === 0);
    assert.deepEqual([...render.textureId].map((id) => SpriteSheetRegistry._textureNameOf(id)), ['_empty', 'sand', 'fire_1']);
    assert.deepEqual([...render.layerMask].map(layersOf), [['fog', 'water'], ['fog', 'water'], ['fireflies']]);
  }
});
