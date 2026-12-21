/**
 * DX-GPUANIM phase 5: piece-animation clips (Adobe Animate characters and the LPC fork's `.lpc` characters), the
 * timing side.
 *
 * A clip counts its clock in units (src/util/animationClock.js): an Adobe clip's unit is one of its frames (uniform
 * durations, the frame is the unit count); a `.lpc` clip's unit is one millisecond (a clip "at 1000 fps"), and its
 * frames last different times, so a frame comes from a lookup table by the GCD of its durations (the fork's
 * scripts/profile/gpu-crowd-pack.ts): every frame boundary is a slot boundary, one fetch, no search.
 *
 * The rule, in integers (the CPU here, preRenderEmit.c and, in phase 6, the shaders):
 *   t = units; a loop past its duration restarts at loopStart: t = loopStart + (t - loopStart) % (duration - loopStart);
 *   otherwise t = min(t, duration); frame = lut[floor(t / q)] (the table's last slot holds the last frame).
 */

import { clockFrame } from '../util/animationClock.js';
import { warnOnce } from '../util/dxWarn.js';
import { PieceLayers } from './pieceTables.js';

/** The `.lpc` clip unit: milliseconds, as frames at 1000 fps (an Adobe clip's frame rate slot). */
export const LPC_CLIP_FPS = 1000;
/** The directions of a `.lpc` action, in the fork's order (a clip per action and direction). */
export const LPC_DIRECTIONS = Object.freeze(['up', 'left', 'down', 'right']);
/** A LUT slot's length fits a u16. */
const CLIP_Q_MAX = 0xffff;

const gcd = (a, b) => {
  while (b) [a, b] = [b, a % b];
  return a;
};

/** A duration as the integer milliseconds the clock counts (the generator writes integers). */
const clipMs = (t) => Math.max(0, Math.round(+t || 0));

/**
 * The fork reader's `ExtendedClip.indexAt` (tools/extended-viewer/index.html): the frame shown `ms` after the start,
 * from the frame end times; a loop restarts at `loopStart`, a one-shot holds its last frame. The tests' reference.
 * @param {ArrayLike<number>} ends each frame's end time (ms)
 * @param {boolean} loop
 * @param {number} loopStart
 * @param {number} ms
 * @returns {number}
 */
export function indexAt(ends, loop, loopStart, ms) {
  const last = ends.length - 1;
  const duration = ends[last];
  const t = loop && ms >= duration ? loopStart + ((ms - loopStart) % (duration - loopStart)) : ms;
  let i = 0;
  while (i < last && t >= ends[i]) i++;
  return i;
}

/**
 * @typedef {object} ClipTiming
 * @property {Uint32Array} ends each frame's end time (ms)
 * @property {number} duration the clip's length (ms)
 * @property {boolean} loop whether it loops (a loop whose looping part lasts 0 ms holds its last frame instead)
 * @property {number} loopStart where a loop restarts (ms: the end of frame loopFrom - 1, or 0)
 * @property {number} q the LUT slot length (ms): the GCD of the frame durations
 * @property {Uint16Array} lut the frame index shown in each slot [s·q, (s+1)·q), then the held last frame
 */

/**
 * A clip's timing from its frames' durations (gpu-crowd-pack.ts packCharacter, by frame index).
 * @param {ArrayLike<number>} durations each frame's duration (ms; rounded to integers)
 * @param {boolean} loop
 * @param {number} [loopFrom] a looping clip's restart frame (default 0); the frames before it play once
 * @returns {ClipTiming}
 */
export function clipTiming(durations, loop, loopFrom = 0) {
  const n = durations.length;
  if (n === 0) throw new Error('WeedJS: a clip needs at least one frame');
  if (n > 0xffff) throw new Error(`WeedJS: a clip of ${n} frames (at most 65535)`);
  const ends = new Uint32Array(n);
  let t = 0;
  let q = 0;
  for (let i = 0; i < n; i++) {
    const d = clipMs(durations[i]);
    t += d;
    ends[i] = t;
    if (d > 0) q = gcd(q, d);
  }
  const duration = t;
  const from = Math.min(Math.max(loopFrom | 0, 0), n - 1);
  const loopStart = loop && from > 0 ? ends[from - 1] : 0;
  const loops = !!loop && duration - loopStart > 0;
  q = q || 1;
  if (q > CLIP_Q_MAX) q = gcd(q, CLIP_Q_MAX) || 1;
  const slots = Math.ceil(duration / q);
  const lut = new Uint16Array(slots + 1);
  for (let s = 0; s < slots; s++) lut[s] = indexAt(ends, false, 0, s * q);
  lut[slots] = n - 1;
  return { ends, duration, loop: loops, loopStart: loops ? loopStart : 0, q, lut };
}

/** A clip's timing row in a piece asset: LUT base, q | loop flag, duration, loop start, ground x and y (f32 bits). */
export const CLIP_TIMING_WORDS = 6;
/** The loop flag in a timing row's second word (q is its low 16 bits). */
const CLIP_TIMING_LOOP = 0x10000;
/** A clip without a timing row (uniform frames: an Adobe clip): its LUT base. */
export const CLIP_UNIFORM = 0xffffffff;

const QUARTER_COS = [1, 0, -1, 0];
const QUARTER_SIN = [0, 1, 0, -1];
const F32 = new Float32Array(1);
const F32_BITS = new Uint32Array(F32.buffer);
const f32Bits = (v) => {
  F32[0] = v;
  return F32_BITS[0];
};

const NO_ACTIONS = Object.freeze([]);

/**
 * A `.lpc` frame's `shadow.view` 'fromCamera' in frameShadowView (shadowCaster.js CAST_VIEW.FROM_CAMERA's value); 0 for
 * 'fromLight' or none.
 */
export const FRAME_VIEW_FROM_CAMERA = 2;

/** Frame `id`'s `shadow` object as its frameShadowView code; anything that is not the format fails the load, naming it. */
function frameShadowViewCode(name, id, shadow) {
  const view = shadow?.view;
  if (view === 'fromCamera') return FRAME_VIEW_FROM_CAMERA;
  if (view === 'fromLight') return 0;
  throw new Error(`WeedJS: .lpc ${name} frame "${id}" has shadow ${JSON.stringify(shadow)}: a frame's shadow is `
    + '{ "view": "fromCamera" } or { "view": "fromLight" }. Export the character again from the generator.');
}

/**
 * N-523: the document's actions less `excludedActions`, in the file's order. A name the file lacks warns once (a typo, or
 * an action of another export), and is otherwise ignored.
 */
function keptActions(name, docActions, excludedActions) {
  const left = new Set(excludedActions);
  for (const a of left) {
    if (Object.prototype.hasOwnProperty.call(docActions, a)) continue;
    warnOnce(
      `.lpc ${name}:${a}`,
      'lpc-excludedActions',
      `.lpc character "${name}": excludedActions names "${a}", an action the file does not have.`,
    );
  }
  const kept = {};
  for (const [a, action] of Object.entries(docActions)) if (!left.has(a)) kept[a] = action;
  return kept;
}

/**
 * A `.lpc` document, version 4 (src/core/lpcFile.js decodeLpc's `doc`), as a piece asset: the shape
 * AdobeAnimCompiler.compile returns, so Adobe's CPU path draws it (one queue row per layer), plus what a `.lpc` clip
 * has that an Adobe one lacks:
 * - a clip per action and direction (`LPC_DIRECTIONS` order), named `action/direction`, at `LPC_CLIP_FPS` (its unit is
 *   one millisecond); `lpcActions`, `lpcActionClips` (four clip ids an action, -1 for a missing direction) and
 *   `lpcActionIndex`;
 * - `clipTiming`, `CLIP_TIMING_WORDS` a clip: the LUT base, q | loop, duration, loop start and the clip's ground (the
 *   entity's position: the pieces are placed from it), and `lut`, each slot's step within its clip.
 * Indexed by unique frame: each frame of the document (`frames`) has one block of pieces (one per ground, for a frame
 * clips of two grounds use), placed relative to the ground; Adobe's frame arrays are one entry a step (clipFrameStart +
 * the step's index), each pointing at its frame's block, so steps that reuse a frame share it. Per step: `frameEvents`
 * (a bit per name in `eventNames`, fired as the step starts), `stepTime` (where it starts in its clip, ms) and
 * `stepFrame` (its frame, an index in `frameNames`). Per
 * frame: `framePoints`, x and y per name in `pointNames` in the cell (NaN where it has none; the clip's ground is
 * subtracted where they are read), and `frameTiltCos`, the cosine of the frame's `tilt` (N-515): how far its pose has
 * gone over away from the camera, in degrees, 90 lying flat (LPC's 3/4 camera, `meta.camera.view` 'lpc': a pixel `up` px
 * above the action's ground row stands `up * cos(tilt)` px above the floor, on the floor point drawn the rest of `up`
 * above the ground point), 1 for a frame without one (upright, in the air, or turned in the screen plane, whose drawn
 * height is its height; pieceClipTable.js packs it into the steps for the shadows). A tilt has no sign: a pose falling
 * towards the camera is drawn behind its ground point, as LPC's hurt is (the feet slide back), so it too has gone over
 * away from the camera; a tilt that is not a number from 0 to 90 fails the load. And `frameTurn`, the frame's `turn`
 * (degrees clockwise, within a turn; 0 for a frame without one): its whole pose turned in the screen's plane, every layer
 * alike (the generator's side falls), which pieceClipTable.js marks for the shadows. And `frameShadowView`, the frame's
 * `shadow.view` (FRAME_VIEW_FROM_CAMERA for 'fromCamera', else 0), which pieceClipTable.js marks in the steps: under a
 * caster whose view is auto, each light casts such a frame as the camera sees it. The file says it: since version 4
 * every frame rests on its action's ground row, so nothing about where a pose stands is guessed from its layers.
 * Pieces are placed as Pixi places a layer (the fork's format.ts): anchor = pivot / rect size, position = at + (x, y) +
 * pivot, rotation r degrees clockwise, scale (sx, sy). Pieces sharing a rect share a sprite (`rectSprites`), one atlas
 * frame. A step's layers are in the piece tables (pieceTables.js); `pieceTextureId` is zero until
 * resolvePieceTextures (pieceAssets.js) finds the sprites in the atlas.
 * N-523: the actions named in `excludedActions` are left out, as if the file lacked them: no clip, and no atlas frame for
 * a piece only they draw (the parts stay, placed from the walk's ground whether or not the walk is left out).
 * `lpcExcludedActions` lists the ones the file had, for LpcAnimComponent's warning; a name the file lacks warns once.
 * @param {string} name the asset's name (its atlas frames are `${name}_${sprite}`)
 * @param {object} doc the extended document, version 4
 * @param {string[]} [excludedActions] actions of the file not to load
 * @returns {object} the asset
 */
export function lpcPieceAsset(name, doc, excludedActions = NO_ACTIONS) {
  const pieces = doc.pieces || {};
  const docActions = doc.actions || {};
  const actions = excludedActions.length === 0 ? docActions : keptActions(name, docActions, excludedActions);
  const docFrames = doc.frames || {};
  const spriteOf = new Map();
  const sprites = [];
  const rectSprite = (rect) => {
    const key = `${rect[0]}_${rect[1]}_${rect[2]}_${rect[3]}`;
    let s = spriteOf.get(key);
    if (s === undefined) {
      s = `r${key}`;
      spriteOf.set(key, s);
      sprites.push({ name: s, rect });
    }
    return s;
  };
  const nameIndex = (list, n) => {
    let i = list.indexOf(n);
    if (i < 0) {
      i = list.length;
      list.push(n);
    }
    return i;
  };
  const eventNames = [];
  const pointNames = [];
  for (const action of Object.values(actions)) {
    for (const dir of LPC_DIRECTIONS) {
      for (const step of action.directions?.[dir] || []) for (const ev of step.events || []) nameIndex(eventNames, ev);
    }
  }
  for (const frame of Object.values(docFrames)) for (const p of Object.keys(frame.points || {})) nameIndex(pointNames, p);
  if (eventNames.length > 32) throw new Error(`WeedJS: .lpc ${name} has ${eventNames.length} event names (at most 32)`);

  const layers = new PieceLayers();
  /** Each piece of the document in the tables (its picture turning about its pivot), by name. */
  const pieceIndex = new Map();
  const indexOfPiece = (pieceName, { rect, pivot }) => {
    let i = pieceIndex.get(pieceName);
    if (i === undefined) {
      const [, , w, h] = rect;
      i = layers.pieceOf(rectSprite(rect), w > 0 ? pivot[0] / w : 0, h > 0 ? pivot[1] / h : 0);
      pieceIndex.set(pieceName, i);
    }
    return i;
  };
  // The frames the steps use, in the order they first appear (`frameNames`), and each one's piece block by ground.
  const frameNames = [];
  const frameIndex = new Map();
  const blocks = new Map();
  const blockOf = (frameId, gx, gy) => {
    const key = `${frameId}|${gx}|${gy}`;
    let b = blocks.get(key);
    if (b !== undefined) return b;
    const frame = docFrames[frameId];
    b = { start: layers.count, count: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const layer of frame.layers || []) {
      const pc = pieces[layer.p];
      if (!pc) continue;
      const [, , w, h] = pc.rect;
      const r = +(layer.r ?? 0);
      const sx = +(layer.sx ?? 1);
      const sy = +(layer.sy ?? 1);
      const quarter = r / 90;
      const exact = Number.isInteger(quarter);
      const qi = exact ? ((quarter % 4) + 4) % 4 : 0;
      const cos = exact ? QUARTER_COS[qi] : Math.cos((r * Math.PI) / 180);
      const sin = exact ? QUARTER_SIN[qi] : Math.sin((r * Math.PI) / 180);
      const px = pc.at[0] + (layer.x ?? 0) + pc.pivot[0] - gx;
      const py = pc.at[1] + (layer.y ?? 0) + pc.pivot[1] - gy;
      layers.add(indexOfPiece(layer.p, pc), px, py, cos, sin, sx, sy, Math.min(Math.max(+(layer.a ?? 1), 0), 1));
      // The quad's corners, relative to the ground: P + R·S·(corner - pivot).
      for (let cy = 0; cy <= 1; cy++) {
        for (let cx = 0; cx <= 1; cx++) {
          const lx = (cx * w - pc.pivot[0]) * sx;
          const ly = (cy * h - pc.pivot[1]) * sy;
          const x = px + lx * cos - ly * sin;
          const y = py + lx * sin + ly * cos;
          if (x < b.minX) b.minX = x;
          if (x > b.maxX) b.maxX = x;
          if (y < b.minY) b.minY = y;
          if (y > b.maxY) b.maxY = y;
        }
      }
      b.count++;
    }
    b.start = layers.closeRun(b.start);
    if (b.count > 0xffff) throw new Error(`WeedJS: .lpc ${name} frame ${frameId} has ${b.count} layers`);
    blocks.set(key, b);
    return b;
  };

  const clipNames = [];
  const clipNameToId = {};
  const lpcActions = [];
  const lpcActionClips = [];
  const clipFrameStart = [];
  const clipFrameCount = [];
  const bounds = [];
  const timing = [];
  const lut = [];
  const framePieceStart = [];
  const framePieceCount = [];
  const frameEvents = [];
  const stepFrame = [];
  const stepTime = [];
  for (const [actionName, action] of Object.entries(actions)) {
    const ids = [-1, -1, -1, -1];
    LPC_DIRECTIONS.forEach((dir, d) => {
      const steps = action.directions?.[dir];
      if (!steps || steps.length === 0) return;
      const clip = clipNames.length;
      ids[d] = clip;
      const clipName = `${actionName}/${dir}`;
      clipNames.push(clipName);
      clipNameToId[clipName] = clip;
      const ground = action.ground?.[dir] ?? [32, 62];
      const gx = +ground[0];
      const gy = +ground[1];
      clipFrameStart.push(framePieceStart.length);
      clipFrameCount.push(steps.length);
      let at = 0;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      steps.forEach((step, i) => {
        if (!Object.prototype.hasOwnProperty.call(docFrames, step.f)) {
          throw new Error(`WeedJS: .lpc ${name} action ${clipName} step ${i} names frame ${JSON.stringify(step.f)}, which the document lacks`);
        }
        let f = frameIndex.get(step.f);
        if (f === undefined) {
          f = frameNames.length;
          frameIndex.set(step.f, f);
          frameNames.push(step.f);
        }
        const b = blockOf(step.f, gx, gy);
        stepTime.push(at);
        at += clipMs(step.t);
        framePieceStart.push(b.start);
        framePieceCount.push(b.count);
        stepFrame.push(f);
        let bits = 0;
        for (const ev of step.events || []) bits |= 1 << eventNames.indexOf(ev);
        frameEvents.push(bits >>> 0);
        if (b.count > 0) {
          if (b.minX < minX) minX = b.minX;
          if (b.maxX > maxX) maxX = b.maxX;
          if (b.minY < minY) minY = b.minY;
          if (b.maxY > maxY) maxY = b.maxY;
        }
      });
      if (!(minX <= maxX)) minX = maxX = minY = maxY = 0;
      bounds.push([minX, minY, maxX, maxY]);
      const t = clipTiming(steps.map((s) => s.t), !!action.loop, action.loopFrom);
      timing.push(lut.length, t.q | (t.loop ? CLIP_TIMING_LOOP : 0), t.duration, t.loopStart, f32Bits(gx), f32Bits(gy));
      for (let s = 0; s < t.lut.length; s++) lut.push(t.lut[s]);
    });
    lpcActions.push(actionName);
    lpcActionClips.push(...ids);
  }
  const lpcActionIndex = {};
  lpcActions.forEach((a, k) => {
    lpcActionIndex[a] = k;
  });
  // The loose pieces no action plays (`parts`: 'blown', the character cut into fragments for a particle system): each
  // piece an atlas frame of its own name, `${name}_part_<set>_<dir>_<fragment>` (a second piece of a fragment adds _1),
  // and where it rests, its centre from the ground of the direction's walk (the frame the fragments were cut from).
  const lpcParts = {};
  const partSprites = [];
  for (const [set, dirs] of Object.entries(doc.parts || {})) {
    lpcParts[set] = {};
    for (const dir of LPC_DIRECTIONS) {
      const fragments = dirs?.[dir];
      if (!fragments) continue;
      const ground = docActions.walk?.ground?.[dir] ?? [32, 62];
      lpcParts[set][dir] = {};
      for (const [fragment, list] of Object.entries(fragments)) {
        lpcParts[set][dir][fragment] = [];
        list.forEach((pieceName, k) => {
          const pc = pieces[pieceName];
          if (!pc) return;
          const alias = `part_${set}_${dir}_${fragment}${k > 0 ? `_${k}` : ''}`;
          partSprites.push({ name: alias, sprite: rectSprite(pc.rect) });
          lpcParts[set][dir][fragment].push({
            texture: `${name}_${alias}`,
            x: pc.at[0] + pc.rect[2] * 0.5 - +ground[0],
            y: pc.at[1] + pc.rect[3] * 0.5 - +ground[1],
          });
        });
      }
    }
  }
  const framePoints = new Float32Array(frameNames.length * pointNames.length * 2).fill(NaN);
  frameNames.forEach((id, f) => {
    const points = docFrames[id].points || {};
    pointNames.forEach((p, k) => {
      const at = points[p];
      if (!at) return;
      framePoints[(f * pointNames.length + k) * 2] = +at[0];
      framePoints[(f * pointNames.length + k) * 2 + 1] = +at[1];
    });
  });
  // N-515: the cosine of each frame's tilt, once here (1, upright, for a frame without one). A tilt is 0 to 90 degrees
  // and has no sign: anything else is not the format, and the load fails naming the frame. Beside it the frame's turn,
  // taken within a turn (a whole turn is no turn).
  const frameTiltCos = new Float32Array(frameNames.length).fill(1);
  const frameTurn = new Float32Array(frameNames.length);
  // A frame's shadow.view: 'fromCamera' casts it as the camera sees it under a caster whose view is auto (a body lying on
  // the floor, whose other directions are other drawings); 'fromLight', or none, the direction that faces each light.
  const frameShadowView = new Uint8Array(frameNames.length);
  frameNames.forEach((id, f) => {
    const { tilt, turn, shadow } = docFrames[id];
    if (shadow !== undefined) frameShadowView[f] = frameShadowViewCode(name, id, shadow);
    if (turn !== undefined) {
      if (!(typeof turn === 'number' && Number.isFinite(turn))) {
        throw new Error(`WeedJS: .lpc ${name} frame "${id}" has turn ${JSON.stringify(turn)}: a turn is a number of degrees `
          + '(clockwise, the whole pose turned in the screen\'s plane). Export the character again from the generator.');
      }
      frameTurn[f] = turn % 360;
    }
    if (tilt === undefined) return;
    if (!(typeof tilt === 'number' && tilt >= 0 && tilt <= 90)) {
      throw new Error(`WeedJS: .lpc ${name} frame "${id}" has tilt ${JSON.stringify(tilt)}: a tilt is how far the pose has `
        + 'gone over, 0 to 90 degrees, with no sign (a pose falling towards the camera is drawn behind its ground point, as '
        + "LPC's hurt is, so it goes over away from the camera too). Export the character again from the generator.");
    }
    if (tilt > 0) frameTiltCos[f] = tilt === 90 ? 0 : Math.cos((tilt * Math.PI) / 180);
  });
  const clips = clipNames.length;
  if (clips > 0xffff) throw new Error(`WeedJS: .lpc ${name} has ${clips} clips (at most 65535)`);
  const col = (k) => Float32Array.from(bounds, (b) => b[k]);
  const minX = col(0);
  const minY = col(1);
  const maxX = col(2);
  const maxY = col(3);
  const fold = (a, f, seed) => a.reduce((m, v) => f(m, v), seed);
  // WS-6: each clip's steps with an event, in step order (eventSteps from clipEventStart[clip] to clipEventStart[clip +
  // 1]): the logic worker's event pass walks these alone.
  const clipEventStart = new Uint32Array(clips + 1);
  const eventSteps = [];
  for (let c = 0; c < clips; c++) {
    clipEventStart[c] = eventSteps.length;
    for (let s = clipFrameStart[c]; s < clipFrameStart[c] + clipFrameCount[c]; s++) if (frameEvents[s] !== 0) eventSteps.push(s);
  }
  clipEventStart[clips] = eventSteps.length;
  return {
    name,
    kind: 'lpc',
    clipNames,
    clipNameToId,
    lpcActions,
    lpcActionClips: Int32Array.from(lpcActionClips),
    lpcActionIndex,
    lpcExcludedActions: excludedActions.filter((a) => Object.prototype.hasOwnProperty.call(docActions, a)),
    clipFrameStart: Uint32Array.from(clipFrameStart),
    clipFrameCount: Uint16Array.from(clipFrameCount),
    clipFrameRate: new Float32Array(clips).fill(LPC_CLIP_FPS),
    clipBoundsMinX: minX,
    clipBoundsMinY: minY,
    clipBoundsMaxX: maxX,
    clipBoundsMaxY: maxY,
    // Around the ground (the entity's position): the farthest edge on each axis.
    clipBoundsHalfW: Float32Array.from(bounds, (b) => Math.max(Math.abs(b[0]), Math.abs(b[2]))),
    clipBoundsHalfH: Float32Array.from(bounds, (b) => Math.max(Math.abs(b[1]), Math.abs(b[3]))),
    assetBoundsMinX: clips ? fold(minX, Math.min, Infinity) : 0,
    assetBoundsMinY: clips ? fold(minY, Math.min, Infinity) : 0,
    assetBoundsMaxX: clips ? fold(maxX, Math.max, -Infinity) : 0,
    assetBoundsMaxY: clips ? fold(maxY, Math.max, -Infinity) : 0,
    framePieceStart: Uint32Array.from(framePieceStart),
    framePieceCount: Uint16Array.from(framePieceCount),
    ...layers.tables(),
    clipTiming: Uint32Array.from(timing),
    lut: Uint16Array.from(lut),
    eventNames,
    frameEvents: Uint32Array.from(frameEvents),
    frameNames,
    stepFrame: Uint32Array.from(stepFrame),
    // Where each step starts in its clip (ms): its events fire as the clock passes it.
    stepTime: Uint32Array.from(stepTime),
    clipEventStart,
    eventSteps: Uint32Array.from(eventSteps),
    pointNames,
    framePoints,
    frameTiltCos,
    frameTurn,
    frameShadowView,
    rectSprites: sprites,
    // The parts' named frames (pieceSheetJson's extra animations) and, by set, direction and fragment, each piece's
    // texture name (the atlas's) and rest position from the ground.
    partSprites,
    lpcParts,
  };
}

/**
 * The sprite sheet JSON of a piece asset's atlas (AdobeAnimCompiler.buildAtlasSpritesheetJson's shape): one frame and
 * one 1-frame animation per distinct piece rect, untrimmed (the atlas trims them; anchors stay against the full rect).
 * E-603: with the document's pieces each frame says its `part`, { name, x, y }: the piece it draws and where its corner
 * lies in the drawing's cell, by which the atlas lays the same part of two characters over each other (sharedNormals.js).
 * A rect that several pieces draw takes the first.
 * @param {{ rectSprites: { name: string, rect: number[] }[] }} asset
 * @param {{ w: number, h: number }} size the atlas image's size
 * @param {Record<string, { rect: number[], at: number[] }>} [pieces] the document's
 * @returns {object}
 */
export function pieceSheetJson(asset, size, pieces = {}) {
  const frames = {};
  const animations = {};
  const parts = new Map();
  for (const [name, { rect, at }] of Object.entries(pieces)) {
    const key = rect.join();
    if (!parts.has(key)) parts.set(key, { name, x: at[0], y: at[1] });
  }
  for (const { name, rect } of asset.rectSprites) {
    const [x, y, w, h] = rect;
    const part = parts.get(rect.join());
    frames[name] = {
      frame: { x, y, w, h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w, h },
      sourceSize: { w, h },
      ...(part !== undefined ? { part } : {}),
    };
    animations[name] = [name];
  }
  // The parts: an animation of their own name on their piece's frame (a particle names its texture by animation).
  for (const { name, sprite } of asset.partSprites || []) animations[name] = [sprite];
  return { frames, animations, meta: { size: { w: size.w, h: size.h }, scale: '1' } };
}

/** WS-6: no step with an event ahead (LpcAnimComponent eventNext). */
export const EVENT_NEXT_NONE = 0xffffffff;

/**
 * WS-6: the first clock unit at or after `u` where clip `clip` of piece asset `asset`, played with `loop`, starts a step
 * with an event, as logicWorker.js _lpcEventsAt counts the clock's passes (the first at the steps' stepTime; pass k of a
 * loop at duration + (k - 1) · (duration - loopStart) + stepTime - loopStart): no step it would tell sits in [u, that
 * unit). EVENT_NEXT_NONE when no step ahead has one, or the clip has no timing row (_lpcEventsAt tells nothing then);
 * 0, "look every frame", for no asset or one without steps (_lpcEventsAt returns before it moves the told range).
 * @param {object | null} asset
 * @param {number} clip
 * @param {number} loop the character's loop flag (0 plays once)
 * @param {number} u the told range's end (LpcAnimComponent eventUnits)
 * @returns {number}
 */
export function lpcNextEventUnit(asset, clip, loop, u) {
  if (asset === null || !asset.stepTime || !asset.clipTiming) return 0;
  const T = asset.clipTiming;
  const at = clip * CLIP_TIMING_WORDS;
  if (at + CLIP_TIMING_WORDS > T.length) return EVENT_NEXT_NONE;
  const duration = T[at + 2];
  const loopStart = T[at + 3];
  const j0 = asset.clipEventStart[clip];
  const j1 = asset.clipEventStart[clip + 1];
  const steps = asset.eventSteps;
  const stepTime = asset.stepTime;
  // The first pass (told while the range starts in it): its steps start in order, and before any looping pass's.
  if (u <= duration) {
    for (let j = j0; j < j1; j++) {
      const t = stepTime[steps[j]];
      if (t >= u) return t;
    }
  }
  if (loop === 0 || duration <= loopStart) return EVENT_NEXT_NONE;
  // The looping part's pass that holds u and the next one (every pass has the same steps, in order).
  const period = duration - loopStart;
  const k0 = u <= duration ? 1 : 1 + Math.floor((u - duration) / period);
  for (let k = k0; k <= k0 + 1; k++) {
    const base = duration + (k - 1) * period - loopStart;
    for (let j = j0; j < j1; j++) {
      const st = stepTime[steps[j]];
      if (st < loopStart) continue;
      const t = base + st;
      if (t >= u) return t;
    }
  }
  return EVENT_NEXT_NONE;
}

/**
 * The frame (within the clip) a piece asset's clip shows after `units` of its clock: the timing row's LUT for a clip
 * that has one (a `.lpc` clip), else uniform frames (an Adobe clip: animationClock.js clockFrame). `loop` is the
 * entity's (a `.lpc` component starts it from the action's); a clip that does not loop by itself loops from 0.
 * @param {object} asset
 * @param {number} clip
 * @param {number} units
 * @param {boolean} loop
 * @returns {number} the frame index, or -1 for a clip the asset does not have
 */
export function pieceClipFrame(asset, clip, units, loop) {
  const count = clip >= 0 && clip < asset.clipFrameCount.length ? asset.clipFrameCount[clip] : 0;
  if (count === 0) return -1;
  const T = asset.clipTiming;
  if (!T || (clip + 1) * CLIP_TIMING_WORDS > T.length) return clockFrame(units >>> 0, loop, count);
  const at = clip * CLIP_TIMING_WORDS;
  const q = T[at + 1] & 0xffff;
  const duration = T[at + 2];
  const loopStart = T[at + 3];
  let t = units >>> 0;
  if (loop && t >= duration && duration > loopStart) t = loopStart + ((t - loopStart) % (duration - loopStart));
  else if (t > duration) t = duration;
  return asset.lut[T[at] + Math.floor(t / q)];
}
