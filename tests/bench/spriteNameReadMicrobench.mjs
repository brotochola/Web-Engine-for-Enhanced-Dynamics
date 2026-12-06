#!/usr/bin/env node
/**
 * Kernel: a game's reads of which sprite an entity shows (DX-ONEPATH decision 2's second half), the way the demos read it
 * before the methods and with them. One op is a pass over `--n` entities (4096 by default) of one class with a
 * SpriteRenderer: half on a spritesheet with an animation (setSpritesheet + setAnimation), a quarter on a texture
 * (setSprite), a quarter with no sprite. Each case counts or sums what it reads, so its checksum says the pair answers the
 * same:
 *   facadeCheck          e.spriteRenderer?.spritesheetId (carScene's and littleCity's walkers, every tick)
 *   entityHasSprite      e.hasSprite()
 *   columnCheck          SpriteRenderer.spritesheetId[i] !== 0 (Predator's animation states)
 *   staticHasSprite      SpriteRenderer.hasSprite(i)
 *   sheetNameByColumn    SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]) (Predator's death decal)
 *   staticSheetName      SpriteRenderer.getSpritesheetName(i)
 *   entitySheetName      e.getSpritesheetName()
 *   animationNameByColumns  SpriteSheetRegistry.getAnimationName(its sheet's name, SpriteRenderer.animationState[i])
 *   staticAnimationName  SpriteRenderer.getAnimationName(i)
 *   entityAnimationName  e.getAnimationName()
 * A tree without the methods runs the column and facade cases alone.
 *
 *   node tests/bench/spriteNameReadMicrobench.mjs [--n 4096] [--output path]
 */
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { noteEntityType, clearEntityTypes } from '../../src/core/entityTypes.js';
import { isCli, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

/** The texture sprites (bigAtlas's own animations) and the sheet's animations: a scene's atlas, as Scene installs it. */
const TEXTURES = 64;
const SHEET_ANIMATIONS = ['idle_down', 'walk_down', 'walk_left', 'walk_right', 'walk_up', 'hurt', 'shoot', 'run'];

function installAtlas() {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  const animations = {};
  const frames = {};
  for (let k = 0; k < TEXTURES; k++) {
    animations[`tex${k}`] = [`tex${k}`];
    frames[`tex${k}`] = { frame: { x: 0, y: 0, w: 8 + k, h: 8 } };
  }
  const civil = { isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil_', animations: {}, indexToName: {} };
  SHEET_ANIMATIONS.forEach((name, k) => {
    const prefixed = `civil_${name}`;
    animations[prefixed] = [`${prefixed}_0`, `${prefixed}_1`, `${prefixed}_2`];
    for (let f = 0; f < 3; f++) frames[`${prefixed}_${f}`] = { frame: { x: 0, y: 0, w: 16, h: 32 } };
    civil.animations[name] = { originalName: name, prefixedName: prefixed, index: k };
    civil.indexToName[k] = name;
  });
  SpriteSheetRegistry.register('bigAtlas', { animations, frames, meta: {} });
  SpriteSheetRegistry.registerProxy('civil', civil);
}

class Walker extends GameObject {
  static components = [SpriteRenderer];
}

/** n entities of Walker over real SpriteRenderer columns, their sprites dealt as the header says. */
function setup(n) {
  for (const C of [Transform, SpriteRenderer]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(n)), n);
  clearEntityTypes();
  GameObject._assignComponentClassMap(Walker);
  GameObject.classByType[1] = Walker;
  noteEntityType(1, Walker);
  installAtlas();
  const entities = [];
  const error = console.error;
  console.error = () => {};
  try {
    for (let i = 0; i < n; i++) {
      Transform.entityType[i] = 1;
      const e = new Walker(i, {}, null, { page: true });
      SpriteRenderer.animationState[i] = 65535;
      const kind = i & 3;
      if (kind < 2) {
        e.setSpritesheet('civil');
        e.setAnimation(SHEET_ANIMATIONS[(i >> 2) % SHEET_ANIMATIONS.length]);
      } else if (kind === 2) {
        e.setSprite(`tex${(i >> 2) % TEXTURES}`);
      }
      entities.push(e);
    }
  } finally {
    console.error = error;
  }
  return entities;
}

function lengthOf(name) {
  return name === null || name === undefined ? 0 : name.length;
}

/** Each case: a pass over the n entities, returning its count or sum. */
function casesFor(entities) {
  const n = entities.length;
  const cases = {
    facadeCheck() {
      let c = 0;
      for (let k = 0; k < n; k++) if (entities[k].spriteRenderer?.spritesheetId) c++;
      return c;
    },
    columnCheck() {
      let c = 0;
      for (let i = 0; i < n; i++) if (SpriteRenderer.spritesheetId[i] !== 0) c++;
      return c;
    },
    sheetNameByColumn() {
      let s = 0;
      for (let i = 0; i < n; i++) s += lengthOf(SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]));
      return s;
    },
    animationNameByColumns() {
      let s = 0;
      for (let i = 0; i < n; i++) {
        const sheet = SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]);
        s += sheet === null ? 0 : lengthOf(SpriteSheetRegistry.getAnimationName(sheet, SpriteRenderer.animationState[i]));
      }
      return s;
    },
  };
  if (typeof SpriteRenderer.hasSprite !== 'function') return cases;
  return {
    ...cases,
    entityHasSprite() {
      let c = 0;
      for (let k = 0; k < n; k++) if (entities[k].hasSprite()) c++;
      return c;
    },
    staticHasSprite() {
      let c = 0;
      for (let i = 0; i < n; i++) if (SpriteRenderer.hasSprite(i)) c++;
      return c;
    },
    staticSheetName() {
      let s = 0;
      for (let i = 0; i < n; i++) s += lengthOf(SpriteRenderer.getSpritesheetName(i));
      return s;
    },
    entitySheetName() {
      let s = 0;
      for (let k = 0; k < n; k++) s += lengthOf(entities[k].getSpritesheetName());
      return s;
    },
    staticAnimationName() {
      let s = 0;
      for (let i = 0; i < n; i++) s += lengthOf(SpriteRenderer.getAnimationName(i));
      return s;
    },
    entityAnimationName() {
      let s = 0;
      for (let k = 0; k < n; k++) s += lengthOf(entities[k].getAnimationName());
      return s;
    },
  };
}

/** The pairs, old read first: run in this order, alternating. */
const ORDER = [
  'facadeCheck', 'entityHasSprite', 'columnCheck', 'staticHasSprite', 'sheetNameByColumn', 'staticSheetName',
  'entitySheetName', 'animationNameByColumns', 'staticAnimationName', 'entityAnimationName',
];

async function main() {
  const args = parseArgs();
  const n = Number(args.n ?? 4096);
  const entities = setup(n);
  const cases = casesFor(entities);
  const out = {};
  let sink = 0;
  for (const name of ORDER) {
    const pass = cases[name];
    if (pass === undefined) continue;
    const checksum = pass();
    warmNormalCompile(() => {
      sink += pass();
    }, 300);
    const one = () => {
      sink += pass();
    };
    out[name] = timeIt(`${name} (${n} entities)`, one, { iterations: 200, warmup: 50 });
    out[name].checksum = checksum;
    out[name].nsPerEntity = (out[name].ms * 1e6) / (out[name].iterations * n);
  }
  const report = { feature: 'sprite-name-reads', n, cases: out, sink: sink & 1 };
  if (args.output) writeReport(String(args.output), report);
  else {
    const rows = Object.entries(out).map(([k, v]) => `${k.padEnd(24)} ${v.nsPerEntity.toFixed(3)} ns/entity  checksum ${v.checksum}`);
    console.log(rows.join('\n'));
  }
}

if (isCli(import.meta.url)) await main();
