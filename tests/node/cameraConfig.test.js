// DX-CAMERA: config.camera says what the camera is, and the floor's foreshortening (light pools, cones, volumes) and
// the px a px of height rises (lighting.faces) come from it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { unknownConfigKeys, unknownConfigKeyText } from '../../src/util/configKeys.js';
import { resolveFaces } from '../../src/render/faceMap.js';
import { GROUND_SCALE_Y_MIN } from '../../src/util/lightRadius.js';
import {
  cameraFloorScaleY,
  cameraHeightScaleY,
  resolveCamera,
} from '../../src/util/cameraView.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≈ ${b}`);

function warningsOf(fn) {
  const saved = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    resetWarnOnce();
    fn();
  } finally {
    console.warn = saved;
  }
  return lines;
}

test('no camera draws what WeedJS always drew: a floor of 1, heights of 1, a flat view', () => {
  const c = resolveCamera(undefined);
  assert.equal(c.pitch, null);
  assert.equal(c.floorScaleY, 1);
  assert.equal(c.heightScaleY, 1);
  assert.equal(c.oblique, false);
  assert.equal(cameraFloorScaleY({}), 1);
  assert.equal(cameraHeightScaleY({}), 1);
});

test('pitch (radians) gives the floor sin(pitch) and heights cos(pitch); π/2 straight down and 0 from the side are flat views', () => {
  const c = resolveCamera({ pitch: 0.82 });
  close(c.floorScaleY, Math.sin(0.82));
  close(c.heightScaleY, Math.cos(0.82));
  assert.equal(c.oblique, true);
  const down = resolveCamera({ pitch: Math.PI / 2 });
  assert.equal(down.floorScaleY, 1);
  assert.equal(down.heightScaleY, 0);
  assert.equal(down.oblique, false, 'straight down is flat');
  // OL-4: from the side the plane that faces the camera is the floor (the backdrop the lights pool on), drawn as it is,
  // and height points at the camera, as from above.
  const side = resolveCamera({ pitch: 0 });
  assert.equal(side.floorScaleY, 1, 'the backdrop is not foreshortened');
  assert.equal(side.heightScaleY, 0, 'a height rises no px');
  assert.equal(side.oblique, false, 'from the side is flat');
  assert.equal(cameraFloorScaleY({ camera: { pitch: 0 } }), 1, 'the same from a config as the game wrote it');
  assert.equal(cameraHeightScaleY({ camera: { pitch: 0 } }), 0);
  const kept = resolveCamera({ pitch: 0, floorScaleY: 0.5, heightScaleY: 0.25 });
  assert.equal(kept.floorScaleY, 0.5, 'a side view that sets the keys keeps them');
  assert.equal(kept.heightScaleY, 0.25);
  // Only 0 itself: a degree off the side is the trigonometry again, the floor at its smallest scale.
  const nearSide = resolveCamera({ pitch: 0.017 });
  assert.equal(nearSide.floorScaleY, GROUND_SCALE_Y_MIN, 'sin(0.017), about 1°, is below the smallest floor scale');
  close(nearSide.heightScaleY, Math.cos(0.017));
  assert.equal(resolveCamera({ pitch: Math.PI / 6 }).oblique, true);
});

test('floorScaleY and heightScaleY win over pitch: pictures that do not follow the trigonometry', () => {
  const lpc = resolveCamera({ pitch: 0.82, floorScaleY: 0.736, heightScaleY: 0.752 });
  assert.equal(lpc.floorScaleY, 0.736);
  assert.equal(lpc.heightScaleY, 0.752);
  assert.equal(resolveCamera({ floorScaleY: 0.7 }).heightScaleY, 1, 'only the floor: heights stay 1, as before');
  assert.equal(resolveCamera({ floorScaleY: 0.7 }).oblique, true);
});

test('values out of range are clamped, and a value that is no number is ignored, each named', () => {
  const problems = [];
  const c = resolveCamera({ pitch: 2, floorScaleY: 3, heightScaleY: -1 }, problems);
  assert.equal(c.pitch, Math.PI / 2);
  assert.equal(c.floorScaleY, 1);
  assert.equal(c.heightScaleY, 0);
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /camera\.pitch 2 is outside 0\.\.π\/2 \(radians\): clamped/);
  const nan = [];
  resolveCamera({ heightScaleY: 'x' }, nan);
  assert.match(nan.join('\n'), /camera\.heightScaleY is x, not a number: ignored/);
});

test('the old keys are unknown keys', () => {
  const items = unknownConfigKeys({ lighting: { groundScaleY: 0.7, faces: { enabled: true, heightScaleY: 0.8 } } });
  // DX-BARRIOS: lighting.faces as a whole (its heightScaleY was DX-CAMERA's first).
  assert.deepEqual(items.map((i) => i.path), ['lighting.groundScaleY', 'lighting.faces']);
  assert.match(unknownConfigKeyText('Town', items[0]), /^Town\.config\.lighting\.groundScaleY is not a config key, so it does nothing\./);
  assert.deepEqual(unknownConfigKeys({ camera: { pitch: 0.82, floorScaleY: 0.7, heightScaleY: 0.7 } }), []);
});

test('faces take the camera\'s heightScaleY', () => {
  assert.equal(resolveFaces({ faces: { enabled: true } }, { heightScaleY: 0.866 }).heightScaleY, 0.866);
  assert.equal(resolveFaces({ faces: { enabled: true } }, null).heightScaleY, 1);
  assert.equal(resolveFaces(null, { pitch: Math.PI / 3 }).heightScaleY, Math.cos(Math.PI / 3));
});

class Crate extends GameObject {}

test('a scene resolves its camera once and names what it fixed', () => {
  class Street extends Scene {
    static entities = [[Crate, 4]];
    static config = { worldWidth: 2000, worldHeight: 2000, camera: { pitch: 3.5, floorScaleY: 0.7 } };
  }
  let scene = null;
  const lines = warningsOf(() => {
    scene = new Street({});
  });
  assert.equal(scene.config.camera.pitch, Math.PI / 2);
  assert.equal(scene.config.camera.floorScaleY, 0.7);
  assert.equal(scene.config.camera.heightScaleY, 0);
  assert.deepEqual(lines, ['WeedJS: Street.config.camera.pitch 3.5 is outside 0..π/2 (radians): clamped']);
  class Plain extends Scene {
    static entities = [[Crate, 4]];
    static config = { worldWidth: 2000, worldHeight: 2000 };
  }
  assert.deepEqual(warningsOf(() => new Plain({})), []);
});

/**
 * OL-4: config.lighting.walls as the scene resolves it, for a camera, lighting on or off and the scene's
 * lighting.walls (left out when null); with the warnings it gave and its component pools.
 */
function wallsFor(camera, { enabled = true, walls = true } = {}) {
  class Lit extends Scene {
    static entities = [[Crate, 4]];
    static config = {
      worldWidth: 2000,
      worldHeight: 2000,
      camera,
      lighting: { enabled, baseAmbient: 0.5, ...(walls === null ? {} : { walls }) },
    };
  }
  let scene = null;
  const lines = warningsOf(() => {
    scene = new Lit({});
  });
  return { walls: scene.config.lighting.walls, lines, pools: scene.componentPools };
}

test('walls are the scene\'s to ask for (lighting.walls), with lighting on, whatever its camera', () => {
  const down = wallsFor({ pitch: Math.PI / 2 });
  assert.equal(down.walls, true, 'straight down');
  assert.deepEqual(down.lines, []);
  assert.ok(down.pools.LightOccluder, 'the walls\' columns are pooled');
  assert.ok(down.pools.LightEmitter, 'and the lights the sweep runs for');
  // The sweep runs on the world as the screen shows it, where sight lines are straight whatever the floor's scale.
  for (const camera of [{ pitch: 0 }, undefined, { pitch: 0.82 }, { pitch: Math.PI / 4 }, { floorScaleY: 0.7 }, { pitch: 0.82, floorScaleY: 0.736, heightScaleY: 0.752 }]) {
    const name = JSON.stringify(camera);
    const lit = wallsFor(camera);
    assert.equal(lit.walls, true, name);
    assert.ok(lit.pools.LightOccluder, `${name}: the columns are pooled`);
    assert.deepEqual(lit.lines, [], `${name}: nothing to warn about`);
  }
  assert.equal(wallsFor({ pitch: 2 }).walls, true, 'clamped to π/2');

  const unasked = wallsFor({ pitch: Math.PI / 2 }, { walls: null });
  assert.equal(unasked.walls, false, 'a flat camera alone asks for no walls');
  assert.equal(unasked.pools.LightOccluder, undefined, 'and pools no columns');
  assert.deepEqual(unasked.lines, []);
  assert.equal(wallsFor({ pitch: Math.PI / 2 }, { walls: false }).walls, false);
  const unlit = wallsFor({ pitch: Math.PI / 2 }, { enabled: false });
  assert.equal(unlit.walls, false, 'no lighting, no walls');
  assert.equal(unlit.pools.LightOccluder, undefined);
  assert.deepEqual(unlit.lines, [], 'and nothing to warn about');
  assert.equal(wallsFor({ pitch: 0.82 }, { walls: 'yes' }).walls, false, 'true asks for them, nothing else does');
});

test('OL-15: a scene that still writes the old fan pass\'s keys is told they are no keys, and its walls are the light pass\'s', () => {
  // The cap of the old pass's fills and debug.lightFans, which asked for that pass, are no keys.
  const items = unknownConfigKeys({ lighting: { walls: true, maxOccluderSelfLit: 512 }, debug: { lightFans: true } });
  assert.deepEqual(items.map((i) => i.path), ['lighting.maxOccluderSelfLit', 'debug.lightFans']);
  assert.match(unknownConfigKeyText('Town', items[0]), /^Town\.config\.lighting\.maxOccluderSelfLit is not a config key, so it does nothing\./);
  assert.match(unknownConfigKeyText('Town', items[1]), /^Town\.config\.debug\.lightFans is not a config key, so it does nothing\./);

  class Old extends Scene {
    static entities = [[Crate, 4]];
    static config = {
      worldWidth: 2000,
      worldHeight: 2000,
      camera: { pitch: Math.PI / 2 },
      lighting: { enabled: true, baseAmbient: 0.5, walls: true, maxOccluderSelfLit: 2048 },
      debug: { lightFans: true },
    };
  }
  let scene = null;
  const lines = warningsOf(() => {
    scene = new Old({});
  });
  assert.equal(lines.length, 2, lines.join(' | '));
  assert.match(lines[0], /^WeedJS: Old\.config\.lighting\.maxOccluderSelfLit is not a config key, so it does nothing\./);
  assert.match(lines[1], /^WeedJS: Old\.config\.debug\.lightFans is not a config key, so it does nothing\./);
  assert.equal(scene.config.lighting.walls, true, 'the walls it asked for');
  assert.equal(Object.hasOwn(scene.config.lighting, 'wallFans'), false, 'and no key derived for another pass');
  assert.ok(scene.componentPools.LightOccluder, 'the walls\' columns are pooled');
});

test('a scene that still writes lighting.raycasted is told it is no key, and it asks for no walls', () => {
  class Old extends Scene {
    static entities = [[Crate, 4]];
    static config = {
      worldWidth: 2000,
      worldHeight: 2000,
      camera: { pitch: Math.PI / 2 },
      lighting: { enabled: true, baseAmbient: 0.5, raycasted: true },
    };
  }
  let scene = null;
  const lines = warningsOf(() => {
    scene = new Old({});
  });
  assert.equal(scene.config.lighting.walls, false, 'neither the old key nor a flat camera asks for walls');
  assert.equal(scene.componentPools.LightOccluder, undefined, 'no walls\' columns');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], /^WeedJS: Old\.config\.lighting\.raycasted is not a config key, so it does nothing\./);
});
