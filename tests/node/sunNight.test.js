/** DX-SUNNIGHT: the night's own light and the scene's hour-to-color table, on the real Sun and the shipped shaders. */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { Sun } from '../../src/core/sun.js';
import { shaderWithFlag } from '../../src/render/faceMap.js';
import { Scene } from '../../src/core/scene.js';
import { SUN_DEFAULTS } from '../../src/util/configDefaults.js';
import { PixiLighting } from '../../src/render/pixi/lighting.js';
import { Container, TextureSource } from '../../src/vendor/pixi.min.js';
import { lightPassPixel } from '../helpers/lightPassRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const NIGHT = { intensity: 0.3, color: 0x5473f2, from: 0.4, to: 0.1 };

function bootSun(config = {}) {
  const sab = new SharedArrayBuffer(Sun.BYTE_LENGTH);
  Sun.initializeStaged(sab);
  Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true, ...config });
  return sab;
}

beforeEach(() => Sun.unbind());
afterEach(() => Sun.unbind());

test('the layout only grows: the old fields keep their offsets, the new ones sit after them', () => {
  assert.equal(Sun.BYTE_LENGTH, 96);
  assert.equal(Sun.OFFSETS.SHADOW_ANGLE, 56);
  assert.equal(Sun.OFFSETS.NIGHT_FACTOR, 60);
  for (const [name, index] of Object.entries(Sun.F32)) assert.equal(Sun.OFFSETS[name], index * 4, name);
  for (const [name, index] of Object.entries(Sun.U32)) assert.equal(Sun.OFFSETS[name], index * 4, name);
});

test('nightFactor: 1 at 22 h, 0 at noon, and the formula on the way', () => {
  bootSun({ night: NIGHT });
  Sun.setTimeOfDay(22);
  assert.equal(Sun.nightFactor, 1);
  Sun.setTimeOfDay(12);
  assert.equal(Sun.nightFactor, 0);
  Sun.setTimeOfDay(5);
  const i = Sun.intensity;
  assert.ok(i > 0.1 && i < 0.4, `5 h sits in the ramp, intensity ${i}`);
  assert.ok(Math.abs(Sun.nightFactor - (0.4 - i) / 0.3) < 1e-6);
});

test('nightFactor works without a day cycle and follows an intensity set by hand', () => {
  bootSun({ night: NIGHT });
  Sun.intensity = 0.25;
  assert.ok(Math.abs(Sun.nightFactor - 0.5) < 1e-6);
  Sun.nightFrom = 0.5;
  assert.ok(Math.abs(Sun.nightFactor - 0.25 / 0.4) < 1e-6, 'the setters recompute it');
  Sun.nightFrom = 0.25;
  Sun.nightTo = 0.25;
  assert.equal(Sun.nightFactor, 1, 'from = to is a step at that intensity');
  Sun.intensity = 0.3;
  assert.equal(Sun.nightFactor, 0);
});

test('nightFactor reaches the SAB with the publish, and a worker intensity write refreshes it on its side', () => {
  const sab = bootSun({ night: NIGHT });
  Sun.publish();
  Sun.setTimeOfDay(22);
  const f32 = new Float32Array(sab);
  assert.equal(f32[Sun.F32.NIGHT_FACTOR], 0);
  Sun.publish();
  assert.equal(f32[Sun.F32.NIGHT_FACTOR], 1);
  assert.equal(f32[Sun.F32.NIGHT_INTENSITY], Math.fround(0.3));

  Sun.unbind();
  Sun.initialize(sab);
  Sun.intensity = 1;
  assert.equal(Sun.nightFactor, 0);
});

test('nightLightRGB is color × strength × factor, and 0 by default', () => {
  bootSun();
  const out = new Float32Array(3);
  Sun.setTimeOfDay(22);
  Sun.nightLightRGB(out);
  assert.deepEqual(Array.from(out), [0, 0, 0], 'SUN_DEFAULTS has no night light');

  Sun.nightIntensity = NIGHT.intensity;
  Sun.nightColor = NIGHT.color;
  Sun.nightLightRGB(out);
  assert.ok(Math.abs(out[0] - (0x54 / 255) * 0.3) < 1e-6);
  assert.ok(Math.abs(out[1] - (0x73 / 255) * 0.3) < 1e-6);
  assert.ok(Math.abs(out[2] - (0xf2 / 255) * 0.3) < 1e-6);
  Sun.setTimeOfDay(12);
  Sun.nightLightRGB(out);
  assert.deepEqual(Array.from(out), [0, 0, 0]);
});

test('the night light leaves Sun.intensity and every shadow value exactly as they were', () => {
  const read = () => {
    Sun.setTimeOfDay(22);
    return [Sun.intensity, Sun.color, Sun.shadowDirX, Sun.shadowDirY, Sun.shadowLengthRatio, Sun.shadowAngle];
  };
  bootSun();
  const without = read();
  Sun.unbind();
  bootSun({ night: NIGHT });
  assert.deepEqual(read(), without);
  assert.ok(Sun.intensity < 0.1, 'still under the sun-shadow threshold');
});

test('the scene merges a partial night over the defaults', () => {
  const scene = Object.create(Scene.prototype);
  const lighting = { sun: { night: { intensity: 0.2 } } };
  scene.config = { lighting };
  Scene.prototype._applyConfigDefaults.call(scene, { lighting });
  assert.deepEqual({ ...scene.config.lighting.sun.night }, { ...SUN_DEFAULTS.night, intensity: 0.2 });
});

test('lighting.sun.colors replaces the table for the scene, in any order, wrapping midnight', () => {
  bootSun({ colors: [{ hour: 18, color: 0x000000 }, { hour: 6, color: 0xff0000 }] });
  assert.equal(Sun._getColorForHour(6), 0xff0000);
  assert.equal(Sun._getColorForHour(12), 0x800000);
  assert.equal(Sun._getColorForHour(18), 0x000000);
  assert.equal(Sun._getColorForHour(0), 0x800000, 'midnight sits halfway from 18 h to 6 h');
  assert.equal(Sun._getColorForHour(3), 0xbf0000);
  Sun.setTimeOfDay(6);
  assert.equal(Sun.color, 0xff0000);
});

test('with no table the default one stands, unchanged, and teardown forgets a scene table', () => {
  bootSun();
  const hours = Sun.DEFAULT_COLORS.slice(0, -1);
  assert.deepEqual(hours.map((k) => Sun._getColorForHour(k.hour)), hours.map((k) => k.color));
  Sun.setColors([{ hour: 12, color: 0x010203 }]);
  assert.equal(Sun._getColorForHour(3), 0x010203);
  Sun.unbind();
  assert.equal(Sun._colors, Sun.DEFAULT_COLORS);
  Sun.setColors([]);
  assert.equal(Sun._colors, Sun.DEFAULT_COLORS);
});

test('sun.maxElevation (radians) is how high the day cycle takes the sun; left out, π/2', () => {
  bootSun();
  Sun.setTimeOfDay(12);
  assert.equal(Sun.elevation, Math.fround(Math.PI / 2));
  const high = Sun.shadowLengthRatio;
  Sun.setTimeOfDay(15);
  assert.ok(Math.abs(Sun.elevation - (Math.PI / 2) * Math.SQRT1_2) < 1e-6);
  Sun.unbind();
  bootSun({ maxElevation: Math.PI / 3 });
  Sun.setTimeOfDay(12);
  assert.ok(Math.abs(Sun.elevation - Math.PI / 3) < 1e-6);
  assert.ok(Sun.shadowLengthRatio > high, 'a lower sun casts longer shadows');
  Sun.setTimeOfDay(15);
  assert.ok(Math.abs(Sun.elevation - (Math.PI / 3) * Math.SQRT1_2) < 1e-6);
});

test('both lighting shaders add the night term, and the WGSL struct lists what the uniform group does, in order', () => {
  const glsl = readEngineShader('lightingBasic.frag.glsl');
  const wgsl = readEngineShader('lightingBasic.wgsl');
  // N-699: kept pin: the GLSL main does not run here; its WGSL twin's does (the night colour adds to the floor's light).
  assert.match(glsl, /totalLight \+= vec3\(uNightR, uNightG, uNightB\)/);
  const day = lightPassPixel({}, { source: wgsl });
  const night = lightPassPixel({}, { source: wgsl, uniforms: { uNightR: 0.1, uNightG: 0.2, uNightB: 0.05 } });
  [0.1, 0.2, 0.05, 0].forEach((add, i) => assert.ok(Math.abs(night[i] - day[i] - add) < 1e-6, `channel ${i}: ${night} less ${day}`));
  const fields = (source) => [...source.match(/struct LightingUniforms \{([^}]*)\}/)[1].matchAll(/^\s*(u\w+):/gm)].map((m) => m[1]);
  const flags = (source, on) =>
    ['FACES', 'SUNMAP', 'SELFSHADOW', 'LAMPMAP', 'WALLS', 'FLOORNORMALS'].reduce((s, name) => shaderWithFlag(s, name, on), source);
  const names = fields(flags(wgsl, false));
  // lighting.faces adds its three at the end of the group (OL-6: uNormalShade), then the sun map's terms, self-shadow's, the lamps' map's
  // (DX-SHADOW3D F7), the walls' (OL-4) and the floor's relief (DX-FLOORNORMALS), as the worker does (the light tiles' two,
  // E-205, are in the group).
  const facesOnly = flags(shaderWithFlag(wgsl, 'FACES', true), false);
  assert.deepEqual(fields(facesOnly), [...names, 'uFaceLight', 'uFaceSun', 'uNormalShade']);
  assert.deepEqual(
    fields(flags(wgsl, true)),
    [...names, 'uFaceLight', 'uFaceSun', 'uNormalShade', 'uSunMapK', 'uSunMapRect', 'uSelfShadow', 'uLampAtlas', 'uWalls', 'uFloorRelief'],
  );
  // Pixi lays the uniform buffer out in the order the light pass (N-256 PW-6: src/render/pixi/lighting.js) declares it.
  assert.deepEqual(lightPassUniforms(false, false), names, 'no option');
  assert.deepEqual(lightPassUniforms(true, false), fields(facesOnly), 'faces');
  assert.deepEqual(lightPassUniforms(true, true), fields(flags(wgsl, true)), 'every option');
});

/** The light pass's uniform names in order, made on a stand-in renderer: faces alone, or with every option after them. */
function lightPassUniforms(faces, rest) {
  const worker = {
    config: { lighting: {} }, maxLights: 8, _useWebGpu: true, canvasWidth: 64, canvasHeight: 32, lightingResolution: 1,
    baseAmbient: 0.2, _groundInvScaleY: 1, _heightScaleY: 1, _facesOn: faces, _sunMapOn: rest, _selfShadowOn: rest,
    _lampMapOn: rest, entitiesBatch: { gbuf: rest }, pixiApp: { stage: new Container() }, liquidFunMaxCount: 0,
    _engineShaders: { lightingFrag: readEngineShader('lightingBasic.wgsl') }, _registerLayerDisplayObject() {},
  };
  const lighting = new PixiLighting(worker);
  if (rest) {
    // OL-4's walls (their rows' texture) and DX-FLOORNORMALS' relief.
    lighting.wallRowsOn = true;
    lighting.wallRowsSource = TextureSource.from({ resource: new Float32Array(4), width: 1, height: 1, format: 'rgba32float' });
    lighting.floorNormals.on = true;
  }
  lighting.createLightingSystem();
  return Object.keys(lighting.lightingShader.resources.uniforms.uniformStructures);
}

// DX-BARRIOS: Sun.skyLight, the sun's share from the sky on every surface (was lighting.faces.sunDirect's complement).
test('Sun.skyLight comes from lighting.sun.skyLight, 0.4 by default, within 0..1, and is published', () => {
  bootSun();
  assert.equal(Sun.skyLight, Math.fround(0.4));
  assert.equal(SUN_DEFAULTS.skyLight, 0.4);
  assert.equal(1 - SUN_DEFAULTS.skyLight, 0.6, 'the old sunDirect default, exactly');
  bootSun({ skyLight: 0.25 });
  assert.equal(Sun.skyLight, 0.25);
  Sun.skyLight = 3;
  assert.equal(Sun.skyLight, 1);
  Sun.skyLight = -1;
  assert.equal(Sun.skyLight, 0);
  Sun.skyLight = 0.5;
  Sun.publish();
  assert.equal(new Float32Array(Sun.buffer)[Sun.F32.SKY_LIGHT], 0.5, 'in the shared buffer the workers read');
  Sun.unbind();
  assert.equal(Sun.skyLight, Sun.SKY_LIGHT_DEFAULT, 'without a sun buffer, the default');
});
