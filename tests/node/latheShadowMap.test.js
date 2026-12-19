// DX-LATHE: the lathe casters' mesh, rows and programs (src/render/latheShadowMap.js). The vertex math runs here through its
// JS twin (lathePoint), held to the volumes' own: a full lathe of constant radius lands where the 16-gon cylinder volume of
// that radius and height lands (a volume vertex as meshUvFill.vert.glsl places it and volumeMapVertex / volumeLampVertex
// land it), for the sun and for a lamp. What cannot run here (the shaders' text) is checked for the same terms.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LATHE_BINDING, LATHE_LAMP_FRAGMENT, LATHE_MESH_INDICES, LATHE_MESH_VERTICES, LATHE_POSE_ANCHOR_X, LATHE_POSE_ANCHOR_Y,
  LATHE_POSE_FLOATS, LATHE_POSE_HEIGHT, LATHE_POSE_SCALE_X, LATHE_POSE_SCALE_Y, LATHE_POSE_X, LATHE_POSE_Y, LATHE_POSE_Z,
  LATHE_SEGMENTS, LATHE_SUN_FRAGMENT, compactLatheRows, latheLampVertex, latheLampWgsl, latheMesh, lathePoint,
  latheSunVertex, latheSunWgsl,
} from '../../src/render/latheShadowMap.js';
import { LATHE_PROFILE_FLOATS, LATHE_RINGS, measureLatheProfile } from '../../src/render/latheProfile.js';
import { measureStandingBase } from '../../src/render/frameBase.js';
import { PixiLampMap } from '../../src/render/pixi/lampMap.js';
import { PixiLatheCasters } from '../../src/render/pixi/latheCasters.js';
import { VOLUME_MAP_FRAGMENT, sunMapTerms, volumeShiftFromTerms } from '../../src/render/sunShadowMap.js';
import { VOLUME_LAMP_FRAGMENT } from '../../src/render/volumeShadowMap.js';
import {
  CASTER_WAY_LATHE, CASTER_WAY_LATHE_ALPHA, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SET, GPU_KEYED_CASTER_FLOATS,
  GPU_KEYED_STAMP_FLOATS, PIECE_CAST_LAYER0, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { sunShadowGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { CAST_KIND } from '../../src/components/shadowCaster.js';
import { lampLanding } from '../reference/lightMapsJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

const G = 0.5; // floorScaleY
const HS = 0.75; // heightScaleY
const TERMS = Float64Array.of(1 / G, HS);

/** A post 8 px wide (r 4) and 30 rows tall (40 px of height) in a 16 x 34 frame, columns 4..11 and rows 2..31. */
const POST_W = 16;
const POST_H = 34;
function postProfile() {
  const opaque = (i, j) => i >= 4 && i <= 11 && j >= 2 && j <= 31;
  const profiles = new Float32Array(2 * LATHE_PROFILE_FLOATS);
  // Its profile in row 1 (its texture id).
  measureLatheProfile(opaque, POST_W, POST_H, measureStandingBase(opaque, POST_W, POST_H), profiles, LATHE_PROFILE_FLOATS);
  return profiles;
}

/** A lathe's pose (LATHE_POSE_*): the post at (300, 200). */
function pose(overrides = {}) {
  const v = { x: 300, y: 200, z: 0, sx: 1, sy: 1, ax: 0.5, ay: 0.9, height: 1, ...overrides };
  const out = new Float64Array(LATHE_POSE_FLOATS);
  out[LATHE_POSE_X] = v.x;
  out[LATHE_POSE_Y] = v.y;
  out[LATHE_POSE_Z] = v.z;
  out[LATHE_POSE_SCALE_X] = v.sx;
  out[LATHE_POSE_SCALE_Y] = v.sy;
  out[LATHE_POSE_ANCHOR_X] = v.ax;
  out[LATHE_POSE_ANCHOR_Y] = v.ay;
  out[LATHE_POSE_HEIGHT] = v.height;
  return out;
}

/** The unit lathe's vertex v (latheMesh) of `p`, placed: floor x, floor y, height, picture x, y (null: none). */
function place(p, profiles, vertices, v, at = LATHE_PROFILE_FLOATS) {
  const out = new Float64Array(5);
  const on = lathePoint(p, profiles, at, POST_W, POST_H, vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2], TERMS, out);
  return on ? out : null;
}

/**
 * A volume's vertex in the sun's map, as meshUvFill.vert.glsl places it (its floor offset, y drawn floorScaleY tall, plus
 * its height U in screen px times the map's shift) and volumeMapVertex keeps its height (U / heightScaleY): screen x, y.
 */
function volumeSunLanding(ex, ey, lx, ly, z, terms) {
  const shift = volumeShiftFromTerms(terms, HS, G, new Float64Array(2));
  const u = z * HS;
  return [ex + lx + u * shift[0], ey + ly * G + u * shift[1]];
}

test('the unit lathe: every ring\'s segments and the cap\'s centre, two triangles a band\'s segment, a fan on top', () => {
  const { vertices, indices } = latheMesh();
  assert.equal(LATHE_MESH_VERTICES, LATHE_RINGS * LATHE_SEGMENTS + 1);
  assert.equal(vertices.length, LATHE_MESH_VERTICES * 3);
  assert.equal(indices.length, LATHE_MESH_INDICES);
  assert.equal(LATHE_MESH_INDICES, (2 * (LATHE_RINGS - 1) + 1) * LATHE_SEGMENTS * 3);
  for (let v = 0; v < LATHE_MESH_VERTICES - 1; v++) {
    close(vertices[v * 3 + 1] ** 2 + vertices[v * 3 + 2] ** 2, 1, 1e-6);
    assert.equal(vertices[v * 3], Math.floor(v / LATHE_SEGMENTS));
  }
  // The cap's centre: the top ring, on the axis.
  assert.deepEqual(Array.from(vertices.subarray(-3)), [LATHE_RINGS - 1, 0, 0]);
  assert.ok(indices.every((i) => i < LATHE_MESH_VERTICES));
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = indices.subarray(t, t + 3);
    assert.ok(a !== b && b !== c && a !== c);
    const rings = [a, b, c].map((v) => vertices[v * 3]);
    assert.ok(Math.max(...rings) - Math.min(...rings) <= 1);
  }
});

test('a lathe of constant radius is the 16-gon cylinder on its axis, its rings from the floor to its height', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  // anchorY 0.9: the axis on the anchor's floor point (300, 200 / G).
  for (let v = 0; v < LATHE_MESH_VERTICES - 1; v++) {
    const p = place(pose(), profiles, vertices, v);
    const k = vertices[v * 3];
    close(p[0], 300 + 4 * vertices[v * 3 + 1]);
    close(p[1], 200 / G + 4 * vertices[v * 3 + 2]);
    close(p[2], (k / (LATHE_RINGS - 1)) * 40);
  }
  // At anchorY 1 it stands as the card does: its axis the base's depth radius north of the lowest row (2 rows over the
  // anchor's), scale and z applied.
  const base = measureStandingBase((i, j) => i >= 4 && i <= 11 && j >= 2 && j <= 31, POST_W, POST_H);
  const top = place(pose({ ay: 1, sx: -2, sy: 2, z: 15, height: 0.5 }), profiles, vertices, LATHE_MESH_VERTICES - 1);
  close(top[0], 300 + (8 - 0.5 * POST_W) * -2);
  close(top[1], (200 + (32 - POST_H) * 2) / G - base.ry * 2, 1e-3);
  close(top[2], 30 * 2 / HS * 0.5 + 15);
  // No height scale, an empty profile, or one past the profiles: it casts nothing.
  assert.equal(place(pose({ height: 0 }), profiles, vertices, 0), null);
  assert.equal(place(pose(), profiles, vertices, 0, 0), null);
  assert.equal(place(pose(), profiles, vertices, 0, 2 * LATHE_PROFILE_FLOATS), null);
});

test('the sun: a full lathe of constant radius lands where the 16-gon cylinder volume of its radius and height lands', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  for (const towards of [[0.3, 0.4, 0.8], [-0.7, 0.2, 0.3], [0.05, -0.6, 0.5]]) {
    const terms = sunMapTerms(towards, new Float64Array(6));
    for (let j = 0; j < LATHE_SEGMENTS; j++) {
      const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
      const [lx, ly] = [4 * Math.cos(a), 4 * Math.sin(a)];
      const bottom = volumeSunLanding(300, 200, lx, ly, 0, terms);
      const roof = volumeSunLanding(300, 200, lx, ly, 40, terms);
      for (let k = 0; k < LATHE_RINGS; k++) {
        const p = place(pose(), profiles, vertices, k * LATHE_SEGMENTS + j);
        // latheSunVertex: along the sun's ray to the floor (uSunK.xy, the terms' kx, ky), drawn where the floor there is.
        const land = [p[0] - p[2] * terms[0], (p[1] - p[2] * terms[1]) * G];
        const t = k / (LATHE_RINGS - 1);
        close(land[0], bottom[0] + t * (roof[0] - bottom[0]), 1e-3);
        close(land[1], bottom[1] + t * (roof[1] - bottom[1]), 1e-3);
      }
    }
  }
});

test('a lamp: a full lathe of constant radius lands where the 16-gon cylinder volume lands along the lamp\'s rays', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  // A lamp 80 px high, 60 px west and 30 floor px north of the post.
  const lamp = { x: 240, y: 200 / G - 30, e: 80 };
  const w = (z) => Math.max((lamp.e - z) / lamp.e, 1 / 64);
  for (let j = 0; j < LATHE_SEGMENTS; j++) {
    const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
    const floor = [300 + 4 * Math.cos(a), (200 + 4 * Math.sin(a) * G) / G];
    for (let k = 0; k < LATHE_RINGS; k++) {
      const p = place(pose(), profiles, vertices, k * LATHE_SEGMENTS + j);
      close(p[0], floor[0]);
      close(p[1], floor[1]);
      // latheLampVertex's landing, the volumes' (volumeLampVertex), and the light maps' reference below the lamp.
      const lathe = [lamp.x + (p[0] - lamp.x) / w(p[2]), lamp.y + (p[1] - lamp.y) / w(p[2])];
      const reference = lampLanding(floor[0], floor[1], p[2], lamp.x, lamp.y, lamp.e, new Float64Array(2));
      close(lathe[0], reference[0], 1e-3);
      close(lathe[1], reference[1], 1e-3);
    }
  }
});

test('the alpha cut: a lathe vertex reads the picture where the camera draws it', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  // The post's anchor on its base's centre: the base's front (r = 4 floor px) is drawn 2 rows under it, on the lowest row.
  const ay = 30 / POST_H;
  const front = place(pose({ ay }), profiles, vertices, 4); // ring 0, segment 4: sin 1, towards the camera
  close(front[3], 8);
  close(front[4], 32, 1e-3);
  for (let k = 0; k < LATHE_RINGS; k++) {
    const side = place(pose({ ay }), profiles, vertices, k * LATHE_SEGMENTS);
    close(side[3], 12);
    close(side[4], 30 - (k / (LATHE_RINGS - 1)) * 30, 1e-3);
  }
  // A caster's height scale stretches the lathe, not where it reads the picture; mirrored, its east side reads the
  // picture's west edge.
  const tall = place(pose({ ay, height: 2 }), profiles, vertices, 9 * LATHE_SEGMENTS);
  const plain = place(pose({ ay }), profiles, vertices, 9 * LATHE_SEGMENTS);
  close(tall[2], 2 * plain[2]);
  close(tall[4], plain[4]);
  const mirrored = place(pose({ ay, sx: -1 }), profiles, vertices, 9 * LATHE_SEGMENTS);
  close(mirrored[0], 304);
  close(mirrored[3], 4);
});

test('compactLatheRows: the rows whose record says LATHE for the light, whole, and how many when out is short', () => {
  assert.equal(CAST_KIND.LATHE, CASTER_WAY_LATHE);
  const ways = new Uint32Array(8 * CASTER_WAY_RECORD_WORDS);
  const record = (key, sun, lamp, flags = 0) => {
    ways[key * CASTER_WAY_RECORD_WORDS] = (CASTER_WAY_SET | flags | sun | (lamp << 3)) >>> 0;
  };
  record(1, CASTER_WAY_LATHE, 0, CASTER_WAY_LATHE_ALPHA); // the sun's lathe, the lamps' sheet way
  record(2, 1, CASTER_WAY_LATHE); // a card for the sun, a lathe for the lamps
  record(3, CASTER_WAY_LATHE, CASTER_WAY_LATHE);
  ways[4 * CASTER_WAY_RECORD_WORDS] = CASTER_WAY_LATHE; // not set: the default way
  for (const [F, light] of [[GPU_KEYED_CASTER_FLOATS, 0], [GPU_KEYED_STAMP_FLOATS, 1]]) {
    const keys = [0, 1, 2, 3, 4, 3, 9];
    const src = new Float32Array(keys.length * F);
    keys.forEach((key, r) => {
      for (let f = 0; f < F; f++) src[r * F + f] = r * 100 + f;
      src[r * F + 2] = key;
      src[r * F + 3] = 0;
    });
    // Row 5 is a piece's cast code: no lathe, whatever its record says.
    src[5 * F + 3] = frameWordFloat(PIECE_CAST_LAYER0 + 1);
    const out = new Float32Array(8 * F);
    const n = compactLatheRows(src, keys.length, F, ways, light, out);
    const expected = light === 0 ? [1, 3] : [2, 3];
    assert.equal(n, expected.length);
    expected.forEach((r, k) => assert.deepEqual(Array.from(out.subarray(k * F, (k + 1) * F)), Array.from(src.subarray(r * F, (r + 1) * F))));
    // A short out: the count, the rows that fit.
    const short = new Float32Array(F);
    assert.equal(compactLatheRows(src, keys.length, F, ways, light, short), expected.length);
    assert.deepEqual(Array.from(short), Array.from(src.subarray(expected[0] * F, (expected[0] + 1) * F)));
  }
});

const SHADOW_VERT = `#version 300 es\nprecision highp float;\n${readEngineShader('instancedSpriteShadow.vert.glsl')}`;
const SHADOW_WGSL = readEngineShader('instancedSpriteShadow.wgsl');
const SUN_GLSL = latheSunVertex(spriteIndexedVertex(SHADOW_VERT, { shadow: true, casterRows: true }));
const LAMP_GLSL = latheLampVertex(spriteIndexedVertex(SHADOW_VERT, { shadow: true, casterRows: true, light: true }));
const SUN_WGSL = latheSunWgsl(spriteIndexedWgsl(SHADOW_WGSL, { shadow: true, casterRows: true }));
const LAMP_WGSL = latheLampWgsl(spriteIndexedWgsl(SHADOW_WGSL, { shadow: true, casterRows: true, light: true }));

test('four programs: the cards\' keyed head, the unit lathe\'s vertex, the volumes\' fragments after the alpha cut', () => {
  // WebGL: the volumes' fragment, its own body whole, the cut first (the sun's) or after the derivatives (a lamp's).
  const sunBody = VOLUME_MAP_FRAGMENT.slice(VOLUME_MAP_FRAGMENT.indexOf('void main() {\n') + 14);
  assert.ok(LATHE_SUN_FRAGMENT.endsWith(sunBody));
  assert.ok(LATHE_SUN_FRAGMENT.includes('void main() {\n  if (latheCutClear()) discard;\n'));
  const lampBody = VOLUME_LAMP_FRAGMENT.slice(VOLUME_LAMP_FRAGMENT.indexOf('  vec2 tuv = vTileUvW.xy / vTileUvW.z;\n'));
  assert.ok(LATHE_LAMP_FRAGMENT.endsWith(lampBody));
  assert.ok(LATHE_LAMP_FRAGMENT.includes('  vec3 dqy = dFdy(vLampP);\n  if (latheCutClear()) discard;\n'));
  // Each vertex shader writes every varying its fragment reads, with the same interpolation; the card's quad is gone.
  for (const [vert, frag] of [[SUN_GLSL, LATHE_SUN_FRAGMENT], [LAMP_GLSL, LATHE_LAMP_FRAGMENT]]) {
    for (const [, qual, type, name] of frag.matchAll(/^(flat )?in (\w+) (\w+);$/gm)) {
      assert.ok(vert.includes(`${qual || ''}out ${type} ${name};`), `${name} is passed on`);
    }
    assert.ok(vert.includes('in vec3 aLatheVertex;') && !vert.includes('in vec2 aQuad;'));
    // The keyed head: the statics and the record by key, the frame's texture table.
    assert.ok(vert.includes('uniform highp usampler2D uStatics;') && vert.includes('uvec4 weedW = texelFetch(uCasterWays'));
    assert.ok(vert.includes(`(weedW.x & ${CASTER_WAY_LATHE_ALPHA}u) != 0u`));
    assert.equal(vert.split('void main() {').length, 2);
  }
  assert.ok(SUN_GLSL.includes(`if (sunKind != ${CASTER_WAY_LATHE}) {`));
  assert.ok(LAMP_GLSL.includes(`lampKind != ${CASTER_WAY_LATHE} || uTileWorld.z > 0.5`));
  // WebGPU: the volumes' map fragments with the cut first, one helper of each, the cut's outputs in the struct.
  assert.ok(SUN_WGSL.includes('fn mainFragMap(in: VertexOut) -> @location(0) vec4<f32> {\n  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n'));
  assert.ok(LAMP_WGSL.includes('  let texel = lampVolumeTexel(in);\n  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n'));
  for (const wgsl of [SUN_WGSL, LAMP_WGSL]) {
    for (const fn of ['weedMapTexel', 'casterEntityId', 'lathePoint', 'latheCutClear', 'clipOff', 'mainVert']) {
      assert.equal(wgsl.split(`fn ${fn}(`).length, 2, fn);
    }
    assert.ok(wgsl.includes('@location(0) aLatheVertex: vec3<f32>,') && !wgsl.includes('@location(0) aQuad'));
    assert.ok(wgsl.includes('@location(10) vCutQ: vec2<f32>,'));
    assert.ok(!/weed:latheStubEnd|aVert[0-3]|vMeshUV|uPoseTable/.test(wgsl), 'nothing of the stub the fragments were cut from');
    // Every location of the outputs once, under WebGPU's 16.
    const locations = [...wgsl.slice(wgsl.indexOf('struct VertexOut {'), wgsl.indexOf('}', wgsl.indexOf('struct VertexOut {'))).matchAll(/@location\((\d+)\)/g)].map((m) => Number(m[1]));
    assert.equal(new Set(locations).size, locations.length);
    assert.ok(Math.max(...locations) < 16);
  }
  assert.ok(LAMP_WGSL.includes('fn lampVolumeT(') && LAMP_WGSL.includes('@location(13) vLampP: vec3<f32>,'));
});

test('the shaders place a vertex by lathePoint\'s terms (its twin), and land it as the volumes do', () => {
  for (const s of [SUN_GLSL, LAMP_GLSL, SUN_WGSL, LAMP_WGSL]) {
    // N-530's foot, the ring's rows over the lowest row, its height plus the row's z, the cut's picture point.
    assert.ok(s.includes('abs(anchor.y - 1.0) >= 1e-3'));
    assert.ok(s.includes('(head.x - 1.0) * (head.y - head.z) * abs(scale.y)'));
    assert.ok(s.includes('(head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y)'));
    assert.ok(s.includes('ring.y * abs(scale.x) *'));
    assert.ok(/rise \/ (uniforms\.)?uSunK\.w \* heightScale \+ z/.test(s));
    assert.ok(/p\.y \/ invG - xy\.y - rise\) \/ scale/.test(s));
    // The caster's values from the cards' head: its frame, pose, z, height scale, statics.
    assert.ok(/lathePoint\(tid, aLatheVertex, aInstXY, aInstShadow\.w, height, aInstScale, aInstAnchor, aInstSize/.test(s));
  }
  // The sun: (x, y) - z (kx, ky); a lamp: L + (P - L) / w, w = (E - z) / E at least 1 / 64, its clip z the volumes'.
  for (const s of [SUN_GLSL, SUN_WGSL]) assert.ok(/land = lp(\.p)?\.xy - lp(\.p)?\.z \* (uniforms\.)?uSunK\.xy;/.test(s));
  for (const s of [LAMP_GLSL, LAMP_WGSL]) {
    assert.ok(/land = lamp\.xy \+ \(lp(\.p)?\.xy - lamp\.xy\) \/ w;/.test(s));
    assert.ok(s.includes('0.015625'));
  }
  assert.ok(LAMP_GLSL.includes('(65.0 * w - 2.0) / 63.0') && LAMP_WGSL.includes('(64.0 * w - 1.0) / 63.0'));
});

test('the WebGPU programs bind the keyed rows\' statics, the profiles at LATHE_BINDING, and a lamp\'s tiles', () => {
  const made = [];
  const GpuProgram = { from: (o) => { made.push(o); return o; } };
  sunShadowGpuProgram(GpuProgram, SUN_WGSL, 'mainFragMap', 'sun-map-lathes', { statics: true, lathe: true });
  sunShadowGpuProgram(GpuProgram, LAMP_WGSL, 'mainFragLamp', 'lamp-map-lathes', { statics: true, lampTiles: true, lathe: true });
  for (const p of made) {
    assert.equal(p.layout[2].uLathe, LATHE_BINDING);
    // Every group-2 binding a program declares is in its layout, and the other way round.
    const declared = [...p.vertex.source.matchAll(/@group\(2\) @binding\((\d+)\)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
    assert.deepEqual(declared, p.gpuLayout[2].map((b) => b.binding).sort((a, b) => a - b));
  }
  assert.equal(made[1].layout[2].uLampTiles, 6);
});

// The tiles' texture is made again when it must hold more lamps, the old one destroyed: every program that binds it moves to
// the new one first (lampMap.js _pointTilePrograms), the lathes' included.
test('the lamp program of the lathes follows the tiles texture to the one that replaces it', () => {
  const worker = {
    _useWebGpu: true,
    _engineShaders: { shadowWgsl: readEngineShader('instancedSpriteShadow.wgsl') },
    pixiApp: { renderer: null },
    // WebGPU before its device: the texels do not go up (the worker's gpuRecording.uploadRgba32Float).
    gpuRecording: { uploadRgba32Float: () => false },
    assets: { latheSourceOrEmpty: () => null },
    entitiesBatch: { keyed: true, makeKeyedRowsShader: (program, resources) => ({ resources }) },
    shadowMaps: null,
  };
  worker.latheCasters = new PixiLatheCasters(worker);
  worker.lampMap = new PixiLampMap(worker);
  worker.lampMap.uniforms = {};
  worker.lampMap._uploadTiles();
  const first = worker.lampMap.tileSource;
  const { shader } = worker.latheCasters._passFor(1, { resources: {}, geometry: () => ({ attributes: {} }) });
  assert.equal(shader.resources.uLampTiles, first);
  worker.lampMap.tileData = new Float32Array(worker.lampMap.tileData.length * 8);
  worker.lampMap._uploadTiles();
  assert.notEqual(worker.lampMap.tileSource, first, 'a wider texture');
  assert.ok(first.destroyed, 'the old one destroyed');
  assert.equal(shader.resources.uLampTiles, worker.lampMap.tileSource);
});
