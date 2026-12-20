// DX-LATHE: the lathe casters' mesh, rows and programs (src/render/latheShadowMap.js). The vertex math runs here through its
// JS twin (lathePoint), held to the volumes' own: a full lathe of constant radius lands where the 16-gon cylinder volume of
// that radius and height lands (a volume vertex as meshUvFill.vert.glsl places it and volumeMapVertex / volumeLampVertex
// land it), for the sun and for a lamp. N-699: the WGSL programs run on the CPU (tests/helpers/wgslRun.mjs) and the GLSL
// ones too, mains included (tests/helpers/glslAsWgsl.mjs runGlsl), against lathePoint and the volumes' landings.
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
import { LAMP_MAP_MAX_STRETCH } from '../../src/render/lampShadowMap.js';
import { SUN_MAP_ZMAX, VOLUME_MAP_FRAGMENT, sunMapTerms, volumeShiftFromTerms } from '../../src/render/sunShadowMap.js';
import { VOLUME_LAMP_FRAGMENT } from '../../src/render/volumeShadowMap.js';
import {
  CASTER_WAY_LATHE, CASTER_WAY_LATHE_ALPHA, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SET, GPU_KEYED_CASTER_FLOATS,
  GPU_KEYED_STAMP_FLOATS, PIECE_CAST_LAYER0, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { sunShadowGpuProgram } from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { CAST_KIND } from '../../src/components/shadowCaster.js';
import { glslAsWgsl, glslFunction, runGlsl } from '../helpers/glslAsWgsl.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { IDENTITY, MATRICES, f32Bits, wgslCall } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslEntry, wgslPart, wgslReflect, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { lampLanding, lampPanoUv } from '../reference/lightMapsJs.mjs';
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

/** A spire in the post's frame: 1 px wide down to row 16, from there a px wider each side every 2 rows, 16 px at its
 * lowest (its rings 1 to 8 each a radius of its own: an even ring that read its odd neighbour's would show); row 1. */
function spireProfile() {
  const opaque = (i, j) => j >= 2 && j <= 31 && Math.abs(i + 0.5 - POST_W / 2) <= Math.max(0.5, 8 - (31 - j) / 2);
  const profiles = new Float32Array(2 * LATHE_PROFILE_FLOATS);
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
  // WebGL: the volumes' fragment, its main whole, the cut first (the sun's) or after the derivatives (a lamp's).
  const cutAfter = (source, line) => glslFunction(source, 'main').replace(line, `${line}  if (latheCutClear()) discard;\n`);
  assert.equal(glslFunction(LATHE_SUN_FRAGMENT, 'main'), cutAfter(VOLUME_MAP_FRAGMENT, 'void main() {\n'));
  assert.equal(glslFunction(LATHE_LAMP_FRAGMENT, 'main'), cutAfter(VOLUME_LAMP_FRAGMENT, '  vec3 dqy = dFdy(vLampP);\n'));
  // Each vertex shader writes every varying its fragment reads, with the same interpolation; the card's quad is gone.
  for (const [vert, frag] of [[SUN_GLSL, LATHE_SUN_FRAGMENT], [LAMP_GLSL, LATHE_LAMP_FRAGMENT]]) {
    const v = glslDeclarations(vert);
    const f = glslDeclarations(frag);
    assert.ok(Object.keys(f.in).length > 4);
    for (const [name, type] of Object.entries(f.in)) {
      assert.equal(v.out[name], type, `${name} is passed on`);
      assert.equal(v.flat.has(name), f.flat.has(name), `${name}'s interpolation`);
    }
    assert.equal(v.in.aLatheVertex, 'vec3');
    assert.equal(v.in.aQuad, undefined);
    // The keyed head: the statics and the record by key.
    assert.deepEqual([v.uniform.uStatics, v.uniform.uCasterWays], ['usampler2D', 'usampler2D']);
    assert.ok(glslFunction(vert, 'lathePoint'));
    assert.equal(vert.split('void main() {').length, 2);
  }
  // WebGPU: one helper of each, the unit lathe's vertex in, the cut's outputs in the struct under WebGPU's 16 locations,
  // nothing of the stub the fragments were cut from.
  for (const wgsl of [SUN_WGSL, LAMP_WGSL]) {
    const names = wgslReflect(wgsl).functions.map((f) => f.name);
    for (const fn of ['weedMapTexel', 'casterEntityId', 'lathePoint', 'latheCutClear', 'clipOff', 'mainVert']) {
      assert.equal(names.filter((n) => n === fn).length, 1, fn);
    }
    const { inputs } = wgslEntry(wgsl, 'mainVert');
    assert.deepEqual(inputs.aLatheVertex, { at: 0, type: 'vec3<f32>' });
    assert.deepEqual(['aQuad', 'aVert0', 'aVert1', 'aVert2', 'aVert3'].filter((name) => name in inputs), [], 'no quad, no mesh vertex');
    const varyings = wgslStruct(wgsl, 'VertexOut');
    assert.equal(varyings.vMeshUV, undefined);
    assert.equal(wgslResources(wgsl).uPoseTable, undefined);
    const locations = Object.values(wgslEntry(wgsl, 'mainVert').outputs).map((o) => o.at).filter((at) => typeof at === 'number');
    assert.equal(locations.length, Object.keys(varyings).length - 1, 'every output but the position at a location');
    assert.equal(new Set(locations).size, locations.length);
    assert.ok(Math.max(...locations) < 16);
    assert.equal(wgslEntry(wgsl, 'mainVert').outputs.vCutQ.at, 10);
  }
  assert.ok(wgslReflect(LAMP_WGSL).functions.some((f) => f.name === 'lampVolumeT'));
  assert.deepEqual(wgslEntry(LAMP_WGSL, 'mainVert').outputs.vLampP, { at: 13, type: 'vec3<f32>' });
  // N-699: kept pin: a lamp's cut comes after its point's derivatives (dpdx, dpdy need every pixel of the quad running), a
  // GPU's rule the CPU's run cannot see; the sun's cut runs below.
  assert.ok(LAMP_WGSL.includes('  let texel = lampVolumeTexel(in);\n  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n'));
});

/** A program's lathePoint (a GLSL one through glslAsWgsl) as a run: [on, p.x, p.y, p.z] and [pic.x, pic.y]. */
function lathePointRun(source, wgsl) {
  const module = wgsl
    ? wgslPart(source, ['LATHE_TEXELS', 'uLathe', 'ShadowUniforms', 'uniforms', 'latheTexel', 'LathePoint', 'lathePoint'])
    : glslAsWgsl(source, {
      functions: ['latheTexel', 'lathePoint'], consts: ['LATHE_TEXELS'], globals: ['uGroundInvScaleY', 'uSunK'],
      given: `@group(2) @binding(${LATHE_BINDING}) var uLathe: texture_2d<f32>;`,
    });
  const uniforms = { uGroundInvScaleY: 1 / G, uSunK: [0, 0, 0, HS] };
  const prelude = wgsl
    ? 'let o = lathePoint(tid, v, xy, z, h, scale, anchor, size);'
    : `uGroundInvScaleY = ${1 / G}; uSunK = vec4<f32>(0.0, 0.0, 0.0, ${HS}); let on = lathePoint(tid, v, xy, z, h, scale, anchor, size);`;
  const [p, pic, on] = wgsl ? ['o.p', 'o.pic', 'o.on'] : ['lathePoint_p', 'lathePoint_pic', 'on'];
  return (P, vertex, tid, profiles) => {
    const args = {
      tid: { i32: tid }, v: vertex, xy: [P[LATHE_POSE_X], P[LATHE_POSE_Y]], z: P[LATHE_POSE_Z], h: P[LATHE_POSE_HEIGHT],
      scale: [P[LATHE_POSE_SCALE_X], P[LATHE_POSE_SCALE_Y]], anchor: [P[LATHE_POSE_ANCHOR_X], P[LATHE_POSE_ANCHOR_Y]], size: [POST_W, POST_H],
    };
    const resources = { uLathe: wgslTexture(LATHE_PROFILE_FLOATS / 4, 2, profiles), ...(wgsl ? { uniforms } : {}) };
    const point = wgslCall(module, `vec4<f32>(select(0.0, 1.0, ${on}), ${p})`, args, { prelude, resources });
    return point[0] ? [...point, ...wgslCall(module, `vec4<f32>(${pic}, 0.0, 0.0)`, args, { prelude, resources }).slice(0, 2)] : point.slice(0, 1);
  };
}

test('the shaders\' lathePoint is its twin: the same point and picture point, GLSL and WGSL, and none where it casts none', () => {
  const profiles = spireProfile();
  const { vertices } = latheMesh();
  const vertex = (v) => Array.from(vertices.subarray(v * 3, v * 3 + 3));
  const twin = (P, v, at) => {
    const out = new Float64Array(5);
    return lathePoint(P, profiles, at, POST_W, POST_H, ...vertex(v), TERMS, out) ? [1, ...out] : [0];
  };
  // On its axis, standing as the card does (anchorY 1: N-530's foot), mirrored and stretched; the cap's centre.
  const poses = [pose(), pose({ ay: 1, sx: -2, sy: 2, z: 15, height: 0.5 }), pose({ ay: 30 / POST_H, sx: -1, height: 2 })];
  for (const [form, source] of Object.entries({ SUN_GLSL, LAMP_GLSL, SUN_WGSL, LAMP_WGSL })) {
    const run = lathePointRun(source, form.endsWith('WGSL'));
    for (const [k, P] of poses.entries()) {
      for (const v of [0, 4, 2 * LATHE_SEGMENTS + 5, 3 * LATHE_SEGMENTS + 3, 9 * LATHE_SEGMENTS + 3, LATHE_MESH_VERTICES - 1]) {
        const got = run(P, vertex(v), 1, profiles);
        const want = twin(P, v, LATHE_PROFILE_FLOATS);
        assert.equal(got.length, 6, `${form}, pose ${k}, vertex ${v}: on`);
        want.forEach((x, i) => close(got[i], x, 1e-3 * Math.max(1, Math.abs(x))));
      }
    }
    // No height scale, an empty profile (row 0), or one past the profiles: no point.
    assert.deepEqual(run(pose({ height: 0 }), vertex(4), 1, profiles), [0], `${form}: no height`);
    assert.deepEqual(run(pose(), vertex(4), 0, profiles), [0], `${form}: an empty profile`);
    assert.deepEqual(run(pose(), vertex(4), 2, profiles), [0], `${form}: past the profiles`);
  }
});

const OFF = [2, 2, 0, 1]; // clipOff's position
/** The post's frame's trim (its top left and size, untrimmed px). */
const TRIM = [2, 1, 12, 32];

/**
 * A lathe row of the post through a program's vertex, WGSL's mainVert or a GLSL main (runGlsl: the statics and the record
 * textures, its outputs under the WGSL's names): its statics, its record (sun way, lamp way, cut), a lamp.
 */
function latheRowRun(source, { lathe = true, cut = true, light = null, tileWorld = 0, z = 0 } = {}) {
  const profiles = postProfile();
  const frame = (w, h, trim = [0, 0, w, h]) => [w, h, 0, 0, 1, 1, trim[0], trim[1], trim[2], trim[3], 0, 0];
  const statics = [f32Bits(1), f32Bits(1), f32Bits(0.5), f32Bits(0.9), 0, 0, f32Bits(1), 0, 0, 0, 0, 0];
  const kind = lathe ? CASTER_WAY_LATHE : 1;
  const ways = [(0x80000000 | kind | (kind << 3) | (cut ? CASTER_WAY_LATHE_ALPHA : 0)) >>> 0, 0, 0, 0];
  const resources = {
    uTexLut: wgslTexture(6, 1, new Float32Array([...frame(64, 64), ...frame(POST_W, POST_H, TRIM)])),
    uLathe: wgslTexture(LATHE_PROFILE_FLOATS / 4, 2, profiles),
    uStatics: new Uint32Array(statics), uCasterWays: new Uint32Array(ways), uAnimClips: new Uint32Array(4),
    uniforms: { uTileWorld: [0, 0, tileWorld, 0], uCam: [0, 0, 1, 0], uGroundInvScaleY: 1 / G, uSunK: light?.sunK ?? [0, 0, 0, HS] },
    ...MATRICES,
  };
  if (light?.lamp) resources.uLampTiles = wgslTexture(1, 2, new Float32Array([...light.lamp, ...light.rect]));
  const inputs = {
    aLatheVertex: [0, 0, 0], aInstXY: [300, 200], aInstSlot: 0, aInstFrame: 0, aInstShadow: [1, 0, 0, z],
    ...(light?.lamp ? { aInstLight: [0, 0, light.tile ?? 1, 0] } : {}),
  };
  if (source.includes('@vertex')) return (vertex) => runWgsl(source, 'mainVert', { ...inputs, aLatheVertex: vertex }, resources).out;
  const glsl = {
    ...resources, ...resources.uniforms, uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY, uTransformMatrix: IDENTITY,
    uStatics: wgslTexture(3, 1, resources.uStatics), uCasterWays: wgslTexture(1, 1, resources.uCasterWays), uAnimClips: wgslTexture(1, 1, resources.uAnimClips),
  };
  return (vertex) => {
    const { gl_Position: position, ...out } = runGlsl(source, 'vertex', { ...inputs, aLatheVertex: vertex }, glsl, { pick: true }).out;
    return { position, ...out };
  };
}

// Both languages' programs: WebGL's clip z is WebGPU's z twice, less w (its depth range -1..1 against 0..1).
for (const [lang, SUN, LAMP] of [['WGSL', SUN_WGSL, LAMP_WGSL], ['GLSL', SUN_GLSL, LAMP_GLSL]]) {
  const clipZ = (z, w) => (lang === 'WGSL' ? z : 2 * z - w);
  test(`a lathe row's ${lang} vertex lands where the 16-gon cylinder volume lands, for the sun and for a lamp`, () => {
    const { vertices } = latheMesh();
    const vertex = (v) => Array.from(vertices.subarray(v * 3, v * 3 + 3));
    const terms = sunMapTerms([0.3, 0.4, 0.8], new Float64Array(6));
    const sun = latheRowRun(SUN, { light: { sunK: [terms[0], terms[1], 0, HS] } });
    // A lamp 80 px high, 60 px west and 30 floor px north of the post, its reach past every landing; its tile's rect.
    const lamp = [240, 200 / G - 30, 80, 400];
    const rect = [0, 10, 20, 64];
    const lit = latheRowRun(LAMP, { light: { lamp, rect } });
    for (const j of [0, 4, 11]) {
      const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
      const [lx, ly] = [4 * Math.cos(a), 4 * Math.sin(a)];
      const bottom = volumeSunLanding(300, 200, lx, ly, 0, terms);
      const roof = volumeSunLanding(300, 200, lx, ly, 40, terms);
      for (const k of [0, 5, LATHE_RINGS - 1]) {
        const t = k / (LATHE_RINGS - 1);
        const out = sun(vertex(k * LATHE_SEGMENTS + j));
        close(out.position[0], bottom[0] + t * (roof[0] - bottom[0]), 1e-3);
        close(out.position[1], bottom[1] + t * (roof[1] - bottom[1]), 1e-3);
        close(out.vSunZ, t * 40, 1e-3);
        close(out.position[2], clipZ(1 - (t * 40) / SUN_MAP_ZMAX, 1), 1e-5);
        // A lamp: along its ray (the light maps' reference), into its tile's floor half at w, the volumes' clip z.
        const z = t * 40;
        const floor = [300 + lx, (200 + ly * G) / G];
        const land = lampLanding(floor[0], floor[1], z, lamp[0], lamp[1], lamp[2], new Float64Array(2));
        const tuv = lampPanoUv(land[0] - lamp[0], land[1] - lamp[1], lamp[3], new Float64Array(2));
        const w = Math.max((lamp[2] - z) / lamp[2], 1 / LAMP_MAP_MAX_STRETCH);
        const o = lit(vertex(k * LATHE_SEGMENTS + j));
        [floor[0], floor[1], z].forEach((x, i) => close(o.vLampP[i], x, 1e-3));
        assert.deepEqual(o.vLamp, lamp);
        [(rect[1] + tuv[0] * rect[3]) * w, (rect[2] + tuv[1] * rect[3]) * w, clipZ((LAMP_MAP_MAX_STRETCH * w - 1) / (LAMP_MAP_MAX_STRETCH - 1), w), w]
          .forEach((x, i) => close(o.position[i], x, 1e-4 * Math.max(1, Math.abs(x))));
        [tuv[0] * w, tuv[1] * w, w].forEach((x, i) => close(o.vTileUvW[i], x, 1e-5));
      }
    }
    // A lamp just over the post's top (40.5 px): the top ring's w the least, 1 / LAMP_MAP_MAX_STRETCH, its landing that far.
    const low = [240, 200 / G - 30, 40.5, 400];
    const top = latheRowRun(LAMP, { light: { lamp: low, rect } })(vertex((LATHE_RINGS - 1) * LATHE_SEGMENTS));
    const least = 1 / LAMP_MAP_MAX_STRETCH;
    const far = [low[0] + (304 - low[0]) / least, low[1] + (200 / G - low[1]) / least];
    const farUv = lampPanoUv(far[0] - low[0], far[1] - low[1], low[3], new Float64Array(2));
    [(rect[1] + farUv[0] * rect[3]) * least, (rect[2] + farUv[1] * rect[3]) * least, clipZ(0, least), least]
      .forEach((x, i) => close(top.position[i], x, 1e-4 * Math.max(1, Math.abs(x))));
    // The row's own height (its shadow terms' w) lifts every point.
    close(latheRowRun(SUN, { light: { sunK: [terms[0], terms[1], 0, HS] }, z: 10 })(vertex(5 * LATHE_SEGMENTS)).vSunZ, sun(vertex(5 * LATHE_SEGMENTS)).vSunZ + 10, 1e-3);
    // Its cut: the picture point in the frame's trim, its page; none without the record's bit.
    const pic = new Float64Array(5);
    lathePoint(pose(), postProfile(), LATHE_PROFILE_FLOATS, POST_W, POST_H, ...vertex(9 * LATHE_SEGMENTS + 3), TERMS, pic);
    const cut = sun(vertex(9 * LATHE_SEGMENTS + 3));
    close(cut.vCutQ[0], (pic[3] - TRIM[0]) / TRIM[2], 1e-5);
    close(cut.vCutQ[1], (pic[4] - TRIM[1]) / TRIM[3], 1e-5);
    assert.equal(cut.vCutPage, 0);
    const uncut = latheRowRun(SUN, { cut: false })(vertex(9 * LATHE_SEGMENTS + 3));
    assert.deepEqual([...uncut.vCutQ, uncut.vCutPage], [0, 0, -1]);
    // Only a lathe's rows: a row whose record says another way, a lamp off its tile or a pass over the world's tiles, off.
    assert.deepEqual(latheRowRun(SUN, { lathe: false })(vertex(4)).position, OFF, 'the sun: a card\'s row');
    assert.deepEqual(latheRowRun(LAMP, { lathe: false, light: { lamp, rect } })(vertex(4)).position, OFF, 'a lamp: a card\'s row');
    assert.deepEqual(latheRowRun(LAMP, { light: { lamp, rect, tile: 0 } })(vertex(4)).position, OFF, 'no lamp');
    assert.deepEqual(latheRowRun(LAMP, { light: { lamp, rect }, tileWorld: 1 })(vertex(4)).position, OFF, 'the world\'s tiles');
  });
}

test('the sun\'s WGSL lathe fragment cuts where the picture is clear, before the volumes\' texel', () => {
  // A 2 x 1 page: its west texel opaque, its east one clear.
  const uTexture = wgslTexture(2, 1, new Float32Array([1, 1, 1, 1, 0, 0, 0, 0]));
  const pixel = (q, page) => runWgsl(SUN_WGSL, 'mainFragMap', { vCutQ: q, vCutUV: [0, 0, 1, 1], vCutPage: page, vSunZ: 30, vSunId: 3 }, {
    uTexture,
  });
  assert.equal(pixel([0.25, 0.5], 0).discarded, false);
  assert.equal(pixel([0.75, 0.5], 0).discarded, true, 'a clear texel');
  assert.equal(pixel([1.5, 0.5], 0).discarded, true, 'off the frame');
  assert.equal(pixel([0.75, 0.5], -1).discarded, false, 'no cut');
  assert.deepEqual(pixel([0.25, 0.5], 0).out, runWgsl(SUN_WGSL, 'mainFragMap', { vCutQ: [0, 0], vCutUV: [0, 0, 1, 1], vCutPage: -1, vSunZ: 30, vSunId: 3 }, { uTexture }).out,
    'the volumes\' texel');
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
