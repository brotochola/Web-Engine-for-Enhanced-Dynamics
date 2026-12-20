// DX-FLOORNORMALS: the floor's relief in the light (src/render/floorNormals.js, src/render/pixi/floorNormalPass.js and the
// light pass's FLOORNORMALS blocks): the helpers, the shader cuts (a scene without floor maps draws as before), the
// program's binding and the pass's redraws.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  FLOOR_RELIEF_FULL_TEXEL,
  FLOOR_RELIEF_GONE_TEXEL,
  createFloorNormalsCache,
  encodeNormalByte,
  floorBringsMaps,
  floorHeightSpec,
  floorNormalFragmentGlsl,
  floorNormalFragmentWgsl,
  floorNormalsStale,
  floorReliefStrength,
  tilemapHasMaps,
  tilemapMapsProblem,
  tilesetNormalPage,
} from '../../src/render/floorNormals.js';
import { decodeNormalByte, tileNormalInCell } from '../reference/shaderReads.mjs';
import { faceFragmentGlsl, faceGbufFragment, faceMapWgsl, lightingSource, shaderWithFlag } from '../../src/render/faceMap.js';
import { lightingGpuProgram } from '../../src/render/webgpu/pixiMeshWgsl.js';
import { assertLookPasses } from '../../src/render/lookPassConfig.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { PixiFloorNormals } from '../../src/render/pixi/floorNormalPass.js';
import { Container } from '../../src/vendor/pixi.min.js';
import { GBUF_FLAGS, gbufWord } from '../../src/render/gbufWord.js';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { runWgsl, wgslEntries, wgslEntry, wgslReflect, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { spritePixelRun } from '../helpers/spriteRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const shader = (name) => fs.readFileSync(new URL(`../../src/shaders/${name}`, import.meta.url), 'utf8');

test('floorReliefStrength: whole up to FULL world px a light texel, gone from GONE, linear between', () => {
  assert.equal(floorReliefStrength(1, 1), 1);
  assert.equal(floorReliefStrength(1, 1 / FLOOR_RELIEF_FULL_TEXEL), 1);
  assert.equal(floorReliefStrength(1, 1 / FLOOR_RELIEF_GONE_TEXEL), 0);
  assert.equal(floorReliefStrength(0.25, 0.5), 0, 'Predator far: 8 px a texel');
  assert.ok(Math.abs(floorReliefStrength(1 / 3, 1) - 0.5) < 1e-12, '3 px a texel: half');
  assert.equal(floorReliefStrength(0, 1), 0);
  assert.equal(floorReliefStrength(NaN, 1), 0);
});

test('tilemap maps: which entries bring them, their height spec, and what is wrong at load', () => {
  assert.equal(tilemapHasMaps({ json: 'a', png: 'b' }), false);
  assert.equal(tilemapHasMaps({ json: 'a', png: 'b', normalMap: 'n.png' }), true);
  assert.equal(tilemapHasMaps({ json: 'a', png: 'b', heightMap: { png: 'h.png', maxHeight: 4 } }), true);
  assert.deepEqual(floorHeightSpec({ heightMap: 'h.png' }), { url: 'h.png', maxHeight: 0 });
  assert.deepEqual(floorHeightSpec({ heightMap: { png: 'h.png', maxHeight: 4 } }), { url: 'h.png', maxHeight: 4 });
  assert.equal(floorHeightSpec({ heightMap: { maxHeight: 4 } }), null);
  assert.equal(tilemapMapsProblem('town', { json: 'a', png: 'b' }), null);
  assert.equal(tilemapMapsProblem('town', { json: 'a', png: 'b', normalMap: 'n.png', heightMap: { png: 'h.png', maxHeight: 2 } }), null);
  assert.match(tilemapMapsProblem('town', { normalMap: 3 }), /assets\.tilemaps\.town\.normalMap/);
  assert.match(tilemapMapsProblem('town', { heightMap: 5 }), /assets\.tilemaps\.town\.heightMap/);
  assert.match(tilemapMapsProblem('town', { heightMap: { png: 'h.png', maxHeight: -1 } }),
    /^assets\.tilemaps\.town\.heightMap \{ png, maxHeight \}: maxHeight is how many px white stands for/);
  // An object needs maxHeight: without it, or with the key an older version read (gray), it fails at load and says so.
  assert.match(tilemapMapsProblem('town', { heightMap: { png: 'h.png' } }),
    /heightMap \{ png, maxHeight \}: maxHeight is how many px white stands for/);
  assert.match(tilemapMapsProblem('town', { heightMap: { png: 'h.png', gray: 4 } }),
    /maxHeight is how many px white stands for, a number above 0 \(got \{"png":"h\.png","gray":4\}\)/);
});

test('normal bytes: 0 is 128, and 127 and 128 both read flat', () => {
  assert.equal(encodeNormalByte(0), 128);
  assert.equal(encodeNormalByte(1), 255);
  assert.equal(encodeNormalByte(-1), 0);
  assert.equal(decodeNormalByte(127), 0);
  assert.equal(decodeNormalByte(128), 0);
  assert.equal(decodeNormalByte(255), 1);
  assert.equal(decodeNormalByte(0), -1);
});

/** A w × h RGBA picture filled by fn(x, y) → [r, g, b, a]. */
function picture(w, h, fn) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(fn(x, y), (y * w + x) * 4);
  return out;
}

test('tilesetNormalPage: a normalMap as it is where the tileset is opaque, nothing elsewhere', () => {
  const color = picture(2, 1, (x) => [9, 9, 9, x === 0 ? 255 : 0]);
  const normalMap = picture(2, 1, () => [200, 60, 230, 255]);
  const page = tilesetNormalPage({ color, normalMap, width: 2, height: 1, tileWidth: 1, tileHeight: 1 });
  assert.deepEqual([...page], [200, 60, 230, 255, 0, 0, 0, 0]);
});

test('tilesetNormalPage: a heightMap\'s slopes inside each tile, never leaning on the tile next to it', () => {
  // Two 4 × 4 tiles: the left one rises to the right (1 px a pixel, greyscale white = 255 px), the right one flat and high.
  const color = picture(8, 4, () => [0, 0, 0, 255]);
  const heightMap = picture(8, 4, (x) => (x < 4 ? [x, 0, 0, 255] : [100, 0, 0, 255]));
  const page = tilesetNormalPage({ color, heightMap, maxHeight: 255, width: 8, height: 4, tileWidth: 4, tileHeight: 4 });
  const at = (x, y) => [...page.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)];
  const [r, g, b, a] = at(1, 1);
  assert.ok(r < 128, `rising to the right leans left (r ${r})`);
  assert.equal(decodeNormalByte(g), 0, 'no slope along y');
  assert.ok(b < 255 && a === 255);
  assert.deepEqual(at(6, 2), [128, 128, 255, 255], 'the flat tile is flat');
  // The left tile's last column reads itself past the tile's edge: half a slope there, not the 96 px step to the right tile.
  const edge = decodeNormalByte(at(3, 1)[0]);
  const inside = decodeNormalByte(at(1, 1)[0]);
  assert.ok(edge > -0.6 && edge < 0, `the edge column leans no more than its own slope (${edge} vs ${inside})`);
});

test('tileNormalInCell: H turns x, V turns y, D swaps them (y down); the shaders\' byte formula agrees', () => {
  const out = [0, 0];
  assert.deepEqual(tileNormalInCell(0.5, 0.2, 0, out), [0.5, 0.2]);
  assert.deepEqual(tileNormalInCell(0.5, 0.2, 0x80000000 | 5, out), [-0.5, 0.2]);
  assert.deepEqual(tileNormalInCell(0.5, 0.2, 0x40000000 | 5, out), [0.5, -0.2]);
  assert.deepEqual(tileNormalInCell(0.5, 0.2, 0x20000000 | 5, out), [-0.2, -0.5]);
  // tilemapGidNormal's formula on the bytes (as unit floats), against the floats taken through tileNormalInCell.
  const shaderFormula = (r, g, raw) => {
    let x = r;
    let y = 1 - g;
    if ((raw & 0x40000000) !== 0) y = 1 - y;
    if ((raw & 0x80000000) !== 0) x = 1 - x;
    if ((raw & 0x20000000) !== 0) [x, y] = [y, x];
    return [x, 1 - y];
  };
  for (const raw of [0, 0x80000000, 0x40000000, 0x20000000, 0xa0000000, 0x60000000, 0xe0000000, 0xc0000000]) {
    const [r, g] = [0.8, 0.3];
    const [sx, sy] = shaderFormula(r, g, raw);
    const [nx, ny] = tileNormalInCell(r * 2 - 1, g * 2 - 1, raw, [0, 0]);
    assert.ok(Math.abs(sx * 2 - 1 - nx) < 1e-9 && Math.abs(sy * 2 - 1 - ny) < 1e-9, `flips ${raw.toString(16)}`);
  }
});

test('normalFragment wraps: its main kept, alpha under 0.5 writes nothing, the rest opaque; a shader it cannot wrap says so', () => {
  // N-699: the WGSL wrap runs on the CPU (wgslRun.mjs) over a layer's normalFragment whose alpha is an input; the GLSL
  // wrap, its twin, which WebGL cannot run here, by what it declares: the layer's main kept under another name, and one
  // main of the engine's.
  const glsl = '#version 300 es\nprecision highp float;\nin vec2 vWorld;\nout vec4 finalColor;\nvoid main() {\n  finalColor = vec4(0.5, 0.5, 1.0, 1.0);\n}\n';
  const wrapped = floorNormalFragmentGlsl(glsl, 'floor');
  const d = glslDeclarations(wrapped);
  assert.deepEqual([d.functions.weedFloorNormalMain, d.functions.main, d.out.finalColor, d.in.vWorld], ['void', 'void', 'vec4', 'vec2']);
  assert.equal(wrapped.split(/\bvoid\s+main\s*\(/).length - 1, 1, 'one main');
  assert.throws(() => floorNormalFragmentGlsl(`${glsl}out vec4 other;\n`, 'floor'), /layer "floor": shader\.normalFragment \(GLSL\)/);
  const wgsl = 'struct VertexOut {\n  @builtin(position) position: vec4<f32>,\n  @location(0) vAlpha: f32,\n}\n' +
    '@fragment\nfn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {\n  return vec4<f32>(0.5, 0.25, 1.0, in.vAlpha);\n}\n';
  const w = floorNormalFragmentWgsl(wgsl, 'floor');
  assert.deepEqual(wgslEntries(w).fragment, ['mainFrag'], 'one fragment entry, the engine\'s');
  assert.deepEqual(wgslEntry(w, 'mainFrag').inputs.vAlpha, { at: 0, type: 'f32' }, 'over the layer\'s inputs');
  // The layer's normal where it wrote alpha 0.5 or more, opaque; nothing under 0.5.
  assert.deepEqual(runWgsl(w, 'mainFrag', { vAlpha: 0.7 }), { out: [0.5, 0.25, 1, 1], discarded: false });
  assert.deepEqual(runWgsl(w, 'mainFrag', { vAlpha: 0.5 }).out, [0.5, 0.25, 1, 1]);
  assert.equal(runWgsl(w, 'mainFrag', { vAlpha: 0.4 }).discarded, true);
  assert.throws(() => floorNormalFragmentWgsl('fn other() {}', 'floor'), /shader\.normalFragment \(WGSL\)/);
});

test('floorNormalsStale: drawn once for a view, again when the camera, the size, the layers or their content change', () => {
  const c = createFloorNormalsCache();
  assert.equal(floorNormalsStale(c, 1, 0, 0, 0, 100, 50, 7, false), true);
  assert.equal(floorNormalsStale(c, 1, 0, 0, 0, 100, 50, 7, false), false);
  assert.equal(floorNormalsStale(c, 1, 1, 0, 0, 100, 50, 7, false), true, 'the camera moved');
  assert.equal(floorNormalsStale(c, 1, 1, 0, 0, 100, 50, 8, false), true, 'another layer shows');
  assert.equal(floorNormalsStale(c, 1, 1, 0, 0, 100, 50, 8, true), true, 'a layer changed');
  assert.equal(floorNormalsStale(c, 1, 1, 0, 0, 120, 50, 8, false), true, 'resized');
  c.drawn = false;
  assert.equal(floorNormalsStale(c, 1, 1, 0, 0, 120, 50, 8, false), true, 'lost');
});

test('floorBringsMaps: a tileset with a normal page, or a shader floor with a normalFragment', () => {
  assert.equal(floorBringsMaps({}, { layers: [] }), false);
  assert.equal(floorBringsMaps({ town: { tilesetTexture: {}, normalSource: null } }, null), false);
  assert.equal(floorBringsMaps({ town: { tilesetTexture: {}, normalSource: {} } }, null), true);
  assert.equal(floorBringsMaps(null, { layers: [null, { worldRect: { width: 1, height: 1 }, shaderNormalFragment: 'src' }] }), true);
  assert.equal(floorBringsMaps(null, { layers: [{ worldRect: null, shaderNormalFragment: 'src' }] }), false);
});

/** What of the relief a light pass declares: its floor normals' texture, the uniform uFloorRelief, its functions. */
function reliefOf(file, source) {
  if (file.endsWith('.wgsl')) {
    const members = wgslStruct(source, 'LightingUniforms');
    const fns = wgslReflect(source).functions.map((f) => f.name);
    return [wgslResources(source).uFloorNormals !== undefined, members.uFloorRelief !== undefined, fns.filter((n) => n.startsWith('floorRelief')).length];
  }
  const decl = glslDeclarations(source);
  return [decl.uniform.uFloorNormals !== undefined, decl.uniform.uFloorRelief !== undefined, Object.keys(decl.functions).filter((n) => n.startsWith('floorRelief')).length];
}

test('the light pass: without floor maps the same source as before, with them the relief\'s block (GLSL and WGSL)', () => {
  for (const file of ['lightingBasic.frag.glsl', 'lightingBasic.wgsl']) {
    const src = shader(file);
    for (const flags of [
      { faces: false, sunMap: false },
      { faces: true, sunMap: false },
      { faces: true, sunMap: true, lampMap: true, ids: true, walls: true, selfShadow: true },
    ]) {
      const before = lightingSource(src, flags);
      assert.equal(lightingSource(src, { ...flags, floorNormals: false }), before, `${file}: off is the old source`);
      assert.deepEqual(reliefOf(file, before), [false, false, 0], `${file}: no trace of the relief when off`);
      const on = lightingSource(src, { ...flags, floorNormals: true });
      if (!flags.faces) {
        assert.equal(on, before, `${file}: without the face map there is no relief`);
        continue;
      }
      const [normals, uniform, fns] = reliefOf(file, on);
      assert.ok(normals && uniform && fns >= 3, `${file}: its texture, uniform and functions`);
      assert.equal((on.match(/floorReliefLamp\(reliefTilt/g) || []).length, 2, `${file}: both lamp loops`);
      assert.equal((on.match(/floorReliefSun\(reliefTilt\)/g) || []).length, 1, `${file}: the sun once`);
      // N-699: kept pin: lightingSource's flags are text (#if blocks); a marker left over is text to look for.
      assert.doesNotMatch(on, /#if|#endif/, `${file}: every block cut`);
    }
  }
  // The WGSL struct: uFloorRelief last, after uWalls, as the JS uniforms are inserted.
  const wgsl = lightingSource(shader('lightingBasic.wgsl'), { faces: true, sunMap: true, lampMap: true, ids: true, walls: true, floorNormals: true });
  const members = Object.entries(wgslStruct(wgsl, 'LightingUniforms')).sort((a, b) => a[1].offset - b[1].offset).map(([name]) => name);
  assert.deepEqual(members.slice(-2), ['uWalls', 'uFloorRelief']);
});

test('the light pass\'s WebGPU program: the floor normal target at binding 10, only with the faces and floor maps', () => {
  const Gp = { from: (o) => o };
  const on = lightingGpuProgram(Gp, 'src', 'l', true, false, false, false, false, true);
  assert.equal(on.layout[2].uFloorNormals, 10);
  assert.ok(on.gpuLayout[2].some((e) => e.binding === 10 && e.texture.sampleType === 'unfilterable-float'));
  for (const off of [lightingGpuProgram(Gp, 'src', 'l', true), lightingGpuProgram(Gp, 'src', 'l', false, false, false, false, false, true)]) {
    assert.equal(off.layout[2].uFloorNormals, undefined);
    assert.ok(!off.gpuLayout[2].some((e) => e.binding === 10));
  }
});

test('the face map: with floor maps, what is lit as the floor writes its cover code; without, the same shaders', () => {
  const frag = shader('faceMap.frag.glsl');
  assert.equal(faceFragmentGlsl(frag, { gbuf: true, floorCover: false }), faceFragmentGlsl(frag, { gbuf: true }));
  const sprite = shader('instancedSprite.wgsl');
  assert.equal(faceMapWgsl(sprite, { gbuf: true, floorCover: false }), faceMapWgsl(sprite, { gbuf: true }));
  // A texel with no face (no words, or words that lie on the floor) writes the floor's cover code (green 1/255) with the
  // floor maps, nothing without; a face's texel the same either way. WebGPU's face entry, and WebGL's face map fragment
  // and the G-buffer's one pass (runGlsl, N-699).
  const engineSprite = readEngineShader('instancedSprite.wgsl');
  const engineFrag = readEngineShader('faceMap.frag.glsl');
  const glslTexel = (program) => (floorCover, word, oct) => runGlsl(program(floorCover), 'fragment', {
    vFaceOct: oct, vFaceZ: 2, vGbuf: [word, 0], vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vLocal: [0.5, 0.5], vRepeat: [0, 0, 0],
    vPlace: [0.5, 0.5], vNormalTurn: [1, 0, 1, 1],
  }, { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, 1])), uMaps: wgslTexture(4, 4, new Float32Array(64)) }, { pick: true }).out.finalColor;
  const programs = {
    WebGPU: (floorCover, word, oct) => spritePixelRun(faceMapWgsl(engineSprite, { gbuf: true, floorCover }), 'mainFragFace',
      { vFaceOct: oct, vFaceZ: 2, vGbuf: [word, 0, 0, 0] }).out,
    'WebGL face map': glslTexel((floorCover) => faceFragmentGlsl(engineFrag, { gbuf: true, floorCover })),
    'WebGL G-buffer': glslTexel((floorCover) => faceGbufFragment(engineFrag, { floorCover })),
  };
  const lying = 1 | (4 << 16); // a word of an entity's, its surface flat on the floor (GBUF_FLAGS 4)
  for (const [name, texel] of Object.entries(programs)) {
    for (const word of [0, lying, 1]) {
      const [plain, covered] = [texel(false, word, [0, 0]), texel(true, word, [0, 0])];
      assert.equal(plain[1], 0, `${name}, word ${word}: no cover code`);
      assert.deepEqual(covered, [plain[0], 1 / 255, plain[2], plain[3]].map(Math.fround), `${name}, word ${word}: the cover code`);
    }
    assert.deepEqual(texel(true, 0, [0.3, 0.6]), texel(false, 0, [0.3, 0.6]), `${name}: a face`);
  }
  assert.equal(shaderWithFlag('a\n// #if X\nb\n// #endif X\nc\n', 'X', false), 'a\nc\n');
});

test('shader.normalFragment: a shader floor\'s (worldRect and fragment), named or by paths', () => {
  const rect = { worldRect: { width: 10, height: 10 }, fragment: 'floor' };
  assertLookPasses('floor', false, LAYER_KIND.SPRITES, { ...rect, normalFragment: 'floorNormal' });
  assertLookPasses('floor', false, LAYER_KIND.SPRITES, { ...rect, normalFragment: { webgl: 'a.frag', webgpu: 'a.wgsl' } });
  assert.throws(() => assertLookPasses('floor', false, LAYER_KIND.SPRITES, { fragment: 'floor', normalFragment: 'n' }), /worldRect/);
  assert.throws(() => assertLookPasses('floor', false, LAYER_KIND.SPRITES, { ...rect, normalFragment: 4 }), /normalFragment is 4/);
});

/** A renderer worker as the pass reads it: its camera, its options and its draws. */
function fakeWorker() {
  const draws = [];
  const placed = [];
  return {
    draws,
    placed,
    _renderZoom: 1,
    _renderCameraX: 0,
    _renderCameraY: 0,
    _renderCameraRot: 0,
    lightingResolution: 0.5,
    _clearTransparent: [0, 0, 0, 0],
    _rtEmptyContainer: { empty: true },
    _rtRenderOpts: { container: null, target: null, transform: null, frame: null, clear: true, clearColor: null },
    lighting: { faceRtFrame: { x: 1, y: 1, width: 98, height: 48 } },
    _submitRender(o) {
      draws.push({ container: o.container, target: o.target, transform: o.transform, frame: o.frame });
      return true;
    },
    _placeWorldCamera(o, zoom, x, y) {
      placed.push([zoom, x, y]);
      o.position.set(-x * zoom, -y * zoom);
    },
  };
}

test('PixiFloorNormals: drawn when what it shows changes, not where the relief is gone; each layer placed as on the stage', () => {
  const w = fakeWorker();
  const pass = new PixiFloorNormals(w);
  pass.rt = { width: 100, height: 50 };
  pass.transform.a = pass.transform.d = 0.5;
  pass.transform.tx = pass.transform.ty = -1;
  const tilemap = new Container();
  const stage = new Container();
  stage.position.set(-30, -12);
  stage.scale.set(2, 2);
  const rect = new Container();
  assert.equal(pass.add(3, tilemap, stage), true);
  assert.equal(pass.add(4, rect, null), true);

  // Zoom 1 at half resolution: 2 px a texel, the relief whole.
  pass.writeStrength();
  assert.equal(pass.relief[0], 1);
  pass.render();
  assert.equal(w.draws.length, 1);
  assert.equal(w.draws[0].container, pass.root);
  assert.equal(w.draws[0].frame, w.lighting.faceRtFrame, 'inside the edge ring, as the face map');
  assert.equal(w.draws[0].transform, pass.transform);
  assert.deepEqual([tilemap.position.x, tilemap.position.y, tilemap.scale.x], [-30, -12, 2], 'the tilemap copies its container');
  assert.equal(w.placed.length, 1, 'the worldRect placed by the camera');
  assert.equal(w._rtRenderOpts.transform, null, 'the options left as found');

  pass.render();
  assert.equal(w.draws.length, 1, 'nothing changed: not drawn');
  pass.changed = true;
  pass.render();
  assert.equal(w.draws.length, 2, 'a layer changed');
  w._renderCameraX = 5;
  pass.render();
  assert.equal(w.draws.length, 3, 'the camera moved');

  // Far: 8 px a texel, the relief gone, nothing drawn.
  w._renderZoom = 0.25;
  pass.writeStrength();
  assert.equal(pass.relief[0], 0);
  pass.render();
  assert.equal(w.draws.length, 3);

  pass.remove(rect);
  assert.equal(pass.layers.length, 1);
  assert.equal(rect.parent, null);
  assert.equal(pass.changed, true);
});

test('PixiFloorNormals: no target, no strength (the light pass reads nothing)', () => {
  const pass = new PixiFloorNormals(fakeWorker());
  pass.writeStrength();
  assert.equal(pass.relief[0], 0);
  pass.render();
  assert.equal(pass.draws, 0);
});
