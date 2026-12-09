// DX-LATHE: the lathe casters' mesh and programs (src/render/latheShadowMap.js). The vertex math runs here through its JS
// twin (lathePoint), held to the volumes' own: a full lathe of constant radius lands where the 16-gon cylinder volume of
// that radius and height lands (a volume vertex as meshUvFill.vert.glsl places it and volumeMapVertex / volumeLampVertex
// land it), for the sun and for a lamp. What cannot run here (the shaders' text) is checked for the same terms.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LATHE_ATTRIBUTES, LATHE_CASTER_ANCHOR_X, LATHE_CASTER_ANCHOR_Y, LATHE_CASTER_ENTITY, LATHE_CASTER_FLAGS,
  LATHE_CASTER_FLOATS, LATHE_CASTER_FRAME, LATHE_CASTER_HEIGHT, LATHE_CASTER_SCALE_X, LATHE_CASTER_SCALE_Y,
  LATHE_CASTER_TILE, LATHE_CASTER_X, LATHE_CASTER_Y, LATHE_CASTER_Z, LATHE_CAST_ALPHA, LATHE_LAMP_FRAGMENT,
  LATHE_LAMP_VERTEX, LATHE_MESH_INDICES, LATHE_MESH_VERTICES, LATHE_SEGMENTS, LATHE_SUN_FRAGMENT, LATHE_SUN_VERTEX,
  latheLampWgsl, latheMapGpuProgram, latheMesh, lathePoint, latheSunWgsl, writeLatheTerms,
} from '../../src/render/latheShadowMap.js';
import { LATHE_PROFILE_FLOATS, LATHE_RINGS, measureLatheProfile } from '../../src/render/latheProfile.js';
import { measureStandingBase } from '../../src/render/frameBase.js';
import { VOLUME_MAP_FRAGMENT, sunMapTerms, volumeShiftFromTerms } from '../../src/render/sunShadowMap.js';
import { VOLUME_LAMP_FRAGMENT } from '../../src/render/volumeShadowMap.js';
import { lampLanding } from '../reference/lightMapsJs.mjs';

const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

const G = 0.5; // floorScaleY
const HS = 0.75; // heightScaleY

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

/** A lathe caster row (LATHE_CASTER_*): the post at (300, 200), texture id 1. */
function casterRow(overrides = {}) {
  const row = new Float32Array(LATHE_CASTER_FLOATS);
  const v = { x: 300, y: 200, z: 0, frame: 1, sx: 1, sy: 1, ax: 0.5, ay: 0.9, entity: 42, height: 1, flags: 0, tile: 0, ...overrides };
  row[LATHE_CASTER_X] = v.x;
  row[LATHE_CASTER_Y] = v.y;
  row[LATHE_CASTER_Z] = v.z;
  row[LATHE_CASTER_FRAME] = v.frame;
  row[LATHE_CASTER_SCALE_X] = v.sx;
  row[LATHE_CASTER_SCALE_Y] = v.sy;
  row[LATHE_CASTER_ANCHOR_X] = v.ax;
  row[LATHE_CASTER_ANCHOR_Y] = v.ay;
  row[LATHE_CASTER_ENTITY] = v.entity;
  row[LATHE_CASTER_HEIGHT] = v.height;
  row[LATHE_CASTER_FLAGS] = v.flags;
  row[LATHE_CASTER_TILE] = v.tile;
  return row;
}

/** uLatheTerms for a sun (sunMapTerms) and this camera. */
function latheTerms(towardsSun) {
  const terms = sunMapTerms(towardsSun, new Float64Array(4));
  const out = new Float32Array(4);
  writeLatheTerms(out, terms, Float64Array.of(1 / G, HS));
  return { terms, out };
}

/** The unit lathe's vertex v (latheMesh) of `row`, placed: floor x, floor y, height, picture x, y. */
function place(row, profiles, vertices, v, terms) {
  const out = new Float64Array(5);
  const on = lathePoint(row, 0, profiles, POST_W, POST_H, vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2], terms, out);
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
  // No triangle repeats a vertex, and each one spans a ring or two next to each other.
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
  const { out: terms } = latheTerms([0.3, 0.4, 0.8]);
  // anchorY 0.9: the axis on the anchor's floor point (300, 200 / G).
  const row = casterRow();
  for (let v = 0; v < LATHE_MESH_VERTICES - 1; v++) {
    const p = place(row, profiles, vertices, v, terms);
    const k = vertices[v * 3];
    close(p[0], 300 + 4 * vertices[v * 3 + 1]);
    close(p[1], 200 / G + 4 * vertices[v * 3 + 2]);
    close(p[2], (k / (LATHE_RINGS - 1)) * 40);
  }
  // At anchorY 1 it stands as the card does: its axis the base's depth radius north of the lowest row (2 rows over the
  // anchor's), scale and z applied.
  const base = measureStandingBase((i, j) => i >= 4 && i <= 11 && j >= 2 && j <= 31, POST_W, POST_H);
  const scaled = casterRow({ ay: 1, sx: -2, sy: 2, z: 15, height: 0.5 });
  const top = place(scaled, profiles, vertices, LATHE_MESH_VERTICES - 1, terms);
  close(top[0], 300 + (8 - 0.5 * POST_W) * -2);
  close(top[1], (200 + (32 - POST_H) * 2) / G - base.ry * 2, 1e-3);
  close(top[2], 30 * 2 / HS * 0.5 + 15);
  // No frame, no height scale, or an empty profile: it casts nothing.
  assert.equal(place(casterRow({ frame: -1 }), profiles, vertices, 0, terms), null);
  assert.equal(place(casterRow({ height: 0 }), profiles, vertices, 0, terms), null);
  assert.equal(place(casterRow({ frame: 0 }), profiles, vertices, 0, terms), null);
});

test('the sun: a full lathe of constant radius lands where the 16-gon cylinder volume of its radius and height lands', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  for (const towards of [[0.3, 0.4, 0.8], [-0.7, 0.2, 0.3], [0.05, -0.6, 0.5]]) {
    const { terms, out } = latheTerms(towards);
    const row = casterRow();
    for (let j = 0; j < LATHE_SEGMENTS; j++) {
      const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
      const [lx, ly] = [4 * Math.cos(a), 4 * Math.sin(a)];
      // The volume's floor and roof vertices; the lathe's first and last rings land on them, its rings between on the
      // wall's landing between them, a share of the way as high as they stand.
      const bottom = volumeSunLanding(300, 200, lx, ly, 0, terms);
      const roof = volumeSunLanding(300, 200, lx, ly, 40, terms);
      for (let k = 0; k < LATHE_RINGS; k++) {
        const p = place(row, profiles, vertices, k * LATHE_SEGMENTS + j, out);
        // LATHE_SUN_VERTEX: along the sun's ray to the floor, drawn where the floor there is drawn.
        const land = [p[0] - p[2] * out[0], (p[1] - p[2] * out[1]) / out[2]];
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
  const { out } = latheTerms([0, 0, 1]);
  const row = casterRow({ tile: 3 });
  // A lamp 80 px high, 60 px west and 30 floor px north of the post.
  const lamp = { x: 240, y: 200 / G - 30, e: 80 };
  const w = (z) => Math.max((lamp.e - z) / lamp.e, 1 / 64);
  for (let j = 0; j < LATHE_SEGMENTS; j++) {
    const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
    // The volume's vertex in the lamps' map: its floor point (world y over groundScaleY, no sun shift) at U / heightScaleY.
    const floor = [300 + 4 * Math.cos(a), (200 + 4 * Math.sin(a) * G) / G];
    for (let k = 0; k < LATHE_RINGS; k++) {
      const p = place(row, profiles, vertices, k * LATHE_SEGMENTS + j, out);
      close(p[0], floor[0]);
      close(p[1], floor[1]);
      // LATHE_LAMP_VERTEX's landing, the volumes' (volumeLampVertex), and the light maps' reference below the lamp.
      const lathe = [lamp.x + (p[0] - lamp.x) / w(p[2]), lamp.y + (p[1] - lamp.y) / w(p[2])];
      const volume = [lamp.x + (floor[0] - lamp.x) / w(p[2]), lamp.y + (floor[1] - lamp.y) / w(p[2])];
      const reference = lampLanding(floor[0], floor[1], p[2], lamp.x, lamp.y, lamp.e, new Float64Array(2));
      close(lathe[0], volume[0], 1e-3);
      close(lathe[1], volume[1], 1e-3);
      close(lathe[0], reference[0], 1e-3);
      close(lathe[1], reference[1], 1e-3);
    }
  }
});

test('the alpha cut: a lathe vertex reads the picture where the camera draws it', () => {
  const profiles = postProfile();
  const { vertices } = latheMesh();
  const { out } = latheTerms([0.3, 0.4, 0.8]);
  // The post's anchor on its base's centre: the base's front (r = 4 floor px) is drawn 2 rows under it, on the lowest row.
  const row = casterRow({ ay: 30 / POST_H, flags: LATHE_CAST_ALPHA });
  const front = place(row, profiles, vertices, 4, out); // ring 0, segment 4: sin 1, towards the camera
  close(front[3], 8);
  close(front[4], 32, 1e-3);
  // A side of ring k (segment 0: cos 1) on the post's right edge, the ring's rows over the anchor's row.
  for (let k = 0; k < LATHE_RINGS; k++) {
    const side = place(row, profiles, vertices, k * LATHE_SEGMENTS, out);
    close(side[3], 12);
    close(side[4], 30 - (k / (LATHE_RINGS - 1)) * 30, 1e-3);
  }
  // A caster's height scale stretches the lathe, not where it reads the picture; mirrored, its east side reads the
  // picture's west edge.
  const tall = place(casterRow({ ay: 30 / POST_H, height: 2 }), profiles, vertices, 9 * LATHE_SEGMENTS, out);
  const plain = place(casterRow({ ay: 30 / POST_H }), profiles, vertices, 9 * LATHE_SEGMENTS, out);
  close(tall[2], 2 * plain[2]);
  close(tall[4], plain[4]);
  const mirrored = place(casterRow({ ay: 30 / POST_H, sx: -1 }), profiles, vertices, 9 * LATHE_SEGMENTS, out);
  close(mirrored[0], 304);
  close(mirrored[3], 4);
});

test('writeLatheTerms writes the sun\'s step and the camera only when they change', () => {
  const out = new Float32Array(4);
  const terms = Float64Array.of(0.25, -0.5, 0, 0);
  assert.equal(writeLatheTerms(out, terms, Float64Array.of(2, 0.75)), true);
  assert.deepEqual(Array.from(out), [0.25, -0.5, 2, 0.75]);
  assert.equal(writeLatheTerms(out, terms, Float64Array.of(2, 0.75)), false);
  assert.equal(writeLatheTerms(out, Float64Array.of(0.25, -0.5000001, 0, 0), Float64Array.of(2, 0.75)), true);
});

test('four programs: the volumes\' fragments run the lathes\' maps, the alpha cut before them', () => {
  // WebGL: the volumes' fragment, its own body whole, the cut first (the sun's) or after the derivatives (a lamp's).
  const sunBody = VOLUME_MAP_FRAGMENT.slice(VOLUME_MAP_FRAGMENT.indexOf('void main() {\n') + 14);
  assert.ok(LATHE_SUN_FRAGMENT.endsWith(sunBody));
  assert.ok(LATHE_SUN_FRAGMENT.includes('void main() {\n  if (latheCutClear()) discard;\n'));
  const lampBody = VOLUME_LAMP_FRAGMENT.slice(VOLUME_LAMP_FRAGMENT.indexOf('  vec2 tuv = vTileUvW.xy / vTileUvW.z;\n'));
  assert.ok(LATHE_LAMP_FRAGMENT.endsWith(lampBody));
  assert.ok(LATHE_LAMP_FRAGMENT.includes('  vec3 dqy = dFdy(vLampP);\n  if (latheCutClear()) discard;\n'));
  for (const frag of [LATHE_SUN_FRAGMENT, LATHE_LAMP_FRAGMENT]) {
    assert.ok(frag.includes('in vec2 vCutQ;\nflat in vec4 vCutUV;\nflat in float vCutPage;\n'));
  }
  // Each vertex shader writes every varying its fragment reads, with the same interpolation.
  for (const [vert, frag] of [[LATHE_SUN_VERTEX, LATHE_SUN_FRAGMENT], [LATHE_LAMP_VERTEX, LATHE_LAMP_FRAGMENT]]) {
    for (const [, qual, type, name] of frag.matchAll(/^(flat )?in (\w+) (\w+);$/gm)) {
      assert.ok(vert.includes(`${qual || ''}out ${type} ${name};`), `${name} is passed on`);
    }
  }
  // WebGPU: the volumes' map fragments with the cut first.
  const sun = latheSunWgsl();
  const lamp = latheLampWgsl();
  assert.ok(sun.includes('fn mainFragMap(in: VertexOut) -> @location(0) vec4<f32> {\n  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n'));
  assert.ok(sun.includes('return weedMapTexel(max(in.vSunZ,'));
  assert.ok(lamp.includes('  let texel = lampVolumeTexel(in);\n  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n'));
  assert.ok(lamp.includes('fn lampVolumeT(') && lamp.includes('@group(2) @binding(6) var uLampTiles: texture_2d<f32>;'));
  // One weedMapTexel each (the volumes' fragment brings it), and the attributes at LATHE_ATTRIBUTES' locations.
  for (const wgsl of [sun, lamp]) {
    assert.equal(wgsl.split('fn weedMapTexel(').length, 2);
    assert.equal(wgsl.split('fn casterEntityId(').length, 2);
    for (const [name, a] of Object.entries(LATHE_ATTRIBUTES)) assert.ok(wgsl.includes(`@location(${a.location}) ${name}:`));
    assert.ok(!/weed:latheStubEnd|aVert[0-3]|vMeshUV|uPoseTable/.test(wgsl), 'nothing of the stub the fragments were cut from');
  }
});

test('the shaders place a vertex by lathePoint\'s terms (its twin), and land it as the volumes do', () => {
  const glsl = [LATHE_SUN_VERTEX, LATHE_LAMP_VERTEX];
  const wgsl = [latheSunWgsl(), latheLampWgsl()];
  const both = [...glsl, ...wgsl];
  for (const s of both) {
    // N-530's foot, the ring's rows over the lowest row, its height plus the row's z, the cut's picture point.
    assert.ok(s.includes('abs(anchor.y - 1.0) >= 1e-3'));
    assert.ok(s.includes('(head.x - 1.0) * (head.y - head.z) * abs(scale.y)'));
    assert.ok(s.includes('(head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y)'));
    assert.ok(s.includes('ring.y * abs(scale.x) *'));
    assert.ok(/zPic \* (aLatheCast|caster)\.y \+ (aLathePose|pose)\.z/.test(s));
    assert.ok(/p\.y \/ invG - (aLathePose|pose)\.y - rise\) \/ scale/.test(s));
  }
  // The sun: (x, y) - z (kx, ky); a lamp: L + (P - L) / w, w = (E - z) / E at least 1 / 64, its clip z the volumes'.
  for (const s of [LATHE_SUN_VERTEX, wgsl[0]]) assert.ok(/land = (l\.)?p\.xy - (l\.)?p\.z \* (lathe\.)?uLatheTerms\.xy;/.test(s));
  for (const s of [LATHE_LAMP_VERTEX, wgsl[1]]) {
    assert.ok(/land = lamp\.xy \+ \((l\.)?p\.xy - lamp\.xy\) \/ w;/.test(s));
    assert.ok(s.includes('0.015625'));
  }
  assert.ok(LATHE_LAMP_VERTEX.includes('(65.0 * w - 2.0) / 63.0') && wgsl[1].includes('(64.0 * w - 1.0) / 63.0'));
});

test('the WebGPU programs bind the atlas, the table, the profiles, the lathes\' uniforms, and a lamp\'s tiles', () => {
  const made = [];
  const GpuProgram = { from: (o) => { made.push(o); return o; } };
  latheMapGpuProgram(GpuProgram, latheSunWgsl(), 'mainFragMap', 'lathe-sun');
  latheMapGpuProgram(GpuProgram, latheLampWgsl(), 'mainFragLamp', 'lathe-lamp', { lampTiles: true });
  assert.deepEqual(made[0].layout[2], { uTexture: 0, uSampler: 1, uTexLut: 2, uLathe: 3, lathe: 4 });
  assert.deepEqual(made[1].layout[2], { uTexture: 0, uSampler: 1, uTexLut: 2, uLathe: 3, lathe: 4, uLampTiles: 6 });
  assert.deepEqual(made[1].gpuLayout[2].map((b) => b.binding), [0, 1, 2, 3, 4, 6]);
  assert.equal(made[0].fragment.entryPoint, 'mainFragMap');
  // Every group-2 binding a program declares is in its layout.
  for (const p of made) {
    for (const [, binding] of p.vertex.source.matchAll(/@group\(2\) @binding\((\d+)\)/g)) {
      assert.ok(p.gpuLayout[2].some((b) => b.binding === Number(binding)), `binding ${binding}`);
    }
  }
});
