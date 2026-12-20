import test from 'node:test';
import assert from 'node:assert/strict';
import { additiveFragGlsl } from '../../src/render/shaderVariants.js';
import { PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { applyParticleEase } from '../../src/util/particleTween.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { spritePixelRun } from '../helpers/spriteRun.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';

// N-303 CR-14: the additive variants are their base with an exact edit, and nothing else of the base changes on the way.
// When their files went, each variant equalled its file byte for byte (the particle one but a comment line). N-699: the
// programs run for one pixel on the CPU (glslAsWgsl.mjs runGlsl, spriteRun.mjs spritePixelRun).

// A 1 x 1 frame's texel (premultiplied) and a tint of half its green.
const TEXEL = [0.4, 0.2, 0.1, 0.5];
const TINT = [1, 0.5, 1];
/** A WebGL fragment program's colour for one pixel of that frame under vColor (TINT, alpha `a`). */
const glslPixel = (source, a) => runGlsl(source, 'fragment', { vColor: [...TINT, a], vAtlasUV: [0, 0, 1, 1], vLocal: [0.5, 0.5], vPlace: [0.5, 0.5], vRepeat: [0, 0, 0], vPage: 0 },
  { uTexture: wgslTexture(1, 1, new Float32Array(TEXEL)) }, { pick: true }).out.finalColor;
const near = (got, want, what) => assert.ok(got.every((v, k) => Math.abs(v - want[k]) < 1e-6), `${what}: ${got} against ${want}`);
/** The frame's colour times the tint and `by`, and `alpha`. */
const lit = (by, alpha) => [...TEXEL.slice(0, 3).map((c, k) => c * TINT[k] * by), alpha];

test('the additive variants write the premultiplied colour with alpha 0, the rest the base', () => {
  const sprite = readEngineShader('instancedSprite.frag.glsl');
  const spriteAdd = additiveFragGlsl(sprite);
  // A sprite's alpha below 0 marks an additive row: both programs take its abs; the base keeps alpha for a normal row.
  near(glslPixel(spriteAdd, 0.5), lit(0.5, 0), 'the sprites\' additive, a normal row\'s alpha');
  near(glslPixel(spriteAdd, -0.5), lit(0.5, 0), 'the sprites\' additive, an additive row\'s');
  near(glslPixel(sprite, 0.5), lit(0.5, 0.25), 'the sprites\' base');
  near(glslPixel(sprite, -0.5), lit(0.5, 0), 'the sprites\' base, an additive row');
  // N-699: kept pin: additiveFragGlsl is an edit of the base's text; that nothing else of it changes is a claim on text.
  assert.equal(spriteAdd.replace('  finalColor = vec4(t.rgb * vColor.rgb * abs(vColor.a), 0.0);\n', '  float ia = abs(vColor.a);\n  float a = vColor.a < 0.0 ? 0.0 : t.a * ia;\n  finalColor = vec4(t.rgb * vColor.rgb * ia, a);\n'), sprite);

  const particle = readEngineShader('gpuParticle.frag.glsl');
  const particleAdd = additiveFragGlsl(particle);
  near(glslPixel(particleAdd, 0.5), lit(0.5, 0), 'the particles\' additive');
  near(glslPixel(particle, 0.5), lit(0.5, 0.25), 'the particles\' base');
  // N-699: kept pin: as the sprites'.
  assert.equal(particleAdd.replace('  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, 0.0);\n', '  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, t.a * vColor.a);\n'), particle);
});

test('an additive particle whose alpha eases below 0 is dark on both backends', () => {
  // A BACK ease goes past its end: a fade from 1 to 0 ends its life below 0. A sprite's alpha below 0 marks an additive
  // row, so the sprites' fragment takes its abs; a particle's is just dark (WGSL's mainFragAdd: a colour below 0, which the
  // target clamps), and with the abs it lit up again on WebGL.
  const alpha = 1 - applyParticleEase(0.6, PARTICLE_EASE.BACK_OUT);
  assert.ok(alpha < -0.05, String(alpha));
  const wgsl = spritePixelRun(readEngineShader('gpuParticle.wgsl'), 'mainFragAdd', { vColor: [...TINT, alpha], vPage: 0 }, { texel: TEXEL }).out;
  near(wgsl, lit(alpha, 0), 'WebGPU');
  near(glslPixel(additiveFragGlsl(readEngineShader('gpuParticle.frag.glsl')), alpha), lit(alpha, 0), 'WebGL');
});

test('the shared test reader gives the variants by the names their files had', () => {
  assert.equal(readEngineShader('instancedSpriteAdditive.frag.glsl'), additiveFragGlsl(readEngineShader('instancedSprite.frag.glsl')));
  assert.equal(readEngineShader('gpuParticleAdditive.frag.glsl'), additiveFragGlsl(readEngineShader('gpuParticle.frag.glsl')));
});

test('a base without the marks throws a WeedJS error that names the variant', () => {
  assert.throws(() => additiveFragGlsl('void main() {}'), /WeedJS: the additive variant of a sprite or particle fragment shader/);
});
