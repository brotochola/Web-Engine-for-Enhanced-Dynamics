import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { lampMapFragment, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { applyMipmapBias, mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { withShaderChunks } from '../../src/render/shaderChunks.js';
import { sunMapWgsl } from '../../src/render/sunShadowMap.js';

const SHADERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/shaders');
const read = (name) => withShaderChunks(fs.readFileSync(path.join(SHADERS, name), 'utf8'));

test('E-204: every atlas colour read of the engine shaders gets the mip bias, GLSL and WGSL', () => {
  const shaders = {
    spriteFrag: read('instancedSprite.frag.glsl'),
    sprite: read('instancedSprite.wgsl'),
    shadow: read('instancedSpriteShadow.wgsl'),
    colliderFillFrag: read('colliderFill.frag.glsl'),
    colliderFill: read('colliderFill.wgsl'),
    meshUvFillFrag: read('meshUvFill.frag.glsl'),
    meshUvFill: read('meshUvFill.wgsl'),
    spriteVert: read('instancedSprite.vert.glsl'),
    notASource: 3,
  };
  const vert = shaders.spriteVert;
  applyMipmapBias(shaders, -1);
  assert.match(shaders.spriteFrag, /texture\(uTexture, weedAt\(\), -1\.000\)/);
  for (const key of ['sprite', 'shadow', 'meshUvFill']) {
    assert.match(shaders[key], /textureSampleBias\(uTexture, uSampler, (weedUv|meshUv)\([^()]*\), weedPage\(in\.(?:vRepeat|vTileInv)\), -1\.000\)/, key);
    assert.doesNotMatch(shaders[key], /textureSample\(uTexture, uSampler, (weedUv|meshUv)/, key);
  }
  for (const key of ['spriteFrag', 'meshUvFillFrag']) {
    assert.doesNotMatch(shaders[key], /texture\(uTexture, weedAt\(\)\)/, key);
  }
  // A repeated texture (a collider's fill) is read by gradients: the bias scales them.
  assert.match(shaders.colliderFillFrag, /const float WEED_GRAD = 0\.500;/);
  assert.match(shaders.colliderFill, /const WEED_GRAD: f32 = 0\.500;/);
  assert.equal(shaders.spriteVert, vert);
  assert.equal(shaders.notASource, 3);
});

test('E-204: a bias of 0 leaves the shaders as they are', () => {
  const shaders = { spriteFrag: read('instancedSprite.frag.glsl') };
  const before = shaders.spriteFrag;
  applyMipmapBias(shaders, 0);
  assert.equal(shaders.spriteFrag, before);
  assert.equal(mipmapBiasSource('vec4 t = texture(uTexture, weedAt());', -0.5), 'vec4 t = texture(uTexture, weedAt(), -0.500);');
});

test('the sun\'s and the lamps\' shadow maps cut their casters by the atlas\'s level 0, GLSL and WGSL', () => {
  const glsl = read('sunShadowMap.frag.glsl');
  const shadow = read('instancedSpriteShadow.wgsl');
  for (const [name, source] of [['sun GLSL', glsl], ['lamps GLSL', lampMapFragment(glsl)]]) {
    assert.match(source, /textureLod\(uTexture, .*, 0\.0\)\.a < 0\.5\) discard;/, name);
    assert.doesNotMatch(source, /texture\(uTexture/, name);
  }
  for (const [name, source] of [['mainFragMap', sunMapWgsl(shadow)], ['mainFragLamp', lampMapWgsl(shadow)]]) {
    const fragment = source.slice(source.indexOf(`fn ${name}(`));
    assert.match(fragment, /textureSampleLevel\(uTexture, uSampler, .*, 0\.0\);/, name);
  }
});

test('N-563: a fill whose texture repeats takes its mip level from the place before the repeats come off, GLSL and WGSL', () => {
  for (const name of ['colliderFill.frag.glsl', 'colliderFill.wgsl']) {
    const source = read(name);
    // No read whose level the GPU takes from the wrapped coordinate: it draws a line at every repeat's edge.
    assert.doesNotMatch(source, /texture\(uTexture|textureSample\(uTexture/, name);
    const body = source.slice(source.indexOf('weedRepeat('));
    assert.match(body, /(textureGrad|textureSampleGrad)\(uTexture/, name);
    const gradients = body.match(/(?:dFd[xy]|dpd[xy])\([^)]*\)/g);
    assert.deepEqual(gradients.map((g) => g.slice(5).replace('in.', '')), ['vPlace)', 'vPlace)'], name);
  }
});
