// farm.js: the place: a farm in the pampas. The barn, the hen house and the well round a yard, fields of corn, wheat and
// sunflowers (crops.js), hay bales, old furniture and rubbish somebody left, lamps along the lanes, and Buenos Aires' trees all
// round. Everything stands where a seed puts it, the same on every run.

import { attachDecorations } from '../buenosAiresScene/barrioLoader.js';
import { OBJECTS, OBJECT_SCALE, OBJECT_SHEETS } from '../img/objetos/index.js';
import { BENCH_ASSETS } from '../lightBenchScene/assets/index.js';
import { FIELDS, inField, plantFields } from './crops.js';
import { EDGE, FLOOR_Y, GRASS, HEIGHT_Y, LAYER, PX_PER_M, WORLD_H, WORLD_W } from './params.js';
import { TREE_KINDS } from './treeKinds.js';

const {
  Collider, Component, Decal, Decoration, DirectionalSprite, GameObject, LightEmitter, RigidBody, ShadowCaster, ShapeType,
  SpriteRenderer, Sun, rng,
} = WEED;

const BENCH = '/demos/lightBenchScene/assets/';
const IMG = '/demos/survivorsScene/img/';
const THINGS = ['granero', 'gallinero', 'aljibe', 'cerca', 'cama', 'sillon', 'mesa', 'biblioteca'];
const PROP_SHEETS = [
  'cainos_village_props', 'gandalfhardcore_platformer', 'karsiori_rock_pile_pack', 'karsiori_mountains_deco', 'karsiori_trash_pack',
  'lpc_revised_recortado', 'mem0ry_messy_asset_pack', 'mem0ry_makeshift', 'mem0ry_post_apoc_office_asset_pack',
  'mem0ry_post_apoc_shelter_asset_pack', 'mem0ry_postapoc_workshop',
];
/** They were drawn for people a third taller than the game's: what stands beside a person is shown smaller, the barn less so. */
const THING_SCALE = { granero: 0.86, gallinero: 0.74, aljibe: 0.66 };
const FURNITURE_SCALE = 0.62;
const FENCE_PX = 224 * FURNITURE_SCALE;
const GRASSES = ['grass1', 'grass2', 'grass3', 'grass4', 'grass7', 'grass8'];

/** For the scene's static assets. */
export const farmAssets = {
  spritesheets: {
    // Rendered from 32 sides, with their height and normal maps: the lamps and the sun light their faces.
    ...Object.fromEntries(THINGS.map((name) => [name, {
      json: `${BENCH}${name}.json`, png: `${BENCH}${name}.png`, heightMap: `${BENCH}${name}_h.png`, normalMap: `${BENCH}${name}_n.png`,
    }])),
    ...Object.fromEntries(PROP_SHEETS.map((name) => [name, OBJECT_SHEETS[name]])),
    arboles: { json: '/demos/buenosAiresScene/barrio/img/arboles.json', png: '/demos/buenosAiresScene/barrio/img/arboles.png' },
  },
  textures: {
    ...Object.fromEntries(GRASSES.map((name) => [name, `/demos/img/${name.replace('grass', 'g')}.png`])),
    ...Object.fromEntries(['corn1', 'corn2', 'corn3', 'corn_dry', 'bale', 'soil'].map((name) => [name, `${IMG}${name}.png`])),
    fieldFloor: `${BENCH}pasto.png`,
  },
};

/** A still body that stops everyone, as wide as `width` by `depth` px on the screen; a circle without a depth. */
function solid(entity, width, depth = 0) {
  const i = entity.index;
  RigidBody.setStatic(i, 1);
  Collider.visualRange[i] = 0;
  if (depth > 0) {
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, width, depth);
  } else {
    Collider.setShapeType(i, ShapeType.Circle);
    Collider.setRadius(i, width / 2);
  }
  Collider.setCollisionLayer(i, LAYER.SOLID);
}

// ---- what is drawn from 32 sides ----

/** The barn, the hen house, the well, a fence, a bed, a sofa, a table or a bookcase, facing `facing` (radians). */
export class Thing extends GameObject {
  static isStatic = true;
  static components = [RigidBody, Collider, DirectionalSprite, ShadowCaster];

  onSpawned({ thing = 'mesa', facing = Math.PI / 2 } = {}) {
    const asset = BENCH_ASSETS[thing];
    const scale = THING_SCALE[thing] ?? FURNITURE_SCALE;
    this.setSpritesheet(thing);
    this.setAnchor(asset.anchorX, asset.anchorY);
    this.setScale(scale, scale);
    this.directionalSprite.facing = facing;
    this.setAnimation('stand');
    if (thing === 'cerca') this.shadowCaster.setSprite({ orient: 'fixed' });
    // Its box on the floor, turned with it (by quarters: what stands here faces a side).
    const [x0, x1, y0, y1] = asset.box;
    const across = Math.abs(Math.sin(facing)) > 0.5;
    const w = (x1 - x0) * scale;
    const d = (y1 - y0) * scale;
    solid(this, across ? w : d, (across ? d : w) * FLOOR_Y);
  }
}

// ---- the trees ----

const BRANCHES = { anchorX: 0.5, anchorY: 1, sway: true };

/** One of Buenos Aires' trees: its trunk, its silhouette's shadow, its branches in the wind. */
export class Tree extends GameObject {
  static isStatic = true;
  static components = [RigidBody, Collider, SpriteRenderer, ShadowCaster];

  /** `lathe` false: its shadow is its silhouette's, leaf by leaf, not a round crown's. */
  onSpawned({ kind = 0, scale = 1, flipped = 0, lathe = true } = {}) {
    const i = this.index;
    const tree = TREE_KINDS[kind % TREE_KINDS.length];
    const mirror = flipped ? -1 : 1;
    const scaleX = tree.trunkScale[0] * scale * mirror;
    const scaleY = tree.trunkScale[1] * scale;
    this.setSprite(tree.trunk);
    SpriteRenderer.setAnchor(i, tree.trunkAnchor[0], tree.trunkAnchor[1]);
    this.setScale(scaleX, scaleY);
    this.shadowCaster.setSprite({
      frame: tree.sil, anchorX: tree.silAnchor[0], anchorY: tree.silAnchor[1],
      scaleX: tree.silScale[0] * scale * mirror, scaleY: tree.silScale[1] * scale,
    });
    if (lathe) this.shadowCaster.setLathe();
    const { branches } = tree;
    const sized = (list) => (scale === 1 ? list : list.map((v) => v * scale));
    attachDecorations(this, [{
      ...branches, x: sized(branches.x), y: sized(branches.y), scaleX: sized(branches.scaleX), scaleY: sized(branches.scaleY),
      sortOffsetY: sized(branches.sortOffsetY), settings: BRANCHES,
    }], rng, { mirror, scaleX, scaleY });
    solid(this, tree.radius * 2.4 * scale);
  }
}

// ---- the loose things ----

const LAMP = 'u_farol_hierro';
const LAMP_LIT = 'u_farol_hierro_on';

export class PropState extends Component {
  static ARRAY_SCHEMA = { lamp: Uint8Array, lit: Uint8Array, at: Float32Array };
}

/** Where an object of demos/img/objetos hangs from: a solid stands at its collider's middle (that index explains it). */
function anchorOf(object) {
  if (!(object.solidRadiusM > 0)) return object.anchor;
  const h = object.size[1];
  return [object.anchor[0], Math.min(object.anchor[1], (h - 1 - (object.solidRadiusM * FLOOR_Y * PX_PER_M) / (object.scale ?? OBJECT_SCALE)) / h)];
}

/** An object that stops people: a rock, a heap of rubble, a lamp, a bale. A lamp lights itself by the sun. */
export class Prop extends GameObject {
  static isStatic = true;
  static tickInterval = 20;
  static components = [RigidBody, Collider, SpriteRenderer, ShadowCaster, LightEmitter, PropState];

  onSpawned({ name = LAMP, flipped = 0, scale = 1 } = {}) {
    const i = this.index;
    PropState.lamp[i] = name === LAMP ? 1 : 0;
    PropState.lit[i] = 0;
    LightEmitter.active[i] = 0;
    if (name === 'bale') {
      this.setSprite('bale');
      SpriteRenderer.setAnchor(i, 0.5, 0.86);
      this.setScale(flipped ? -scale : scale, scale);
      solid(this, 44 * scale, 17 * scale);
      return;
    }
    const object = OBJECTS[name];
    const size = (object.scale ?? OBJECT_SCALE) * scale;
    const anchor = anchorOf(object);
    this.setSprite(object.sheet, object.frame, 0);
    SpriteRenderer.setAnchor(i, anchor[0], anchor[1]);
    this.setScale(flipped ? -size : size, size);
    if (name !== LAMP) {
      // As wide as its picture's foot: what is drawn is what one bumps into.
      const width = object.size[0] * size * 0.86;
      solid(this, width, Math.max(5, Math.min(width * 0.45, object.size[1] * size * 0.5)));
      return;
    }
    solid(this, 5);
    const bulb = ((anchor[1] - object.bulbs[0][1]) * object.size[1] * size) / HEIGHT_Y;
    LightEmitter.color[i] = 0xffc070;
    LightEmitter.elevation[i] = bulb;
    LightEmitter.glowOffsetY[i] = -bulb * HEIGHT_Y;
    LightEmitter.radius[i] = 600;
    LightEmitter.glow[i] = 0.6;
    LightEmitter.glowRadius[i] = 35;
    LightEmitter.shadowRange[i] = 260;
    LightEmitter.brightness[i] = 1;
    ShadowCaster.setLathe(i);
    // They do not all come on at the same minute.
    PropState.at[i] = 0.12 + rng() * 0.22;
  }

  tick() {
    const i = this.index;
    if (PropState.lamp[i] !== 1) return;
    const lit = Sun.nightFactor > PropState.at[i] ? 1 : 0;
    if (lit === PropState.lit[i]) return;
    PropState.lit[i] = lit;
    LightEmitter.active[i] = lit;
    const object = OBJECTS[lit ? LAMP_LIT : LAMP];
    this.setSprite(object.sheet, object.frame, 0);
    SpriteRenderer.setUnshaded(i, lit === 1);
  }
}

// ---- where everything goes ----

const YARD = { x: 2600, y: 1900 };
const RUBBLE = ['z_office_102_290', 'z_rock_pile_14_beige_big', 'z_rock_pile_2_white_big', 'z_rock_pile_3_beige_big', 'z_rock_pile_15_azure_big'];
const ROCKS = ['z_rock_3', 'z_rock_4', 'z_rock_pile_6_azure_big', 'z_rock_pile_6_mossy_big', 'z_village_816_365', 'z_rock_pile_12_silver_big'];
const HEAPS = ['z_shelter_340_224', 'z_shelter_326_192', 'z_shelter_355_257', 'z_shelter_300_300', 'z_workshop_70_161', 'z_workshop_71_194', 'z_cajones04', 'z_cajones07'];
const RUBBISH = [
  'z_trash_bag_1', 'z_trash_bag_2', 'z_trash_bag_3', 'z_trash_bag_4', 'z_trash_bag_6', 'z_trash_bag_8', 'z_trash_pile_2', 'z_messy_163_23',
  'z_messy_40_99', 'z_shelter_323_262', 'z_shelter_387_262', 'z_papeles04', 'z_papeles05', 'z_maderas03', 'z_maderas06', 'z_workshop_113_135',
  'z_workshop_96_129', 'z_makeshift_1_22', 'z_makeshift_33_34', 'z_makeshift_68_21',
];
const FURNITURE = ['sillon', 'cama', 'mesa', 'biblioteca'];

/** Entities the layout makes, at most: the pools' sizes. */
export const FARM_POOLS = Object.freeze({ things: 120, trees: 330, props: 260 });

/** A small seeded generator, so the farm is the same whatever else draws random numbers. */
export function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Where everything stands: { things, trees, props, litter }, each a list of spawn configs. Pure: no engine, so the tests
 * can look at it.
 */
export function layOut(random = seeded(20261222)) {
  const things = [];
  const trees = [];
  const props = [];
  const litter = [];
  const taken = [];
  const free = (x, y, r) => x > EDGE + r && y > EDGE + r && x < WORLD_W - EDGE - r && y < WORLD_H - EDGE - r
    && taken.every((t) => (t.x - x) ** 2 + ((t.y - y) / FLOOR_Y) ** 2 > (t.r + r) ** 2);
  const take = (x, y, r) => taken.push({ x, y, r });
  const one = (list) => list[Math.floor(random() * list.length)];
  const spot = (r, margin) => {
    for (let tries = 0; tries < 60; tries++) {
      const x = EDGE + r + random() * (WORLD_W - 2 * (EDGE + r));
      const y = EDGE + r + random() * (WORLD_H - 2 * (EDGE + r));
      if (!inField(x, y, margin) && free(x, y, r)) return { x, y };
    }
    return null;
  };
  // The yard: the hero starts in its middle, which stays clear.
  take(YARD.x, YARD.y, 150);
  const put = (thing, x, y, facing, r) => {
    things.push({ thing, x, y, facing });
    take(x, y, r);
  };
  put('granero', YARD.x - 330, YARD.y - 190, Math.PI / 2, 230);
  put('gallinero', YARD.x + 330, YARD.y - 170, Math.PI / 2, 80);
  put('aljibe', YARD.x + 210, YARD.y + 120, Math.PI / 2, 60);
  // A second farm, small, by the far corn.
  put('gallinero', 4620, 1700, Math.PI / 2, 80);
  put('aljibe', 1830, 3420, Math.PI / 2, 60);

  // Fences along the north side of some fields, with gates.
  for (const field of FIELDS) {
    if (field.plant === 'greenWheat' || field.plant === 'dryCorn') continue;
    const posts = Math.floor(field.w / FENCE_PX);
    for (let k = 0; k < posts; k++) {
      if (k % 4 === 2 || random() < 0.25) continue;
      things.push({ thing: 'cerca', x: field.x - field.w / 2 + (k + 0.5) * FENCE_PX, y: field.y - field.h / 2 - 24, facing: Math.PI / 2 });
    }
  }
  // Lamps: round the yard, and by the fields' corners.
  const lamp = (x, y) => {
    if (!free(x, y, 10)) return;
    props.push({ name: LAMP, x, y });
    take(x, y, 10);
  };
  lamp(YARD.x - 160, YARD.y - 30);
  lamp(YARD.x + 175, YARD.y - 60);
  lamp(YARD.x - 170, YARD.y + 170);
  lamp(YARD.x + 180, YARD.y + 200);
  for (const field of FIELDS) {
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) lamp(field.x + sx * (field.w / 2 + 50), field.y + sy * (field.h / 2 + 52));
  }
  for (let k = 0; k < 14; k++) {
    const at = spot(40, 60);
    if (at) lamp(at.x, at.y);
  }

  // Bales by the wheat, in twos and threes.
  for (const field of FIELDS.filter((f) => f.plant === 'wheat')) {
    for (let k = 0; k < 13; k++) {
      const x = field.x + (random() - 0.5) * (field.w + 260);
      const y = field.y + (random() < 0.5 ? -1 : 1) * (field.h / 2 + 60 + random() * 70);
      if (!free(x, y, 34)) continue;
      props.push({ name: 'bale', x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.95 + random() * 0.15 });
      take(x, y, 34);
    }
  }
  // Somebody's furniture and rubbish, dumped here and there, with rubble.
  for (let k = 0; k < 26; k++) {
    const at = spot(80, 50);
    if (!at) continue;
    take(at.x, at.y, 80);
    if (random() < 0.75) things.push({ thing: one(FURNITURE), x: at.x, y: at.y, facing: (Math.floor(random() * 4) * Math.PI) / 2 });
    else props.push({ name: one(RUBBLE), x: at.x, y: at.y, flipped: random() < 0.5 ? 1 : 0 });
    if (random() < 0.7) props.push({ name: one(random() < 0.5 ? RUBBLE : HEAPS), x: at.x + 62, y: at.y + (random() - 0.5) * 40 });
    for (let n = 3 + Math.floor(random() * 7); n > 0; n--) {
      const angle = random() * Math.PI * 2;
      const away = 42 + random() * 48;
      litter.push({ name: one(RUBBISH), x: at.x + Math.cos(angle) * away, y: at.y + Math.sin(angle) * away * FLOOR_Y, flipped: random() < 0.5 });
    }
  }
  for (let k = 0; k < 90; k++) {
    const at = spot(26, 16);
    if (!at) continue;
    take(at.x, at.y, 26);
    props.push({ name: one(random() < 0.85 ? ROCKS : HEAPS), x: at.x, y: at.y, flipped: random() < 0.5 ? 1 : 0, scale: 0.9 + random() * 0.4 });
  }
  // Trees: the woods round the world, thick; inside, a few alone and some in groves.
  const tree = (x, y) => trees.push({ kind: Math.floor(random() * TREE_KINDS.length), x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.8 + random() * 0.35 });
  const step = 74;
  for (let x = 30; x < WORLD_W; x += step) {
    tree(x + random() * 40, 46 + random() * 60);
    tree(x + random() * 40, WORLD_H - 22 - random() * 60);
  }
  for (let y = 130; y < WORLD_H - 90; y += step) {
    tree(24 + random() * 66, y + random() * 30);
    tree(WORLD_W - 24 - random() * 66, y + random() * 30);
  }
  for (let k = 0; k < 64 && trees.length < FARM_POOLS.trees; k++) {
    const at = spot(54, 70);
    if (!at) continue;
    take(at.x, at.y, 54);
    tree(at.x, at.y);
  }
  return { things, trees, props, litter };
}

/** Spawns the farm (on the page, as the scene starts). Returns the entities the crowd has to walk round. */
export function buildFarm() {
  const { things, trees, props, litter } = layOut();
  const solids = [];
  const keep = (entity) => entity && solids.push(entity.index);
  for (const config of things) keep(Thing.spawn(config));
  for (const config of props) keep(Prop.spawn(config));
  for (const config of trees) Tree.spawn(config);
  for (const { name, x, y, flipped } of litter) {
    const object = OBJECTS[name];
    const scale = object.scale ?? OBJECT_SCALE;
    Decoration.spawn({
      x, y, texture: `${object.sheet}_${object.frame}`, anchorX: object.anchor[0], anchorY: object.anchor[1],
      scaleX: flipped ? -scale : scale, scaleY: scale,
    });
  }
  plantFields();
  sowGrass();
  return solids;
}

/** Grass everywhere but in the fields, thicker in some places than in others. */
function sowGrass() {
  const random = seeded(77);
  for (let k = 0, tries = 0; k < GRASS && tries < GRASS * 2; tries++) {
    const x = random() * WORLD_W;
    const y = random() * WORLD_H;
    if (inField(x, y, 4)) continue;
    const thick = Math.sin(x * 0.0061 + 1.3) * Math.sin(y * 0.0083 + 0.4) + Math.sin((x + y) * 0.0031);
    // The yard is trodden.
    const yard = (x - YARD.x) ** 2 + ((y - YARD.y) / FLOOR_Y) ** 2 < 330 ** 2 ? 0.25 : 1;
    if (random() > (0.62 + thick * 0.3) * yard) continue;
    k++;
    const tall = random() < 0.015 + Math.max(0, thick - 0.4) * 0.12;
    const scale = 0.72 + random() * 0.42;
    Decoration.spawn({
      x, y, texture: GRASSES[tall ? 3 + Math.floor(random() * 3) : Math.floor(random() * 3)],
      scaleX: scale, scaleY: scale, anchorX: 0.5, anchorY: 1,
      sway: true, swaySkew: true, swayAmplitude: 0.04 + random() * 0.04, swayFrequency: 1 + random() * 2,
    });
  }
}

/** The ploughed earth under the fields, a patch at a time: call it every frame until it returns true. */
export function plough(state, patches = 60, fields = FIELDS) {
  const ROW_STEP = 64 / 96; // eight furrows
  const w = 128 * 0.82;
  const h = 96 * 0.82;
  for (let n = 0; n < patches; n++) {
    const field = fields[state.field];
    if (!field) return true;
    const columns = Math.ceil((field.w + 40) / (w * 0.72));
    const rows = Math.ceil((field.h + 36) / (h * ROW_STEP));
    const c = state.at % columns;
    const r = Math.floor(state.at / columns);
    if (r >= rows) {
      state.field++;
      state.at = 0;
      continue;
    }
    // Whole furrows between a patch and the one under it, so they run on.
    const x = field.x - field.w / 2 - 20 + (c + 0.5) * w * 0.72;
    const y = field.y - field.h / 2 - 18 + (r + 0.5) * h * ROW_STEP;
    if (Decal.stamp({ texture: 'soil', x, y, scaleX: 0.82, scaleY: 0.82, tint: 0xffffff }) === 0) return false;
    state.at++;
  }
  return false;
}
