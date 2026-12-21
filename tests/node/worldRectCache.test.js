/**
 * E-504 (src/render/worldRectCache.js): a worldRect layer is painted again only when what it shows changed: the camera,
 * the canvas' size, its uniforms or pictures (`changed`), or every frame when its shader reads the frame's time; and it
 * adapts: a view that keeps changing draws on the stage instead, one that holds goes back to the target.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  createWorldRectCache,
  readsFrameTime,
  worldRectCacheStale,
  worldRectCacheStep,
  worldRectGivesUp,
  worldRectScrollStep,
  writeWorldRectStrips,
  WORLD_RECT_DIRECT,
  WORLD_RECT_DIRECT_AFTER,
  WORLD_RECT_HOLD_FRAMES,
  WORLD_RECT_PAINT,
  WORLD_RECT_SCROLL,
  WORLD_RECT_SHOW,
  WORLD_RECT_STRIP_FLOATS,
  WORLD_RECT_UPLOADS_GIVE_UP,
} from '../../src/render/worldRectCache.js';

const VIEW = [1.5, 120.25, -40, 0, 1280, 760];

test('N-292: a layer gives its cache up after WORLD_RECT_UPLOADS_GIVE_UP frames in a row with an upload, not before', () => {
  const c = createWorldRectCache();
  for (let i = 1; i < WORLD_RECT_UPLOADS_GIVE_UP; i++) assert.equal(worldRectGivesUp(c, true), false, `frame ${i}`);
  // A frame without an upload starts the count again: a picture written now and then keeps its cache.
  assert.equal(worldRectGivesUp(c, false), false);
  for (let i = 1; i < WORLD_RECT_UPLOADS_GIVE_UP; i++) assert.equal(worldRectGivesUp(c, true), false, `again ${i}`);
  assert.equal(worldRectGivesUp(c, true), true);
});

test('the first frame paints; the same view does not paint again; any change of the view or its contents does', () => {
  const c = createWorldRectCache();
  assert.equal(worldRectCacheStale(c, ...VIEW, false), true, 'the first frame');
  assert.equal(worldRectCacheStale(c, ...VIEW, false), false, 'the camera held');
  assert.equal(worldRectCacheStale(c, ...VIEW, false), false, 'still held');
  for (let field = 0; field < VIEW.length; field++) {
    const moved = VIEW.slice();
    moved[field] += field === 3 ? 0.01 : 1;
    assert.equal(worldRectCacheStale(c, ...moved, false), true, `field ${field} changed`);
    assert.equal(worldRectCacheStale(c, ...moved, false), false, `field ${field} held after`);
    assert.equal(worldRectCacheStale(c, ...VIEW, false), true, `field ${field} back`);
  }
  assert.equal(worldRectCacheStale(c, ...VIEW, true), true, 'a uniform or a picture changed');
  assert.equal(worldRectCacheStale(c, ...VIEW, false), false);
});

test('the step: paint on a change; a view that keeps changing goes to the stage; one that holds comes back painted', () => {
  const c = createWorldRectCache();
  const view = VIEW.slice();
  const step = (changed = false) => worldRectCacheStep(c, ...view, changed);
  assert.equal(step(), WORLD_RECT_PAINT, 'the first frame paints');
  assert.equal(step(), WORLD_RECT_SHOW, 'held: the target shows');
  // A camera that moves every frame: WORLD_RECT_DIRECT_AFTER paints, then the stage.
  const moving = [];
  for (let f = 0; f < WORLD_RECT_DIRECT_AFTER + 3; f++) {
    view[1] += 1;
    moving.push(step());
  }
  assert.deepEqual(moving, [
    ...Array(WORLD_RECT_DIRECT_AFTER).fill(WORLD_RECT_PAINT),
    WORLD_RECT_DIRECT, WORLD_RECT_DIRECT, WORLD_RECT_DIRECT,
  ]);
  // It stops: the stage until it held WORLD_RECT_HOLD_FRAMES frames, then the target, painted once, then shown.
  const stopped = [];
  for (let f = 0; f < WORLD_RECT_HOLD_FRAMES + 2; f++) stopped.push(step());
  assert.deepEqual(stopped, [
    ...Array(WORLD_RECT_HOLD_FRAMES - 1).fill(WORLD_RECT_DIRECT),
    WORLD_RECT_PAINT, WORLD_RECT_SHOW, WORLD_RECT_SHOW,
  ]);
  // A single change does not leave the target; changes every frame (a picture, the frame's time) do.
  view[2] += 1;
  assert.equal(step(), WORLD_RECT_PAINT);
  assert.equal(step(), WORLD_RECT_SHOW);
  const everyFrame = [];
  for (let f = 0; f < WORLD_RECT_DIRECT_AFTER + 2; f++) everyFrame.push(step(true));
  assert.equal(everyFrame.at(-1), WORLD_RECT_DIRECT, 'a shader that changes every frame ends on the stage');
});

test('a shader whose source reads uTime or uDt changes every frame; the camera uniforms, or a longer name, do not', () => {
  assert.equal(readsFrameTime(null), false);
  assert.equal(readsFrameTime('uniform float uZoom; uniform vec2 uCameraPos; void main() { x = uZoom; }'), false);
  assert.equal(readsFrameTime('uniform float uTime; void main() { x = sin(uTime); }'), true);
  assert.equal(readsFrameTime('let d = customUniforms.uDt;'), true);
  assert.equal(readsFrameTime('uniform float uTimeOfDay;'), false);
  // The barrio's floor (a worldRect shader that reads neither): cached.
  const floor = new URL('../../demos/buenosAiresScene/floor.frag', import.meta.url);
  assert.equal(readsFrameTime(fs.readFileSync(floor, 'utf8')), false);
});

test('E-703: a camera that only pans scrolls by the whole pixels it moved, holds under a pixel, and never goes to the stage', () => {
  const c = createWorldRectCache();
  const zoom = 1.2;
  let x = 100.3;
  let y = -40.1;
  const step = (changed = false) => worldRectScrollStep(c, zoom, x, y, 0, 1280, 720, changed);
  assert.equal(step(), WORLD_RECT_PAINT, 'the first frame paints');
  assert.equal(c.sx, Math.round(100.3 * zoom));
  assert.equal(c.sy, Math.round(-40.1 * zoom));
  // 40 px a second at 60 fps: 0.8 target px a frame, so most frames scroll a pixel and some hold.
  const seen = new Set();
  for (let f = 0; f < 600; f++) {
    const sx0 = c.sx;
    x += 40 / 60;
    const s1 = step();
    seen.add(s1);
    if (s1 === WORLD_RECT_SCROLL) {
      assert.equal(c.dx, c.sx - sx0, 'the shift is the whole pixels the camera moved');
      assert.equal(c.dy, 0);
    }
    assert.notEqual(s1, WORLD_RECT_DIRECT, `frame ${f}: a pan never goes to the stage`);
  }
  assert.deepEqual([...seen].sort(), [WORLD_RECT_SHOW, WORLD_RECT_SCROLL].sort());
  // Diagonal: both shifts.
  x += 5;
  y -= 3;
  assert.equal(step(), WORLD_RECT_SCROLL);
  assert.equal(c.dx, Math.round(x * zoom) - Math.round((x - 5) * zoom));
  assert.ok(c.dy < 0);
  // A jump of a whole canvas or more paints; a uniform or picture change with a pan paints.
  x += 2000;
  assert.equal(step(), WORLD_RECT_PAINT);
  x += 2;
  assert.equal(step(true), WORLD_RECT_PAINT);
  x += 2;
  assert.equal(step(), WORLD_RECT_SCROLL, 'the next pan scrolls again');
});

test('E-703: a zoom that keeps changing goes to the stage; a pan after it comes back painted, then scrolls; a roll keeps the old rule', () => {
  const c = createWorldRectCache();
  let zoom = 1;
  let x = 0;
  const step = (rot = 0) => worldRectScrollStep(c, zoom, x, 0, rot, 640, 360, false);
  assert.equal(step(), WORLD_RECT_PAINT);
  assert.equal(step(), WORLD_RECT_SHOW, 'held');
  const zooming = [];
  for (let f = 0; f < WORLD_RECT_DIRECT_AFTER + 2; f++) {
    zoom += 0.01;
    zooming.push(step());
  }
  assert.deepEqual(zooming, [...Array(WORLD_RECT_DIRECT_AFTER).fill(WORLD_RECT_PAINT), WORLD_RECT_DIRECT, WORLD_RECT_DIRECT]);
  // The zoom holds while the camera keeps panning: WORLD_RECT_HOLD_FRAMES on the stage, then a paint, then scrolls.
  const panning = [];
  for (let f = 0; f < WORLD_RECT_HOLD_FRAMES + 2; f++) {
    x += 3;
    panning.push(step());
  }
  assert.deepEqual(panning, [
    ...Array(WORLD_RECT_HOLD_FRAMES - 1).fill(WORLD_RECT_DIRECT),
    WORLD_RECT_PAINT, WORLD_RECT_SCROLL, WORLD_RECT_SCROLL,
  ]);
  // With roll a pan is a change, as worldRectCacheStep has it: paints, then the stage.
  const rolled = [];
  for (let f = 0; f < WORLD_RECT_DIRECT_AFTER + 2; f++) {
    x += 3;
    rolled.push(step(0.3));
  }
  assert.deepEqual(rolled, [...Array(WORLD_RECT_DIRECT_AFTER).fill(WORLD_RECT_PAINT), WORLD_RECT_DIRECT, WORLD_RECT_DIRECT]);
});

test('E-703: the strips cover exactly the pixels the shifted target leaves uncovered, each once', () => {
  const w = 9;
  const h = 6;
  const zoom = 1.5;
  const sx = 7;
  const sy = -4;
  const out = new Float32Array(WORLD_RECT_STRIP_FLOATS);
  /** Whether the pixel centre (px + 0.5, py + 0.5) is inside the quad at `at` (back in target pixels). */
  const inQuad = (at, px, py) => {
    const x0 = out[at] * zoom - sx;
    const y0 = out[at + 1] * zoom - sy;
    const x1 = out[at + 4] * zoom - sx;
    const y1 = out[at + 5] * zoom - sy;
    const cx = px + 0.5;
    const cy = py + 0.5;
    return cx > Math.min(x0, x1) && cx < Math.max(x0, x1) && cy > Math.min(y0, y1) && cy < Math.max(y0, y1);
  };
  for (let dx = -w + 1; dx < w; dx++) {
    for (let dy = -h + 1; dy < h; dy++) {
      if (dx === 0 && dy === 0) continue;
      writeWorldRectStrips(out, dx, dy, w, h, sx, sy, zoom);
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          // The shifted target covers the pixel when the pixel it shows was on the old target.
          const copied = px + dx >= 0 && px + dx < w && py + dy >= 0 && py + dy < h ? 1 : 0;
          const painted = (inQuad(0, px, py) ? 1 : 0) + (inQuad(8, px, py) ? 1 : 0);
          assert.equal(copied + painted, 1, `dx ${dx} dy ${dy}: pixel ${px},${py} copied ${copied} painted ${painted}`);
        }
      }
    }
  }
});
