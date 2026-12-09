// getAnimationFrame is the frame on screen: the one pre-render's emit (preRenderEmit.wasm, the frame of each sprite it
// writes into the queue and its entityFrameIndex) and the GPU (the animation record of a keyed sprite, decoded as the
// vertex shader decodes it: src/render/animRecord.js) draw at the same clock time. Sprites of every kind, set through the
// real setters on the emit's own columns, an atlas registered as the page registers it and its texture metadata built
// from it (Scene.buildTextureMetadata's): looping, played once past its end, frozen, after a speed change, a
// DirectionalSprite through a turn, a texture and a one-frame animation, stills of longer animations (N-490: frozen on
// the frame setSprite asked for, SPRITE_STILL), one of them walking before and after; each frame of the run, every row.
import test from 'node:test';
import assert from 'node:assert/strict';

import { bootEmitWorker } from '../helpers/preRenderEmitBoot.mjs';
import { SpriteRenderer, setAnimationAt, setAnimationSpeedAt, setSpriteAt, setSpritesheetAt, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { buildTextureMetadata } from '../../src/core/atlas/textureMetadata.js';
import { HAS_DIRECTIONAL, HAS_SPRITE } from '../../src/core/entityTypes.js';
import { SETTER_ARGS } from '../../src/core/setterArgs.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { clockNow, clockTime } from '../../src/util/animationClock.js';
import { isAnimRecord } from '../../src/render/animRecord.js';
import { animRecordTexture } from '../reference/animRecord.mjs';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';

const N = 16;
const DIRECTIONS = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];
const KEY_CHANGED = 0x80000000;

/** An atlas as atlasBuild.js lays it out (a texture, then each sheet's animations prefixed with its name). */
function atlasJson() {
  const animations = {};
  const frames = {};
  const proxySheets = {};
  const frame = (name) => {
    frames[name] = { frame: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 } };
  };
  // A texture, and the built-ins pre-render looks up by name.
  for (const name of ['rock1', '_bulletTrail', '_lightHalo', '_whiteCircle']) {
    animations[name] = [name];
    frame(name);
  }
  const sheet = (name, anims) => {
    const proxy = { isProxy: true, targetSheet: 'bigAtlas', prefix: `${name}_`, animations: {}, indexToName: {} };
    Object.entries(anims).forEach(([anim, count], k) => {
      const prefixedName = `${name}_${anim}`;
      animations[prefixedName] = Array.from({ length: count }, (_, f) => `${prefixedName}_${f}`);
      for (const f of animations[prefixedName]) frame(f);
      proxy.animations[anim] = { originalName: anim, prefixedName, index: k };
      proxy.indexToName[k] = anim;
    });
    proxySheets[name] = proxy;
  };
  sheet('civil1', { walk_down: 6, hurt: 4, portrait: 1 });
  sheet('walker', Object.fromEntries(DIRECTIONS.map((n) => [n, 5])));
  return { animations, frames, meta: { proxySheets } };
}

function install() {
  const json = atlasJson();
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(json.meta.proxySheets)) {
    const copy = { ...proxy };
    if (name === 'walker') copy.directions = buildDirectionTable('walker', undefined, DIRECTIONS);
    SpriteSheetRegistry.registerProxy(name, copy);
  }
  DirectionalSprite._tables = [];
}

function speed(i, value) {
  SETTER_ARGS[0] = value;
  setAnimationSpeedAt(i, HAS_SPRITE);
}

test('getAnimationFrame is the frame the emit and the GPU record draw, every row, every frame', async () => {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  install();
  const meta = buildTextureMetadata(SpriteSheetRegistry);
  const { worker: w } = await bootEmitWorker(N, {
    keyed: true, maxItems: N, textureMetadata: meta,
    config: { debug: { checks: false }, preRender: { interpolation: false, packGpuSprites: 'pixi', sortSprites: 'pixi' } },
  });
  DirectionalSprite.initializeArrays(new SharedArrayBuffer(DirectionalSprite.getBufferSize(N)), N);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  w._keyedComplete.fill(0);
  w._keyedAllMarked = false;
  const S = SpriteRenderer;
  const T0 = 50000;
  Time._setSimNow(T0);
  const bits = new Array(N).fill(HAS_SPRITE);
  const rows = [];
  const add = (label, set, extraBits = 0) => {
    const e = rows.length;
    Transform.active[e] = 1;
    Transform.x[e] = 20 * e;
    Transform.rotC[e] = 1;
    S.active[e] = 1;
    S.scaleX[e] = 1;
    S.scaleY[e] = 1;
    S.alpha[e] = 1;
    S.loop[e] = 1;
    S.inheritTransformRotation[e] = 1;
    S.animationSpeed[e] = 0.2;
    S.animationRate[e] = 0;
    speed(e, 0.2001); // the spawn's default speed, through the setter (its rate an f16)
    speed(e, 0.2);
    bits[e] |= extraBits;
    if ((bits[e] & HAS_DIRECTIONAL) !== 0) DirectionalSprite.resetRow(e);
    set(e, bits[e]);
    rows.push(label);
  };
  add('looping', (e, b) => { setSpritesheetAt(e, b, 'civil1'); setAnimationAt(e, b, 'walk_down', true); });
  add('played once', (e, b) => { setSpritesheetAt(e, b, 'civil1'); setAnimationAt(e, b, 'hurt', false); });
  add('frozen at 1337 ms', (e, b) => { setSpritesheetAt(e, b, 'civil1'); setAnimationAt(e, b, 'walk_down', true); });
  add('2.5 times as fast at 700 ms', (e, b) => { setSpritesheetAt(e, b, 'civil1'); setAnimationAt(e, b, 'walk_down', true); });
  add('60 fps', (e, b) => { setSpritesheetAt(e, b, 'civil1'); setAnimationAt(e, b, 'hurt', true); speed(e, 1); });
  add('a texture', (e, b) => setSpriteAt(e, b, 'rock1'));
  add('a one-frame animation', (e, b) => setSpriteAt(e, b, 'civil1', 'portrait'));
  add('a DirectionalSprite, turning at 2000 ms', (e, b) => {
    setSpritesheetAt(e, b, 'walker');
    DirectionalSprite.setFacing(e, Math.PI);
    setAnimationAt(e, b, 'walk', true);
  }, HAS_DIRECTIONAL);
  // N-490: stills of longer animations, frozen on their frame (SPRITE_STILL): the emit and the GPU draw that frame.
  add('a still, hurt\'s last frame', (e, b) => setSpriteAt(e, b, 'civil1', 'hurt', -1));
  add('a still by its frame\'s atlas name', (e, b) => setSpriteAt(e, b, 'civil1_walk_down_4'));
  add('walking, a still from 1000 ms, a speed at 1500, walking again at 4000', (e, b) => {
    setSpritesheetAt(e, b, 'civil1');
    setAnimationAt(e, b, 'walk_down', true);
  });
  const count = rows.length;
  const changes = {
    700: () => speed(3, 0.5),
    1000: () => setSpriteAt(10, HAS_SPRITE, 'civil1', 'walk_down', 2),
    1337: () => speed(2, 0),
    1500: () => speed(10, 0.7),
    2000: () => DirectionalSprite.setFacing(7, 0),
    4000: () => { setSpritesheetAt(10, HAS_SPRITE, 'civil1'); setAnimationAt(10, HAS_SPRITE, 'hurt', true); },
  };
  /** The frame a still row draws, from (ms) until (ms). */
  const stills = [[8, 3, 0, Infinity], [9, 4, 0, Infinity], [10, 2, 1000, 4000]];
  const H = w._keyedHeader;
  let records = 0;
  let moved = 0;
  let stillsChecked = 0;
  const last = new Int32Array(count).fill(-1);
  for (const dt of [0, 16, 83, 84, 250, 500, 700, 701, 1000, 1337, 1500, 2000, 2016, 2500, 4000, 9999, 60000]) {
    Time._setSimNow(T0 + dt);
    if (changes[dt]) changes[dt]();
    // Every row asked for (Pixi drew no keyed frame): each is marked, so each carries its record.
    Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, 0);
    w.selectWriteBuffers();
    w._clockNow = clockTime(T0 + dt);
    assert.equal(w._clockNow, clockNow());
    w._renderableCount = 0;
    w._bindCollectPoses();
    for (let e = 0; e < count; e++) w.collectRenderable(0, e);
    w._collectSame = w._collectPx === w.renderQueueX;
    w.buildRenderQueue(1000 / 60);
    const n = w.renderQueueCount[0] | 0;
    assert.equal(n, count, `${dt} ms: every sprite drawn`);
    for (let r = 0; r < n; r++) {
      const e = w._renderableIndex[r];
      const label = `${dt} ms, ${rows[e]}`;
      assert.equal(w.renderQueueKey[r] & 0x3fffffff, e, `${label}: the row's key is its entity`);
      const frame = S.getAnimationFrame(e);
      assert.ok(frame >= 0, `${label}: a frame`);
      const g = meta.proxyToGlobalAnim[S.spritesheetId[e]][S.animationState[e]];
      const texture = meta.animationFrameStart[g] + frame;
      assert.equal(w.renderQueueTextureId[r], texture, `${label}: the emit draws frame ${frame}`);
      if (S.isAnimated[e] !== 0 && meta.animationFrameCount[g] > 1) {
        assert.equal(w.entityFrameIndex[e], frame, `${label}: the emit's frame`);
      }
      assert.ok(w.renderQueueKey[r] >= KEY_CHANGED, `${label}: marked`);
      const word6 = w.renderQueueAnimWord[r];
      if (isAnimRecord(word6)) {
        records++;
        const gpu = animRecordTexture(w.renderQueueAnimStart[r], word6, w._clockNow, meta.animationFrameStart, meta.animationFrameCount);
        assert.equal(gpu, texture, `${label}: the GPU record draws frame ${frame}`);
      } else {
        assert.equal(meta.animationFrameCount[g], 1, `${label}: no record only for a one-frame sprite`);
      }
      if (last[e] !== -1 && last[e] !== frame) moved++;
      last[e] = frame;
    }
    for (const [e, frame, from, until] of stills) {
      if (dt < from || dt >= until) continue;
      assert.equal(S.getAnimationFrame(e), frame, `${dt} ms, ${rows[e]}: its frame`);
      stillsChecked++;
    }
    w.renderQueueFrame++;
    w._queueBuf ^= 1;
  }
  assert.ok(records > 60, `the GPU records checked (${records})`);
  assert.ok(moved > 20, `the frames moved (${moved})`);
  assert.equal(S.getAnimationFrame(1), 3, 'played once: its last frame');
  assert.ok(stillsChecked > 30, `the stills checked (${stillsChecked})`);
  assert.equal(S.isAnimated[10], 1, 'walking again');
  Time.unbind();
  Layer.reset();
});
