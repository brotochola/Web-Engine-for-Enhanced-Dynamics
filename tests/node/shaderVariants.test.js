import test from 'node:test';
import assert from 'node:assert/strict';
import { additiveFragGlsl } from '../../src/render/shaderVariants.js';
import { PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { applyParticleEase } from '../../src/util/particleTween.js';
import { readEngineShader } from './engineShaderSources.mjs';

// N-303 CR-14: the additive variants are their base with an exact edit, and nothing else of the base changes on the way.
// When their files went, each variant equalled its file byte for byte (the particle one but a comment line).

test('the additive variants write the premultiplied colour with alpha 0, the rest the base', () => {
  const additive = '  finalColor = vec4(t.rgb * vColor.rgb * abs(vColor.a), 0.0);\n';
  const sprite = readEngineShader('instancedSprite.frag.glsl');
  const spriteAdd = additiveFragGlsl(sprite);
  assert.ok(spriteAdd.includes(additive));
  assert.doesNotMatch(spriteAdd, /float a = /);
  assert.equal(spriteAdd.replace(additive, '  float ia = abs(vColor.a);\n  float a = vColor.a < 0.0 ? 0.0 : t.a * ia;\n  finalColor = vec4(t.rgb * vColor.rgb * ia, a);\n'), sprite);

  const particle = readEngineShader('gpuParticle.frag.glsl');
  const particleAdd = additiveFragGlsl(particle);
  const particleAdditive = '  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, 0.0);\n';
  assert.ok(particleAdd.includes(particleAdditive));
  assert.equal(particleAdd.replace(particleAdditive, '  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, t.a * vColor.a);\n'), particle);
});

test('an additive particle whose alpha eases below 0 is dark on both backends', () => {
  // A BACK ease goes past its end: a fade from 1 to 0 ends its life below 0. A sprite's alpha below 0 marks an additive
  // row, so the sprites' fragment takes its abs; a particle's is just dark (WGSL's mainFragAdd: a colour below 0, which the
  // target clamps), and with the abs it lit up again on WebGL.
  const alpha = 1 - applyParticleEase(0.6, PARTICLE_EASE.BACK_OUT);
  assert.ok(alpha < -0.05, String(alpha));
  const added = (source) => {
    const factor = /vec4(?:<f32>)?\(t\.rgb \* (?:in\.)?vColor\.rgb \* (.+), 0\.0\);/.exec(source);
    assert.ok(factor, 'the additive output');
    return new Function('vColor', 'abs', `return ${factor[1].split('in.vColor').join('vColor')};`)({ a: alpha }, Math.abs);
  };
  assert.equal(added(readEngineShader('gpuParticle.wgsl')), alpha);
  assert.equal(added(additiveFragGlsl(readEngineShader('gpuParticle.frag.glsl'))), alpha);
});

test('the shared test reader gives the variants by the names their files had', () => {
  assert.equal(readEngineShader('instancedSpriteAdditive.frag.glsl'), additiveFragGlsl(readEngineShader('instancedSprite.frag.glsl')));
  assert.equal(readEngineShader('gpuParticleAdditive.frag.glsl'), additiveFragGlsl(readEngineShader('gpuParticle.frag.glsl')));
});

test('a base without the marks throws a WeedJS error that names the variant', () => {
  assert.throws(() => additiveFragGlsl('void main() {}'), /WeedJS: the additive variant of a sprite or particle fragment shader/);
});
