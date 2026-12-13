import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../tests/helpers/registerWebRoot.mjs';

// DX-CURBS: the barrio's floor brings its relief (the kerbs' shadow, the kerb's face, the cobbles) as a normalFragment
// the engine accepts, in GLSL and WGSL alike, reading only uniforms and pictures the floor layer declares.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { BuenosAiresScene } = await import('../buenosAiresScene/buenosAiresScene.js');
const { floorNormalFragmentGlsl, floorNormalFragmentWgsl } = await import('../../src/render/floorNormals.js');
const read = (url) => readFileSync(join(root, url.replace(/^\//, '')), 'utf8');
const shader = BuenosAiresScene.config.layers.floor.shader;

test('the floor layer brings a normalFragment for both backends, which the engine wraps', () => {
  assert.deepEqual(Object.keys(shader.normalFragment).sort(), ['webgl', 'webgpu']);
  assert.ok(shader.worldRect, 'a normalFragment needs a worldRect');
  assert.doesNotThrow(() => floorNormalFragmentGlsl(read(shader.normalFragment.webgl), 'floor'));
  assert.doesNotThrow(() => floorNormalFragmentWgsl(read(shader.normalFragment.webgpu), 'floor'));
});

test('the GLSL and WGSL normals read the same uniforms, all declared on the layer, relief on at load', () => {
  const glsl = read(shader.normalFragment.webgl);
  const wgsl = read(shader.normalFragment.webgpu);
  const declared = Object.keys(shader.uniforms);
  const inGlsl = declared.filter((name) => new RegExp(`\\b${name}\\b`).test(glsl)).sort();
  const inWgsl = declared.filter((name) => new RegExp(`\\bU\\.${name}\\b|customUniforms\\.${name}\\b`).test(wgsl)).sort();
  assert.deepEqual(inWgsl, inGlsl);
  for (const name of ['uRelief', 'uSunX', 'uSunY', 'uSunZ', 'uKerbSun']) assert.ok(inGlsl.includes(name), name);
  // Every uniform the GLSL declares is the layer's.
  for (const [, names] of glsl.matchAll(/^uniform float ([^;]+);/gm)) {
    for (const name of names.split(',').map((s) => s.trim())) assert.ok(declared.includes(name), `${name} is not on the layer`);
  }
  for (const [, name] of glsl.matchAll(/^uniform sampler2D (\w+);/gm)) {
    assert.ok(shader.textures.some((t) => t.name === name), `${name} is not a picture of the layer`);
  }
  assert.equal(shader.uniforms.uRelief.value, 1);
  assert.equal(shader.uniforms.uKerbSun.value, 0, 'no kerb shadow until the scene sends the sun');
});
