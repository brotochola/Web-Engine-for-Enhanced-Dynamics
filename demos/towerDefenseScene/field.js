// field.js: the place: the barn at the end of the road, the crops between its bends, lamps along it, trees all round; the
// road's own paint; and where a tower may stand. Everything stands where a seed puts it, the same on every siege.

import { OBJECTS, OBJECT_SCALE } from '../img/objetos/index.js';
import { plantFields } from '../survivorsScene/crops.js';
import { Prop, Thing, Tree, seeded } from '../survivorsScene/farm.js';
import { TREE_KINDS } from '../survivorsScene/treeKinds.js';
import { FLOOR_Y, GRASS } from './params.js';
import { BARN, LINES, ROAD_HALF, WORLD_H, WORLD_W, offRoad } from './route.js';
import { APART, FROM_ROAD } from './towers.js';

const { Decal, Decoration } = WEED;

/** What grows between the bends: its middle, its width and depth, px. */
export const FIELDS = Object.freeze([
  { plant: 'wheat', x: 640, y: 725, w: 900, h: 230 },
  { plant: 'corn', x: 1730, y: 725, w: 880, h: 230 },
  { plant: 'sunflowers', x: 1110, y: 1340, w: 660, h: 270 },
  { plant: 'corn', x: 1910, y: 1330, w: 660, h: 260 },
  { plant: 'dryCorn', x: 235, y: 1210, w: 270, h: 460 },
  { plant: 'greenWheat', x: 2745, y: 420, w: 220, h: 400 },
  { plant: 'wheat', x: 2745, y: 970, w: 220, h: 420 },
  { plant: 'sunflowers', x: 760, y: 215, w: 760, h: 110 },
  { plant: 'wheat', x: 1800, y: 215, w: 880, h: 110 },
  { plant: 'corn', x: 640, y: 1905, w: 860, h: 150 },
  { plant: 'wheat', x: 1800, y: 1905, w: 1050, h: 150 },
]);
const inField = (x, y, margin = 0) => FIELDS.some((f) => Math.abs(x - f.x) < f.w / 2 + margin && Math.abs(y - f.y) < f.h / 2 + margin);

export const POOLS = Object.freeze({ things: 40, trees: 170, props: 130 });
const LAMP = 'u_farol_hierro';
const ROCKS = ['z_rock_3', 'z_rock_4', 'z_rock_pile_6_azure_big', 'z_rock_pile_6_mossy_big', 'z_village_816_365'];
const RUBBISH = ['z_trash_bag_1', 'z_trash_bag_3', 'z_trash_pile_2', 'z_messy_163_23', 'z_papeles04', 'z_maderas03', 'z_maderas06', 'z_workshop_113_135', 'z_makeshift_1_22'];

/**
 * Where everything stands: { things, trees, props, litter } (spawn configs) and `taken`, the spots no tower may stand on
 * ({ x, y, r }). Pure: no engine, so the tests can look at it.
 */
export function layOut(random = seeded(1922)) {
  const things = [];
  const trees = [];
  const props = [];
  const litter = [];
  const taken = [];
  const clear = (x, y, r) => offRoad(x, y) > ROAD_HALF + r && taken.every((t) => (t.x - x) ** 2 + (t.y - y) ** 2 > (t.r + r) ** 2);
  const take = (x, y, r) => taken.push({ x, y, r });
  const put = (thing, x, y, r, facing = Math.PI / 2) => {
    things.push({ thing, x, y, facing });
    take(x, y, r);
  };
  put('granero', BARN.x, BARN.y, 118);
  put('gallinero', 2790, 1330, 62);
  put('aljibe', 2775, 1690, 36);
  put('mesa', 2745, 1500, 26);
  put('sillon', 2795, 1540, 26);

  // Lamps on both sides of the road, by turns.
  const lamp = (x, y) => {
    if (x < 40 || !clear(x, y, 8)) return;
    props.push({ name: LAMP, x, y });
    take(x, y, 9);
  };
  lamp(BARN.x - 135, BARN.y + 60);
  lamp(BARN.x + 135, BARN.y + 60);
  for (const line of LINES) {
    let next = 130;
    let side = 1;
    const whole = line[0].left;
    for (const p of line) {
      if (whole - p.left < next) continue;
      next += 235;
      side = -side;
      lamp(p.x - p.uy * side * (ROAD_HALF + 13), p.y + p.ux * side * (ROAD_HALF + 13));
    }
  }
  // Bales by the wheat, stones and what somebody dumped.
  const scatter = (count, r, make) => {
    for (let k = 0, tries = 0; k < count && tries < count * 40; tries++) {
      const x = 130 + random() * (WORLD_W - 260);
      const y = 150 + random() * (WORLD_H - 270);
      if (inField(x, y, r * 0.6) || !clear(x, y, r + 8)) continue;
      take(x, y, r);
      make(x, y);
      k++;
    }
  };
  scatter(12, 26, (x, y) => props.push({ name: 'bale', x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.95 + random() * 0.15 }));
  scatter(20, 15, (x, y) => props.push({ name: ROCKS[Math.floor(random() * ROCKS.length)], x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.8 + random() * 0.4 }));
  for (let k = 0; k < 26; k++) {
    const x = 100 + random() * (WORLD_W - 200);
    const y = 140 + random() * (WORLD_H - 240);
    if (offRoad(x, y) > ROAD_HALF * 0.7 && !inField(x, y)) litter.push({ name: RUBBISH[Math.floor(random() * RUBBISH.length)], x, y, flipped: random() < 0.5 });
  }
  // Trees: a wood round the world, open where the roads come in; and a few alone.
  const tree = (x, y, r) => {
    if (offRoad(x, y) < ROAD_HALF + 26) return;
    trees.push({ kind: Math.floor(random() * TREE_KINDS.length), x, y, flipped: random() < 0.5 ? 1 : 0, scale: 0.72 + random() * 0.3 });
    take(x, y, r);
  };
  const step = 72;
  for (let x = 30; x < WORLD_W; x += step) {
    tree(x + random() * 34, 40 + random() * 46, 15);
    tree(x + random() * 34, WORLD_H - 14 - random() * 50, 15);
  }
  for (let y = 120; y < WORLD_H - 70; y += step) {
    tree(18 + random() * 40, y + random() * 30, 15);
    tree(WORLD_W - 18 - random() * 44, y + random() * 30, 15);
  }
  scatter(9, 20, (x, y) => tree(x, y, 1));
  return { things, trees, props, litter, taken };
}

/** Whether a tower may stand at (x, y), with `towers` standing and `taken` not free. */
export function fits(x, y, towers, taken) {
  if (x < 70 || y < 120 || x > WORLD_W - 70 || y > WORLD_H - 60) return false;
  if (offRoad(x, y) < ROAD_HALF + FROM_ROAD) return false;
  for (const t of towers) if ((t.x - x) ** 2 + (t.y - y) ** 2 < APART * APART) return false;
  for (const t of taken) if ((t.x - x) ** 2 + (t.y - y) ** 2 < (t.r + APART * 0.42) ** 2) return false;
  return true;
}

/** Spawns it all (on the page, as the scene starts). Returns the spots that are taken. */
export function buildField() {
  const { things, trees, props, litter, taken } = layOut();
  for (const config of things) Thing.spawn(config);
  for (const config of props) Prop.spawn(config);
  for (const config of trees) Tree.spawn(config);
  for (const { name, x, y, flipped } of litter) {
    const object = OBJECTS[name];
    const scale = object.scale ?? OBJECT_SCALE;
    Decoration.spawn({
      x, y, texture: `${object.sheet}_${object.frame}`, anchorX: object.anchor[0], anchorY: object.anchor[1],
      scaleX: flipped ? -scale : scale, scaleY: scale,
    });
  }
  plantFields(undefined, FIELDS);
  sowGrass();
  return taken;
}

const GRASSES = ['grass1', 'grass2', 'grass3', 'grass4', 'grass7', 'grass8'];
/** Grass everywhere but in the fields and on the road, thicker in some places than in others. */
function sowGrass() {
  const random = seeded(77);
  for (let k = 0, tries = 0; k < GRASS && tries < GRASS * 3; tries++) {
    const x = random() * WORLD_W;
    const y = random() * WORLD_H;
    if (inField(x, y, 4)) continue;
    // On the road's edge a tuft here and there.
    const off = offRoad(x, y) / ROAD_HALF;
    if (off < 1.04 && random() > (off - 0.86) * 1.6) continue;
    const thick = Math.sin(x * 0.0061 + 1.3) * Math.sin(y * 0.0083 + 0.4) + Math.sin((x + y) * 0.0031);
    if (random() > 0.66 + thick * 0.3) continue;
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

// ---- the ground's paint ----

const DISC = '_whiteCircle_64x64';
/** Another as wide, full in its middle and fading to nothing at its rim. */
const SOFT = '_metaball';
const WIDE = 64;
const STAMP = { texture: DISC, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0xffffff, alpha: 1 };
let strokes = null;

/** The colour of each crop from far, painted under it: the plants alone are too thin to be seen from up there. */
const HUES = { wheat: 0xd9b04a, greenWheat: 0x93a83c, sunflowers: 0x9a9a34, corn: 0x4f7c2c, dryCorn: 0xb0904c };

/** Every stroke of the ground, in the order they go down: the crops' colour, and the road: a soft edge, the bed, its lights and darks, the ruts, the pebbles. */
function groundStrokes() {
  const random = seeded(5);
  const list = [];
  const stroke = (texture, x, y, wide, deep, tint, alpha) => list.push({ texture, x, y, scaleX: wide / WIDE, scaleY: deep / WIDE, tint, alpha });
  /** Along every road: at each `every`th point, `count` spots up to `out` px off the middle. */
  const along = (every, count, out, paint) => {
    for (const line of LINES) {
      for (let k = 0; k < line.length; k += every) {
        const p = line[k];
        for (let n = 0; n < count; n++) {
          const off = (count === 1 ? random() * 2 - 1 : ((n + random()) / count) * 2 - 1) * out;
          const on = (random() - 0.5) * 16 * every;
          paint(p.x - p.uy * off + p.ux * on, p.y + p.ux * off + p.uy * on, off, k);
        }
      }
    }
  };
  for (const { plant, x, y, w, h } of FIELDS) {
    for (let n = Math.round((w * h) / 900); n > 0; n--) {
      const wide = 60 + random() * 50;
      stroke(SOFT, x + (random() - 0.5) * (w - wide * 0.7), y + (random() - 0.5) * (h - wide * 0.5), wide, wide * 0.7, HUES[plant], 0.34);
    }
  }
  along(1, 5, ROAD_HALF, (x, y) => stroke(SOFT, x, y, 150 + random() * 40, 120 + random() * 30, 0x5c4a2c, 0.5));
  along(1, 7, ROAD_HALF - 30, (x, y) => stroke(DISC, x, y, 58, 50, 0x6e5535, 1));
  along(2, 4, ROAD_HALF - 10, (x, y) => stroke(SOFT, x, y, 90 + random() * 130, 60 + random() * 70, random() < 0.5 ? 0x8d7148 : 0x4d3a21, 0.3 + random() * 0.25));
  for (const line of LINES) {
    line.forEach((p, k) => {
      for (const rut of [-66, -38, 32, 61]) {
        const off = rut + Math.sin(k * 0.13 + rut) * 6 + (random() - 0.5) * 2;
        stroke(SOFT, p.x - p.uy * off, p.y + p.ux * off, 26 + random() * 14, 13 + random() * 7, 0x3c2c18, 0.55);
      }
    });
  }
  along(1, 6, ROAD_HALF, (x, y) => {
    const size = 1.5 + random() * 3.5;
    stroke(DISC, x, y, size, size * 0.8, random() < 0.5 ? 0x9a8664 : 0x3f301d, 0.8);
  });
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
