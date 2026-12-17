/**
 * N-508: the running scene's config (Scene.config on every thread, a scene's this.config on the page once it runs).
 * lighting.updateInterval and the sun's keys are live: a write reaches every worker from its next frame, a read gives
 * the value now (also after a write through Sun or from another thread). Any other key applies at load: a write throws,
 * naming it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, cloneWorker } from '../bench/workerHarness.mjs';
import { LIVE_CONFIG_KEYS, liveSceneConfig } from '../../src/core/sceneConfig.js';
import { SceneCore, bindWorkerSceneConfig } from '../../src/core/sceneCore.js';
import { Scene } from '../../src/core/scene.js';
import { LightingControl } from '../../src/core/lightingControl.js';
import { Sun } from '../../src/core/sun.js';
import { SUN_DEFAULTS } from '../../src/util/configDefaults.js';
import { PixiLightTick } from '../../src/render/pixi/lightTick.js';
import { GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { LIGHT_CAMERA_DOUBLES, LIGHT_HEADER_INTS, LIGHT_STATE_WORDS, lightSlotSerial } from '../../src/render/lightSlots.js';
import { RenderTexture } from '../../src/vendor/pixi.min.js';

/** A resolved config as a scene with lighting and a sun holds it (the keys these tests touch). */
function resolved() {
  return {
    worldWidth: 2000,
    canvasWidth: 1280,
    renderer: { resolution: 1, backend: 'webgl' },
    physics: { gravity: { x: 0, y: 980 } },
    lighting: {
      enabled: true,
      updateInterval: 1,
      resolution: 0.5,
      sun: {
        ...SUN_DEFAULTS,
        enabled: true,
        dayCycle: { ...SUN_DEFAULTS.dayCycle },
        night: { ...SUN_DEFAULTS.night },
      },
    },
  };
}

/** The scene's lighting buffer, bound on this thread for `run`, then let go. */
function withLightingControl(run) {
  LightingControl.bind(new SharedArrayBuffer(LightingControl.BYTE_LENGTH));
  try {
    return run();
  } finally {
    LightingControl.unbind();
  }
}

test('lighting.updateInterval: an integer from 1 to 60 reaches the word every worker reads; anything else is a RangeError', () => {
  withLightingControl(() => {
    const raw = resolved();
    const config = liveSceneConfig(raw);
    LightingControl.updateInterval = 1;
    config.lighting.updateInterval = 2;
    assert.equal(LightingControl.updateInterval, 2, 'the word the renderer and pre-render read');
    assert.equal(config.lighting.updateInterval, 2);
    config.lighting.updateInterval = 60;
    assert.equal(LightingControl.updateInterval, 60);
    for (const bad of [0, 61, -1, 2.5, NaN, Infinity, '2', null, undefined, true]) {
      assert.throws(
        () => {
          config.lighting.updateInterval = bad;
        },
        (e) => e instanceof RangeError && /config\.lighting\.updateInterval takes an integer from 1 .* to 60/.test(e.message),
        `refuses ${String(bad)}`
      );
    }
    assert.equal(LightingControl.updateInterval, 60, 'a refused value changes nothing');
    // Another thread's write (a logic worker's own view of the same buffer): this view reads it.
    liveSceneConfig(resolved()).lighting.updateInterval = 3;
    assert.equal(config.lighting.updateInterval, 3);
    assert.equal(raw.lighting.resolution, 0.5, 'the plain object stays the engine\'s');
  });
  // A scene without lighting: nothing to change; the value is kept and read back, a bad one still refused.
  const config = liveSceneConfig(resolved());
  config.lighting.updateInterval = 4;
  assert.equal(config.lighting.updateInterval, 4);
  assert.equal(LightingControl.updateInterval, 1);
  assert.throws(() => {
    config.lighting.updateInterval = 0;
  }, RangeError);
});

/** The renderer's own copy with a fresh light tick and a light target (lightTick.test.js's setup). */
async function renderer() {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = cloneWorker(shared);
  px.lightTick = new PixiLightTick(px);
  px.lighting.lightingRT = RenderTexture.create({ width: 64, height: 36 });
  px.canvasWidth = 128;
  px.canvasHeight = 72;
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._renderZoom = 1;
  px._renderCameraRot = 0;
  return px;
}

/**
 * The lighting worker with its shadow pack recorded: each frame says whether it packed the casters or published nothing
 * (the last pack's light slot stands). (LW-2: the pack is a ShadowPack; LW-6: the lighting worker's, which its
 * _packShadows runs on the queue frame it steps on, lockstep here; LW-3: into its two light slots.)
 */
async function lightingWorker() {
  const pre = await loadWorker('lightingWorker.js', 'lightingWorker');
  const pack = pre._shadowPack;
  pack.shadowsEnabled = true;
  pack.gpuQueueCaps = { maxSun: 8, maxStamp: 8 };
  pack._shadowsPacked = false;
  pack._gpuShadowsResult = null;
  pack._shadowPackInterval = 1;
  pre.packed = 0;
  pack._packGpuSun = (dst) => {
    pre.packed++;
    pack._gpuSunKeyed = true;
    dst.sun.fill(1, 0, GPU_KEYED_CASTER_FLOATS);
    return 1;
  };
  pack._stampAgainstSun = () => 0;
  pre._lightSlotViews = [0, 1].map(() => ({
    header: new Int32Array(LIGHT_HEADER_INTS),
    camera: new Float64Array(LIGHT_CAMERA_DOUBLES),
    sun: new Float32Array(8 * GPU_KEYED_CASTER_FLOATS),
    stamp: new Float32Array(8 * GPU_KEYED_STAMP_FLOATS),
    stampLightIdx: new Uint16Array(8),
    sunWaysFrame: new Uint32Array(1),
    sunWays: new Uint32Array(4 * GPU_CASTER_WAY_UPDATE_WORDS),
  }));
  pre._lightState = new Int32Array(LIGHT_STATE_WORDS);
  // Its render queue stands in: a slot of no rows, never rewritten.
  pre._queue = { rows: () => ({}), torn: () => false };
  const published = () => lightSlotSerial(Atomics.load(pre._lightState, 0));
  /** One frame (the render queue's frame number): 'P' packed (and published), '-' published nothing. */
  pre.frame = (frame) => {
    const before = pre.packed;
    const serial = published();
    pre._packShadows(frame, frame, LightingControl.frameInterval, false, false, false);
    const packed = pre.packed > before;
    assert.equal(published(), serial + (packed ? 1 : 0), `frame ${frame}: a light slot published on a pack only`);
    return packed ? 'P' : '-';
  };
  return pre;
}

test('lighting.updateInterval set while the game runs: the renderer and the lighting worker follow it from their next frame', async () => {
  const px = await renderer();
  const pre = await lightingWorker();
  await withLightingControl(async () => {
    const config = liveSceneConfig(resolved());
    LightingControl.updateInterval = 1; // the scene's start, lighting.updateInterval 1
    const frames = [];
    const run = (from, to) => {
      for (let f = from; f <= to; f++) {
        px.lightTick.begin(f, false);
        frames.push(`${px.lightTick.drawMaps ? 'M' : ''}${px.lightTick.drawLight ? 'L' : ''}${pre.frame(f)}`);
      }
    };
    run(1, 3);
    config.lighting.updateInterval = 2; // a quality menu, between frames 3 and 4
    run(4, 8);
    config.lighting.updateInterval = 1;
    run(9, 10);
    assert.deepEqual(frames, [
      'MLP', 'MLP', 'MLP', // every frame: maps, light, and the casters packed
      'MLP', // the first frame at 2: both at once, and packed
      'L-', 'MP', 'L-', 'MP', // then the light on odd frames, the maps on even ones, packed on the maps' frames
      'MLP', 'MLP', // back to every frame at once
    ]);
  });
});

test('a load-only key throws while the scene runs, naming it; reads give the resolved values', () => {
  const raw = resolved();
  const config = liveSceneConfig(raw);
  assert.equal(config.worldWidth, 2000);
  assert.equal(config.lighting.resolution, 0.5);
  assert.equal(config.lighting, config.lighting, 'one view per object');
  const loadOnly = (write, path) =>
    assert.throws(write, (e) => e instanceof TypeError && e.message.includes(`config.${path} applies when the scene loads`), path);
  loadOnly(() => {
    config.renderer.resolution = 0.5;
  }, 'renderer.resolution');
  loadOnly(() => {
    config.worldWidth = 4000;
  }, 'worldWidth');
  loadOnly(() => {
    config.physics.gravity.y = -980;
  }, 'physics.gravity.y');
  loadOnly(() => {
    config.lighting.walls = true; // a key the scene did not set: the same
  }, 'lighting.walls');
  loadOnly(() => {
    delete config.lighting.resolution;
  }, 'lighting.resolution');
  assert.throws(
    () => {
      config.lighting.sun.startHour = 6;
    },
    /config\.lighting\.sun\.startHour applies when the scene loads.*Sun\.hour = h sets the hour now/
  );
  assert.throws(
    () => {
      config.canvasWidth = 800;
    },
    /the engine sets it from the canvas/
  );
  // An object that holds live keys is not replaced: its keys are set one by one.
  assert.throws(
    () => {
      config.lighting.sun.night = { intensity: 1 };
    },
    (e) => e instanceof TypeError && /config\.lighting\.sun\.night is not replaced while the scene runs: set its keys/.test(e.message)
  );
  assert.equal(raw.renderer.resolution, 1, 'nothing written');
  assert.equal(raw.physics.gravity.y, 980);
  assert.equal(Object.hasOwn(raw.lighting, 'walls'), false);
});

/** lighting.sun's live keys and Sun's accessor each writes. */
const SUN_ACCESSORS = {
  'lighting.sun.enabled': ['enabled', false],
  'lighting.sun.angle': ['angle', 2.25],
  'lighting.sun.elevation': ['elevation', 0.5],
  'lighting.sun.intensity': ['intensity', 0.25],
  'lighting.sun.color': ['color', 0xffaa66],
  'lighting.sun.shadowAlpha': ['shadowAlpha', 0.5],
  'lighting.sun.skyLight': ['skyLight', 0.5],
  'lighting.sun.maxElevation': ['maxElevation', 1],
  'lighting.sun.shadowAngleOffset': ['shadowAngleOffset', 0],
  'lighting.sun.shadowMaxLengthRatio': ['shadowMaxLengthRatio', 1.5],
  'lighting.sun.night.intensity': ['nightIntensity', 0.75],
  'lighting.sun.night.color': ['nightColor', 0x223344],
  'lighting.sun.night.from': ['nightFrom', 0.5],
  'lighting.sun.night.to': ['nightTo', 0.125],
};

/** The value at `path` of `obj`. */
function at(obj, path) {
  return path.split('.').reduce((o, k) => o[k], obj);
}

/** Write `value` at `path` of `obj`. */
function put(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

test('every lighting.sun key Sun changes at run time is live; startHour and colors apply at load', () => {
  const sunKeys = [];
  for (const [key, value] of Object.entries(SUN_DEFAULTS)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const sub of Object.keys(value)) sunKeys.push(`lighting.sun.${key}.${sub}`);
    } else sunKeys.push(`lighting.sun.${key}`);
  }
  const loadOnly = sunKeys.filter((k) => !LIVE_CONFIG_KEYS.includes(k));
  assert.deepEqual(loadOnly.sort(), ['lighting.sun.colors', 'lighting.sun.startHour']);
  assert.deepEqual(
    LIVE_CONFIG_KEYS.filter((k) => k.startsWith('lighting.sun.') && !k.startsWith('lighting.sun.dayCycle.')).sort(),
    Object.keys(SUN_ACCESSORS).sort()
  );
});

test('the sun\'s keys write the words Sun writes and read what Sun reads, on a worker (the buffer itself)', () => {
  Sun.initialize(new SharedArrayBuffer(Sun.BYTE_LENGTH));
  try {
    Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true });
    const config = liveSceneConfig(resolved());
    for (const [path, [name, value]] of Object.entries(SUN_ACCESSORS)) {
      put(config, path, value);
      assert.equal(Sun[name], value, `${path} wrote Sun.${name}`); // values a float32 holds exactly
      assert.equal(at(config, path), Sun[name], `${path} reads Sun.${name}`);
    }
    // The other way: a write through Sun is what the config reads.
    Sun.skyLight = 0.3;
    assert.equal(config.lighting.sun.skyLight, Math.fround(0.3));
    Sun.nightColor = 0x010203;
    assert.equal(config.lighting.sun.night.color, 0x010203);
    // Sun's own range: the config takes it as Sun does (skyLight 0 to 1).
    config.lighting.sun.skyLight = 7;
    assert.equal(Sun.skyLight, 1);
    assert.equal(config.lighting.sun.skyLight, 1);
  } finally {
    Sun.unbind();
  }
  // A scene without a sun: the value is kept and read back.
  const config = liveSceneConfig(resolved());
  config.lighting.sun.skyLight = 0.6;
  assert.equal(config.lighting.sun.skyLight, 0.6);
});

test('on the page the sun\'s keys go out with the sun\'s once-a-frame publish, as Sun\'s setters do', () => {
  const sab = new SharedArrayBuffer(Sun.BYTE_LENGTH);
  Sun.initializeStaged(sab);
  try {
    Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true });
    Sun.publish();
    const shared = new Float32Array(sab);
    const config = liveSceneConfig(resolved());
    config.lighting.sun.skyLight = 0.75;
    assert.equal(config.lighting.sun.skyLight, 0.75, 'the page reads it at once');
    assert.equal(shared[Sun.F32.SKY_LIGHT], Math.fround(0.4), 'the workers, after the frame');
    Sun.publish(); // the end of the page's frame
    assert.equal(shared[Sun.F32.SKY_LIGHT], 0.75);
  } finally {
    Sun.unbind();
  }
});

test('the day cycle\'s keys are live from any thread: the page advances the hour by them each frame', () => {
  withLightingControl(() => {
    Sun.initialize(new SharedArrayBuffer(Sun.BYTE_LENGTH));
    try {
      Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true });
      Sun.hour = 6;
      LightingControl.dayCycleEnabled = false;
      LightingControl.dayDurationMinutes = 24; // an hour a real minute
      const page = { config: liveSceneConfig(resolved()) };
      Scene.prototype.updateSunDayCycle.call(page, 60000);
      assert.equal(Sun.hour, 6, 'off: the hour holds');
      // A logic worker turns it on (its own view of the same buffer); the page's next frame follows.
      const worker = liveSceneConfig(resolved());
      worker.lighting.sun.dayCycle.enabled = true;
      assert.equal(page.config.lighting.sun.dayCycle.enabled, true);
      Scene.prototype.updateSunDayCycle.call(page, 60000);
      assert.ok(Math.abs(Sun.hour - 7) < 1e-4, `one hour on: ${Sun.hour}`);
      worker.lighting.sun.dayCycle.dayDurationMinutes = 12;
      assert.equal(page.config.lighting.sun.dayCycle.dayDurationMinutes, 12);
      Scene.prototype.updateSunDayCycle.call(page, 60000);
      assert.ok(Math.abs(Sun.hour - 9) < 1e-4, `two hours a minute: ${Sun.hour}`);
      for (const bad of [0, -5, NaN, Infinity, '12']) {
        assert.throws(() => {
          page.config.lighting.sun.dayCycle.dayDurationMinutes = bad;
        }, RangeError);
      }
    } finally {
      Sun.unbind();
    }
  });
});

test('Scene.config is the running scene\'s on every thread: the page\'s scene, a worker\'s bound config', () => {
  assert.equal(typeof globalThis.window, 'undefined');
  bindWorkerSceneConfig(null);
  assert.equal(SceneCore.config, null, 'no scene runs here');
  // A worker: its boot and init bind the config they carry; Scene.config is its live view.
  const raw = resolved();
  bindWorkerSceneConfig(raw);
  try {
    assert.equal(SceneCore.config.worldWidth, 2000);
    assert.equal(Scene.config.worldWidth, 2000, 'the page class reads it too (the getter is SceneCore\'s)');
    withLightingControl(() => {
      Scene.config.lighting.updateInterval = 5;
      assert.equal(LightingControl.updateInterval, 5);
    });
    assert.throws(() => {
      SceneCore.config.renderer.resolution = 2;
    }, /config\.renderer\.resolution applies when the scene loads/);
    // A scene class's static config is its own declaration; one that declares none reads the running config.
    class Declared extends Scene {
      static config = { worldWidth: 10 };
    }
    class Bare extends Scene {}
    assert.equal(Declared.config.worldWidth, 10);
    assert.equal(Bare.config.worldWidth, 2000);
  } finally {
    bindWorkerSceneConfig(null);
  }
  // The page: the scene on window, whose config is the live view once it runs.
  const view = liveSceneConfig(resolved());
  globalThis.window = { scene: { config: view } };
  try {
    assert.equal(Scene.config, view);
  } finally {
    delete globalThis.window;
  }
});
