/**
 * DX-LIGHTTICK: lighting.updateInterval on the renderer (src/render/pixi/lightTick.js) and its pieces, on the real Pixi
 * worker in Node (workerHarness) with its render calls recorded:
 *   - at 1 every frame draws the maps and computes the light, as before the knob;
 *   - above 1 the maps on the multiples of N, the light on the next frame, each within N frames when frames are skipped;
 *   - computed at once: a new N, resuming, forceNext, a zoom or a move past the limit, a turn, no light target; a camera
 *     easing its zoom follows;
 *   - a frame without the light moves the light's target with the camera from a copy kept of it (lightShift.js), and a
 *     still camera draws nothing;
 *   - the light pass on a frame without maps reads the sun's map where the camera is now (sunMapFollowCamera);
 *   - lighting's frame methods follow the tick's halves;
 *   - a frame that keeps the maps reports the casters and lamps' tiles of the frame that drew them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { LIGHT_FOLLOW_MAX_PX, LightingControl } from '../../src/core/lightingControl.js';
import { PixiLightTick } from '../../src/render/pixi/lightTick.js';
import { lightShiftOf } from '../../src/render/lightShift.js';
import { LIGHT_UPDATE_INTERVAL_MAX, lightUpdateIntervalOf } from '../../src/util/configDefaults.js';
import { RenderTexture } from '../../src/vendor/pixi.min.js';

/** The worker's own copy with a fresh tick, its camera at the origin, zoom 1, a 128 × 72 canvas, on WebGPU. */
async function pixi() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = cloneWorker(shared);
  px.lightTick = new PixiLightTick(px);
  px.submits = [];
  px._submitRender = function submit(opts) {
    const mesh = opts.container?.children?.[0];
    const shift = mesh === this.lightTick.restoreMesh ? Array.from(this.lightTick.restoreUniforms.uniforms.uShift.slice(0, 3)) : null;
    this.submits.push({ target: opts.target, source: mesh?.shader?.resources?.uSource ?? null, shift });
    return true;
  };
  px.canvasWidth = 128;
  px.canvasHeight = 72;
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._renderZoom = 1;
  px._renderCameraRot = 0;
  px._gpuPassesThisFrame = 0;
  // The copies' WebGPU program: GlProgram.from asks a canvas for its precision, and Node has none.
  px._useWebGpu = true;
  return px;
}

/** lighting.updateInterval at n while fn runs (LightingControl's word, as the scene binds it). */
async function atInterval(n, fn) {
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  LightingControl.updateInterval = n;
  try {
    return await fn();
  } finally {
    LightingControl.unbind();
  }
}

/** The halves of each frame: 'M' maps, 'L' light, 'ML' both, '-' neither. */
function halves(tick, frames, resuming = false) {
  return frames.map((f) => {
    tick.begin(f, resuming);
    return `${tick.drawMaps ? 'M' : ''}${tick.drawLight ? 'L' : ''}` || '-';
  });
}

test('lightUpdateIntervalOf: an integer in 1..60, 1 for what is not a number', () => {
  assert.equal(lightUpdateIntervalOf(undefined), 1);
  assert.equal(lightUpdateIntervalOf('2'), 1);
  assert.equal(lightUpdateIntervalOf(NaN), 1);
  assert.equal(lightUpdateIntervalOf(0), 1);
  assert.equal(lightUpdateIntervalOf(2.9), 2);
  assert.equal(lightUpdateIntervalOf(1e9), LIGHT_UPDATE_INTERVAL_MAX);
  assert.equal(LightingControl.updateInterval, 1, 'no buffer bound: every frame');
});

test('at 1 every frame draws the maps and computes the light, and the tick keeps nothing', async () => {
  const px = await pixi();
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  await atInterval(1, () => {
    assert.deepEqual(halves(px.lightTick, [1, 2, 3, 4, 5]), ['ML', 'ML', 'ML', 'ML', 'ML']);
    px._renderZoom = 2;
    assert.deepEqual(halves(px.lightTick, [6, 7]), ['ML', 'ML']);
  });
  assert.ok(Number.isNaN(px.lightTick.lightCamera[0]), 'no camera written at 1');
  assert.equal(px.lightTick.keptRT, null);
});

test('above 1: the maps on the multiples of N, the light on the next frame; a new N computes both at once', async () => {
  const px = await pixi();
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  await atInterval(2, () => {
    assert.deepEqual(halves(px.lightTick, [1, 2, 3, 4, 5, 6]), ['ML', 'M', 'L', 'M', 'L', 'M']);
    LightingControl.updateInterval = 3;
    assert.deepEqual(halves(px.lightTick, [7, 8, 9, 10, 11, 12, 13]), ['ML', '-', 'M', 'L', '-', 'M', 'L']);
    LightingControl.updateInterval = 1;
    assert.deepEqual(halves(px.lightTick, [14, 15]), ['ML', 'ML']);
  });
});

test('frames skipped: each half still within N frames', async () => {
  const px = await pixi();
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  await atInterval(2, () => {
    // Only even frames reach the renderer: the light's turn (odd) never comes, so its age computes it.
    assert.deepEqual(halves(px.lightTick, [2, 4, 6, 8]), ['ML', 'ML', 'ML', 'ML']);
    LightingControl.updateInterval = 4;
    assert.deepEqual(halves(px.lightTick, [9, 10, 11, 15, 16, 17]), ['ML', '-', '-', 'ML', 'M', 'L']);
  });
});

test('computed at once: resuming, forceNext, a zoom, a turn, a camera jump, no light target; a zoom easing follows', async () => {
  const px = await pixi();
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  const tick = px.lightTick;
  await atInterval(2, () => {
    halves(tick, [1, 2]);
    assert.deepEqual(halves(tick, [3], true), ['ML'], 'resuming');
    tick.forceNext();
    assert.deepEqual(halves(tick, [5]), ['ML'], 'forceNext');
    assert.deepEqual(halves(tick, [6]), ['M'], 'then its turns again');
    px._renderZoom = 1.5;
    assert.deepEqual(halves(tick, [7, 8]), ['ML', 'M'], 'a zoom');
    px._renderCameraRot = 0.1;
    assert.deepEqual(halves(tick, [9, 10]), ['ML', 'M'], 'a turn');
    // A zoom that moves the canvas's far corner (128 px) under the limit follows (1.5 / 1.52: 1.7 px).
    px._renderZoom = 1.52;
    assert.deepEqual(halves(tick, [11]), ['L'], 'a zoom easing follows');
    // A move under the limit (canvas px: world px times the zoom) follows; past it computes both.
    px._renderCameraX += (LIGHT_FOLLOW_MAX_PX - 2) / 1.52;
    assert.deepEqual(halves(tick, [12]), ['M'], 'a small move follows');
    px._renderCameraX += (LIGHT_FOLLOW_MAX_PX + 2) / 1.52;
    assert.deepEqual(halves(tick, [13]), ['ML'], 'a jump');
    px.lighting.lightingRT = null;
    assert.deepEqual(halves(tick, [14, 15, 16]), ['ML', 'ML', 'ML'], 'no light target: the light drawn on the stage each frame');
  });
});

test('a frame without the light moves the target with the camera from a copy kept of it', async () => {
  const px = await pixi();
  const rt = RenderTexture.create({ width: 64, height: 36 });
  px.lighting.lightingRT = rt;
  const tick = px.lightTick;
  await atInterval(2, () => {
    tick.begin(1, false); // computed
    tick.begin(2, false);
    assert.equal(tick.drawLight, false);
    tick.followCamera();
    assert.deepEqual(px.submits, [], 'a still camera draws nothing');
    // 4 world px right and 2 down at zoom 1, the light at half the canvas's px: 2 texels right, 1 down.
    px._renderCameraX = 4;
    px._renderCameraY = 2;
    tick.followCamera();
    assert.equal(px.submits.length, 2, 'the target kept, then drawn back shifted');
    assert.equal(px.submits[0].target, tick.keptRT);
    assert.equal(px.submits[0].source, rt.source);
    assert.equal(px.submits[1].target, rt);
    assert.equal(px.submits[1].source, tick.keptRT.source);
    assert.deepEqual(px.submits[1].shift, [2, 1, 1]);
    px.submits.length = 0;
    px._renderCameraX = 4.4; // still 2 texels
    tick.followCamera();
    assert.deepEqual(px.submits, [], 'the same shift draws nothing');
    px._renderCameraX = 6;
    tick.followCamera();
    assert.equal(px.submits.length, 1, 'from the copy already kept');
    assert.deepEqual(px.submits[0].shift, [3, 1, 1]);
    px.submits.length = 0;
    tick.begin(3, false); // the light's turn: computed where the camera is
    assert.equal(tick.drawLight, true);
    assert.deepEqual(Array.from(tick.shift), [0, 0, 1]);
    tick.begin(4, false);
    px._renderCameraX = 8;
    tick.followCamera();
    assert.equal(px.submits.length, 2, 'a new computation is kept again before it moves');
    // The zoom eased from 1 to 1.01, the corner where the light was computed: about the view's centre (64, 36 px).
    px.submits.length = 0;
    px._renderCameraX = 6;
    px._renderZoom = 1.01;
    tick.followCamera();
    assert.equal(px.submits.length, 1);
    const [sx, sy, ratio] = px.submits[0].shift;
    assert.ok(Math.abs(ratio - 1 / 1.01) < 1e-6, 'the zoom then over the zoom now');
    assert.ok(Math.abs(sx - (64 / 1.01 - 64) * 0.5) < 1e-5 && Math.abs(sy - (36 / 1.01 - 36) * 0.5) < 1e-5, "the focus's move");
    px.submits.length = 0;
    tick.followCamera();
    assert.deepEqual(px.submits, [], 'the same terms draw nothing');
    px._renderZoom = 1;
    // A resize: the copies let go of the target, the next frame computes into the new one.
    tick.unbind();
    assert.equal(tick.keptRT, null);
    assert.equal(tick.keepMesh.shader.resources.uSource, tick.restoreMesh.shader.resources.uSource);
    assert.deepEqual(halves(tick, [5]), ['ML']);
  });
});

test("lightShiftOf: the copy's terms for a camera that moved, turned with the camera, and zoomed about the centre", () => {
  const out = new Float64Array(3);
  // A move at zoom 2, the light at half the canvas's px: the move times the zoom, in light texels.
  assert.deepEqual(Array.from(lightShiftOf(Float64Array.of(0, 0, 2, 0), 10, -4, 2, 64, 36, 0.5, out)), [10, -4, 1]);
  // A quarter turn: a move right is a move down the screen.
  lightShiftOf(Float64Array.of(0, 0, 1, Math.PI / 2), 10, 0, 1, 64, 36, 1, out);
  assert.ok(Math.abs(out[0]) < 1e-9 && Math.abs(out[1] - 10) < 1e-9 && out[2] === 1);
  // Zoom 1 to 2 with the corner held: the centre now (texel 64, 36) shows world (32, 18), texel (32, 18) then.
  lightShiftOf(Float64Array.of(0, 0, 1, 0), 0, 0, 2, 64, 36, 1, out);
  assert.deepEqual(Array.from(out), [-32, -18, 0.5]);
  assert.deepEqual([(64 - 64) * out[2] + 64 + out[0], (36 - 36) * out[2] + 36 + out[1]], [32, 18]);
});

test('a light pass on a frame without maps reads the sun\'s map where the camera is now', async () => {
  const px = await pixi();
  const sm = px.shadowMaps;
  px.shadowResolution = 0.5;
  px._sunMapMargins = new Float64Array(4);
  px.sunMapRT = null;
  sm.sunMapTallestPx = 0;
  sm.createSunMap = (w, h) => {
    px.sunMapRT = { width: w, height: h };
  };
  px._renderCameraX = 100;
  px._renderCameraY = 50;
  sm._fitSunMap(0.5);
  const r = px.lighting.sunMapRect;
  const fitted = Array.from(r);
  const W = px.sunMapRT.width;
  const H = px.sunMapRT.height;
  px._renderCameraX = 110;
  px._renderCameraY = 44;
  sm.sunMapFollowCamera();
  assert.ok(Math.abs(r[2] - (fitted[2] + (10 * 0.5) / W)) < 1e-6, 'moved by the camera\'s 10 world px, 5 texels');
  assert.ok(Math.abs(r[3] - (fitted[3] - (6 * 0.5) / H)) < 1e-6);
  assert.equal(r[0], fitted[0], 'the screen\'s size in the map stays');
  px._renderCameraX = 100;
  px._renderCameraY = 50;
  sm.sunMapFollowCamera();
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(r[i] - fitted[i]) < 1e-6, 'back where it was drawn: its own rect');
  // A zoom easing: the screen covers less of the map, from the same corner.
  px._renderZoom = 1.25;
  sm.sunMapFollowCamera();
  assert.ok(Math.abs(r[0] - fitted[0] / 1.25) < 1e-6 && Math.abs(r[1] - fitted[1] / 1.25) < 1e-6);
  assert.ok(Math.abs(r[2] - fitted[2]) < 1e-6);
  px._renderZoom = 1;
  // Above 1 the map reaches LIGHT_FOLLOW_MAX_PX further each way, for those moves.
  await atInterval(2, () => {
    px.sunMapRT = null;
    sm._fitSunMap(0.5);
    const follow = LIGHT_FOLLOW_MAX_PX * 0.5;
    for (let i = 0; i < 4; i++) assert.ok(px._sunMapMargins[i] >= follow, `margin ${i}`);
  });
});

test('lighting\'s frame methods follow the halves: no light pass on a frame that follows the camera', async () => {
  const px = await pixi();
  const lighting = px.lighting;
  const rt = RenderTexture.create({ width: 64, height: 36 });
  lighting.lightingRT = rt;
  lighting.lightingMesh = { name: 'lightPass' };
  lighting.faceRT = null;
  lighting.unshadedOn = false;
  lighting._renderLiquidFunLightingField = () => {};
  lighting._renderParticleLightingField = () => {};
  const calls = [];
  lighting.computeVisibleLights = () => calls.push('visible');
  lighting.updateLighting = (maps) => calls.push(maps ? 'pack+tiles' : 'pack');
  px.lightingEnabled = true;
  lighting.lightingShader = {};
  px._lampMapOn = true;
  px.lampMap.readTiles = () => calls.push('tiles');
  const tick = px.lightTick;
  await atInterval(2, () => {
    const frame = (f) => {
      calls.length = 0;
      px.submits.length = 0;
      tick.begin(f, false);
      lighting.drawFrameLights(tick.drawLight, tick.drawMaps);
      lighting.renderLightingToTexture(tick);
      return [calls.join(' '), px.submits.map((s) => (s.target === rt && s.source === null ? 'light pass' : 'copy')).join(' ')];
    };
    assert.deepEqual(frame(1), ['visible pack+tiles', 'light pass'], 'both');
    assert.deepEqual(frame(2), ['tiles', ''], 'the maps\' frame: their tiles planned, no light pass, a still camera');
    assert.deepEqual(frame(3), ['visible pack', 'light pass'], 'the light\'s frame reads the tiles planned before');
    px._renderCameraX = 4;
    assert.deepEqual(frame(4), ['tiles', 'copy copy'], 'a moving camera: the target kept and moved');
  });
  // At 1 (or with no tick: a test's worker) every frame as before.
  calls.length = 0;
  px.submits.length = 0;
  lighting.drawFrameLights();
  lighting.renderLightingToTexture();
  assert.deepEqual(calls, ['visible', 'pack+tiles']);
  assert.equal(px.submits.length, 1);
});

test("a frame that keeps the maps reports the casters and lamps' tiles of the frame that drew them", async () => {
  const px = await pixi();
  const sm = px.shadowMaps;
  px.shadowsEnabled = true;
  let drawn = 0;
  sm._drawMaps = () => {
    drawn++;
    px._gpuCastersThisFrame = 120 + drawn;
    px._gpuShadowLightsThisFrame = 3 + drawn;
  };
  const frame = (drawMaps) => {
    px._gpuCastersThisFrame = 0;
    px._gpuShadowLightsThisFrame = 0;
    sm.update(drawMaps);
    return [px._gpuCastersThisFrame, px._gpuShadowLightsThisFrame];
  };
  assert.deepEqual(frame(true), [121, 4]);
  assert.deepEqual(frame(false), [121, 4], 'the stats do not read 0 on the frame between');
  assert.deepEqual(frame(true), [122, 5]);
  assert.deepEqual(frame(false), [122, 5]);
});

// LW-7: the renderer plans the halves before its queue wait (plan), draws the maps there when the rows are no newer than
// the frame after the last one drawn (takeMapsEarly: the order rule, LW-8's), and begin keeps them unless the camera left
// theirs.

/** One frame of the renderer as it runs the tick: its plan for the frame after `drawn`, then begin on `frame`. */
function earlyFrame(tick, drawn, rowsFrame, frame = drawn + 1, move = null) {
  tick.plan(drawn + 1, false);
  const early = tick.takeMapsEarly(rowsFrame, drawn);
  if (move !== null) move();
  tick.begin(frame, false);
  return { early, maps: tick.drawMaps, late: tick.drawMaps && tick.drawMapsLate, light: tick.drawLight };
}

test('LW-7, LW-8: the maps drawn before the queue wait stand; rows newer than the frame after the last one drawn wait until after the sprites', async () => {
  const px = await pixi();
  px.lightingEnabled = true;
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  const tick = px.lightTick;
  await atInterval(1, () => {
    // Rows from frame 8, the last drawn 9: drawn early, and they stand.
    assert.deepEqual(earlyFrame(tick, 9, 8), { early: true, maps: true, late: false, light: true });
    assert.equal(tick.mapsLate, 0);
    assert.deepEqual(Array.from(tick.mapsCamera), [0, 0, 1, 0], 'the maps\' half done around the early camera');
    // Rows from the last frame drawn: still no newer than the frame to draw, whichever comes.
    assert.deepEqual(earlyFrame(tick, 10, 10), { early: true, maps: true, late: false, light: true });
    // LW-8: rows from frame 12 with 11 the last drawn: the lighting worker packs only a published frame, so 12 is out,
    // and the queue brings it or a newer one.
    assert.deepEqual(earlyFrame(tick, 11, 12), { early: true, maps: true, late: false, light: true });
    assert.equal(tick.mapsLate, 0);
    // Rows from frame 14 with 12 the last drawn: the queue may bring 13, so they wait.
    assert.deepEqual(earlyFrame(tick, 12, 14), { early: false, maps: true, late: true, light: true });
    assert.equal(tick.mapsLate, 1, 'counted (RENDERER_STATS.MAPS_LATE)');
    assert.equal(tick.drawMapsAgain, false, 'drawn once, after the sprites');
    // No early part at all (a lockstep step: begin alone): after the sprites, as before.
    tick.plan(14, false);
    tick.begin(14, false);
    assert.equal(tick.drawMapsLate, true);
    assert.equal(tick.mapsLate, 2);
  });
});

test('LW-7: a camera jump past the margin or a resize since the early maps draws them again after the sprites; a smaller move keeps them', async () => {
  const px = await pixi();
  px.lightingEnabled = true;
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  const tick = px.lightTick;
  for (const n of [1, 2]) {
    await atInterval(n, () => {
      // Frame 20 is a maps' frame at 1 and at 2. A move under the limit (canvas px) keeps the early maps.
      tick.forceNext();
      let f = earlyFrame(tick, 19, 18, 20, () => { px._renderCameraX += (LIGHT_FOLLOW_MAX_PX - 2) / px._renderZoom; });
      assert.deepEqual([f.early, f.maps, f.late], [true, true, false], `${n}: a small move: they stand`);
      assert.equal(tick.earlyLeft, false);
      assert.equal(tick.drawMapsAgain, false);
      // Past it: drawn again around the camera now, counted.
      const late = tick.mapsLate;
      tick.forceNext();
      f = earlyFrame(tick, 21, 20, 22, () => { px._renderCameraX += (LIGHT_FOLLOW_MAX_PX + 2) / px._renderZoom; });
      assert.deepEqual([f.early, f.maps, f.late, f.light], [true, true, true, true], `${n}: a jump: drawn again, and the light`);
      assert.equal(tick.earlyLeft, true);
      assert.equal(tick.drawMapsAgain, true, 'drawn again: from the copy kept of the slot');
      assert.equal(tick.mapsLate, late + 1);
      assert.equal(tick.mapsCamera[0], px._renderCameraX, 'the maps\' camera is the frame\'s');
      // A zoom that moves the far corner past it, and a turn, too.
      tick.forceNext();
      f = earlyFrame(tick, 23, 22, 24, () => { px._renderZoom *= 1.5; });
      assert.equal(f.late, true, `${n}: a zoom`);
      tick.forceNext();
      f = earlyFrame(tick, 25, 24, 26, () => { px._renderCameraRot += 0.05; });
      assert.equal(f.late, true, `${n}: a turn`);
      // A resize between the early part and the frame (renderer.renderScale's level, a canvas resized).
      tick.forceNext();
      f = earlyFrame(tick, 27, 26, 28, () => { px.canvasWidth += 16; });
      assert.equal(f.late, true, `${n}: a resize`);
      assert.equal(tick.earlyLeft, true);
    });
  }
});

test('LW-7: above 1 the plan foresees the schedule; maps drawn early are the frame\'s maps whichever queue frame comes', async () => {
  const px = await pixi();
  px.lightingEnabled = true;
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  const tick = px.lightTick;
  await atInterval(2, () => {
    halves(tick, [1, 2, 3]);
    // After frame 3: frame 4 is a maps' frame.
    tick.plan(4, false);
    assert.deepEqual([tick.planMaps, tick.planLight], [true, false]);
    // After 4: 5 is the light's.
    tick.begin(4, false);
    tick.plan(5, false);
    assert.deepEqual([tick.planMaps, tick.planLight], [false, true]);
    tick.begin(5, false);
    // The early part draws frame 6's maps, and the queue that comes is 7 (6 skipped): they are its maps, not late.
    const f = earlyFrame(tick, 5, 4, 7);
    assert.deepEqual(f, { early: true, maps: true, late: false, light: true });
    assert.equal(tick.mapsFrame, 7);
    // Frame 8 is a maps' frame by its number; 9 computes the light.
    assert.deepEqual(halves(tick, [8, 9]), ['M', 'L']);
  });
});
