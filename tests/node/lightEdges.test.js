// DX-LIGHTEDGES (src/render/lightEdges.js): the light shown without crossing the floor's edges. The selection rule on
// its JS twin; the programs in both languages run on the CPU against it (the WGSL as written, the GLSL turned into WGSL
// entries: glslAsWgsl); their bindings by reflection; the light pass's EDGES flag run; and what the hosts draw in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { WgslParser } from 'wgsl_reflect/wgsl_reflect.module.js';
import {
  ENTITY_MARK_ENTRY, LIGHT_EDGES_DUAL_BLEND, LIGHT_EDGES_ENTITY, LIGHT_EDGES_FLOOR, LIGHT_EDGES_KINDS, LIGHT_EDGES_MARK_DEPTH,
  entityMarkGlsl, entityMarkWgsl, bindEdgeTargets, lightEdgesGlsl, lightEdgesGpuProgram, lightEdgesHost, lightEdgesQuad, lightEdgesWgsl, mixedShareFrom, rgbOnlyHost,
  showUnshadedEdges, unshadedEdgesHost, wallEdgesWanted,
} from '../../src/render/lightEdges.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { PixiLighting } from '../../src/render/pixi/lighting.js';
import {
  RenderStep, STENCIL_INVERSE_ACTIVE, STENCIL_MASK_ACTIVE, STENCIL_MASK_ADD, STENCIL_OFF,
} from '../../src/render/renderStep.js';
import { edgeLightAt, mixedLightAt } from '../reference/renderMathJs.mjs';
import { lightingSource } from '../../src/render/faceMap.js';
import { Buffer, BufferUsage, Container, GlProgram, GpuProgram, State, TextureSource } from '../../src/vendor/pixi.min.js';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { IDENTITY, spritePixelRun } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslEntries, wgslEntry, wgslReflect, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shader = (name) => readEngineShader(name);

/** RGBA floats of a row of texels: [light, alpha] each (grey light). */
function row(...texels) {
  const out = new Float32Array(texels.length * 4);
  texels.forEach(([light, alpha], i) => out.set([light, light, light, alpha], i * 4));
  return out;
}

/** The interpreter reads no `enable` directive: a module runs without it (wgslEnables reads it). */
const runnable = (wgsl) => wgsl.replace(/^enable \w+;\n/gm, '');

/** The `enable` directives of a WGSL module, as WebGPU's parser reads them. */
const wgslEnables = (wgsl) => new WgslParser().parse(wgsl).filter((node) => node.astNodeType === 'enable').map((node) => node.name);

/** A struct's members' @blend_src indices by name (the dual-source outputs: 0 the blend's src0, 1 its src1). */
function blendSources(wgsl, struct) {
  const members = wgslReflect(wgsl).getStructInfo(struct).members;
  return Object.fromEntries(members.map((m) => [m.name, Number(m.attributes.find((a) => a.name === 'blend_src')?.value)]));
}

/** A WGSL module's bindings as Pixi's program layout lists them: per group, { name: binding }. */
function layoutOf(wgsl) {
  const layout = [];
  for (const [name, { at }] of Object.entries(wgslResources(wgsl))) {
    const [group, binding] = at.split(':').map(Number);
    (layout[group] ??= {})[name] = binding;
  }
  return layout;
}

/**
 * A variant's GLSL program as WGSL entries, so the interpreter runs WebGL's program too (WebGL has no CPU run): its vertex
 * main as glslVert, its fragment main as glslMain (finalColor at location 0, the twins' finalColor1 at 1), its edgeLight
 * as glslEdgeLight. Added to the WGSL module of the same kind, whose bindings it reads (uLight, uUnshaded with a sampler
 * beside each, edgeShare for uShareFrom, Pixi's groups for the matrices and uColor). Declarations become `var`, GLSL's
 * types, texture reads and one-line ifs WGSL's: enough for lightEdgesGlsl's lines; anything else fails to parse or run,
 * it is not passed over.
 */
function glslAsWgsl({ vertex, fragment }) {
  const body = (source, head) => new RegExp(`\\n${head} \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(source)?.[1] ?? null;
  const wgsl = (lines) => lines
    .replace(/^(\s*)(?:float|ivec2|vec[234]|mat3) (\w+) =/gm, '$1var $2 =')
    .replace(/\bivec2\(/g, 'vec2<i32>(')
    .replace(/\bvec([234])\(/g, 'vec$1<f32>(')
    .replace(/\btextureSize\((\w+), 0\)/g, 'vec2<i32>(textureDimensions($1))')
    .replace(/\btexelFetch\(/g, 'textureLoad(')
    .replace(/\btextureLod\((\w+), /g, 'textureSampleLevel($1, $1Sampler, ')
    .replace(/\btexture\((\w+), /g, 'textureSample($1, $1Sampler, ')
    .replace(/\b(uProjectionMatrix|uWorldTransformMatrix)\b/g, 'globalUniforms.$1')
    .replace(/\b(uTransformMatrix|uColor)\b/g, 'localUniforms.$1')
    .replace(/\buShareFrom\b/g, 'edgeShare.uShareFrom')
    .replace(/\bedgeLight\(/g, 'glslEdgeLight(')
    .replace(/\b(finalColor1?|gl_Position|vUV) =/g, 'o.$1 =')
    .replace(/if \((.*)\) (return .*|discard);/g, 'if ($1) { $2; }');
  const light = body(fragment, 'vec3 edgeLight\\(vec2 uv\\)');
  return `${light === null ? '' : `fn glslEdgeLight(uv: vec2<f32>) -> vec3<f32> {\n${wgsl(light)}\n}\n`}
struct GlslVaryings {
  @builtin(position) gl_Position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
}
@vertex
fn glslVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> GlslVaryings {
  var o: GlslVaryings;
${wgsl(body(vertex, 'void main\\(\\)'))}
  return o;
}
struct GlslColours {
  @location(0) finalColor: vec4<f32>,
  @location(1) finalColor1: vec4<f32>,
}
@fragment
fn glslMain(@location(0) vUV: vec2<f32>) -> GlslColours {
  var o: GlslColours;
${wgsl(body(fragment, 'void main\\(\\)'))}
  return o;
}
`;
}

/** The unshaded target's texel the runs below read (premultiplied, opaque). */
const UNSHADED = Object.freeze([0.5, 0.25, 0.75, 1]);

/** The matrices of the canvas quad: screen px to clip space for a 4 x 4 canvas, the others identity. */
const QUAD_MATRICES = Object.freeze({
  globalUniforms: { uProjectionMatrix: [0.5, 0, 0, 0, -0.5, 0, -1, 1, 1], uWorldTransformMatrix: IDENTITY },
  localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] },
});

/**
 * What a variant draws for one pixel at canvas point (u, v) over `light` ({ w, h, texels }), its WGSL module or its GLSL
 * program (glslAsWgsl) run on the CPU: { out: the colour, or the twins' { added, multiplied }, discarded }. `alpha` the
 * layer's (uColor's), `unshaded` the unshaded target's texel, `shareFrom` the mixed variants' uniform.
 */
function drawn(lang, kind, { w, h, texels }, u, v, { alpha = 1, unshaded = UNSHADED, shareFrom = 0.5 } = {}) {
  const wgsl = runnable(lightEdgesWgsl(kind));
  const source = lang === 'WGSL' ? wgsl : `${wgsl}\n${glslAsWgsl(lightEdgesGlsl(kind))}`;
  const declared = wgslResources(source);
  const all = {
    uLight: wgslTexture(w, h, texels),
    uUnshaded: wgslTexture(1, 1, new Float32Array(unshaded)),
    edgeShare: { uShareFrom: shareFrom },
    globalUniforms: QUAD_MATRICES.globalUniforms,
    localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, alpha] },
  };
  const resources = Object.fromEntries(Object.entries(all).filter(([name]) => name in declared));
  const { out, discarded } = runWgsl(source, lang === 'WGSL' ? 'mainFrag' : 'glslMain', { vUV: [u, v] }, resources);
  if (lang === 'WGSL' || discarded) return { out, discarded };
  return { out: kind.startsWith('lightUnshaded') ? { added: out.finalColor, multiplied: out.finalColor1 } : out.finalColor, discarded };
}

/**
 * What a variant should draw there, from the JS twins (edgeLightAt for its kind's texels, mixedLightAt for the mixed
 * ones) and its blend's terms: the multiplied half the light toward white by the layer's alpha (DBG-3), the added half
 * the unshaded colour where the light is short of it (alpha 0 alone, 1 in a twin).
 */
function wanted(kind, { w, h, texels }, u, v, { alpha = 1, unshaded = UNSHADED, shareFrom = 0.5 } = {}) {
  const light = kind.endsWith('Mixed')
    ? mixedLightAt(texels, w, h, u, v, shareFrom)
    : edgeLightAt(texels, w, h, u, v, kind.endsWith('Entity') ? LIGHT_EDGES_ENTITY : LIGHT_EDGES_FLOOR);
  const multiplied = [...light.map((c) => 1 + (c - 1) * alpha), 1];
  const added = light.map((c, i) => unshaded[i] * (1 - Math.min(c, 1)) * alpha);
  if (kind.startsWith('lightUnshaded')) return { added: [...added, 1], multiplied };
  if (kind.startsWith('unshaded')) return [...added, 0];
  return multiplied;
}

/** Every number of `actual` within `eps` of `expected`'s (arrays, or objects of them by the same names). */
function near(actual, expected, label, eps = 1e-5) {
  if (!Array.isArray(expected)) {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), label);
    for (const key of Object.keys(expected)) near(actual[key], expected[key], `${label}: ${key}`, eps);
    return;
  }
  assert.equal(actual.length, expected.length, label);
  expected.forEach((e, i) => assert.ok(Math.abs(actual[i] - e) <= eps, `${label}: [${actual}], not [${expected}]`));
}

test('a pixel takes only the light texels of its own kind; none of its kind round it, all four as before', () => {
  // A dark floor texel (0.1) beside a lit head's (0.9), half way between them.
  const texels = row([0.1, LIGHT_EDGES_FLOOR], [0.9, LIGHT_EDGES_ENTITY]);
  const between = 0.5;
  assert.deepEqual(edgeLightAt(texels, 2, 1, between, 0.5, LIGHT_EDGES_FLOOR).map((v) => +v.toFixed(5)), [0.1, 0.1, 0.1], 'the floor keeps its own light');
  assert.deepEqual(edgeLightAt(texels, 2, 1, between, 0.5, LIGHT_EDGES_ENTITY).map((v) => +v.toFixed(5)), [0.9, 0.9, 0.9], 'the head its own');
  // All floor: the plain bilinear mix.
  const floor = row([0.2, LIGHT_EDGES_FLOOR], [0.6, LIGHT_EDGES_FLOOR]);
  assert.equal(+edgeLightAt(floor, 2, 1, between, 0.5, LIGHT_EDGES_FLOOR)[0].toFixed(5), 0.4);
  // An entity pixel with no entity texel round it (a thing thinner than a texel): the four as a stretch gives them.
  assert.equal(+edgeLightAt(floor, 2, 1, between, 0.5, LIGHT_EDGES_ENTITY)[0].toFixed(5), 0.4);
});

/** A 4 x 4 light, rows from the top, each texel [light, kind]. */
function grid(rows) {
  return row(...rows.flat());
}

test("N-481: a floor pixel whose four texels are all the entity's takes the floor's of the 4 x 4 round it, by a tent twice as wide; the entity's pixel keeps its four", () => {
  const E = [0.9, LIGHT_EDGES_ENTITY];
  const dark = [0.1, LIGHT_EDGES_FLOOR];
  const lit = [0.5, LIGHT_EDGES_FLOOR];
  // A lit sprite two texels wide (the middle columns), the floor dark on its left and lighter on its right.
  const texels = grid([[dark, E, E, lit], [dark, E, E, lit], [dark, E, E, lit], [dark, E, E, lit]]);
  // A quarter texel left of the middle: the four are the middle ones, all the sprite's; the tent weighs the left
  // column 1 - 0.25 and the right one 0.25 (each column's four rows weigh the same, 4 in all).
  const u = 1.75 / 4;
  const v = 0.5;
  assert.equal(+edgeLightAt(texels, 4, 4, u, v, LIGHT_EDGES_FLOOR)[0].toFixed(5), 0.2, 'the floor round it');
  assert.equal(+edgeLightAt(texels, 4, 4, u, v, LIGHT_EDGES_ENTITY)[0].toFixed(5), 0.9, "the sprite's own");
  // No floor texel in the 4 x 4: all four, as before.
  const covered = grid([[E, E, E, E], [E, E, E, E], [E, E, E, E], [E, E, E, E]]);
  assert.equal(+edgeLightAt(covered, 4, 4, u, v, LIGHT_EDGES_FLOOR)[0].toFixed(5), 0.9);
  // On a texel's centre the right column's bilinear weight is 0; a floor texel there counts (the tent's 1 + 0 by 2 - 0).
  const zeroWeight = grid([[E, E, E, E], [E, E, [0.3, LIGHT_EDGES_FLOOR], E], [E, E, E, E], [E, E, E, E]]);
  assert.equal(+edgeLightAt(zeroWeight, 4, 4, 1.5 / 4, 1.5 / 4, LIGHT_EDGES_FLOOR)[0].toFixed(5), 0.3);
  // The programs, both languages, light these as the twin does (the floor's look round, the entities' none): the run
  // below ('every variant lights a pixel as its JS twin says').
});

test("N-510: where nothing on the canvas tells the entities from the floor, a shaded floor keeps its light up to the outline and the sprite is lit inside it", () => {
  const dark = [0.1, LIGHT_EDGES_FLOOR];
  const solid = [0.9, LIGHT_EDGES_ENTITY];
  const wide = row(dark, dark, dark, solid, solid, solid);
  // A position in texels from the left edge: 2.5 the last floor texel's centre, 3.5 the first entity's.
  const at = (texels, n, x) => +mixedLightAt(texels, n, 1, x / n, 0.5)[0].toFixed(5);
  for (const x of [1, 2.5, 2.7, 2.9, 3]) assert.equal(at(wide, 6, x), 0.1, `the shaded floor at ${x}: none of the sprite's light`);
  assert.ok(edgeLightAt(wide.map((v, i) => (i % 4 === 3 ? 0 : v)), 6, 1, 2.9 / 6, 0.5, 0)[0] > 0.4, 'which the plain stretch gave it');
  const inside = [3.02, 3.06, 3.1].map((x) => at(wide, 6, x));
  assert.ok(inside[0] > 0.1 && inside[0] < inside[1] && inside[1] < inside[2] && inside[2] < 0.9, `a little dark inside the outline: ${inside}`);
  for (const x of [3.25, 3.5, 4, 5.5]) assert.equal(at(wide, 6, x), 0.9, `the sprite at ${x}`);
  // A soft texel (the sprite's antialiased outline) holds less of the sprite's light than a solid one.
  assert.ok(at(row(dark, dark, dark, [0.9, 0.6], solid, solid), 6, 3.1) < inside[2]);
  // One texel wide (a small sprite, a branch), it keeps its own light over its whole width: the surroundings sharpen it.
  const thin = row(dark, dark, dark, solid, dark, dark);
  for (const x of [3.02, 3.5, 3.98]) assert.equal(at(thin, 6, x), 0.9);
  assert.equal(at(thin, 6, 2.5), 0.1);
  // One kind alone round the pixel: the plain stretch, soft texels or not.
  assert.equal(at(row([0.2, 0], [0.6, 0]), 2, 1), 0.4);
  assert.equal(at(row([0.2, 1], [0.6, 1]), 2, 1), 0.4);
  assert.equal(at(row([0.2, 0.6], [0.6, 0.6]), 2, 1), 0.4);
});

test("N-510: a sprite drawn large has a soft outline (a linear atlas) or one a little off the light's (a nearest one): the sprite's light starts half an atlas texel further in", () => {
  assert.equal(mixedShareFrom(0), 0.5);
  // Zoom 2 and 5 over a light at a quarter of the canvas: an atlas texel is 0.5 and 1.25 light texels.
  assert.equal(mixedShareFrom(0.5), 0.75);
  assert.equal(mixedShareFrom(1.25), 1);
  const dark = [0.1, LIGHT_EDGES_FLOOR];
  const solid = [0.9, LIGHT_EDGES_ENTITY];
  const wide = row(dark, dark, dark, solid, solid, solid);
  const at = (x, from) => +mixedLightAt(wide, 6, 1, x / 6, 0.5, from)[0].toFixed(5);
  assert.equal(at(3.1, 0.5), 0.7);
  for (const x of [3, 3.1, 3.15]) assert.equal(at(x, mixedShareFrom(1.25)), 0.1, `the soft outline at ${x}`);
  assert.ok(at(3.3, mixedShareFrom(1.25)) > 0.5);
  assert.equal(at(3.5, mixedShareFrom(1.25)), 0.9, 'the sprite inside it');
});

test("N-510: the light's system hands the mixed host that start at the frame's zoom, and only when it changes", () => {
  let updates = 0;
  const share = { uniforms: { uShareFrom: 0.5 }, update: () => { updates++; } };
  const lighting = { worker: { lightingResolution: 0.25 }, lightEdges: { share } };
  const at = (zoom) => { PixiLighting.prototype._shareEdges.call(lighting, zoom); return [share.uniforms.uShareFrom, updates]; };
  assert.deepEqual(at(2), [0.75, 1]);
  assert.deepEqual(at(2), [0.75, 1]);
  assert.deepEqual(at(5), [1, 2]);
  // The stencil's hosts have none, nor has a stretched light.
  for (const lightEdges of [{ share: null }, null]) PixiLighting.prototype._shareEdges.call({ worker: lighting.worker, lightEdges }, 2);
});

test('every variant lights a pixel as its JS twin says, its WGSL and its GLSL run: its kind\'s texels, the floor\'s look round (N-481), the mixed share (N-510), the layer\'s alpha and the unshaded halves', () => {
  const F = LIGHT_EDGES_FLOOR;
  const E = [0.9, LIGHT_EDGES_ENTITY];
  const dark = [0.1, F];
  const lit = [0.5, F];
  const lightOf = (w, h, texels) => ({ w, h, texels: row(...texels) });
  const beside = lightOf(2, 1, [dark, E]);
  const kinds = LIGHT_EDGES_KINDS.filter((kind) => kind !== 'mark');
  // The two halves' cases above (the floor's and the entities' texels, N-481's 4 x 4), the ring's floor texels above and
  // right of four of the entity's off their centres (each of the tent's parts weighs), and a floor hole in an entity: its
  // four are the floor's, so the entities' half takes all four, never the ring round them.
  const halves = [
    [lightOf(2, 1, [[0.2, F], [0.6, F]]), 0.5, 0.5],
    [lightOf(4, 4, Array(4).fill([dark, E, E, lit]).flat()), 1.75 / 4, 0.5],
    [lightOf(4, 4, Array(16).fill(E)), 1.75 / 4, 0.5],
    [lightOf(4, 4, [E, E, E, E, E, E, [0.3, F], E, E, E, E, E, E, E, E, E]), 1.5 / 4, 1.5 / 4],
    [lightOf(4, 4, [E, [0.2, F], E, E, E, E, E, E, E, E, E, [0.8, F], E, E, E, E]), 1.75 / 4, 1.8 / 4],
    [lightOf(4, 4, [E, E, E, E, E, dark, lit, E, E, lit, [0.7, F], E, E, E, E, E]), 0.5, 0.5],
  ];
  // N-510's: the outline of a sprite three texels wide over the shaded floor, a soft outline texel, a thin sprite, and a
  // start further in (mixedShareFrom at zoom 5).
  const solid = [0.9, LIGHT_EDGES_ENTITY];
  const wide = lightOf(6, 1, [dark, dark, dark, solid, solid, solid]);
  const mixed = [
    ...[1, 2.5, 2.9, 3.02, 3.1, 3.25, 4].map((x) => [wide, x / 6, 0.5]),
    [lightOf(6, 1, [dark, dark, dark, [0.9, 0.6], solid, solid]), 3.1 / 6, 0.5],
    [lightOf(6, 1, [dark, dark, dark, solid, dark, dark]), 3.02 / 6, 0.5],
    [lightOf(6, 1, [dark, dark, dark, solid, dark, dark]), 3.5 / 6, 0.5],
    [wide, 3.1 / 6, 0.5, { shareFrom: mixedShareFrom(1.25) }],
    [wide, 3.3 / 6, 0.5, { shareFrom: mixedShareFrom(1.25) }],
  ];
  for (const lang of ['WGSL', 'GLSL']) {
    // Every variant beside a head, half way at the layer's half alpha and nearer the floor's texel at its whole.
    for (const kind of kinds) {
      for (const [u, alpha] of [[0.5, 0.5], [0.3, 1]]) {
        near(drawn(lang, kind, beside, u, 0.5, { alpha }).out, wanted(kind, beside, u, 0.5, { alpha }), `${lang} ${kind} at ${u}`);
      }
    }
    for (const [light, u, v] of halves) {
      for (const kind of ['lightFloor', 'lightEntity']) near(drawn(lang, kind, light, u, v).out, wanted(kind, light, u, v), `${lang} ${kind} at ${u}, ${v}`);
    }
    for (const [light, u, v, options] of mixed) {
      near(drawn(lang, 'lightMixed', light, u, v, options).out, wanted('lightMixed', light, u, v, options), `${lang} lightMixed at ${u * light.w}`);
    }
    // E-509: no unshaded colour: an unshaded half draws nothing (discarded), a twin adds 0 and still multiplies the light.
    const none = { unshaded: [0, 0, 0, 1] };
    for (const kind of kinds.filter((k) => k.startsWith('unshaded') || k.startsWith('lightUnshaded'))) {
      const { out, discarded } = drawn(lang, kind, beside, 0.5, 0.5, none);
      assert.equal(discarded, kind.startsWith('unshaded'), `${lang} ${kind}: discarded`);
      if (!discarded) near(out, wanted(kind, beside, 0.5, 0.5, none), `${lang} ${kind}, no unshaded colour`);
    }
  }
});

test("N-510: the mixed variants bind the light's sampler and their share's start where the WebGPU program says, and read the four texels only at an outline, in both languages", () => {
  for (const kind of ['lightMixed', 'unshadedMixed', 'lightUnshadedMixed']) {
    const glsl = lightEdgesGlsl(kind).fragment;
    const wgsl = lightEdgesWgsl(kind);
    // N-699: kept pin: the plain stretch returns before the four texel reads and the four round them, a cost the light
    // cannot show (the four give the stretch's light there too); the share's arithmetic runs above.
    assert.match(glsl, /vec4 stretched = textureLod\(uLight, uv, 0\.0\);\n {2}if \(stretched\.a < 0\.002 \|\| stretched\.a > 1\.0 - 0\.002\) return stretched\.rgb;\n {2}ivec2 size/, kind);
    assert.match(wgsl, /let stretched = textureSampleLevel\(uLight, uLightSampler, uv, 0\.0\);\n {2}if \(stretched\.a < 0\.002 \|\| stretched\.a > 1\.0 - 0\.002\) \{\n {4}return stretched\.rgb;\n {2}\}\n {2}let size/, kind);
    assert.equal(lightEdgesGpuProgram(GpuProgram, kind).layout[2].uLightSampler, 3, kind);
    assert.equal(lightEdgesGpuProgram(GpuProgram, kind).layout[2].edgeShare, 4, kind);
    const declared = wgslResources(wgsl);
    assert.deepEqual([declared.uLightSampler, declared.edgeShare], [
      { at: '2:3', type: 'sampler', access: '' }, { at: '2:4', type: 'EdgeShare', access: 'read' },
    ], kind);
    assert.deepEqual(wgslStruct(wgsl, 'EdgeShare'), { uShareFrom: { offset: 0, size: 4, type: 'f32' } }, kind);
    assert.equal(glslDeclarations(glsl).uniform.uShareFrom, 'float', kind);
  }
  assert.equal(lightEdgesGpuProgram(GpuProgram, 'lightFloor').layout[2].uLightSampler, undefined);
  // Every variant's WGSL declares its bindings where its WebGPU program's layout puts them (the light, the unshaded target
  // and its sampler, the mixed ones' sampler and share; the mark none in group 2).
  for (const kind of LIGHT_EDGES_KINDS) assert.deepEqual(layoutOf(lightEdgesWgsl(kind)), lightEdgesGpuProgram(GpuProgram, kind).layout, kind);
});

test('each variant parses in both languages, reads what it declares, and its quad stands at the mark\'s depth or 0: WebGL\'s clip z, WebGPU\'s depth', () => {
  const balanced = (s, label) => {
    for (const [o, c] of [['(', ')'], ['{', '}'], ['[', ']']]) {
      let d = 0;
      for (const ch of s.replace(/\/\/[^\n]*/g, '')) { if (ch === o) d++; else if (ch === c) d--; }
      assert.equal(d, 0, `${label}: ${o}${c}`);
    }
  };
  const corner = { aPosition: [3, 4], aUV: [0.25, 0.75] };
  for (const kind of LIGHT_EDGES_KINDS) {
    const { vertex, fragment } = lightEdgesGlsl(kind);
    balanced(vertex, `${kind} vertex`);
    balanced(fragment, `${kind} fragment`);
    // The WGSL parses as WebGPU's parser does (a syntax error throws), with its two entries.
    const wgsl = lightEdgesWgsl(kind);
    assert.deepEqual(wgslEntries(wgsl), { vertex: ['mainVert'], fragment: ['mainFrag'], compute: [] }, kind);
    // The corner (3, 4) of a 4 x 4 canvas, both languages run: where the matrices put it, its uv handed on, at the mark's
    // depth for the mark (WebGL's depth is (z + 1) / 2, so its clip z is 2d - 1) and 0 for the others.
    const depth = kind === 'mark' ? LIGHT_EDGES_MARK_DEPTH : 0;
    const webgpu = runWgsl(runnable(wgsl), 'mainVert', corner, QUAD_MATRICES).out;
    const webgl = runWgsl(`${runnable(wgsl)}\n${glslAsWgsl({ vertex, fragment })}`, 'glslVert', corner, QUAD_MATRICES).out;
    near(webgpu.position, [0.5, -1, depth, 1], `${kind} WGSL`);
    near(webgl.gl_Position, [0.5, -1, kind === 'mark' ? depth * 2 - 1 : 0, 1], `${kind} GLSL`);
    near(webgpu.vUV, corner.aUV, kind);
    near(webgl.vUV, corner.aUV, kind);
    // The GLSL's interface: the uv in, the light and the layer's colour (none for the mark), the unshaded target for the
    // variants that add it (and the twins), the share's start for the mixed ones. Its arithmetic is run above.
    const d = glslDeclarations(fragment);
    const readsUnshaded = kind.startsWith('unshaded') || kind.startsWith('lightUnshaded');
    assert.deepEqual([d.in.vUV, d.uniform.uLight, d.uniform.uColor, d.uniform.uUnshaded, d.uniform.uShareFrom], [
      'vec2', kind === 'mark' ? undefined : 'sampler2D', kind === 'mark' ? undefined : 'vec4', readsUnshaded ? 'sampler2D' : undefined,
      kind.endsWith('Mixed') ? 'float' : undefined,
    ], kind);
  }
  assert.throws(() => lightEdgesGlsl('nope'), /no kind/);
});

/**
 * The light pass's WGSL with faces and the ids map, as the renderer makes it (pixi/lighting.js: lightingSource, then its
 * lights' cap), run for one pixel of a 4 x 4 target whose face map and ids map hold `face` and `ids` everywhere: a 100 x
 * 100 canvas at zoom 1, ambient 0.1, a white sun of 0.5 straight overhead, no light in any tile, the layer's alpha `alpha`.
 */
function lightPassPixel(flags, { face = [0, 0, 0, 0], ids = [0, 0, 0, 1], alpha = 1 } = {}) {
  const wgsl = lightingSource(shader('lightingBasic.wgsl'), { faces: true, sunMap: false, ids: true, ...flags }).replace(/MAX_LIGHTS/g, '64');
  const everywhere = (texel) => wgslTexture(4, 4, new Float32Array(Array(16).fill(texel).flat()));
  const uniforms = {
    uCameraPos: [0, 0], uZoom: 1, uViewport: [100, 100], uFullCanvasSize: [100, 100], uCameraRot: [1, 0],
    uBaseAmbient: 0.1, uSunIntensity: 0.5, uSunR: 1, uSunG: 1, uSunB: 1, uGroundInvScaleY: 1, uFaceLight: [1, 0, 0, 1], uFaceSun: [0, 0, 1, 1],
  };
  const resources = { uniforms, uFaceMap: everywhere(face), localUniforms: { uColor: [1, 1, 1, alpha] } };
  if (wgslResources(wgsl).uFaceIds) resources.uFaceIds = everywhere(ids);
  return runWgsl(wgsl, 'mainFrag', { position: [2.5, 2.5, 0, 1] }, resources).out;
}

test("the light pass's EDGES: the floor's texels leave alpha 0 with it, 1 without; an entity's the ids map's cover", () => {
  // The floor (no face): its light, 0.1 + 0.5, with alpha 0 and as it is with the edges; without them the pass may be
  // drawn on the canvas, so it mixes its light toward white by the layer's alpha (DBG-3), alpha 1.
  near(lightPassPixel({ edges: true }, { alpha: 0.5 }), [0.6, 0.6, 0.6, 0], 'the floor, edges');
  near(lightPassPixel({ edges: false }, { alpha: 0.5 }), [0.8, 0.8, 0.8, 1], 'the floor, no edges');
  // N-510: an entity's texel (a flat face, entity 7) keeps the ids map's alpha (how much of the texel it covers) with the
  // edges, 1 without them or without the ids map; its light the same.
  const entity = { face: [254 / 255, 254 / 255, 0, 0], ids: [0, 7 / 255, 1 / 255, 0.75] };
  const covered = lightPassPixel({ edges: true }, entity);
  assert.equal(covered[3], 0.75, 'an entity with the edges: its cover');
  near(lightPassPixel({ edges: false }, entity), [...covered.slice(0, 3), 1], 'without the edges');
  near(lightPassPixel({ edges: true, ids: false }, entity), [...covered.slice(0, 3), 1], 'without the ids map');
  // The GLSL twin: the flag changes no declaration (its two lines are the WGSL's, run above).
  const glsl = shader('lightingBasic.frag.glsl');
  const flags = { faces: true, sunMap: true, ids: true };
  assert.deepEqual(glslDeclarations(lightingSource(glsl, { ...flags, edges: true })), glslDeclarations(lightingSource(glsl, flags)));
  assert.deepEqual(glslDeclarations(lightingSource(glsl, flags)).out, { finalColor: 'vec4' });
});

test("OL-14: walls ask for the entities' depth where the light is under the canvas's size and its edges are on", () => {
  const walls = { enabled: true, walls: true, resolution: 0.25 };
  assert.equal(wallEdgesWanted(walls), true, 'walls, the default resolution');
  assert.equal(wallEdgesWanted({ ...walls, resolution: 0.5 }), true);
  assert.equal(wallEdgesWanted({ ...walls, resolution: 1 }), false, "at the canvas's size nothing is stretched");
  assert.equal(wallEdgesWanted({ ...walls, resolution: undefined }), false, "no resolution is the canvas's size");
  assert.equal(wallEdgesWanted({ ...walls, lightEdges: false }), false, 'the scene turned the edges off');
  assert.equal(wallEdgesWanted({ ...walls, walls: false }), false, 'no walls');
  assert.equal(wallEdgesWanted({ ...walls, enabled: false }), false, 'no lighting');
  assert.equal(wallEdgesWanted(undefined), false);
});

test("a light splat's host draws it in RGB alone: Pixi's colour mask is 14 on WebGL (red 8 ... alpha 1), 7 on WebGPU's writeMask", () => {
  for (const [useWebGpu, rgb] of [[false, 14], [true, 7]]) {
    const calls = [];
    const renderer = { colorMask: { setMask: (m) => calls.push(m) } };
    const host = rgbOnlyHost(new Container(), useWebGpu);
    const steps = host.children.filter((c) => typeof c.render === 'function');
    steps.forEach((s) => s.render(renderer));
    assert.deepEqual(calls, [rgb, 15], useWebGpu ? 'WebGPU' : 'WebGL');
  }
});

/** The hosts on both backends' programs (no GPU: Pixi's objects only), over a 4 x 4 light and an 8 x 8 unshaded target. */
function edgeHosts(useWebGpu, dualSource, mixed = false) {
  const env = { useWebGpu, GlProgram, GpuProgram, dualSource, mixed };
  const geometry = lightEdgesQuad(new Buffer({ data: new Float32Array(8), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST }));
  const light = new TextureSource({ width: 4, height: 4 });
  const unshaded = new TextureSource({ width: 8, height: 8 });
  const lightHost = lightEdgesHost(env, geometry, light);
  const unshadedHost = unshadedEdgesHost(env, geometry, light, unshaded, lightHost);
  return { light, unshaded, lightHost, unshadedHost };
}

/**
 * What a host draws, in order: each step's stencil mode, reference and colour mask; each mesh's kind, state and whether
 * it is hidden. E-573: Pixi's WebGPU pipeline writes no colour under RENDERING_MASK_ADD whatever the colour mask (WebGL's
 * does): a mesh drawn there would show nothing on WebGPU alone, so none may be.
 */
function hostSteps(host) {
  const out = [];
  const under = { mode: STENCIL_OFF, mask: 15 };
  const renderer = {
    stencil: { setStencilMode: (mode, ref) => { under.mode = mode; out.push(`stencil ${mode} ref ${ref}`); } },
    colorMask: { setMask: (m) => { under.mask = m; out[out.length - 1] += ` colour ${m}`; } },
  };
  for (const child of host.children) {
    if (child instanceof RenderStep) {
      child.render(renderer);
      continue;
    }
    const s = child.state;
    out.push(`${child.label.replace('weed-light-edges-', '')} depth ${s.depthTest} ${s.blend ? s.blendMode : 'no blend'}${child.visible ? '' : ' (hidden)'}`);
    if (under.mode === STENCIL_MASK_ADD) assert.equal(under.mask, 0, `${child.label}: colour drawn while the mark is made`);
  }
  return out;
}

test('the hosts draw the mark (colour off, depth-tested), then each half under its stencil test; nothing that writes colour is drawn while the mark is made, both backends', () => {
  for (const useWebGpu of [false, true]) {
    const { light, unshaded, lightHost, unshadedHost } = edgeHosts(useWebGpu, false);
    const run = hostSteps;
    const label = useWebGpu ? 'WebGPU' : 'WebGL';
    assert.deepEqual(run(lightHost.host), [
      `stencil ${STENCIL_MASK_ADD} ref 0 colour 0`,
      'mark depth true no blend',
      `stencil ${STENCIL_MASK_ACTIVE} ref 1 colour 15`,
      'lightFloor depth false multiply',
      `stencil ${STENCIL_INVERSE_ACTIVE} ref 1 colour 15`,
      'lightEntity depth false multiply',
      `stencil ${STENCIL_OFF} ref 0 colour 15`,
    ], label);
    assert.deepEqual(run(unshadedHost.host), [
      `stencil ${STENCIL_MASK_ACTIVE} ref 1 colour 15`,
      'unshadedFloor depth false add',
      `stencil ${STENCIL_INVERSE_ACTIVE} ref 1 colour 15`,
      'unshadedEntity depth false add',
      `stencil ${STENCIL_OFF} ref 0 colour 15`,
    ], label);
    // The meshes a resize rebinds: every one that reads the light (the mark reads nothing).
    assert.equal(lightHost.meshes.length, 2, label);
    assert.ok(lightHost.meshes.every((m) => m.shader.resources.uLight === light), label);
    assert.ok(unshadedHost.meshes.every((m) => m.shader.resources.uLight === light && m.shader.resources.uUnshaded === unshaded), label);
    // Without dual-source blending no twin: the unshaded layer is its host, shown or hidden.
    assert.deepEqual(unshadedHost.dual, [], label);
    showUnshadedEdges(lightHost, unshadedHost, true, true);
    assert.equal(unshadedHost.host.visible, true, label);
    assert.ok(lightHost.meshes.every((m) => m.visible), label);
    showUnshadedEdges(lightHost, unshadedHost, false, true);
    assert.equal(unshadedHost.host.visible, false, label);
  }
});

test('E-575: with dual-source blending each light half has a twin right after it that adds its unshaded half in the same draw, drawn in its place while the unshaded layer is drawn and the light multiplies, both backends', () => {
  for (const useWebGpu of [false, true]) {
    const { light, unshaded, lightHost, unshadedHost } = edgeHosts(useWebGpu, true);
    const label = useWebGpu ? 'WebGPU' : 'WebGL';
    const lightSteps = (floorHidden, twinHidden) => [
      `stencil ${STENCIL_MASK_ADD} ref 0 colour 0`,
      'mark depth true no blend',
      `stencil ${STENCIL_MASK_ACTIVE} ref 1 colour 15`,
      `lightFloor depth false multiply${floorHidden ? ' (hidden)' : ''}`,
      `lightUnshadedFloor depth false ${LIGHT_EDGES_DUAL_BLEND}${twinHidden ? ' (hidden)' : ''}`,
      `stencil ${STENCIL_INVERSE_ACTIVE} ref 1 colour 15`,
      `lightEntity depth false multiply${floorHidden ? ' (hidden)' : ''}`,
      `lightUnshadedEntity depth false ${LIGHT_EDGES_DUAL_BLEND}${twinHidden ? ' (hidden)' : ''}`,
      `stencil ${STENCIL_OFF} ref 0 colour 15`,
    ];
    assert.deepEqual(hostSteps(lightHost.host), lightSteps(false, true), `${label}: the twins hidden at first`);
    // Drawn, the light multiplying: the twins in the halves' place, the unshaded host hidden (five draws to three).
    showUnshadedEdges(lightHost, unshadedHost, true, true);
    assert.deepEqual(hostSteps(lightHost.host), lightSteps(true, false), label);
    assert.equal(unshadedHost.host.visible, false, label);
    // Another blend on the lighting layer: the halves blend it, the unshaded host adds as before.
    showUnshadedEdges(lightHost, unshadedHost, true, false);
    assert.deepEqual(hostSteps(lightHost.host), lightSteps(false, true), label);
    assert.equal(unshadedHost.host.visible, true, label);
    // Not drawn: the halves alone.
    showUnshadedEdges(lightHost, unshadedHost, false, true);
    assert.deepEqual(hostSteps(lightHost.host), lightSteps(false, true), label);
    assert.equal(unshadedHost.host.visible, false, label);
    // After the twins, WebGL's blend function goes back to 'normal': a later draw that does not blend would keep their
    // src1 factors, and one into two targets (the G-buffer's) is then an error. WebGPU's blend is each pipeline's.
    const children = lightHost.host.children;
    const reset = children[children.indexOf(unshadedHost.dual[1]) + 1];
    assert.ok(reset instanceof RenderStep && reset.label === 'weed-dual-blend-reset', label);
    const modes = [];
    reset.render({ gl: useWebGpu ? undefined : {}, state: { setBlendMode: (m) => modes.push(m) } });
    assert.deepEqual(modes, useWebGpu ? [] : ['normal'], label);
    // A resize rebinds the twins with the added halves: both targets.
    assert.equal(unshadedHost.dual.length, 2, label);
    assert.equal(unshadedHost.meshes.length, 4, label);
    assert.ok(unshadedHost.meshes.every((m) => m.shader.resources.uLight === light && m.shader.resources.uUnshaded === unshaded), label);
  }
});

test("E-575: the twins' programs: two outputs at location 0 (src0 the unshaded colour added, src1 the light multiplied), and Pixi keeps GLSL's #extension first", () => {
  // What each output holds (finalColor / added the unshaded colour, finalColor1 / multiplied the light, the entities'
  // twin with the entities' texels) runs in 'every variant lights a pixel as its JS twin says'.
  const { vertex, fragment } = lightEdgesGlsl('lightUnshadedFloor');
  // N-699: kept pin: WebGL's extension and its second output's blend index are read by a GPU's compiler alone (the
  // interface reader takes no index).
  assert.match(fragment, /^#version 300 es\n#extension GL_EXT_blend_func_extended : require\n/);
  assert.match(fragment, /layout\(location = 0, index = 1\) out vec4 finalColor1;/);
  // Pixi's preprocessing puts its precision lines first; ESSL 3.00 takes #extension only before any other token
  // (buildPixi.mjs patchPixiDualSource's insertVersion). N-699: kept pin: the order of the directives, which only a GPU's
  // compiler refuses.
  const program = GlProgram.from({ vertex, fragment, name: 'test-light-edges-dual' });
  assert.match(program.fragment, /^#version 300 es\n#extension GL_EXT_blend_func_extended : require\n/);
  assert.doesNotMatch(GlProgram.from({ vertex, fragment: lightEdgesGlsl('lightFloor').fragment, name: 'test-light-edges-plain' }).fragment, /#extension/);
  // The WGSL: the extension enabled (none on a plain variant), both outputs at location 0, the added one the blend's
  // src0 and the multiplied one its src1.
  for (const kind of ['lightUnshadedFloor', 'lightUnshadedEntity', 'lightUnshadedMixed']) {
    const wgsl = lightEdgesWgsl(kind);
    assert.deepEqual(wgslEnables(wgsl), ['dual_source_blending'], kind);
    assert.deepEqual(wgslEntry(wgsl, 'mainFrag').outputs, { added: { at: 0, type: 'vec4<f32>' }, multiplied: { at: 0, type: 'vec4<f32>' } }, kind);
    assert.deepEqual(blendSources(wgsl, 'FragOut'), { added: 0, multiplied: 1 }, kind);
  }
  assert.deepEqual(wgslEnables(lightEdgesWgsl('lightFloor')), []);
  // Its own blend id in Pixi's State, so a WebGPU pipeline key tells it from 'normal' (0).
  const state = new State();
  state.blendMode = LIGHT_EDGES_DUAL_BLEND;
  assert.equal(state.blend, true);
  assert.notEqual(state._blendModeId, 0);
});

test('N-510: the mixed hosts: one quad each, no stencil, and with dual-source blending the twin in its place, both backends', () => {
  for (const useWebGpu of [false, true]) {
    const label = useWebGpu ? 'WebGPU' : 'WebGL';
    const { lightHost, unshadedHost } = edgeHosts(useWebGpu, true, true);
    const light = (twin) => [
      `lightMixed depth false multiply${twin ? ' (hidden)' : ''}`,
      `lightUnshadedMixed depth false ${LIGHT_EDGES_DUAL_BLEND}${twin ? '' : ' (hidden)'}`,
    ];
    // The twin's blend reset, the one step of the host, touches neither stencil nor colour mask.
    const steps = () => lightHost.host.children.filter((c) => c instanceof RenderStep).map((c) => c.label);
    assert.deepEqual(steps(), ['weed-dual-blend-reset'], label);
    // One set of uniforms for every mesh of the two hosts.
    assert.ok(lightHost.share !== null);
    for (const mesh of [...lightHost.meshes, ...unshadedHost.meshes]) assert.equal(mesh.shader.resources.edgeShare, lightHost.share, label);
    const drawn = () => hostSteps({ children: lightHost.host.children.filter((c) => !(c instanceof RenderStep)) });
    assert.deepEqual(drawn(), light(false), label);
    assert.deepEqual(hostSteps(unshadedHost.host), ['unshadedMixed depth false add'], label);
    showUnshadedEdges(lightHost, unshadedHost, true, true);
    assert.deepEqual(drawn(), light(true), label);
    assert.equal(unshadedHost.host.visible, false, label);
    showUnshadedEdges(lightHost, unshadedHost, true, false);
    assert.deepEqual(drawn(), light(false), label);
    assert.equal(unshadedHost.host.visible, true, label);
    // Without dual-source blending no twin: the unshaded layer is its host.
    const plain = edgeHosts(useWebGpu, false, true);
    showUnshadedEdges(plain.lightHost, plain.unshadedHost, true, true);
    assert.ok(plain.lightHost.meshes[0].visible && plain.unshadedHost.host.visible, label);
  }
});

test('a resize binds the new targets, with the samplers WebGPU binds apart, on every mesh that reads them, both backends', () => {
  for (const useWebGpu of [false, true]) {
    for (const mixed of [false, true]) {
      const { lightHost, unshadedHost } = edgeHosts(useWebGpu, true, mixed);
      const light = new TextureSource({ width: 5, height: 5 });
      const unshaded = new TextureSource({ width: 10, height: 10 });
      bindEdgeTargets(lightHost.meshes, light, unshaded);
      bindEdgeTargets(unshadedHost.meshes, light, unshaded);
      const label = `${useWebGpu ? 'WebGPU' : 'WebGL'}${mixed ? ', mixed' : ''}`;
      for (const mesh of [...lightHost.meshes, ...unshadedHost.meshes]) {
        const res = mesh.shader.resources;
        assert.equal(res.uLight, light, label);
        assert.equal(res.uLightSampler, useWebGpu && mixed ? light.style : undefined, label);
        const added = unshadedHost.meshes.includes(mesh);
        assert.equal(res.uUnshaded, added ? unshaded : undefined, label);
        assert.equal(res.uUnshadedSampler, added && useWebGpu ? unshaded.style : undefined, label);
      }
    }
  }
});

test("N-299: where the entities marked the stencil themselves, the hosts draw no mark quad and take the floor where the stencil is 0, both backends", () => {
  for (const useWebGpu of [false, true]) {
    const env = { useWebGpu, GlProgram, GpuProgram, dualSource: false, entityMark: true };
    const geometry = lightEdgesQuad(new Buffer({ data: new Float32Array(8), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST }));
    const light = new TextureSource({ width: 4, height: 4 });
    const lightHost = lightEdgesHost(env, geometry, light);
    const unshadedHost = unshadedEdgesHost(env, geometry, light, new TextureSource({ width: 8, height: 8 }), lightHost);
    const label = useWebGpu ? 'WebGPU' : 'WebGL';
    assert.deepEqual(hostSteps(lightHost.host), [
      `stencil ${STENCIL_MASK_ACTIVE} ref 0 colour 15`,
      'lightFloor depth false multiply',
      `stencil ${STENCIL_INVERSE_ACTIVE} ref 0 colour 15`,
      'lightEntity depth false multiply',
      `stencil ${STENCIL_OFF} ref 0 colour 15`,
    ], label);
    assert.deepEqual(hostSteps(unshadedHost.host), [
      `stencil ${STENCIL_MASK_ACTIVE} ref 0 colour 15`,
      'unshadedFloor depth false add',
      `stencil ${STENCIL_INVERSE_ACTIVE} ref 0 colour 15`,
      'unshadedEntity depth false add',
      `stencil ${STENCIL_OFF} ref 0 colour 15`,
    ], label);
    assert.equal(lightHost.meshes.length, 2, label);
  }
});

test("N-299: the entities' mark keeps only the solid texels (the G-buffer's cut: alpha 0.5 and up under a tint that is not additive), both languages", () => {
  const glsl = shader('instancedSprite.frag.glsl');
  const marked = entityMarkGlsl(glsl);
  // N-699: kept pin: the GLSL sprite program has no CPU run (its WGSL twin's mark runs below): its one line after the
  // tint's alpha, the rest as it was.
  assert.match(marked, /float ia = abs\(vColor\.a\);\n.*\n {2}if \(t\.a \* vColor\.a < 0\.5\) discard;\n/);
  assert.equal(marked.replace(/ {2}\/\/ N-299[^\n]*\n {2}if \(t\.a[^\n]*\n/, ''), glsl, 'the rest as it was');
  // Its own entry, after the module as it was (the colour entries untouched).
  const wgsl = mipmapBiasSource(shader('instancedSprite.wgsl'), -1);
  const markedWgsl = entityMarkWgsl(wgsl);
  assert.ok(markedWgsl.startsWith(wgsl));
  assert.deepEqual(wgslEntries(markedWgsl).fragment, [...wgslEntries(wgsl).fragment, ENTITY_MARK_ENTRY]);
  // The mark's pixel, run: kept (writing 0, the colour off) where the texel's alpha times the tint's is half or more,
  // discarded under it and under an additive tint (its alpha negative).
  for (const [texelAlpha, tintAlpha, kept] of [[1, 1, true], [0.5, 1, true], [0.49, 1, false], [1, 0.5, true], [0.8, 0.6, false], [1, -1, false]]) {
    const { out, discarded } = spritePixelRun(markedWgsl, ENTITY_MARK_ENTRY, { vColor: [1, 1, 1, tintAlpha] }, { texel: Array(4).fill(texelAlpha) });
    assert.equal(discarded, !kept, `texel ${texelAlpha}, tint ${tintAlpha}`);
    if (kept) assert.deepEqual(out, [0, 0, 0, 0]);
  }
  // N-699: kept pin: the texel read is mainFrag's with its mip bias (-1), which the CPU's sampling (one level, no
  // neighbours) cannot show.
  const entry = markedWgsl.slice(wgsl.length);
  assert.match(entry, new RegExp(`fn ${ENTITY_MARK_ENTRY}\\(in: VertexOut\\) -> @location\\(0\\) vec4<f32> \\{\\n {2}let t = textureSampleBias\\(uTexture, uSampler, weedUv\\([^\\n]*, -1\\.000\\);\\n`));
  assert.throws(() => entityMarkGlsl('void main() {}\n'), /stencil mark/);
  assert.throws(() => entityMarkWgsl('fn mainVert() {}\n'), /stencil mark/);
});
