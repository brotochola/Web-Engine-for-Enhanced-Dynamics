// map.js: the pampas between the two bases: fields to harvest, woods to fell, gold to dig, oil to pump, rocks, roads; and what
// grows back. One half is laid out and the other is it turned round, so neither side starts better. Everything stands where a
// seed puts it.

import { OBJECTS, OBJECT_SCALE } from '../img/objetos/index.js';
import { CROP, Crops, PLANTS } from '../survivorsScene/crops.js';
import { Prop, Tree, seeded } from '../survivorsScene/farm.js';
import { TREE_KINDS } from '../survivorsScene/treeKinds.js';
import { BRIDGE, BRIDGES, Bank, Bridge, byRiver, digRiver, fords, onBlueBank, riverLine } from './river.js';
import { FILM, FIRST_H, FIRST_W, FLOOR_Y, MAZE, MOST_PLANTS, SEED, SIZE, TREES, TUFTS, WORLD_H, WORLD_W } from './params.js';
import { MOST_NODES, Nodes } from './war.js';
import { FOOD, GOLD, OIL, WOOD } from './units.js';

const { Collider, Decal, Decoration, GameObject, ShadowCaster, ShapeType, SpriteRenderer, rng } = WEED;

const turned = (x, y) => [WORLD_W - x, WORLD_H - y];

/** Blue's corner is that of the first world, however large this one is: its places are said in that one's px. */
const DOWN = WORLD_H - FIRST_H;
const low = (places) => places.map(([x, y, ...rest]) => [x, y + DOWN, ...rest]);

/** Where each headquarters stands. */
const HOME = [860, 3960 + DOWN];
export const STARTS = Object.freeze([HOME, turned(...HOME)].map(([x, y]) => Object.freeze({ x, y })));

/** Blue's half: what grows there, its middle, width and depth, px. The last is by the bridge, for whoever holds it. */
const HALF_FIELDS = [
  { plant: 'corn', x: 1530, y: 4270, w: 560, h: 330 },
  { plant: 'wheat', x: 560, y: 3390, w: 540, h: 300 },
  { plant: 'sunflowers', x: 1980, y: 3480, w: 560, h: 300 },
  { plant: 'greenWheat', x: 2660, y: 4300, w: 720, h: 320 },
  { plant: 'dryCorn', x: 560, y: 2440, w: 480, h: 330 },
  { plant: 'corn', x: 1650, y: 2660, w: 560, h: 300 },
].map((f) => ({ ...f, y: f.y + DOWN }));
HALF_FIELDS.push({ plant: 'wheat', x: WORLD_W / 2 - 600, y: WORLD_H / 2 - 60, w: 420, h: 300 });

const HALF_GOLD = low([[1330, 3660], [330, 3860], [2360, 3060], [1050, 1800], [3050, 3420]]);
const HALF_OIL = low([[1130, 4480], [380, 4420], [2130, 3960], [900, 2830], [2900, 2800]]);
/** Woods: their middle and how far they reach. */
const HALF_WOODS = low([[260, 4170, 150], [1840, 4560, 230], [1190, 3180, 210], [250, 2900, 170], [2500, 3700, 190], [1250, 2240, 230], [3000, 4650, 200], [2130, 2320, 170]]);
if (FILM) sowStage();
else if (SIZE > 1) settleBeyond();

/** The film's (film.js): fields and woods along the river, as far as the camera goes, and nothing to dig in them. */
const STAGE = { w: 5900, h: 5400 };
function sowStage() {
  const random = seeded(SEED + 3);
  const kinds = ['corn', 'corn', 'corn', 'sunflowers', 'corn', 'dryCorn', 'corn', 'wheat'];
  const line = riverLine();
  const [w, h] = [570, 380];
  HALF_FIELDS.length = HALF_WOODS.length = HALF_GOLD.length = HALF_OIL.length = 0;
  for (let r = 0; r < 12; r++) {
    const y = WORLD_H / 2 + (r - 5.5) * (h + 60);
    const bank = Math.min(...line.filter((p) => Math.abs(p[1] - y) < h / 2 + 60).map((p) => p[0])) - 120;
    for (let c = 0; c < 5; c++) {
      const x = Math.round(bank - w / 2 - c * (w + 74));
      const what = random();
      const plant = kinds[Math.floor(random() * kinds.length)];
      // Corn where the film begins and where the tanks come round (film.js), and no wood in their way.
      if ((r === 6 && c < 3) || r === 11) HALF_FIELDS.push({ plant: 'corn', x, y, w, h });
      else if (what < 0.11 && c > 0) HALF_WOODS.push([x, y, 150]);
      else HALF_FIELDS.push({ plant, x, y, w, h });
    }
  }
}

/** A larger world: the rest of blue's half, by the seed, as rich as the corner (thinner in the largest). */
function settleBeyond() {
  const random = seeded(SEED + 9);
  const more = (SIZE ** 2 - 1) * (SIZE > 2 ? 0.55 : 1);
  const taken = [];
  const spot = (room) => {
    for (let tries = 0; tries < 300; tries++) {
      const x = 300 + random() * (WORLD_W - 600);
      const y = 300 + random() * (WORLD_H - 600);
      // Below the line from corner to corner, and out of the first world's own.
      if (x / WORLD_W + 1 - y / WORLD_H > 0.96 || byRiver(x, y, room * 0.8) || !onBlueBank(x, y) || (x < FIRST_W * 0.56 && y > DOWN + 1500)) continue;
      if (taken.some((t) => (t.x - x) ** 2 + (t.y - y) ** 2 < (t.room + room) ** 2)) continue;
      taken.push({ x, y, room });
      return [Math.round(x), Math.round(y)];
    }
    return null;
  };
  const kinds = HALF_FIELDS.length;
  const add = (list, count, room, make) => {
    for (let n = Math.round(count * more); n > 0; n--) {
      const at = spot(room);
      if (at) list.push(make(...at));
    }
  };
  add(HALF_FIELDS, kinds, 330, (x, y) => ({ ...HALF_FIELDS[Math.floor(random() * kinds)], x, y }));
  add(HALF_GOLD, 5, 120, (x, y) => [x, y]);
  add(HALF_OIL, 5, 110, (x, y) => [x, y]);
  add(HALF_WOODS, 8, 210, (x, y) => [x, y, 150 + random() * 100]);
}

export const FIELDS = Object.freeze([
  ...HALF_FIELDS,
  ...HALF_FIELDS.map((f) => {
    const [x, y] = turned(f.x, f.y);
    return { ...f, x, y };
  }),
]);
const inField = (x, y, margin = 0) => FIELDS.some((f) => Math.abs(x - f.x) < f.w / 2 + margin && Math.abs(y - f.y) < f.h / 2 + margin);

export const GOLD_SPOTS = Object.freeze([...HALF_GOLD, ...HALF_GOLD.map((p) => turned(...p))]);
export const OIL_SPOTS = Object.freeze([...HALF_OIL, ...HALF_OIL.map((p) => turned(...p))]);

/** The roads: from base to base, and out to the far fields. */
const ROADS = (() => {
  const way = low([[860, 4090], [1230, 3950], [1700, 3880], [2300, 3420], [2500, 2820]]);
  // On to the bridge, with a bend or two when it is far, and straight over it.
  const [fromX, fromY] = way[way.length - 1];
  const [toX, toY] = [WORLD_W / 2 - 330, WORLD_H / 2 + 60];
  for (let k = 1; k < SIZE * 2 - 1; k++) {
    const t = k / (SIZE * 2 - 1);
    way.push([fromX + (toX - fromX) * t, fromY + (toY - fromY) * t + (k % 2 ? 170 : -170)]);
  }
  way.push([toX, toY], [WORLD_W / 2 - 170, WORLD_H / 2]);
  // And a track to the ford down the river.
  const [ford] = fords();
  const track = [[2300, 3420 + DOWN], ...(SIZE === 1 ? [[2700, 3640], [3150, 3620]] : []), [ford.x - 260, ford.y + 40], [ford.x + 240, ford.y - 20]];
  const side = low([[860, 3860], [900, 3300], [1000, 2600], [760, 2000]]);
  return [[...way, ...way.map((p) => turned(...p)).reverse()], side, side.map((p) => turned(...p)), track, track.map((p) => turned(...p))];
})();

const LARGER = SIZE ** 2;
export const POOLS = Object.freeze({ trees: TREES * LARGER, props: 190 * LARGER, deposits: 12 * LARGER });
const FOOD_PATCH = 180;
const TREE_WOOD = 200;
const DEPOSIT = 14000;
const PATCH_W = 62;
const PATCH_H = 46;
const ROCKS = ['z_rock_3', 'z_rock_4', 'z_rock_pile_6_azure_big', 'z_rock_pile_6_mossy_big', 'z_village_816_365', 'z_rock_pile_12_silver_big'];
const RUBBISH = ['z_trash_bag_1', 'z_trash_bag_3', 'z_trash_pile_2', 'z_messy_163_23', 'z_papeles04', 'z_maderas03', 'z_maderas06', 'z_workshop_113_135', 'z_makeshift_1_22'];
/** Room for a base round each headquarters, px. */
const CLEAR = 330;

/**
 * Where everything stands: { nodes, trees, props, deposits, litter }. A node: { good, x, y, reach, full, tree?, plant? }.
 * `bare` true: a battlefield, with nothing to harvest marked. Pure: no engine, so the tests can look at it.
 */
export function layOut(random = seeded(SEED)) {
  const nodes = [];
  const trees = [];
  const props = [];
  const litter = [];
  const taken = [];
  const take = (x, y, r) => taken.push({ x, y, r });
  const free = (x, y, r) => !byRiver(x, y, r + 14) && taken.every((t) => (t.x - x) ** 2 + ((t.y - y) / FLOOR_Y) ** 2 > (t.r + r) ** 2);
  const onRoad = (x, y, r) => ROADS.some((road) => offRoad(road, x, y) < r);
  /** Puts a thing on both halves. */
  const both = (x, y, put) => {
    put(x, y);
    const [tx, ty] = turned(x, y);
    put(tx, ty);
  };
  for (const { x, y } of STARTS) take(x, y, CLEAR);
  for (const field of FIELDS) {
    const plant = Object.keys(PLANTS).indexOf(field.plant);
    const columns = Math.floor(field.w / PATCH_W);
    const rows = Math.floor(field.h / PATCH_H);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        nodes.push({
          good: FOOD, x: field.x + ((c + 0.5) / columns - 0.5) * field.w, y: field.y + ((r + 0.5) / rows - 0.5) * field.h, reach: 14, full: FOOD_PATCH, plant,
        });
      }
    }
  }
  for (const [x, y] of GOLD_SPOTS) {
    nodes.push({ good: GOLD, x, y, reach: 66, full: DEPOSIT });
    take(x, y, 90);
  }
  for (const [x, y] of OIL_SPOTS) {
    nodes.push({ good: OIL, x, y, reach: 40, full: 1 });
    take(x, y, 80);
  }
  // The woods of blue's half, and theirs turned round.
  const tree = (x, y) => {
    const kind = Math.floor(random() * TREE_KINDS.length);
    const flipped = random() < 0.5 ? 1 : 0;
    const scale = 0.72 + random() * 0.32;
    both(x, y, (px, py) => {
      if (trees.length >= POOLS.trees) return;
      nodes.push({ good: WOOD, x: px, y: py, reach: 20, full: TREE_WOOD, tree: trees.length });
      trees.push({ kind, x: px, y: py, flipped, scale });
    });
  };
  for (const [wx, wy, reach] of HALF_WOODS) {
    for (let k = 0, tries = 0; k < (reach * reach) / 1500 && tries < 400; tries++) {
      const angle = random() * Math.PI * 2;
      const away = Math.sqrt(random()) * reach;
      const x = wx + Math.cos(angle) * away * 1.25;
      const y = wy + Math.sin(angle) * away * 0.8;
      if (x < 90 || y < 120 || x > WORLD_W - 90 || y > WORLD_H - 120 || inField(x, y, 16) || onRoad(x, y, 60) || !free(x, y, 21)) continue;
      take(x, y, 21);
      tree(x, y);
      k++;
    }
  }
  // A few alone, stones, and what somebody dumped.
  const scatter = (count, r, put) => {
    for (let k = 0, tries = 0; k < count && tries < count * 40; tries++) {
      const x = 140 + random() * (WORLD_W - 280);
      const y = 170 + random() * (WORLD_H / 2 - 170);
      if (inField(x, y, r) || onRoad(x, y, 50 + r) || !free(x, y, r) || !free(...turned(x, y), r)) continue;
      take(x, y, r);
      take(...turned(x, y), r);
      put(x, y);
      k++;
    }
  };
  scatter(34 * LARGER, 30, tree);
  scatter(62 * LARGER, 26, (x, y) => {
    const name = ROCKS[Math.floor(random() * ROCKS.length)];
    const flipped = random() < 0.5 ? 1 : 0;
    const scale = 0.85 + random() * 0.6;
    both(x, y, (px, py) => props.push({ name, x: px, y: py, flipped, scale }));
  });
  scatter(12 * LARGER, 28, (x, y) => both(x, y, (px, py) => props.push({ name: 'bale', x: px, y: py, flipped: 0, scale: 1 })));
  scatter(26 * LARGER, 10, (x, y) => litter.push({ name: RUBBISH[Math.floor(random() * RUBBISH.length)], x, y, flipped: random() < 0.5 }));
  // The woods round the world: nobody fells those.
  const edge = [];
  const rim = (x, y) => {
    const one = { kind: Math.floor(random() * TREE_KINDS.length), x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.74 + random() * 0.3 };
    if (!byRiver(x, y, 14)) edge.push(one);
  };
  for (let x = 40; x < WORLD_W; x += 96) {
    rim(x + random() * 40, 44 + random() * 44);
    rim(x + random() * 40, WORLD_H - 8 - random() * 26);
  }
  for (let y = 130; y < WORLD_H - 60; y += 92) {
    rim(16 + random() * 36, y + random() * 30);
    rim(WORLD_W - 16 - random() * 36, y + random() * 30);
  }
  trees.push(...edge.slice(0, Math.max(0, POOLS.trees - trees.length)));
  return { nodes: nodes.slice(0, MOST_NODES), trees, props, litter };
}

function offRoad(road, x, y) {
  let least = Infinity;
  for (let k = 1; k < road.length; k++) {
    const [ax, ay] = road[k - 1];
    const [bx, by] = road[k];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    const px = ax + dx * t - x;
    const py = ay + dy * t - y;
    least = Math.min(least, Math.sqrt(px * px + py * py));
  }
  return least;
}

/** A gold deposit: a rock as big as a house. */
export class Deposit extends GameObject {
  static isStatic = true;
  static components = [SpriteRenderer, ShadowCaster, Collider];

  static onSpawned(i) {
    SpriteRenderer.setSprite(i, 'gold');
    SpriteRenderer.setAnchor(i, 0.5, 0.72);
    SpriteRenderer.setScale(i, 0.34, 0.34);
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, 116, 44);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, 4);
  }
}

/** Lower than Cops & Crops' and farther apart: people have to be seen in them. */
const LOWER = 0.78;
function plantFields(random) {
  let planted = 0;
  for (const field of FIELDS) {
    const plant = PLANTS[field.plant];
    const row = plant.row * 1.35;
    const gap = plant.gap * 1.25;
    const rows = Math.floor(field.h / row);
    const columns = Math.floor(field.w / gap);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const edge = Math.min(r, rows - 1 - r, c, columns - 1 - c);
        if (random() < (edge < 2 ? 0.3 : 0.04) || planted >= MOST_PLANTS) continue;
        const scale = plant.scale * LOWER * (0.86 + random() * 0.28);
        const x = field.x - field.w / 2 + (c + 0.5 + (random() - 0.5) * 0.5) * gap;
        const y = field.y - field.h / 2 + (r + 0.5 + (random() - 0.5) * 0.3) * row;
        if (FILM && ROADS.some((road) => offRoad(road, x, y) < 46)) continue;
        const id = Decoration.spawn({
          x, y, texture: plant.textures[Math.floor(random() * plant.textures.length)],
          scaleX: random() < 0.5 ? scale : -scale, scaleY: scale, anchorX: 0.5, anchorY: plant.anchorY,
          sway: true, swaySkew: true, swayAmplitude: 0.03 + random() * 0.03, swayFrequency: 0.9 + random() * 0.8,
        });
        if (id < 0) return;
        Crops.state[id] = CROP.STANDING;
        planted++;
      }
    }
  }
}

let plan = null;
/** The page's: the entity of each of the plan's props and of its trees that nobody fells, -1 while it was cleared away. */
let props = [];
let rims = new Map();
/** The decorations that are not seen now, for what was built over them: what each was, by its id. */
const hidden = new Map();

/** Whether gold or an oil seep (but `node`) is on the floor `wide` by `deep` round (x, y): nothing is built over those. */
export function inTheWay(x, y, wide, deep, node) {
  for (let k = 0; k < Nodes.count[0]; k++) {
    const good = Nodes.good[k];
    if (k === node || (good !== GOLD && good !== OIL) || (good === GOLD && Nodes.left.view[k] <= 0)) continue;
    const [w, d] = good === GOLD ? [116, 44] : [60, 34];
    if (Math.abs(Nodes.x[k] - x) < (w + wide) / 2 && Math.abs(Nodes.y[k] - y) < (d + deep) / 2) return true;
  }
  return false;
}

/** Px before a building where grass, as tall as that, would hide its foot; and how much more a crop would. */
const BEFORE = 30;
const TALLER = 20;
/**
 * The floor `wide` by `deep` round (x, y) is cleared for a building (on the page): the grass and the crops that would stand
 * before its picture, which goes `foot` px down from its middle, and the trees and the rocks. restock() brings them back.
 */
export function clearLand(x, y, wide, deep, foot = 0) {
  const down = Math.max(deep / 2, foot) + BEFORE;
  const count = Decoration.queryCircle(x, y, Math.sqrt((wide / 2 + 8) ** 2 + (down + TALLER) ** 2), _found);
  for (let k = 0; k < count; k++) {
    const id = _found[k];
    if (hidden.has(id)) continue;
    const { x: dx, y: dy } = Decoration.get(id);
    if (Math.abs(dx - x) > wide / 2 + 6 || dy < y - deep / 2 - 4 || dy > y + down + (Crops.state[id] === CROP.NONE ? 0 : TALLER)) continue;
    hidden.set(id, Crops.state[id]);
    Crops.state[id] = CROP.NONE;
    Decoration.setAlpha(id, 0);
  }
  const over = (at, r) => Math.abs(at.x - x) < wide / 2 + r && Math.abs(at.y - y) < deep / 2 + r;
  for (let k = 0; k < Nodes.count[0]; k++) {
    if (Nodes.good[k] !== WOOD || Nodes.entity[k] < 0 || !over({ x: Nodes.x[k], y: Nodes.y[k] }, 9)) continue;
    Nodes.left.store(0, k);
    GameObject.despawn(Nodes.entity[k]);
    Nodes.entity[k] = -1;
  }
  for (const [k, entity] of rims) {
    if (entity < 0 || !over(plan.trees[k], 9)) continue;
    GameObject.despawn(entity);
    rims.set(k, -1);
  }
  props.forEach((entity, k) => {
    if (entity < 0 || !over(plan.props[k], 16)) return;
    GameObject.despawn(entity);
    props[k] = -1;
  });
}
/** Everything solid that is not a building, for the navigation. */
export function solidThings() {
  return [...Tree.getAllActive(), ...Prop.getAllActive(), ...Deposit.getAllActive(), ...Bank.getAllActive()];
}

/** The trees, the rocks and what else stands on the land as it begins: [{ x, y }]. */
export const landThings = () => (plan ? [...plan.trees, ...plan.props] : []);

/** Spawns the land (on the page, as the scene starts). */
export function buildMap() {
  plan = layOut();
  if (FILM) plan.nodes = plan.nodes.filter(({ good }) => good !== FOOD);
  if (MAZE) plan = { ...plan, nodes: plan.nodes.filter(({ good }) => good === FOOD), trees: [], props: [] };
  digRiver();
  for (const at of BRIDGES) Bridge.spawn(at);
  props = plan.props.map((config) => Prop.spawn(config)?.index ?? -1);
  for (const { name, x, y, flipped } of plan.litter) {
    const object = OBJECTS[name];
    const scale = object.scale ?? OBJECT_SCALE;
    Decoration.spawn({
      x, y, texture: `${object.sheet}_${object.frame}`, anchorX: object.anchor[0], anchorY: object.anchor[1],
      scaleX: flipped ? -scale : scale, scaleY: scale,
    });
  }
  plantFields(seeded(SEED + 1));
  sowGrass();
  Nodes.entity.fill(-1);
  restock();
}

/** A tree whose shadow lets the light through its leaves: a wood's would be one dark blot. */
const plant = (tree) => Tree.spawn({ ...tree, lathe: false });

/** As it was before the war: every tree, rock and patch back, for another. Returns the trees' and rocks' entities. */
export function restock() {
  Nodes.count[0] = plan.nodes.length;
  const standing = new Map();
  for (let k = 0; k < plan.nodes.length; k++) if (Nodes.entity[k] >= 0) standing.set(k, Nodes.entity[k]);
  const first = Nodes.x[0] === 0;
  for (const [id, state] of hidden) {
    Crops.state[id] = state === CROP.NONE ? CROP.NONE : CROP.DOWN;
    Decoration.setAlpha(id, 1);
  }
  hidden.clear();
  plan.nodes.forEach((node, k) => {
    Nodes.good[k] = node.good;
    Nodes.x[k] = node.x;
    Nodes.y[k] = node.y;
    Nodes.reach[k] = node.reach;
    Nodes.full[k] = node.full;
    Nodes.left.store(node.good === OIL ? 0 : node.full, k);
    Nodes.hands.store(0, k);
    Nodes.backMs[k] = 0;
    Nodes.plant[k] = node.plant ?? 0;
    if (node.good === GOLD && !standing.has(k)) Nodes.entity[k] = Deposit.spawn({ x: node.x, y: node.y })?.index ?? -1;
    else if (node.good === WOOD && !standing.has(k)) Nodes.entity[k] = plant(plan.trees[node.tree])?.index ?? -1;
    else if (node.good === OIL) Nodes.entity[k] = -1;
    else if (node.good === FOOD && !first) regrow(k);
  });
  if (first) {
    const felled = new Set(plan.nodes.map((node) => node.tree));
    rims = new Map(plan.trees.flatMap((tree, k) => (felled.has(k) ? [] : [[k, plant(tree)?.index ?? -1]])));
    return;
  }
  for (const [k, entity] of rims) if (entity < 0) rims.set(k, plant(plan.trees[k])?.index ?? -1);
  props.forEach((entity, k) => {
    if (entity < 0) props[k] = Prop.spawn(plan.props[k])?.index ?? -1;
  });
}

const _found = new Uint32Array(4096);
/** The plants of patch `node` stand again. */
export function regrow(node) {
  const plant = Object.values(PLANTS)[Nodes.plant[node]];
  const x = Nodes.x[node];
  const y = Nodes.y[node];
  const count = Decoration.queryCircle(x, y, 40, _found);
  for (let k = 0; k < count; k++) {
    const id = _found[k];
    if (Crops.state[id] !== CROP.DOWN) continue;
    Crops.state[id] = CROP.STANDING;
    Decoration.setSway(id, true);
    Decoration.setScaleY(id, plant.scale * LOWER * (0.86 + rng() * 0.28));
    Decoration.setSkew(id, 0, 0);
    Decoration.setTint(id, 0xffffff);
  }
}

/** Whether a tuft at (x, y) would stand on the rock of a gold deposit, or hide its foot: its picture's half width, and px down from its point. */
const GOLD_HALF = 71;
const GOLD_FOOT = 28;
const onGold = (x, y) => GOLD_SPOTS.some(([gx, gy]) => Math.abs(x - gx) < GOLD_HALF + 6 && y > gy - 26 && y < gy + GOLD_FOOT + BEFORE);

const GRASSES = ['grass1', 'grass2', 'grass3', 'grass4', 'grass7', 'grass8'];
/** The tall ones, as the picture is; and how many px behind its foot a tuft is sorted: so none under a tank comes out through its roof. */
const TALL = 0.7;
const GRASS_BACK = 12;
/** Grass everywhere but in the fields, on the roads, on the gold and in the bases, thicker in some places than in others. */
function sowGrass() {
  const random = seeded(77);
  for (let k = 0, tries = 0; k < TUFTS && tries < TUFTS * 3; tries++) {
    const x = FILM ? WORLD_W / 2 + (random() - 0.5) * STAGE.w : random() * WORLD_W;
    const y = FILM ? WORLD_H / 2 + (random() - 0.5) * STAGE.h : random() * WORLD_H;
    if (inField(x, y, 4) || byRiver(x, y, 6) || onGold(x, y)) continue;
    const thick = Math.sin(x * 0.0041 + 1.3) * Math.sin(y * 0.0053 + 0.4) + Math.sin((x + y) * 0.0021);
    if (random() > 0.5 + thick * 0.42) continue;
    if (STARTS.some((s) => (x - s.x) ** 2 + ((y - s.y) / FLOOR_Y) ** 2 < 270 ** 2) && random() < 0.9) continue;
    if (ROADS.some((road) => offRoad(road, x, y) < 34)) continue;
    k++;
    const tall = random() < 0.015 + Math.max(0, thick - 0.4) * 0.12;
    const scale = (0.72 + random() * 0.42) * (tall ? TALL : 1);
    Decoration.spawn({
      x, y, sortOffsetY: -GRASS_BACK, texture: GRASSES[tall ? 3 + Math.floor(random() * 3) : Math.floor(random() * 3)],
      scaleX: scale, scaleY: scale, anchorX: 0.5, anchorY: 1,
      sway: true, swaySkew: true, swayAmplitude: 0.04 + random() * 0.04, swayFrequency: 1 + random() * 2,
    });
  }
}

// ---- the ground's paint ----

const DISC = '_whiteCircle_64x64';
const SOFT = '_metaball';
const WIDE = 64;
const STAMP = { texture: DISC, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0xffffff, alpha: 1 };
const HUES = { wheat: 0xd9b04a, greenWheat: 0x93a83c, sunflowers: 0x9a9a34, corn: 0x4f7c2c, dryCorn: 0xb0904c };
let strokes = null;

/** Every stroke of the ground, in the order they go down: the crops' colour, the bases' bare earth, the roads, the oil. */
function groundStrokes() {
  const random = seeded(5);
  const list = [];
  const stroke = (texture, x, y, wide, deep, tint, alpha) => list.push({ texture, x, y, scaleX: wide / WIDE, scaleY: deep / WIDE, tint, alpha });
  for (const { plant, x, y, w, h } of FIELDS) {
    for (let n = Math.round((w * h) / 1300); n > 0; n--) {
      const wide = 70 + random() * 60;
      stroke(SOFT, x + (random() - 0.5) * (w - wide * 0.7), y + (random() - 0.5) * (h - wide * 0.5), wide, wide * 0.7, HUES[plant], 0.36);
    }
  }
  for (const { x, y } of STARTS) {
    for (let n = 0; n < 330; n++) {
      const angle = random() * Math.PI * 2;
      const away = Math.sqrt(random()) * 300;
      stroke(SOFT, x + Math.cos(angle) * away * 1.2, y + 20 + Math.sin(angle) * away * 0.8, 90 + random() * 110, 60 + random() * 70, random() < 0.5 ? 0x7a6442 : 0x5e4a2e, 0.3 + random() * 0.2);
    }
  }
  for (const road of ROADS) {
    for (let k = 1; k < road.length; k++) {
      const [ax, ay] = road[k - 1];
      const [bx, by] = road[k];
      const length = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2);
      const ux = (bx - ax) / length;
      const uy = (by - ay) / length;
      for (let on = 0; on < length; on += 15) {
        const x = ax + ux * on;
        const y = ay + uy * on;
        const bend = Math.sin(on * 0.012 + k * 2) * 8;
        for (let n = 0; n < 2; n++) stroke(SOFT, x - uy * ((random() - 0.5) * 50 + bend), y + ux * ((random() - 0.5) * 40 + bend), 80 + random() * 40, 54 + random() * 26, random() < 0.5 ? 0x7c6440 : 0x63502f, 0.42);
        for (const rut of [-15, 15]) stroke(SOFT, x - uy * (rut + bend), y + ux * (rut * 0.8 + bend), 24 + random() * 12, 13 + random() * 6, 0x3c2c18, 0.42);
      }
    }
  }
  // Trodden ground where all have to pass.
  for (const { x, y } of BRIDGES) {
    for (const to of [-1, 1]) for (let n = 0; n < 46; n++) stroke(SOFT, x + to * (BRIDGE.long / 2 + random() * 130), y + (random() - 0.5) * 190, 60 + random() * 70, 40 + random() * 40, random() < 0.5 ? 0x7c6440 : 0x5e4a2e, 0.34);
  }
  for (const [x, y] of OIL_SPOTS) {
    for (let n = 0; n < 10; n++) stroke(SOFT, x + (random() - 0.5) * 70, y + (random() - 0.5) * 40, 50 + random() * 50, 30 + random() * 26, 0x14110e, 0.55);
    for (let n = 0; n < 5; n++) stroke(DISC, x + (random() - 0.5) * 62, y + (random() - 0.5) * 34, 14 + random() * 20, 8 + random() * 11, 0x0b0a0c, 0.9);
    stroke(SOFT, x - 8, y - 5, 20, 8, 0x5a6a88, 0.5);
  }
  return list;
}

/** Paints the ground, some strokes a frame: call it every frame until it returns true. `state`: { at }. */
export function paintGround(state, most = 260) {
  strokes ??= groundStrokes();
  for (let n = 0; n < most; n++) {
    if (state.at >= strokes.length) {
      strokes = null;
      return true;
    }
    Object.assign(STAMP, strokes[state.at]);
    if (Decal.stamp(STAMP) === 0) return false;
    state.at++;
  }
  return false;
}

/** The map from above, for the minimap: draws the land on `context`, `scale` px of it a px of world. */
export function drawLand(context, scale) {
  const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
  context.fillStyle = '#4d5a30';
  context.fillRect(0, 0, WORLD_W * scale, WORLD_H * scale);
  context.lineCap = context.lineJoin = 'round';
  context.strokeStyle = '#3f7f8c';
  context.lineWidth = Math.max(2.5, 170 * scale);
  context.beginPath();
  for (const [x, y] of riverLine()) context.lineTo(x * scale, y * scale);
  context.stroke();
  context.fillStyle = '#a39a68';
  for (const { x, y } of fords()) context.fillRect(x * scale - 5, y * scale - 4, 10, 8);
  context.strokeStyle = '#7c6440';
  context.lineWidth = Math.max(1.5, 60 * scale);
  for (const road of ROADS) {
    context.beginPath();
    road.forEach(([x, y], k) => (k ? context.lineTo(x * scale, y * scale) : context.moveTo(x * scale, y * scale)));
    context.stroke();
  }
  context.fillStyle = '#7a6442';
  for (const { x, y } of STARTS) {
    context.beginPath();
    context.ellipse(x * scale, y * scale, 330 * scale, 230 * scale, 0, 0, 7);
    context.fill();
  }
  for (const { plant, x, y, w, h } of FIELDS) {
    context.fillStyle = hex(HUES[plant]);
    context.fillRect((x - w / 2) * scale, (y - h / 2) * scale, w * scale, h * scale);
  }
}
