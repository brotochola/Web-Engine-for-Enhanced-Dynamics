// DX-GPUANIM phase 5: piece-animation clip timing (src/core/animationClips.js) against the fork reader's indexAt, for
// every clip of the owner's .lpc at every millisecond of two cycles, and the edge cases of the rule.
import test from 'node:test';
import assert from 'node:assert/strict';

import { layerOf } from '../helpers/pieceLayers.mjs';

import {
  CLIP_TIMING_WORDS, LPC_CLIP_FPS, LPC_DIRECTIONS, clipTiming, indexAt, lpcPieceAsset, pieceClipFrame,
  pieceSheetJson,
} from '../../src/core/animationClips.js';
import { clipFrameAt } from '../reference/animationClips.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { resetWarnOnce } from '../../src/util/dxWarn.js';

test('every clip of the owner\'s .lpc picks the reader\'s frame at every ms of two cycles and past them', async () => {
  const doc = await lpcFixtureDoc();
  let clips = 0;
  let checks = 0;
  for (const [name, action] of Object.entries(doc.actions)) {
    for (const dir of LPC_DIRECTIONS) {
      const frames = action.directions[dir];
      if (!frames || frames.length === 0) continue;
      const timing = clipTiming(frames.map((f) => f.t), action.loop, action.loopFrom);
      const end = timing.duration * 2 + 37;
      for (let ms = 0; ms <= end; ms++) {
        const want = indexAt(timing.ends, timing.loop, timing.loopStart, ms);
        const got = clipFrameAt(timing, ms);
        if (got !== want) assert.fail(`${name}/${dir} at ${ms} ms: frame ${got}, the reader's ${want}`);
        checks++;
      }
      clips++;
    }
  }
  assert.ok(clips > 300, `${clips} clips`);
  assert.ok(checks > 1e5, `${checks} checks`);
});

test('the rule: GCD slots, loopFrom, one-shots hold, a 0 ms loop holds, zero durations', () => {
  // 100, 50, 150 ms: q = 50, slots 0..5 then the held slot.
  const a = clipTiming([100, 50, 150], true);
  assert.equal(a.q, 50);
  assert.deepEqual([...a.lut], [0, 0, 1, 2, 2, 2, 2]);
  assert.equal(clipFrameAt(a, 299), 2);
  assert.equal(clipFrameAt(a, 300), 0, 'a loop wraps at its duration');
  // loopFrom 1: the first frame once, then frames 1..2.
  const b = clipTiming([100, 50, 150], true, 1);
  assert.equal(b.loopStart, 100);
  assert.equal(clipFrameAt(b, 300), 1);
  assert.equal(clipFrameAt(b, 300 + 200), 1);
  assert.equal(clipFrameAt(b, 300 + 50), 2);
  // A one-shot holds its last frame.
  const c = clipTiming([100, 50, 150], false);
  assert.equal(c.loop, false);
  assert.equal(clipFrameAt(c, 300), 2);
  assert.equal(clipFrameAt(c, 1e9), 2);
  // loopFrom on the last frame of a loop whose last frame lasts 0 ms: the looping part is 0 ms, so it holds.
  const d = clipTiming([100, 0], true, 1);
  assert.equal(d.loop, false);
  assert.equal(clipFrameAt(d, 5000), 1);
  // All durations 0: one slot of 1 ms, the last frame.
  const e = clipTiming([0, 0], true);
  assert.equal(e.q, 1);
  assert.equal(clipFrameAt(e, 7), 1);
  assert.throws(() => clipTiming([], true), /at least one frame/);
});

test('lpcPieceAsset: a clip per action and direction, each step its frame\'s pieces placed as the fork places a layer, relative to the ground', async () => {
  const doc = await lpcFixtureDoc();
  const a = lpcPieceAsset('male', doc);
  let clips = 0;
  let frames = 0;
  let layers = 0;
  for (const [name, action] of Object.entries(doc.actions)) {
    LPC_DIRECTIONS.forEach((dir, d) => {
      const fr = action.directions[dir];
      const id = a.lpcActionClips[a.lpcActionIndex[name] * 4 + d];
      if (!fr || fr.length === 0) return assert.equal(id, -1);
      assert.equal(a.clipNameToId[`${name}/${dir}`], id);
      assert.equal(a.clipFrameCount[id], fr.length);
      assert.equal(a.clipFrameRate[id], LPC_CLIP_FPS);
      const ground = action.ground[dir];
      const T = a.clipTiming.subarray(id * CLIP_TIMING_WORDS, (id + 1) * CLIP_TIMING_WORDS);
      assert.deepEqual([...new Float32Array(T.slice(4, 6).buffer)], ground, `${name}/${dir}: the ground`);
      clips++;
      fr.forEach((step, f) => {
        const frame = doc.frames[step.f];
        const af = a.clipFrameStart[id] + f;
        assert.equal(a.frameNames[a.stepFrame[af]], step.f);
        assert.equal(a.framePieceCount[af], frame.layers.length);
        frames++;
        frame.layers.forEach((layer, k) => {
          const drawn = layerOf(a, a.framePieceStart[af] + k);
          const pc = doc.pieces[layer.p];
          const [, , w, h] = pc.rect;
          // The fork's placement (gpu-crowd-pack.ts packLayer): U = M·(1,0), V = M·(0,1), origin = P - M·pivot, with
          // M = rotate(r)·scale(sx, sy); exact for quarter turns, Math.cos/sin for the rest (its GENERAL layers).
          const r = layer.r ?? 0;
          const quarter = Number.isInteger(r / 90);
          const k4 = quarter ? (((r / 90) % 4) + 4) % 4 : 0;
          const cos = quarter ? [1, 0, -1, 0][k4] : Math.cos((r * Math.PI) / 180);
          const sin = quarter ? [0, 1, 0, -1][k4] : Math.sin((r * Math.PI) / 180);
          const sx = layer.sx ?? 1;
          const sy = layer.sy ?? 1;
          const ux = cos * sx;
          const uy = sin * sx;
          const vx = -sin * sy;
          const vy = cos * sy;
          const Px = pc.at[0] + (layer.x ?? 0) + pc.pivot[0];
          const Py = pc.at[1] + (layer.y ?? 0) + pc.pivot[1];
          const ox = Px - (ux * pc.pivot[0] + vx * pc.pivot[1]);
          const oy = Py - (uy * pc.pivot[0] + vy * pc.pivot[1]);
          for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const fx = ox + ux * cx * w + vx * cy * h - ground[0];
            const fy = oy + uy * cx * w + vy * cy * h - ground[1];
            // The asset as a sprite draws it: (x, y) + R·((c - anchor)·size·scale).
            const lx = (cx - drawn.anchorX) * w * drawn.scaleX;
            const ly = (cy - drawn.anchorY) * h * drawn.scaleY;
            const gx = drawn.x + lx * drawn.rotC - ly * drawn.rotS;
            const gy = drawn.y + lx * drawn.rotS + ly * drawn.rotC;
            if (Math.abs(gx - fx) > 1e-3 || Math.abs(gy - fy) > 1e-3) {
              assert.fail(`${name}/${dir} frame ${f} layer ${k} corner ${cx},${cy}: ${gx},${gy} vs the fork's ${fx},${fy}`);
            }
            const lo = 1e-3;
            assert.ok(gx >= a.clipBoundsMinX[id] - lo && gx <= a.clipBoundsMaxX[id] + lo && gy >= a.clipBoundsMinY[id] - lo
              && gy <= a.clipBoundsMaxY[id] + lo, `${name}/${dir}: the bounds hold every corner`);
          }
          layers++;
        });
      });
    });
  }
  assert.equal(a.clipNames.length, clips);
  assert.equal(a.framePieceStart.length, frames);
  // Indexed by unique frame: steps that reuse a frame share its pieces.
  assert.ok(a.layerPiece.length < layers, `${a.layerPiece.length} layers kept for ${layers} step layers`);
  // The sheet: a frame and a 1-frame animation per distinct rect, every piece's sprite among them.
  const sheet = pieceSheetJson(a, doc.meta.size);
  const names = Object.keys(sheet.frames);
  assert.equal(names.length, a.rectSprites.length);
  assert.ok(names.length < layers / 2, `${names.length} distinct rects for ${layers} layers`);
  for (const s of new Set(a.pieceSpriteNames)) assert.ok(sheet.frames[s] && sheet.animations[s][0] === s, s);
  // E-603: with the document's pieces, each frame says the first piece that draws its rect and where it lies in the cell.
  assert.ok(Object.values(sheet.frames).every((f) => f.part === undefined));
  const withParts = pieceSheetJson(a, doc.meta.size, doc.pieces);
  for (const [s, f] of Object.entries(withParts.frames)) {
    const [first, piece] = Object.entries(doc.pieces).find(([, p]) => p.rect.join() === [f.frame.x, f.frame.y, f.frame.w, f.frame.h].join());
    assert.deepEqual(f.part, { name: first, x: piece.at[0], y: piece.at[1] }, s);
  }
});

test('lpcPieceAsset: events as bits a step, points a frame, the frame rule through the timing rows', async () => {
  const doc = await lpcFixtureDoc();
  const a = lpcPieceAsset('male', doc);
  // The first step whose frame has a muzzle.
  let id = -1;
  let s0 = -1;
  for (let c = 0; c < a.clipNames.length && id < 0; c++) {
    const [action, dir] = a.clipNames[c].split('/');
    const k = doc.actions[action].directions[dir].findIndex((st) => doc.frames[st.f].points?.muzzle);
    if (k >= 0) [id, s0] = [c, k];
  }
  assert.ok(id >= 0, 'a step with a muzzle');
  const [action0, dir0] = a.clipNames[id].split('/');
  const step0 = doc.actions[action0].directions[dir0][s0];
  const f = a.stepFrame[a.clipFrameStart[id] + s0];
  const muzzle = a.pointNames.indexOf('muzzle');
  const want = doc.frames[step0.f].points.muzzle;
  const P = a.pointNames.length;
  // In the cell (the clip's ground is subtracted where they are read).
  assert.deepEqual([a.framePoints[(f * P + muzzle) * 2], a.framePoints[(f * P + muzzle) * 2 + 1]], want);
  // Every frame's events, as bits.
  for (const [name, action] of Object.entries(doc.actions)) {
    LPC_DIRECTIONS.forEach((dir, d) => {
      const c = a.lpcActionClips[a.lpcActionIndex[name] * 4 + d];
      if (c < 0) return;
      action.directions[dir].forEach((step, s) => {
        const bits = a.frameEvents[a.clipFrameStart[c] + s];
        const names = a.eventNames.filter((_, i) => (bits >>> i) & 1);
        assert.deepEqual(names.sort(), [...(step.events || [])].sort(), `${name}/${dir} step ${s}`);
      });
      // The timing rows' rule equals the clip's timing, looping as the action does.
      const t = clipTiming(action.directions[dir].map((fr) => fr.t), action.loop, action.loopFrom);
      for (let ms = 0; ms < t.duration * 2; ms += 7) assert.equal(pieceClipFrame(a, c, ms, action.loop), clipFrameAt(t, ms));
    });
  }
  // A clip without timing rows (an Adobe clip): uniform frames.
  const adobe = { clipFrameCount: Uint16Array.of(4) };
  assert.deepEqual([0, 3, 4, 9].map((u) => pieceClipFrame(adobe, 0, u, true)), [0, 3, 0, 1]);
  assert.deepEqual([0, 3, 4, 9].map((u) => pieceClipFrame(adobe, 0, u, false)), [0, 3, 3, 3]);
  assert.equal(pieceClipFrame(adobe, 1, 0, true), -1);
});

test('lpcPieceAsset: the parts, each piece an atlas frame of its own name with its rest position from the ground', async () => {
  const doc = await lpcFixtureDoc();
  const a = lpcPieceAsset('w01', doc);
  const sheet = pieceSheetJson(a, doc.meta.size);
  let pieces = 0;
  for (const [set, dirs] of Object.entries(doc.parts)) {
    for (const dir of LPC_DIRECTIONS) {
      const ground = doc.actions.walk.ground[dir];
      for (const [fragment, list] of Object.entries(dirs[dir])) {
        const got = a.lpcParts[set][dir][fragment];
        assert.equal(got.length, list.length, `${set}/${dir}/${fragment}`);
        list.forEach((pieceName, k) => {
          const pc = doc.pieces[pieceName];
          const alias = `part_${set}_${dir}_${fragment}${k > 0 ? `_${k}` : ''}`;
          assert.equal(got[k].texture, `w01_${alias}`);
          assert.equal(got[k].x, pc.at[0] + pc.rect[2] / 2 - ground[0]);
          assert.equal(got[k].y, pc.at[1] + pc.rect[3] / 2 - ground[1]);
          // Its animation in the sheet, on the frame of its rect.
          const frame = sheet.animations[alias]?.[0];
          assert.ok(frame && sheet.frames[frame], alias);
          assert.deepEqual([sheet.frames[frame].frame.x, sheet.frames[frame].frame.y, sheet.frames[frame].frame.w, sheet.frames[frame].frame.h], pc.rect);
          pieces++;
        });
      }
    }
  }
  assert.ok(pieces >= 40, `${pieces} part pieces`);
});

test('lpcPieceAsset (N-523): excludedActions leaves those actions and the pieces only they draw out; parts stay; one warning a name', async () => {
  const doc = await lpcFixtureDoc();
  const all = lpcPieceAsset('w01', doc);
  const kept = ['idle', 'walk', 'blast_launch', 'blast_fly', 'blast_land', 'get_up'].filter((a) => doc.actions[a]);
  assert.ok(kept.length >= 5, kept.join());
  const excluded = Object.keys(doc.actions).filter((a) => !kept.includes(a));
  resetWarnOnce();
  const warn = console.warn;
  const said = [];
  console.warn = (m) => said.push(m);
  let some;
  try {
    some = lpcPieceAsset('w01', doc, [...excluded, 'no_such_action', 'no_such_action']);
  } finally {
    console.warn = warn;
  }
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /no_such_action/);
  // The kept actions, in the file's order, with the clips they had.
  assert.deepEqual(some.lpcActions, Object.keys(doc.actions).filter((a) => kept.includes(a)));
  assert.deepEqual(some.lpcExcludedActions, excluded);
  for (const action of kept) {
    for (const dir of LPC_DIRECTIONS) {
      const a = all.clipNameToId[`${action}/${dir}`];
      const b = some.clipNameToId[`${action}/${dir}`];
      assert.equal(some.clipFrameCount[b], all.clipFrameCount[a], `${action}/${dir}`);
      for (let k = 0; k < CLIP_TIMING_WORDS; k++) {
        if (k === 0) continue; // the LUT base moves with the clips before it
        assert.equal(some.clipTiming[b * CLIP_TIMING_WORDS + k], all.clipTiming[a * CLIP_TIMING_WORDS + k], `${action}/${dir} word ${k}`);
      }
    }
  }
  for (const action of excluded) assert.equal(some.lpcActionIndex[action], undefined, action);
  // Fewer atlas frames: only the rects the kept steps' frames and the parts use.
  const rects = new Set();
  for (const action of kept) {
    for (const dir of LPC_DIRECTIONS) {
      for (const step of doc.actions[action].directions[dir] || []) {
        for (const layer of doc.frames[step.f].layers) if (doc.pieces[layer.p]) rects.add(doc.pieces[layer.p].rect.join('_'));
      }
    }
  }
  for (const dirs of Object.values(doc.parts)) {
    for (const fragments of Object.values(dirs)) {
      for (const list of Object.values(fragments)) for (const p of list) if (doc.pieces[p]) rects.add(doc.pieces[p].rect.join('_'));
    }
  }
  assert.equal(some.rectSprites.length, rects.size);
  assert.ok(some.rectSprites.length < all.rectSprites.length, `${some.rectSprites.length} of ${all.rectSprites.length} rects`);
  // The parts are the same, placed from the walk's ground even with the walk left out.
  assert.deepEqual(lpcPieceAsset('w01', doc, ['walk']).lpcParts, all.lpcParts);
});
