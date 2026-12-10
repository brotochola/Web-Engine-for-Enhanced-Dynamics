// The names behind a save's numbers.
//
// Columns hold what the game declares by its place in a list: a character by its place in assets.LpcCharacters or
// assets.AdobeAnimateAnimations, a clip by its place in the character, a layer by its bit, a sprite by its sheet and its place in
// the atlas, an FSM's state by its place in `static states`. An update of the game that adds, drops or reorders any of
// those gives the same number to another thing, and an older save came back with other characters, on other layers, in
// other states. A save carries the name of every number of these its rows hold (payload.names), and a load writes back,
// before any entity is spawned, the numbers those names have in the game it runs in.
//
// A kind (KINDS) is one sort of number: the saved columns that hold it, the names of one (namesOf) and the number names
// have here (idOf). A number that means something only within another (a clip in its character) goes with it in one id:
// the owner's × PART + its own. What the game no longer has is id -1, and each column writes its own "none" for it.

import { AdobeAnimRegistry } from '../adobeAnimRegistry.js';
import { Layer } from '../layer.js';
import { SpriteSheetRegistry, SPRITE_KEY_STATES, SPRITE_STATE_NONE } from '../spriteSheetRegistry.js';
import { DirectionalSprite, MODE_GROUP, MODE_PINNED } from '../../components/directionalSprite.js';
import { MESH_NO_TEXTURE } from '../../components/meshRenderer.js';
import { casterFrameIdOf, casterFrameNameOf } from '../../components/shadowCaster.js';
import { fnv1a32 } from './schemaHash.js';

/** An id of two numbers is the first × PART + the second (both u16; a state's first is its FSM's name hashed, u32). */
const PART = 65536;
/** LpcAnimComponent.actionId of a character that plays no action yet. */
const NO_ACTION = 0xffff;

// --- Columns as ids: { n, get(row) → id or -1, set(row, id or -1) } ---

/** A column whose values are the ids. `none`: the value that names nothing. */
function idColumn(values, none) {
  return {
    n: values.length,
    get: (r) => (values[r] === none ? -1 : values[r]),
    set: (r, id) => {
      values[r] = id < 0 ? none : id;
    },
  };
}

/**
 * A column whose values mean something within their owner's (a clip within its character): `owners` is read, not written.
 * `none`: the value that names nothing; `gone`: what is written for a name the game no longer has.
 */
function ownedColumn(owners, values, none, gone) {
  return {
    n: values.length,
    get: (r) => (owners[r] === 0 || values[r] === none ? -1 : owners[r] * PART + values[r]),
    set: (r, id) => {
      values[r] = id < 0 ? gone : id % PART;
    },
  };
}

/** DirectionalSprite.animation of the rows in `mode` (a directionless animation, or one pinned), owned by the sprite's sheet. */
function directionalColumn(fields, mode) {
  const { DirectionalSprite: D, SpriteRenderer: S } = fields;
  if (!D || !S) return null;
  const column = ownedColumn(S.spritesheetId, D.animation, -1, 0);
  return { ...column, get: (r) => (D.mode[r] === mode ? column.get(r) : -1) };
}

/** SpriteRenderer's sheet and animation as one id. One that is gone leaves its entity as a spawn before its setSprite: hidden. */
function spriteColumn({ spritesheetId: sheets, animationState: states, renderVisible }) {
  return {
    n: sheets.length,
    get: (r) => (sheets[r] === 0 ? -1 : sheets[r] * SPRITE_KEY_STATES + states[r]),
    set: (r, id) => {
      sheets[r] = id < 0 ? 0 : Math.floor(id / SPRITE_KEY_STATES);
      states[r] = id < 0 ? SPRITE_STATE_NONE : id % SPRITE_KEY_STATES;
      if (id < 0 && renderVisible) renderVisible[r] = 0;
    },
  };
}

/** `column` of each component in `names` that the table has. */
function columnsOf(fields, names, column) {
  return names.filter((name) => fields[name]).map((name) => column(fields[name]));
}

const CHARACTERS = ['AdobeAnimComponent', 'LpcAnimComponent'];
const LAYERED = ['SpriteRenderer', 'AdobeAnimComponent', 'LpcAnimComponent', 'MeshRenderer', 'Collider'];

// --- The kinds ---

/** The names [owner, name] of an id within a character, `list` naming the asset's list of them. */
function characterPartNames(id, list) {
  const asset = AdobeAnimRegistry.getAsset(Math.floor(id / PART));
  const name = asset?.[list]?.[id % PART];
  return name === undefined ? null : [asset.name, name];
}

/** The id of a character's clip or action; one the character lacks is `gone` of it. A character that is gone is told by its own kind. */
function characterPartId([character, name], list, gone, what, missing) {
  const asset = AdobeAnimRegistry.getAsset(character);
  if (asset === null) return -1;
  const k = (asset[list] || []).indexOf(name);
  if (k < 0) missing.push(`${what} "${name}" of "${character}"`);
  return asset.id * PART + (k < 0 ? gone : k);
}

/** The names of a layer mask's layers; null when a bit is no layer's. */
function layerNamesOf(mask) {
  const names = [];
  for (let id = 0; mask >>> id !== 0; id++) {
    if ((mask >>> id) & 1) names.push(Layer.getName(id));
  }
  return names.includes(null) ? null : names;
}

/** The mask of the layers with these names, -1 with none left (a mask of 0 draws on the entities' layer). */
function layerMaskOf(names, missing) {
  let mask = 0;
  for (const name of names) {
    const id = Layer.getId(name);
    if (id < 0) missing.push(`layer "${name}"`);
    else mask |= 1 << id;
  }
  return mask || -1;
}

/**
 * The id of a sprite's names. A bigAtlas sprite is found by its name in the whole of bigAtlas and stored as setSprite
 * stores it (a re-bake can move it past bigAtlas's first 65 535 animations, to its character's sheet:
 * SpriteSheetRegistry.bigAtlasSpriteKey).
 */
function spriteIdOf([sheet, animation], missing) {
  const index = SpriteSheetRegistry.getAnimationData(sheet, animation)?.index;
  const sheetId = SpriteSheetRegistry.getSpritesheetId(sheet);
  let id = -1;
  if (index !== undefined) {
    if (sheet === 'bigAtlas') id = SpriteSheetRegistry.bigAtlasSpriteKey(index);
    else if (sheetId !== 0) id = sheetId * SPRITE_KEY_STATES + index;
  }
  if (id < 0) missing.push(`sprite "${sheet}:${animation}"`);
  return id;
}

/** `id`, or -1 and a line in `missing`. */
function orMissing(id, what, name, missing) {
  if (id < 0) missing.push(`${what} "${name}"`);
  return id;
}

/** [name], or null for a number that names nothing. */
function oneName(name) {
  return name === undefined || name === null ? null : [name];
}

/**
 * In this order on a load: what is owned (a clip, a directionless animation) before its owner, whose saved number its rows
 * are read with.
 *   columns(fields, fsms) → a table's columns of this kind. fields: each saved component's columns by name
 *   liquid: the liquid's column of this kind, if it has one, and its "none"
 */
const KINDS = [
  {
    kind: 'clip',
    columns: (fields) => columnsOf(fields, CHARACTERS, (C) => ownedColumn(C.assetId, C.clipId, -1, 0)),
    namesOf: (id) => characterPartNames(id, 'clipNames'),
    idOf: (names, missing) => characterPartId(names, 'clipNames', 0, 'clip', missing),
  },
  {
    kind: 'action',
    columns: (fields) =>
      columnsOf(fields, ['LpcAnimComponent'], (C) => ownedColumn(C.assetId, C.actionId, NO_ACTION, NO_ACTION)),
    namesOf: (id) => characterPartNames(id, 'lpcActions'),
    idOf: (names, missing) => characterPartId(names, 'lpcActions', NO_ACTION, 'action', missing),
  },
  {
    kind: 'character',
    columns: (fields) => columnsOf(fields, CHARACTERS, (C) => idColumn(C.assetId, 0)),
    namesOf: (id) => oneName(AdobeAnimRegistry.getAsset(id)?.name),
    idOf: ([name], missing) => orMissing(AdobeAnimRegistry.getAssetId(name) || -1, 'character', name, missing),
  },
  {
    kind: 'directions',
    columns: (fields) => [directionalColumn(fields, MODE_GROUP)],
    namesOf: (id) => {
      const sheetId = Math.floor(id / PART);
      const group = DirectionalSprite._groupNameOf(sheetId, id % PART);
      return group === undefined ? null : [SpriteSheetRegistry.getSpritesheetName(sheetId), group];
    },
    idOf: ([sheet, group], missing) => {
      const sheetId = SpriteSheetRegistry.getSpritesheetId(sheet);
      if (sheetId === 0) return -1; // its sprite's kind tells it
      const k = DirectionalSprite._groupIndexOf(sheetId, group);
      return sheetId * PART + Math.max(0, orMissing(k, 'animation', `${sheet}:${group}`, missing));
    },
  },
  {
    kind: 'sprite',
    columns: (fields) => [
      directionalColumn(fields, MODE_PINNED),
      ...columnsOf(fields, ['SpriteRenderer'], spriteColumn),
    ],
    namesOf: (id) => {
      const sheet = SpriteSheetRegistry.getSpritesheetName(Math.floor(id / SPRITE_KEY_STATES));
      const animation = sheet ? SpriteSheetRegistry.getAnimationName(sheet, id % SPRITE_KEY_STATES) : undefined;
      return animation === undefined ? null : [sheet, animation];
    },
    idOf: spriteIdOf,
  },
  {
    kind: 'texture',
    columns: (fields) => columnsOf(fields, ['MeshRenderer'], (C) => idColumn(C.textureId, MESH_NO_TEXTURE)),
    liquid: { field: 'textureId', none: 0 },
    namesOf: (id) => oneName(SpriteSheetRegistry._textureNameOf(id)),
    idOf: ([name], missing) => orMissing(SpriteSheetRegistry._textureIdOf(name), 'texture', name, missing),
  },
  {
    kind: 'shadowFrame',
    columns: (fields) => columnsOf(fields, ['ShadowCaster'], (C) => idColumn(C.textureId, 0)),
    namesOf: (id) => oneName(casterFrameNameOf(id)),
    idOf: ([name], missing) => orMissing(casterFrameIdOf(name) || -1, "shadow's frame", name, missing),
  },
  {
    kind: 'layers',
    columns: (fields) => columnsOf(fields, LAYERED, (C) => idColumn(C.layerMask, 0)),
    liquid: { field: 'layerMask', none: 0 },
    namesOf: layerNamesOf,
    idOf: layerMaskOf,
  },
  {
    kind: 'glowLayer',
    columns: (fields) => columnsOf(fields, ['LightEmitter'], (C) => idColumn(C.glowLayerId, 0)),
    namesOf: (id) => oneName(Layer.getName(id)),
    idOf: ([name], missing) => orMissing(Layer.getId(name), 'layer', name, missing),
  },
  {
    kind: 'state',
    columns: (fields, fsms) => {
      const out = [];
      for (const [hash, F] of fsms) {
        const C = fields[F.name];
        if (!C) continue;
        // An owner that is never 0 and the same in every row.
        const owner = new Float64Array(C.state.length).fill(hash);
        out.push(ownedColumn(owner, C.state, -1, F.initial?.stateIndex ?? 0), ownedColumn(owner, C.nextState, -1, -1));
      }
      return out;
    },
    namesOf: (id, fsms) => {
      const F = fsms.get(Math.floor(id / PART));
      const state = F?._stateNames[id % PART];
      return state === undefined ? null : [F.name, state];
    },
    idOf: ([fsm, state], missing, fsms) => {
      const hash = fsmHash(fsm);
      const F = fsms.get(hash);
      if (F === undefined) return -1; // its component is gone: no column to write
      const k = orMissing(F._stateNameToIndex.get(state) ?? -1, 'state', `${fsm}.${state}`, missing);
      return k < 0 ? -1 : hash * PART + k;
    },
  },
];

/** An FSM's number in its states' ids: the same in any game that has an FSM of that name. Never 0. */
function fsmHash(name) {
  return fnv1a32(name) || 1;
}

/** The FSM components of the scene's entity types that have their states linked, by fsmHash of their name. */
function fsmsOf(scene) {
  const fsms = new Map();
  for (const registered of scene.registeredClasses || []) {
    for (const C of Object.values(registered.class._componentClassMap || {})) {
      if (C.isFSM === true && C._stateNames) fsms.set(fsmHash(C.name), C);
    }
  }
  return fsms;
}

/** A table's saved columns as { component: { field: values } }. */
function fieldsOf(table) {
  const out = {};
  for (const component of table.components || []) {
    const fields = (out[component.name] = {});
    for (const field of component.fields || []) fields[field.name] = field.values;
  }
  return out;
}

/** Every column of the payload that holds `kind`'s numbers. */
function columnsWith(kind, tables, liquidRender, fsms) {
  const out = [];
  for (const fields of tables) for (const column of kind.columns(fields, fsms)) if (column) out.push(column);
  const liquid = kind.liquid && liquidRender ? liquidRender[kind.liquid.field] : null;
  if (liquid) out.push(idColumn(liquid, kind.liquid.none));
  return out;
}

/**
 * The names of the numbers a save's rows hold.
 * @param {object} payload its entities and its liquid
 * @param {object} scene
 * @returns {Array<{ kind: string, entries: Array<{ id: number, names: string[] }> }>|null} null: none
 */
export function collectNames(payload, scene) {
  const tables = (payload.entities || []).map(fieldsOf);
  const fsms = fsmsOf(scene);
  const out = [];
  for (const kind of KINDS) {
    const named = new Map();
    for (const column of columnsWith(kind, tables, payload.liquidFun?.render, fsms)) {
      let last = -1;
      for (let r = 0; r < column.n; r++) {
        const id = column.get(r);
        if (id === last || id < 0) continue;
        last = id;
        if (!named.has(id)) named.set(id, kind.namesOf(id, fsms));
      }
    }
    const entries = [];
    for (const [id, names] of named) if (names !== null) entries.push({ id, names });
    if (entries.length > 0) out.push({ kind: kind.kind, entries });
  }
  return out.length > 0 ? out : null;
}

/**
 * Before a load: every number the save has a name for, rewritten in the payload to the one the name has in this scene,
 * and payload.names with them (a second load of the same payload then moves nothing). What the game no longer has is
 * written as none, with one warning.
 * @param {object} payload
 * @param {object} scene
 * @returns {number} the values rewritten
 */
export function remapNames(payload, scene) {
  if (!payload.names) return 0;
  const tables = (payload.entities || []).map(fieldsOf);
  const fsms = fsmsOf(scene);
  const missing = [];
  let moved = 0;
  for (const kind of KINDS) {
    const saved = payload.names.find((n) => n.kind === kind.kind);
    if (!saved) continue;
    const moves = new Map();
    const entries = [];
    for (const entry of saved.entries) {
      const id = kind.idOf(entry.names, missing, fsms);
      if (id !== entry.id) moves.set(entry.id, id);
      const names = id < 0 ? null : kind.namesOf(id, fsms);
      if (names !== null) entries.push({ id, names });
    }
    saved.entries = entries;
    if (moves.size === 0) continue;
    for (const column of columnsWith(kind, tables, payload.liquidFun?.render, fsms)) {
      for (let r = 0; r < column.n; r++) {
        const id = column.get(r);
        const to = id < 0 ? undefined : moves.get(id);
        if (to === undefined) continue;
        column.set(r, to);
        moved++;
      }
    }
  }
  if (missing.length > 0) {
    console.warn(
      `[SaveGame] the save has ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''}, which this game does ` +
        'not: a sprite, a texture or a character that is gone is not drawn, a clip gives way to its character\'s first, a ' +
        "layer to the entities' and a state to its FSM's initial one",
    );
  }
  return moved;
}
