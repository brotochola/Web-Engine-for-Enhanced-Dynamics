/**
 * DX-LIGHTEDGES (src/render/lightEdges.js): the light shown without crossing the floor's edges. The selection rule on
 * its JS twin, the programs' text in both languages, the light pass's EDGES flag, and what the hosts draw in order.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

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
  // The programs: the floor's halves read the 12 texels of the next ring in the fallback, the entities' do not.
  const reads = (s, call) => s.split(call).length - 1;
  for (const kind of ['lightFloor', 'unshadedFloor', 'lightUnshadedFloor']) {
    assert.equal(reads(lightEdgesGlsl(kind).fragment, 'texelFetch(uLight'), 16, `${kind} GLSL`);
    assert.equal(reads(lightEdgesWgsl(kind), 'textureLoad(uLight'), 16, `${kind} WGSL`);
  }
  for (const kind of ['lightEntity', 'unshadedEntity', 'lightUnshadedEntity']) {
    assert.equal(reads(lightEdgesGlsl(kind).fragment, 'texelFetch(uLight'), 4, `${kind} GLSL`);
    assert.equal(reads(lightEdgesWgsl(kind), 'textureLoad(uLight'), 4, `${kind} WGSL`);
  }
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

test("N-510: the mixed variants read the light stretched first, and the four texels and their surroundings only at an outline, in both languages", () => {
  for (const kind of ['lightMixed', 'unshadedMixed', 'lightUnshadedMixed']) {
    const glsl = lightEdgesGlsl(kind).fragment;
    const wgsl = lightEdgesWgsl(kind);
    assert.match(glsl, /vec4 stretched = textureLod\(uLight, uv, 0\.0\);\n {2}if \(stretched\.a < 0\.002 \|\| stretched\.a > 1\.0 - 0\.002\) return stretched\.rgb;\n {2}ivec2 size/, kind);
    assert.match(wgsl, /let stretched = textureSampleLevel\(uLight, uLightSampler, uv, 0\.0\);\n {2}if \(stretched\.a < 0\.002 \|\| stretched\.a > 1\.0 - 0\.002\) \{\n {4}return stretched\.rgb;\n {2}\}\n {2}let size/, kind);
    for (const [source, read] of [[glsl, 'texelFetch(uLight'], [wgsl, 'textureLoad(uLight']]) {
      assert.equal(source.split(read).length - 1, 4, kind);
      assert.match(source, /share = clamp\(\(stretched\.a \* 3\.0 - around \* 0\.5 - (edgeShare\.)?uShareFrom\) \* 2\.5, 0\.0, 1\.0\);/, kind);
    }
    assert.equal(lightEdgesGpuProgram(GpuProgram, kind).layout[2].uLightSampler, 3, kind);
    assert.match(wgsl, /@group\(2\) @binding\(3\) var uLightSampler: sampler;/, kind);
    assert.equal(lightEdgesGpuProgram(GpuProgram, kind).layout[2].edgeShare, 4, kind);
    assert.match(wgsl, /@group\(2\) @binding\(4\) var<uniform> edgeShare: EdgeShare;/, kind);
    assert.match(glsl, /uniform float uShareFrom;/, kind);
  }
  assert.equal(lightEdgesGpuProgram(GpuProgram, 'lightFloor').layout[2].uLightSampler, undefined);
});

test('each variant bakes its kind and the mark its depth, in both languages, with balanced text', () => {
  const balanced = (s, label) => {
    for (const [o, c] of [['(', ')'], ['{', '}'], ['[', ']']]) {
      let d = 0;
      for (const ch of s.replace(/\/\/[^\n]*/g, '')) { if (ch === o) d++; else if (ch === c) d--; }
      assert.equal(d, 0, `${label}: ${o}${c}`);
    }
  };
  for (const kind of LIGHT_EDGES_KINDS) {
    const { vertex, fragment } = lightEdgesGlsl(kind);
    balanced(vertex, `${kind} vertex`);
    balanced(fragment, `${kind} fragment`);
    balanced(lightEdgesWgsl(kind), `${kind} wgsl`);
  }
  // WebGL's clip z for the mark's depth, WebGPU's the depth itself.
  assert.match(lightEdgesGlsl('mark').vertex, new RegExp(`, ${String(LIGHT_EDGES_MARK_DEPTH * 2 - 1).replace('.', '\\.')}, 1\\.0\\)`));
  assert.match(lightEdgesWgsl('mark'), new RegExp(`, ${String(LIGHT_EDGES_MARK_DEPTH).replace('.', '\\.')}, 1\\.0\\)`));
  assert.match(lightEdgesGlsl('lightFloor').fragment, /- 0\.0\), vec4\(0\.5\)\)/);
  assert.match(lightEdgesGlsl('lightEntity').fragment, /- 1\.0\), vec4\(0\.5\)\)/);
  assert.match(lightEdgesWgsl('unshadedEntity'), /- 1\.0\), vec4<f32>\(0\.5\)\)/);
  assert.match(lightEdgesGlsl('unshadedFloor').fragment, /uniform sampler2D uUnshaded;/);
  assert.doesNotMatch(lightEdgesGlsl('lightFloor').fragment, /uUnshaded/);
  assert.throws(() => lightEdgesGlsl('nope'), /no kind/);
});

test("the light pass's EDGES: the floor's texels leave alpha 0 with it, 1 without, in both languages", () => {
  const flags = { faces: true, sunMap: true, ids: true };
  const glsl = shader('lightingBasic.frag.glsl');
  const wgsl = shader('lightingBasic.wgsl');
  assert.match(lightingSource(glsl, { ...flags, edges: true }), /finalColor = vec4\(totalLight, 0\.0\);/);
  assert.doesNotMatch(lightingSource(glsl, { ...flags, edges: true }), /finalColor = vec4\(totalLight, 1\.0\);/);
  // DBG-3: without EDGES the pass may be drawn on the canvas, so it mixes its light toward white by the layer's alpha.
  assert.match(lightingSource(glsl, flags), /finalColor = vec4\(mix\(vec3\(1\.0\), totalLight, uColor\.a\), 1\.0\);/);
  assert.doesNotMatch(lightingSource(glsl, flags), /finalColor = vec4\(totalLight, 0\.0\);/);
  assert.match(lightingSource(wgsl, { ...flags, edges: true }), /return vec4<f32>\(totalLight, 0\.0\);/);
  assert.match(lightingSource(wgsl, flags), /return vec4<f32>\(mix\(vec3<f32>\(1\.0\), totalLight, localUniforms\.uColor\.a\), 1\.0\);/);
  // N-510: an entity's texel keeps the ids map's alpha (how much of the texel it covers) with the edges, 1 without them or
  // without the ids map.
  for (const [source, entity] of [
    [glsl, /finalColor = vec4\(weedDither\(min\(faceLight\(fragWorld, face, selfId, selfOn\), vec3\(1\.0\)\), ditherAt\), cover\);/],
    [wgsl, /return vec4<f32>\(weedDither\(min\(faceLight\(fragWorld, face, selfId, selfOn\), vec3<f32>\(1\.0\)\), ditherAt\), cover\);/],
  ]) {
    const own = /cover = ids\.a;/;
    assert.match(lightingSource(source, { ...flags, edges: true }), entity);
    assert.match(lightingSource(source, { ...flags, edges: true }), own);
    assert.doesNotMatch(lightingSource(source, flags), own);
    assert.doesNotMatch(lightingSource(source, { ...flags, ids: false, edges: true }), own);
    assert.match(source, /(float|var) cover = 1\.0;/);
  }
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
  const { vertex, fragment } = lightEdgesGlsl('lightUnshadedFloor');
  assert.match(fragment, /^#version 300 es\n#extension GL_EXT_blend_func_extended : require\n/);
  assert.match(fragment, /layout\(location = 0, index = 1\) out vec4 finalColor1;/);
  assert.match(fragment, /finalColor1 = vec4\(mix\(vec3\(1\.0\), light, uColor\.a\), 1\.0\);/);
  assert.match(lightEdgesGlsl('lightUnshadedEntity').fragment, /- 1\.0\), vec4\(0\.5\)\)/, "the entities' twin takes the entities' texels");
  // Pixi's preprocessing puts its precision lines first; ESSL 3.00 takes #extension only before any other token
  // (buildPixi.mjs patchPixiDualSource's insertVersion).
  const program = GlProgram.from({ vertex, fragment, name: 'test-light-edges-dual' });
  assert.match(program.fragment, /^#version 300 es\n#extension GL_EXT_blend_func_extended : require\n/);
  assert.doesNotMatch(GlProgram.from({ vertex, fragment: lightEdgesGlsl('lightFloor').fragment, name: 'test-light-edges-plain' }).fragment, /#extension/);
  const wgsl = lightEdgesWgsl('lightUnshadedFloor');
  assert.match(wgsl, /^enable dual_source_blending;\n/);
  assert.match(wgsl, /@location\(0\) @blend_src\(1\) multiplied: vec4<f32>/);
  assert.match(wgsl, /fn mainFrag\(in: VertexOut\) -> FragOut \{/);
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
  assert.match(marked, /float ia = abs\(vColor\.a\);\n.*\n {2}if \(t\.a \* vColor\.a < 0\.5\) discard;\n/);
  assert.equal(marked.replace(/ {2}\/\/ N-299[^\n]*\n {2}if \(t\.a[^\n]*\n/, ''), glsl, 'the rest as it was');
  // Its own entry, after the module as it was (the colour entries untouched); the texel read mainFrag's, mip bias and all.
  const wgsl = mipmapBiasSource(shader('instancedSprite.wgsl'), -1);
  const markedWgsl = entityMarkWgsl(wgsl);
  assert.ok(markedWgsl.startsWith(wgsl));
  const entry = markedWgsl.slice(wgsl.length);
  assert.match(entry, new RegExp(`fn ${ENTITY_MARK_ENTRY}\\(in: VertexOut\\) -> @location\\(0\\) vec4<f32> \\{\\n {2}let t = textureSampleBias\\(uTexture, uSampler, weedUv\\([^\\n]*, -1\\.000\\);\\n`));
  assert.match(entry, /if \(t\.a \* in\.vColor\.a < 0\.5\) \{ discard; \}\n {2}return vec4<f32>\(0\.0\);/);
  assert.throws(() => entityMarkGlsl('void main() {}\n'), /stencil mark/);
  assert.throws(() => entityMarkWgsl('fn mainVert() {}\n'), /stencil mark/);
});
