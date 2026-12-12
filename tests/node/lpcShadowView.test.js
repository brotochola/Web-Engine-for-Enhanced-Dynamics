// setSprite({ view }) and a `.lpc` frame's `shadow.view`: which of a character's directions each light casts. From the
// file to the words the shadow programs read: animationClips.js lpcPieceAsset's frameShadowView, the registry's copy for
// the workers, the step's PIECE_STEP_VIEW_FROM_CAMERA in the clip table's count word, picked by the same clock as its
// layers; ShadowCaster's view column, per light kind; and the clip each light casts (spriteIndexed.js weedCastClip, in a JS
// twin here, whose tests the shader's text is held to in tests/node/spriteIndexed.test.js). The C kernels' views
// (DirectionalSprite's sun and lamp frames, the casters' records) are held to the JS in castFramesParity.test.js and
// casterWays.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';

import { FRAME_VIEW_FROM_CAMERA, LPC_DIRECTIONS, lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import {
  PIECE_CLIP_ACTION_ROW, PIECE_CLIP_DIRECTION_SHIFT, PIECE_CLIP_TEXELS, PIECE_STEP_LAYERS, PIECE_STEP_TURNED_POSE,
  PIECE_STEP_VIEW_FROM_CAMERA,
} from '../../src/render/pieceClipTable.js';
import {
  CASTER_WAY_VIEW, CASTER_WAY_VIEW_AUTO, CASTER_WAY_VIEW_FROM_CAMERA, CASTER_WAY_VIEW_LAMP_SHIFT, CASTER_WAY_FOOT_SHIFT,
} from '../../src/render/gpuQueueLayout.js';
import { CAST_VIEW, ShadowCaster, resetShadowCasterWarns } from '../../src/components/shadowCaster.js';

/**
 * A character of one piece that dies in four directions: it stands, then lies. Facing the camera (down) it falls towards
 * the camera, its lying frame drawn once (`lieDown`, `shadow.view` 'fromCamera': the other directions' lying frames are
 * other drawings); the side and back falls lie as drawn, one of them saying 'fromLight' (the default, said).
 */
function doc() {
  const layer = { layers: [{ p: 'body' }] };
  return {
    format: 'lpc-extended',
    version: 4,
    pieces: { body: { rect: [0, 0, 16, 32], at: [24, 30], pivot: [8, 16] } },
    frames: {
      stand: layer,
      lieDown: { ...layer, tilt: 90, shadow: { view: 'fromCamera' } },
      lieSide: { ...layer, turn: 90 },
      lieUp: { ...layer, tilt: 90, shadow: { view: 'fromLight' } },
    },
    actions: {
      die: {
        loop: false,
        directions: {
          down: [{ f: 'stand', t: 100 }, { f: 'lieDown', t: 200 }],
          left: [{ f: 'stand', t: 100 }, { f: 'lieSide', t: 200 }],
          right: [{ f: 'stand', t: 100 }, { f: 'lieSide', t: 200 }],
          up: [{ f: 'stand', t: 100 }, { f: 'lieUp', t: 200 }],
        },
      },
    },
  };
}

test('lpcPieceAsset reads each frame\'s shadow.view: fromCamera marked, fromLight and none not', () => {
  const a = lpcPieceAsset('one', doc());
  const at = (f) => a.frameShadowView[a.frameNames.indexOf(f)];
  assert.equal(at('lieDown'), FRAME_VIEW_FROM_CAMERA);
  assert.equal(FRAME_VIEW_FROM_CAMERA, CAST_VIEW.FROM_CAMERA, 'the frame\'s code is the caster view\'s');
  assert.equal(at('lieUp'), 0, 'fromLight, said');
  assert.equal(at('stand'), 0);
  assert.equal(at('lieSide'), 0);
});

test('a frame\'s shadow is { view: "fromCamera" } or { view: "fromLight" }: anything else fails the load, naming the frame', () => {
  for (const shadow of [null, {}, { view: 'camera' }, { view: 2 }, 'fromCamera', true]) {
    const d = doc();
    d.frames.lieUp.shadow = shadow;
    assert.throws(() => lpcPieceAsset('bad', d), (e) => /bad frame "lieUp" has shadow/.test(e.message)
      && /\{ "view": "fromCamera" \}/.test(e.message), `shadow ${JSON.stringify(shadow)}`);
  }
});

test('the workers\' copy of a .lpc asset carries frameShadowView', () => {
  AdobeAnimRegistry.clearForSceneUnload();
  const a = lpcPieceAsset('one', doc());
  AdobeAnimRegistry.register('one', a);
  const copy = AdobeAnimRegistry.serialize().assets.one;
  assert.deepEqual([...copy.frameShadowView], [...a.frameShadowView]);
  AdobeAnimRegistry.clearForSceneUnload();
});

/** The step word the table's clip row and LUT pick for global piece clip `g` after `units` (as the vertex shaders do). */
function tableStepWord(data, g, units) {
  const slots = new Uint16Array(data.buffer, data.byteOffset, data.length * 2);
  const row = (data[2] + g * PIECE_CLIP_TEXELS) * 4;
  const [lut, qWord, duration, loopStart, firstStep] = data.subarray(row, row + 5);
  const loop = (qWord & 0x10000) !== 0;
  let t = units;
  if (loop && t >= duration && duration > loopStart) t = loopStart + ((t - loopStart) % (duration - loopStart));
  else if (t > duration) t = duration;
  return data[(firstStep + slots[lut + Math.floor(t / (qWord & 0xffff))]) * 2 + 1];
}

test('the clip table: the clock that picks a step\'s layers picks its view flag, beside its count and turned-pose flag', () => {
  const a = lpcPieceAsset('one', doc());
  const { data } = packAnimClips([], [], null, [null, a]);
  assert.equal(PIECE_STEP_LAYERS & PIECE_STEP_VIEW_FROM_CAMERA, 0, 'the flag is not the count\'s');
  assert.equal(PIECE_STEP_TURNED_POSE & PIECE_STEP_VIEW_FROM_CAMERA, 0, 'nor the turned pose\'s');
  for (const [c, name] of a.clipNames.entries()) {
    for (let units = 0; units < 600; units += 25) {
      const word = tableStepWord(data, c, units);
      const s = a.clipFrameStart[c] + pieceClipFrame(a, c, units, false);
      assert.equal(word & PIECE_STEP_LAYERS, a.framePieceCount[s], `${name} at ${units}: its layer count`);
      const marked = a.frameShadowView[a.stepFrame[s]] === FRAME_VIEW_FROM_CAMERA;
      assert.equal((word & PIECE_STEP_VIEW_FROM_CAMERA) !== 0, marked, `${name} at ${units}: its view flag`);
    }
  }
  // Held after the one-shot ends: the lying frame facing the camera is marked, its side and back falls are not.
  const clip = (dir) => a.clipNameToId[`die/${dir}`];
  assert.notEqual(tableStepWord(data, clip('down'), 1e5) & PIECE_STEP_VIEW_FROM_CAMERA, 0);
  for (const dir of ['left', 'right', 'up']) assert.equal(tableStepWord(data, clip(dir), 1e5) & PIECE_STEP_VIEW_FROM_CAMERA, 0, dir);
  assert.equal(tableStepWord(data, clip('down'), 0) & PIECE_STEP_VIEW_FROM_CAMERA, 0, 'standing: not marked');
});

/**
 * The clip a light whose ray on the floor is (rx, ry) casts of a root drawing global clip `clip` at `units` of its clock,
 * under view `view` (CASTER_WAY_VIEW's two bits for that light), as spriteIndexed.js weedCastClip picks it.
 */
function castClip(data, clip, rx, ry, mirrored, view, units) {
  if (view === CASTER_WAY_VIEW_FROM_CAMERA) return clip;
  const row = data[(data[2] + clip * PIECE_CLIP_TEXELS + 1) * 4 + 3];
  if (row === 0 || Math.abs(rx) + Math.abs(ry) < 1e-4) return clip;
  if (view === CASTER_WAY_VIEW_AUTO && (tableStepWord(data, clip, units) & PIECE_STEP_VIEW_FROM_CAMERA) !== 0) return clip;
  const q = Math.abs(rx) >= Math.abs(ry) ? (rx >= 0 ? 0 : 2) : (ry >= 0 ? 1 : 3);
  const k = row >>> PIECE_CLIP_DIRECTION_SHIFT;
  const seen = data[(row & PIECE_CLIP_ACTION_ROW) * 4 + ((mirrored ? k + q + 1 : k + 3 - q) & 3)];
  return seen < data[3] ? seen : clip;
}

test('each light casts the direction facing it, the camera\'s while the caster says fromCamera or auto meets a marked step', () => {
  const a = lpcPieceAsset('one', doc());
  const { data } = packAnimClips([], [], null, [null, a]);
  const g = (dir) => a.lpcActionClips[a.lpcActionIndex.die * 4 + LPC_DIRECTIONS.indexOf(dir)];
  const down = g('down');
  // A sun in the east (shadows go west): standing, it sees the left profile whatever the view but fromCamera.
  assert.equal(castClip(data, down, -1, 0, false, CASTER_WAY_VIEW_AUTO, 0), g('left'));
  assert.equal(castClip(data, down, -1, 0, false, CAST_VIEW.FROM_LIGHT, 0), g('left'));
  assert.equal(castClip(data, down, -1, 0, false, CASTER_WAY_VIEW_FROM_CAMERA, 0), down);
  // Lying, the frame drawn facing the camera says fromCamera: auto casts it, fromLight still the side's drawing.
  assert.equal(castClip(data, down, -1, 0, false, CASTER_WAY_VIEW_AUTO, 1e5), down);
  assert.equal(castClip(data, down, -1, 0, false, CAST_VIEW.FROM_LIGHT, 1e5), g('left'));
  // The side fall lying says nothing: auto casts the direction facing the light (a sun in the west, where it faces, sees
  // its front; one behind the camera what the camera sees).
  assert.equal(castClip(data, g('left'), 1, 0, false, CASTER_WAY_VIEW_AUTO, 1e5), down);
  assert.equal(castClip(data, g('left'), 0, -1, false, CASTER_WAY_VIEW_AUTO, 1e5), g('left'));
});

test('setSprite({ view }) writes the view for every light or one light kind; anything else warns and writes nothing', (t) => {
  const n = 4;
  const saved = Object.fromEntries(Object.keys(ShadowCaster.ARRAY_SCHEMA).map((k) => [k, ShadowCaster[k]]));
  for (const [k, Ctor] of Object.entries(ShadowCaster.ARRAY_SCHEMA)) ShadowCaster[k] = new Ctor(n);
  const warns = [];
  const warn = console.warn;
  console.warn = (m) => warns.push(String(m));
  resetShadowCasterWarns();
  t.after(() => {
    console.warn = warn;
    Object.assign(ShadowCaster, saved);
    resetShadowCasterWarns();
  });
  ShadowCaster.setSprite(1, { view: 'fromCamera' });
  assert.equal(ShadowCaster.view[1], CAST_VIEW.FROM_CAMERA | (CAST_VIEW.FROM_CAMERA << CASTER_WAY_VIEW_LAMP_SHIFT));
  ShadowCaster.lamps.setSprite(1, { view: 'fromLight' });
  assert.equal(ShadowCaster.view[1], CAST_VIEW.FROM_CAMERA | (CAST_VIEW.FROM_LIGHT << CASTER_WAY_VIEW_LAMP_SHIFT), 'the sun\'s kept');
  ShadowCaster.sun.setSprite(1);
  assert.equal(ShadowCaster.view[1], CAST_VIEW.FROM_LIGHT << CASTER_WAY_VIEW_LAMP_SHIFT, 'left out: auto, for that kind');
  assert.equal(ShadowCaster.view[1] & ~CASTER_WAY_VIEW, 0, 'within the record\'s bits');
  const before = ShadowCaster.view[1];
  const kind = ShadowCaster.sunKind[1];
  ShadowCaster.setSprite(1, { view: 'camera', heightScale: 3 });
  assert.equal(ShadowCaster.view[1], before, 'a view that is none writes nothing');
  assert.equal(ShadowCaster.heightMultiplier[1], 1, 'nor anything else');
  assert.equal(ShadowCaster.sunKind[1], kind);
  assert.ok(warns.some((m) => /view is 'auto', 'fromLight' or 'fromCamera', not 'camera'/.test(m)), warns.join('\n'));
});

test('N-492: footLength rides in the view column\'s bits 4-7, whole px 0 to 15, and leaves the views alone', (t) => {
  const saved = Object.fromEntries(Object.keys(ShadowCaster.ARRAY_SCHEMA).map((k) => [k, ShadowCaster[k]]));
  for (const [k, Ctor] of Object.entries(ShadowCaster.ARRAY_SCHEMA)) ShadowCaster[k] = new Ctor(2);
  t.after(() => Object.assign(ShadowCaster, saved));
  ShadowCaster.setSprite(1, { view: 'fromCamera' });
  const views = ShadowCaster.view[1];
  ShadowCaster.setFootLength(1, 3);
  assert.equal(ShadowCaster.view[1], views | (3 << CASTER_WAY_FOOT_SHIFT));
  ShadowCaster.setFootLength(1, 2.6);
  assert.equal(ShadowCaster.view[1] >> CASTER_WAY_FOOT_SHIFT, 3, 'rounded');
  ShadowCaster.setFootLength(1, 40);
  assert.equal(ShadowCaster.view[1] >> CASTER_WAY_FOOT_SHIFT, 15, 'clamped');
  ShadowCaster.setFootLength(1, NaN);
  assert.equal(ShadowCaster.view[1], views, 'not finite: 0, the views kept');
  ShadowCaster.setFootLength(1, 5);
  ShadowCaster.sun.setSprite(1, { view: 'fromLight' });
  assert.equal(ShadowCaster.view[1] >> CASTER_WAY_FOOT_SHIFT, 5, 'a view written keeps the foot');
});
