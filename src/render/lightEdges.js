/**
 * DX-LIGHTEDGES: the light, computed at a share of the canvas's size (lighting.resolution), shown on the canvas without
 * crossing the edges between the floor and what stands on it. Stretched as a plain texture, a light texel straddling a
 * head and the shaded floor behind it gave the floor beside the head the head's light (a bright rim one or two light
 * texels wide); at resolution 1 there is none, at four times the light pass's cost.
 *
 * The entities write the canvas's depth (pixel depth, DX-DEPTH); the floor and every layer that is not the entities'
 * write none, so the cleared 1 stays there. The light pass leaves, in each texel's alpha, which of the two it lit (0 the
 * floor, 1 something with a G-buffer entry: lightingSource's EDGES). On the canvas, in the lighting layer's place:
 *
 * 1. a quad over the canvas at depth MARK_DEPTH, depth-tested (less), colour off, adds 1 to the stencil where it passes:
 *    where nothing wrote depth, the floor (Pixi's RENDERING_MASK_ADD: equal to 0, +1 where stencil and depth pass);
 * 2. the floor's light where the stencil is 1 (MASK_ACTIVE): each pixel takes the four light texels round it, as a
 *    bilinear read would, but only those the floor lit (alpha 0);
 * 3. the entities' light where it is not (INVERSE_MASK_ACTIVE): only the texels an entity lit (alpha 1);
 * 4. the stencil test off. The marks stay until the canvas is cleared: the unshaded layer's two halves read them too
 *    (unshadedEdgesHost), so an unshaded pixel's light is the same in both of its terms.
 *
 * E-575: while the unshaded layer is drawn, a backend with dual-source blending draws each light half and its unshaded
 * half as one (the light multiplied, the unshaded colour added, in one blend): the mark and two draws.
 *
 * N-299: where the entities write no depth (a flat view, pitch 90 or 0: pixel depth is the oblique camera's), they mark
 * the stencil themselves, in a draw of their own right after their colour draw (InstancedSpriteBatch.markHost): the same
 * instances and vertex shaders, the colour off, 'always, replace with 1' (Pixi's stencil mark, scripts/buildPixi.mjs
 * patchPixiStencilMark) where a texel is solid by the G-buffer's cut (alpha 0.5 and up under a tint that is not additive:
 * entityMarkGlsl, entityMarkWgsl), so the mark covers what the light's G-buffer counts an entity's, the depth's opaque
 * pixels' twin, and no draw's order changes. No mark quad then: the floor is where the stencil is 0, the entities where
 * it is not (env.entityMark). Pixel depth forced there ordered overlapping sprites by their foot (the landing scene's
 * letters moved); E-448's opaque pass writes depth only on the frames where it pays. Marked from the colour draw itself,
 * with only the transparent texels discarded, the soft pixels (alpha under 0.5) marked too: each sprite's antialiased
 * outline took the entity's light, a pixel-wide bright line over its own shadow (1366 pixels brighter than the light at
 * the canvas's size by more than 12 levels round dxCaptureScene's walls, against 747 for the stretched light's rim).
 *
 * N-510: where the entities write neither depth nor that mark (a flat view without walls), the light was stretched as a
 * plain texture: a rim two to four px wide, as bright as the person, on the shaded floor round them. No stencil there: one
 * quad tells the two apart by the light's own alpha, which holds how much of the texel the entity covers (the ids map's:
 * faceMap.js idsTexel), and what that leaves uncertain ends up a little dark inside the sprite, never lit on the floor
 * beside it (mixedLightGlsl): less exact than the stencil on a bright shape in the dark, so walls keep theirs. N-299's
 * mark for every flat view took the rim off too, but marking each sprite cost as much as its colour draw (Predator, 13 400
 * sprites: the frame from 3.4 to 4.9 ms on the Radeon).
 *
 * A pixel none of whose four texels is of its kind (a thin thing smaller than a texel) takes all four, as before; N-481:
 * a floor pixel first takes the floor's texels of the 4 x 4 block round it (nextRingLines: with a nearest atlas a
 * sprite's G-buffer covers a canvas pixel more on one side, so the floor pixel beside it had only the entity's). Each
 * mesh is a variant with its kind baked in (no uniform buffer of its own on WebGPU). Pixi compares depth with less only
 * (both backends), hence the stencil for the entities' half. Two quads more than the plain stretch, four texel reads a
 * pixel instead of one filtered read.
 *
 * E-573 (tried and measured, 2026-11-28): one quad choosing its kind per pixel as exactly needs a mask a program can read,
 * and the canvas's floor/entity split lives only in its depth and stencil, which a WebGL program cannot read. The mark cannot
 * be folded into the floor's half either: Pixi's WebGPU pipeline writes no colour under RENDERING_MASK_ADD (whatever
 * the colour mask says), and on the Radeon (Vega) a depth-tested half that writes colour costs more than the mark plus
 * a stencil-tested half in Predator light3d (+0.10 ms; every half by the depth test, +0.3 ms).
 */

import { Container, Geometry, Mesh, Shader, State, UniformGroup } from '../vendor/pixi.min.js';
import {
  RenderStep, STENCIL_INVERSE_ACTIVE, STENCIL_MASK_ACTIVE, STENCIL_MASK_ADD, STENCIL_OFF, colorMaskStep, stencilStep,
} from './renderStep.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { PIXI_GROUPS_WGSL } from './shaderChunks.js';

/**
 * OL-14: whether a scene's walls ask for the entities' depth (pixel depth, with an oblique camera). A wall's own picture
 * is lit where the floor behind it is in its shadow; with the light drawn at a share of the canvas and stretched as a plain
 * texture, the wall's light spilled a texel or two onto the shaded floor round its outline. The edges above need the
 * entities' depth to tell the two apart, or (N-299) where they write none, their stencil mark. Not where the scene turned
 * the edges off.
 * @param {object} [lighting] config.lighting, its defaults applied
 */
export function wallEdgesWanted(lighting) {
  if (!lighting || lighting.enabled !== true || lighting.walls !== true) return false;
  const resolution = Number(lighting.resolution);
  return resolution > 0 && resolution < 1 && lighting.lightEdges !== false;
}

/**
 * N-299: the entities' mark's fragment from a sprite program's colour fragment (instancedSprite.frag.glsl): the same
 * texel read, and every texel discarded but the solid ones, alpha 0.5 and up under a tint that is not additive (the
 * G-buffer's cut, faceMap.js); the colour it leaves is not written (the mark's host turns the colour off).
 * @param {string} source
 * @returns {string}
 */
export function entityMarkGlsl(source) {
  const after = '  float ia = abs(vColor.a);\n';
  const at = source.indexOf(after);
  if (at < 0 || source.indexOf(after, at + after.length) >= 0) {
    throw new Error('WeedJS: the entities\' stencil mark (N-299) needs the sprite fragment\'s tint alpha (ia) once');
  }
  return `${source.slice(0, at + after.length)}  // N-299 (lightEdges.js): only the solid texels mark the stencil.\n` +
    `  if (t.a * vColor.a < 0.5) discard;\n${source.slice(at + after.length)}`;
}

/** N-299: the mark's fragment entry in a sprite WGSL module (entityMarkWgsl). */
export const ENTITY_MARK_ENTRY = 'mainFragMark';

/**
 * N-299: a sprite WGSL module (instancedSprite.wgsl, or its indexed and by-row forms) with the mark's fragment entry
 * (ENTITY_MARK_ENTRY): mainFrag's texel read, the solid texels kept as entityMarkGlsl keeps them, nothing written.
 * @param {string} source
 * @returns {string}
 */
export function entityMarkWgsl(source) {
  const head = 'fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {\n';
  const at = source.indexOf(head);
  const end = at < 0 ? -1 : source.indexOf(';\n', at + head.length);
  const read = end < 0 ? '' : source.slice(at + head.length, end + 2);
  if (!/^ {2}let t = textureSample/.test(read) || source.indexOf(head, at + head.length) >= 0) {
    throw new Error('WeedJS: the entities\' stencil mark (N-299) needs the sprite WGSL\'s mainFrag, its texel read first');
  }
  return `${source}
// N-299 (lightEdges.js): the entities' mark, only the solid texels.
@fragment
fn ${ENTITY_MARK_ENTRY}(in: VertexOut) -> @location(0) vec4<f32> {
${read}  if (t.a * in.vColor.a < 0.5) { discard; }
  return vec4<f32>(0.0);
}
`;
}

/** The depth the mark quad stands at: behind every entity pixel in the view (DX-DEPTH's values there stay under 0.96),
 * in front of the cleared 1. */
export const LIGHT_EDGES_MARK_DEPTH = 0.999;
/** What a light texel's alpha says it lit (lightingSource's EDGES). */
export const LIGHT_EDGES_FLOOR = 0;
export const LIGHT_EDGES_ENTITY = 1;

/**
 * The variants: the mark, the light's two halves, the unshaded layer's two halves, and (E-575) each light half with its
 * unshaded half in one draw. N-510: 'Mixed', those three with both halves in one quad.
 */
export const LIGHT_EDGES_KINDS = Object.freeze([
  'mark', 'lightFloor', 'lightEntity', 'unshadedFloor', 'unshadedEntity', 'lightUnshadedFloor', 'lightUnshadedEntity',
  'lightMixed', 'unshadedMixed', 'lightUnshadedMixed',
]);

/**
 * E-575: Pixi's dual-source blend (scripts/buildPixi.mjs patchPixiDualSource): colour = src0 + dst x src1. The light and
 * unshaded halves in one draw each: src1 the light (the multiplied half), src0 the unshaded colour where the light is
 * short of it (the added half). The canvas then rounds once where the two draws rounded twice: a channel may move by 1
 * where an unshaded colour is added, nowhere else (src0 is 0 there).
 */
export const LIGHT_EDGES_DUAL_BLEND = 'weed-multiply-add';

function kindClass(kind) {
  return kind === 'lightEntity' || kind === 'unshadedEntity' || kind === 'lightUnshadedEntity' ? LIGHT_EDGES_ENTITY : LIGHT_EDGES_FLOOR;
}

/** The variants that read the unshaded target: the added halves and the dual-source ones. */
function readsUnshaded(kind) {
  return isUnshadedAlone(kind) || isDualSource(kind);
}

function isUnshadedAlone(kind) {
  return kind === 'unshadedFloor' || kind === 'unshadedEntity' || kind === 'unshadedMixed';
}

function isDualSource(kind) {
  return kind === 'lightUnshadedFloor' || kind === 'lightUnshadedEntity' || kind === 'lightUnshadedMixed';
}

/** N-510: the variants that mix the floor's light and the entity's by the light's own alpha, with no stencil. */
function isMixed(kind) {
  return kind === 'lightMixed' || kind === 'unshadedMixed' || kind === 'lightUnshadedMixed';
}

/** N-510: a stretched alpha under this (half an 8-bit step) has four texels of the floor; over 1 less it, four solid ones. */
const MIXED_FLAT = '0.002';

/** A float literal for both languages. */
function lit(x) {
  const s = String(x);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
}

/**
 * The GLSL vertex shader: the canvas quad in screen px, at clip depth `z` (WebGL's depth is (z + 1) / 2).
 * @param {number} z
 */
function vertexGlsl(z) {
  return `in vec2 aPosition;
in vec2 aUV;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
out vec2 vUV;

void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, ${lit(z)}, 1.0);
  vUV = aUV;
}
`;
}

/**
 * N-481: the next ring round a pixel's four texels, as offsets from the first (b): with the four, the 4 x 4 block whose
 * middle the pixel stands in.
 */
const NEXT_RING = Object.freeze([
  [-1, -1], [0, -1], [1, -1], [2, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [0, 2], [1, 2], [2, 2],
]);
/** The tent's component (wx, wy) for an offset of -1, 0, 1 or 2. */
const TENT_PART = Object.freeze({ '-1': 'x', 0: 'y', 1: 'z', 2: 'w' });

/**
 * N-481: the floor halves' fallback. A floor pixel none of whose four texels the floor lit (a sprite's G-buffer, drawn
 * at the light's size from a nearest atlas, covers one canvas pixel more than the canvas does on one side, so the four
 * round that floor pixel are all the entity's: a one-pixel lit line) takes the floor's texels of the 4 x 4 block round
 * it, weighed by a tent twice as wide as the bilinear one (wx, wy: 1 - f, 2 - f, 1 + f, f for the offsets -1, 0, 1, 2);
 * the four count too (a floor texel among them whose bilinear weight is 0). Lines for both languages: `fetch(ox, oy)`
 * reads the texel at that offset from b; `ringLight` / `ringSum` end holding the floor's light and its weight.
 * @param {number} kindValue
 * @param {{ fetch: (ox: number, oy: number) => string, vec4: string, vec3: string, decl: (type: string, mutable?: boolean) => string }} lang
 */
function nextRingLines(kindValue, lang) {
  const { fetch, vec4, vec3, decl } = lang;
  const lines = [
    '    // N-481 (lightEdges.js): the floor\'s texels among the 4 x 4 round the pixel, by a tent twice as wide.',
    `    ${decl(vec4)} wx = ${vec4}(1.0 - f.x, 2.0 - f.x, 1.0 + f.x, f.x);`,
    `    ${decl(vec4)} wy = ${vec4}(1.0 - f.y, 2.0 - f.y, 1.0 + f.y, f.y);`,
    `    ${decl(vec4)} innerW = ${vec4}(wx.y * wy.y, wx.z * wy.y, wx.y * wy.z, wx.z * wy.z) * mine;`,
    `    ${decl(vec3, true)} ringLight = t00.rgb * innerW.x + t10.rgb * innerW.y + t01.rgb * innerW.z + t11.rgb * innerW.w;`,
    `    ${decl('float', true)} ringSum = innerW.x + innerW.y + innerW.z + innerW.w;`,
  ];
  NEXT_RING.forEach(([ox, oy], k) => {
    lines.push(`    ${decl(vec4)} r${k} = ${fetch(ox, oy)};`);
    lines.push(`    ${decl('float')} k${k} = wx.${TENT_PART[ox]} * wy.${TENT_PART[oy]} * step(abs(r${k}.a - ${lit(kindValue)}), 0.5);`);
    lines.push(`    ringLight += r${k}.rgb * k${k};`);
    lines.push(`    ringSum += k${k};`);
  });
  return lines.join('\n');
}

const GLSL_LANG = Object.freeze({
  fetch: (ox, oy) => `texelFetch(uLight, clamp(i + ivec2(${ox}, ${oy}), ivec2(0), hi), 0)`,
  vec4: 'vec4',
  vec3: 'vec3',
  decl: (type) => type,
});

const WGSL_LANG = Object.freeze({
  fetch: (ox, oy) => `textureLoad(uLight, clamp(i + vec2<i32>(${ox}, ${oy}), vec2<i32>(0), hi), 0)`,
  vec4: 'vec4<f32>',
  vec3: 'vec3<f32>',
  decl: (type, mutable = false) => (mutable ? 'var' : 'let'),
});

/** The four light texels round uv, their bilinear weights (w) and those of kind `kindValue` (own, adding up to sum). */
const fourTexelsGlsl = (kindValue) => `  ivec2 size = textureSize(uLight, 0);
  vec2 p = uv * vec2(size) - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  ivec2 i = ivec2(b);
  ivec2 hi = size - 1;
  vec4 t00 = texelFetch(uLight, clamp(i, ivec2(0), hi), 0);
  vec4 t10 = texelFetch(uLight, clamp(i + ivec2(1, 0), ivec2(0), hi), 0);
  vec4 t01 = texelFetch(uLight, clamp(i + ivec2(0, 1), ivec2(0), hi), 0);
  vec4 t11 = texelFetch(uLight, clamp(i + ivec2(1, 1), ivec2(0), hi), 0);
  vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  vec4 mine = step(abs(vec4(t00.a, t10.a, t01.a, t11.a) - ${lit(kindValue)}), vec4(0.5));
  vec4 own = w * mine;
  float sum = own.x + own.y + own.z + own.w;
`;

/** WGSL: fourTexelsGlsl's lines. */
const fourTexelsWgsl = (kindValue) => `  let size = vec2<i32>(textureDimensions(uLight));
  let p = uv * vec2<f32>(size) - 0.5;
  let b = floor(p);
  let f = p - b;
  let i = vec2<i32>(b);
  let hi = size - vec2<i32>(1);
  let t00 = textureLoad(uLight, clamp(i, vec2<i32>(0), hi), 0);
  let t10 = textureLoad(uLight, clamp(i + vec2<i32>(1, 0), vec2<i32>(0), hi), 0);
  let t01 = textureLoad(uLight, clamp(i + vec2<i32>(0, 1), vec2<i32>(0), hi), 0);
  let t11 = textureLoad(uLight, clamp(i + vec2<i32>(1, 1), vec2<i32>(0), hi), 0);
  let w = vec4<f32>((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  let mine = step(abs(vec4<f32>(t00.a, t10.a, t01.a, t11.a) - ${lit(kindValue)}), vec4<f32>(0.5));
  var own = w * mine;
  var sum = own.x + own.y + own.z + own.w;
`;

/**
 * GLSL: the light at vUV from the four texels round it of kind KIND. None of its kind: the floor's halves look further
 * (N-481, nextRingLines); otherwise, and where the 4 x 4 holds none either, all four (a thin thing smaller than a texel).
 */
function edgeLightGlsl(kindValue) {
  const ring = kindValue === LIGHT_EDGES_FLOOR
    ? `${nextRingLines(kindValue, GLSL_LANG)}\n    if (ringSum > 0.0) return ringLight / ringSum;\n`
    : '';
  return `vec3 edgeLight(vec2 uv) {
${fourTexelsGlsl(kindValue)}  if (sum < 1e-5) {
${ring}    own = w;
    sum = 1.0;
  }
  return (t00.rgb * own.x + t10.rgb * own.y + t01.rgb * own.z + t11.rgb * own.w) / sum;
}
`;
}

/** WGSL: edgeLightGlsl's function. */
function edgeLightWgsl(kindValue) {
  const ring = kindValue === LIGHT_EDGES_FLOOR
    ? `${nextRingLines(kindValue, WGSL_LANG)}\n    if (ringSum > 0.0) {\n      return ringLight / ringSum;\n    }\n`
    : '';
  return `fn edgeLight(uv: vec2<f32>) -> vec3<f32> {
${fourTexelsWgsl(kindValue)}  if (sum < 1e-5) {
${ring}    own = w;
    sum = 1.0;
  }
  return (t00.rgb * own.x + t10.rgb * own.y + t01.rgb * own.z + t11.rgb * own.w) / sum;
}
`;
}

/**
 * N-510, GLSL: the light of a pixel nothing on the canvas says the kind of (a flat view). The light's alpha, stretched, is
 * how much of the pixel the entity covers, blurred by the stretch: sharpened by what is round it (a light texel and a half
 * away), a thin thing keeps its width. The floor's light up to uShareFrom of that (mixedShareFrom: 0.5, the outline, and a
 * soft outline's width further in), the entity's 0.4 further, between them both mixed: what is uncertain is a little dark
 * inside the sprite, never lit on the floor beside it. The four texels and the surroundings are read only at an outline,
 * where the four differ in kind or one is soft; the others take the plain stretch.
 */
function mixedLightGlsl() {
  return `vec3 edgeLight(vec2 uv) {
  vec4 stretched = textureLod(uLight, uv, 0.0);
  if (stretched.a < ${MIXED_FLAT} || stretched.a > 1.0 - ${MIXED_FLAT}) return stretched.rgb;
${fourTexelsGlsl(LIGHT_EDGES_FLOOR)}  if (sum < 1e-5) return stretched.rgb;
  vec2 reach = 1.5 / vec2(size);
  float around = textureLod(uLight, uv - reach, 0.0).a + textureLod(uLight, uv + reach, 0.0).a
    + textureLod(uLight, uv + vec2(reach.x, -reach.y), 0.0).a + textureLod(uLight, uv + vec2(-reach.x, reach.y), 0.0).a;
  float share = clamp((stretched.a * 3.0 - around * 0.5 - uShareFrom) * 2.5, 0.0, 1.0);
  vec4 entity = w - own;
  vec3 floorLight = (t00.rgb * own.x + t10.rgb * own.y + t01.rgb * own.z + t11.rgb * own.w) / sum;
  vec3 entityLight = (t00.rgb * entity.x + t10.rgb * entity.y + t01.rgb * entity.z + t11.rgb * entity.w) / max(1.0 - sum, 1e-5);
  return mix(floorLight, entityLight, share);
}
`;
}

/** WGSL: mixedLightGlsl's function. */
function mixedLightWgsl() {
  return `fn edgeLight(uv: vec2<f32>) -> vec3<f32> {
  let stretched = textureSampleLevel(uLight, uLightSampler, uv, 0.0);
  if (stretched.a < ${MIXED_FLAT} || stretched.a > 1.0 - ${MIXED_FLAT}) {
    return stretched.rgb;
  }
${fourTexelsWgsl(LIGHT_EDGES_FLOOR)}  if (sum < 1e-5) {
    return stretched.rgb;
  }
  let reach = 1.5 / vec2<f32>(size);
  let around = textureSampleLevel(uLight, uLightSampler, uv - reach, 0.0).a + textureSampleLevel(uLight, uLightSampler, uv + reach, 0.0).a
    + textureSampleLevel(uLight, uLightSampler, uv + vec2<f32>(reach.x, -reach.y), 0.0).a + textureSampleLevel(uLight, uLightSampler, uv + vec2<f32>(-reach.x, reach.y), 0.0).a;
  let share = clamp((stretched.a * 3.0 - around * 0.5 - edgeShare.uShareFrom) * 2.5, 0.0, 1.0);
  let entity = w - own;
  let floorLight = (t00.rgb * own.x + t10.rgb * own.y + t01.rgb * own.z + t11.rgb * own.w) / sum;
  let entityLight = (t00.rgb * entity.x + t10.rgb * entity.y + t01.rgb * entity.z + t11.rgb * entity.w) / max(1.0 - sum, 1e-5);
  return mix(floorLight, entityLight, share);
}
`;
}

/** A variant's edgeLight function. */
const lightFunctionGlsl = (kind) => (isMixed(kind) ? mixedLightGlsl() : edgeLightGlsl(kindClass(kind)));
const lightFunctionWgsl = (kind) => (isMixed(kind) ? mixedLightWgsl() : edgeLightWgsl(kindClass(kind)));

/**
 * A variant's GLSL program sources.
 * @param {string} kind one of LIGHT_EDGES_KINDS
 * @returns {{ vertex: string, fragment: string }}
 */
export function lightEdgesGlsl(kind) {
  if (!LIGHT_EDGES_KINDS.includes(kind)) throw new Error(`lightEdges: no kind '${kind}'`);
  // WebGL: clip z 2d - 1 gives depth d.
  const vertex = vertexGlsl(kind === 'mark' ? LIGHT_EDGES_MARK_DEPTH * 2 - 1 : 0);
  if (kind === 'mark') {
    return { vertex, fragment: `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 finalColor;

// DX-LIGHTEDGES: the mark writes no colour (the colour mask is off); the depth test and the stencil do the work.
void main() {
  finalColor = vec4(0.0);
}
` };
  }
  if (isDualSource(kind)) {
    // E-575: both halves' terms from one light read; GL_EXT_blend_func_extended's second output is the blend's src1.
    return { vertex, fragment: `#version 300 es
#extension GL_EXT_blend_func_extended : require
precision highp float;
in vec2 vUV;
uniform sampler2D uLight;
uniform vec4 uColor;
uniform sampler2D uUnshaded;
${isMixed(kind) ? 'uniform float uShareFrom;\n' : ''}layout(location = 0, index = 0) out vec4 finalColor;
layout(location = 0, index = 1) out vec4 finalColor1;

${lightFunctionGlsl(kind)}
void main() {
  vec3 light = edgeLight(vUV);
  // Added (src0): the unshaded colour where the light is short of it, as the added half; none there adds 0.
  vec3 unshaded = texture(uUnshaded, vUV).rgb;
  finalColor = vec4(unshaded * (vec3(1.0) - min(light, vec3(1.0))) * uColor.a, 1.0);
  // Multiplied (src1): the light, as the multiplied half.
  finalColor1 = vec4(mix(vec3(1.0), light, uColor.a), 1.0);
}
` };
  }
  const unshaded = isUnshadedAlone(kind);
  // DBG-3: uColor is the mesh's group colour, premultiplied: its alpha is the layer's. Alpha 0 applies no light (the
  // multiplied half reads white, the added half nothing), 1 the whole light, as the stretched light's sprite faded.
  return { vertex, fragment: `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uLight;
uniform vec4 uColor;
${unshaded ? 'uniform sampler2D uUnshaded;\n' : ''}${isMixed(kind) ? 'uniform float uShareFrom;\n' : ''}out vec4 finalColor;

${lightFunctionGlsl(kind)}
void main() {
${unshaded
    ? '  // DX-UNSHADED, as unshadedComposite.js: the unshaded colour where the light is short of it, added. E-509: none here\n  // adds nothing, so the pixel reads no light and blends nothing.\n  vec3 unshaded = texture(uUnshaded, vUV).rgb;\n  if (unshaded.r + unshaded.g + unshaded.b <= 0.0) discard;\n  finalColor = vec4(unshaded * (vec3(1.0) - min(edgeLight(vUV), vec3(1.0))) * uColor.a, 0.0);'
    : '  // Multiplied over the canvas, as the stretched light was (alpha 1).\n  finalColor = vec4(mix(vec3(1.0), edgeLight(vUV), uColor.a), 1.0);'}
}
` };
}

/**
 * A variant's WGSL module (both stages).
 * @param {string} kind one of LIGHT_EDGES_KINDS
 */
export function lightEdgesWgsl(kind) {
  if (!LIGHT_EDGES_KINDS.includes(kind)) throw new Error(`lightEdges: no kind '${kind}'`);
  const unshaded = isUnshadedAlone(kind);
  const dual = isDualSource(kind);
  const mark = kind === 'mark';
  const textures = mark
    ? ''
    : `@group(2) @binding(0) var uLight: texture_2d<f32>;
${readsUnshaded(kind) ? '@group(2) @binding(1) var uUnshaded: texture_2d<f32>;\n@group(2) @binding(2) var uUnshadedSampler: sampler;\n' : ''}${
  isMixed(kind) ? '@group(2) @binding(3) var uLightSampler: sampler;\nstruct EdgeShare {\n  uShareFrom: f32,\n}\n@group(2) @binding(4) var<uniform> edgeShare: EdgeShare;\n' : ''}`;
  // E-509: an unshaded half reads its colour first; none there adds nothing, so the pixel reads no light and blends nothing.
  // E-575: the dual-source one reads it too, and adds 0 where there is none (it multiplies the light everywhere).
  const unshadedFirst = unshaded
    ? '  let unshaded = textureSample(uUnshaded, uUnshadedSampler, in.vUV).rgb;\n  if (unshaded.r + unshaded.g + unshaded.b <= 0.0) {\n    discard;\n  }\n'
    : dual ? '  let unshaded = textureSample(uUnshaded, uUnshadedSampler, in.vUV).rgb;\n' : '';
  let result = '  return vec4<f32>(mix(vec3<f32>(1.0), light, localUniforms.uColor.a), 1.0);';
  if (unshaded) result = '  return vec4<f32>(unshaded * (vec3<f32>(1.0) - min(light, vec3<f32>(1.0))) * localUniforms.uColor.a, 0.0);';
  if (dual) {
    result = '  var out: FragOut;\n' +
      '  out.added = vec4<f32>(unshaded * (vec3<f32>(1.0) - min(light, vec3<f32>(1.0))) * localUniforms.uColor.a, 1.0);\n' +
      '  out.multiplied = vec4<f32>(mix(vec3<f32>(1.0), light, localUniforms.uColor.a), 1.0);\n' +
      '  return out;';
  }
  const body = mark
    ? '  return vec4<f32>(0.0);'
    : `${unshadedFirst}  let light = edgeLight(in.vUV);
${result}`;
  // E-575: the dual-source outputs, both at location 0: blend_src(1) is the blend's src1.
  const fragOut = dual
    ? 'struct FragOut {\n  @location(0) @blend_src(0) added: vec4<f32>,\n  @location(0) @blend_src(1) multiplied: vec4<f32>,\n}\n\n'
    : '';
  return `${dual ? 'enable dual_source_blending;\n\n' : ''}${PIXI_GROUPS_WGSL}

${textures}${mark ? '' : `\n${lightFunctionWgsl(kind)}`}
${fragOut}struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VertexOut {
  var out: VertexOut;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, ${lit(mark ? LIGHT_EDGES_MARK_DEPTH : 0)}, 1.0);
  out.vUV = aUV;
  return out;
}

// DX-LIGHTEDGES (lightEdges.js): ${kind}.
@fragment
fn mainFrag(in: VertexOut) -> ${dual ? 'FragOut' : '@location(0) vec4<f32>'} {
${body}
}
`;
}

/** A variant's WebGPU program: Pixi's mesh groups, the light (and the unshaded target with its sampler) in group 2. */
export function lightEdgesGpuProgram(GpuProgram, kind) {
  const source = lightEdgesWgsl(kind);
  const vf = gpuStageVF();
  const f = gpuStageF();
  const unfiltered = { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false };
  const filtered = { sampleType: 'float', viewDimension: '2d', multisampled: false };
  const layout = pixiGroupsLayout();
  const gpuLayout = [
    ...pixiGroupsGpuLayout(),
  ];
  if (kind !== 'mark') {
    const group = [{ binding: 0, visibility: f, texture: { ...(isMixed(kind) ? filtered : unfiltered) } }];
    layout[2] = { uLight: 0 };
    if (readsUnshaded(kind)) {
      group.push({ binding: 1, visibility: f, texture: { ...filtered } }, { binding: 2, visibility: f, sampler: { type: 'filtering' } });
      Object.assign(layout[2], { uUnshaded: 1, uUnshadedSampler: 2 });
    }
    if (isMixed(kind)) {
      group.push({ binding: 3, visibility: f, sampler: { type: 'filtering' } }, { binding: 4, visibility: f, buffer: { type: 'uniform' } });
      Object.assign(layout[2], { uLightSampler: 3, edgeShare: 4 });
    }
    gpuLayout.push(group);
  }
  return GpuProgram.from({
    name: `weed-light-edges-${kind}`,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: 'mainFrag' },
    layout,
    gpuLayout,
  });
}

/**
 * The stencil between the hosts' meshes, run by Pixi's custom render pipe (as the unshaded pass's step): the stencil
 * mode, its reference and the colour mask for what follows.
 */
function meshState(kind) {
  const state = new State();
  state.culling = false;
  state.depthMask = false;
  if (kind === 'mark') {
    state.blend = false;
    state.depthTest = true;
  } else {
    if (isDualSource(kind)) state.blendMode = LIGHT_EDGES_DUAL_BLEND;
    else state.blendMode = isUnshadedAlone(kind) ? 'add' : 'multiply';
    state.depthTest = false;
  }
  return state;
}

/**
 * One variant's mesh over the canvas quad.
 * @param {{ GpuProgram: Function, GlProgram: Function, useWebGpu: boolean }} env
 * @param {string} kind
 * @param {Geometry} geometry the canvas quad (aPosition in screen px, aUV)
 * @param {object} resources its textures: uLight; the unshaded halves also uUnshaded (and on WebGPU uUnshadedSampler)
 */
function variantMesh(env, kind, geometry, resources) {
  let shader;
  if (env.useWebGpu) {
    shader = new Shader({ gpuProgram: lightEdgesGpuProgram(env.GpuProgram, kind), resources });
  } else {
    const { vertex, fragment } = lightEdgesGlsl(kind);
    shader = new Shader({ glProgram: env.GlProgram.from({ vertex, fragment, name: `weed-light-edges-${kind}` }), resources });
  }
  const state = meshState(kind);
  const mesh = new Mesh({ geometry, shader, state, label: `weed-light-edges-${kind}` });
  if (kind !== 'mark') mesh.blendMode = state.blendMode;
  mesh.cullable = false;
  return mesh;
}

/** A colour mask for what follows (Pixi's ColorMaskSystem), as a step of the custom render pipe. */
/**
 * A light splat's host (particle and LiquidFun lights, drawn into the light pass's target): the mesh in RGB alone, so
 * the target's alpha stays what the light pass wrote (the floor's mark). Pixi hands the same number to WebGL's colorMask
 * (red 8, green 4, blue 2, alpha 1) and to WebGPU's writeMask (red 1, green 2, blue 4, alpha 8): RGB is 14 on one and 7
 * on the other.
 * @param {Mesh} mesh
 * @param {boolean} useWebGpu
 * @returns {Container}
 */
export function rgbOnlyHost(mesh, useWebGpu) {
  const host = new Container();
  host.label = 'weed-rgb-only';
  host.addChild(colorMaskStep(useWebGpu ? 7 : 14));
  host.addChild(mesh);
  host.addChild(colorMaskStep(15));
  return host;
}

/**
 * N-299: the stencil reference the floor's half is drawn equal to (MASK_ACTIVE) and the entities' unequal to
 * (INVERSE_MASK_ACTIVE): the mark quad's 1 where it marked the floor, 0 where the entities marked themselves
 * (env.entityMark: they leave the floor at the cleared 0).
 */
function floorReference(env) {
  return env.entityMark === true ? 0 : 1;
}

/**
 * N-510: how much of a pixel the entity must cover for its own light to start on it (mixedLightGlsl's uShareFrom): one
 * half, where the light's texels put the outline, and further in by half an atlas texel. With a linear atlas the pixels
 * there are part sprite, part floor, and drawn large (zoom 5: two px of them) they were a thin lit line; with a nearest one
 * the light's texels are whole, so their outline may stand that much outside the sprite's.
 * @param {number} atlasTexel an atlas texel's size in light texels (a sprite at scale 1)
 */
export function mixedShareFrom(atlasTexel) {
  return 0.5 + Math.min(0.5, 0.5 * atlasTexel);
}

/**
 * A variant's textures on `light` and (for the variants that read it) `unshaded`, with the samplers WebGPU binds apart, and
 * the mixed ones' `share` (lightEdgesHost's).
 */
function edgeResources(env, kind, light, unshaded, share) {
  const out = { uLight: light };
  if (readsUnshaded(kind)) out.uUnshaded = unshaded;
  if (isMixed(kind)) out.edgeShare = share;
  if (env.useWebGpu) {
    if (readsUnshaded(kind)) out.uUnshadedSampler = unshaded.style;
    if (isMixed(kind)) out.uLightSampler = light.style;
  }
  return out;
}

/**
 * The edges' meshes on these targets (a resize remakes them): the same names edgeResources gave each.
 * @param {Mesh[]} meshes lightEdgesHost's or unshadedEdgesHost's
 * @param {import('../vendor/pixi.min.js').TextureSource} light
 * @param {import('../vendor/pixi.min.js').TextureSource} unshaded read by the unshaded variants alone
 */
export function bindEdgeTargets(meshes, light, unshaded) {
  for (let i = 0; i < meshes.length; i++) {
    const res = meshes[i].shader.resources;
    if (res.uLight !== light) res.uLight = light;
    if (res.uLightSampler !== undefined && res.uLightSampler !== light.style) res.uLightSampler = light.style;
    if (res.uUnshaded !== undefined && res.uUnshaded !== unshaded) res.uUnshaded = unshaded;
    if (res.uUnshadedSampler !== undefined && res.uUnshadedSampler !== unshaded.style) res.uUnshadedSampler = unshaded.style;
  }
}

/**
 * The lighting layer's display with edges: the mark, the floor's light, the entities' light, the stencil test off.
 * N-299: with `env.entityMark` (the entities marked the stencil themselves, in a flat view) no mark quad.
 * N-510: with `env.mixed` (nothing on the canvas tells the entities from the floor) the one quad that mixes both lights,
 * and `share`, its uniforms (uShareFrom: mixedShareFrom), the caller's to update with the zoom and to release.
 * @param {{ GpuProgram: Function, GlProgram: Function, useWebGpu: boolean, entityMark?: boolean, mixed?: boolean }} env
 * @param {Geometry} geometry the canvas quad
 * @param {import('../vendor/pixi.min.js').TextureSource} light the light pass's target
 * @returns {{ host: Container, meshes: Mesh[], share: UniformGroup|null }} meshes: those that read the light (to rebind
 *   after a resize)
 */
export function lightEdgesHost(env, geometry, light) {
  const host = new Container();
  host.label = 'weed-light-edges';
  if (env.mixed === true) {
    const share = new UniformGroup({ uShareFrom: { value: mixedShareFrom(0), type: 'f32' } });
    const both = variantMesh(env, 'lightMixed', geometry, edgeResources(env, 'lightMixed', light, undefined, share));
    host.addChild(both);
    return { host, meshes: [both], share };
  }
  const floor = variantMesh(env, 'lightFloor', geometry, edgeResources(env, 'lightFloor', light));
  const entity = variantMesh(env, 'lightEntity', geometry, edgeResources(env, 'lightEntity', light));
  const reference = floorReference(env);
  if (env.entityMark !== true) {
    host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_MASK_ADD, 0, 0));
    host.addChild(variantMesh(env, 'mark', geometry, {}));
  }
  host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_MASK_ACTIVE, reference, 15));
  host.addChild(floor);
  host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_INVERSE_ACTIVE, reference, 15));
  host.addChild(entity);
  host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_OFF, 0, 15));
  return { host, meshes: [floor, entity], share: null };
}

/**
 * The unshaded layer with edges, after lightEdgesHost (its marks): the floor's half where the stencil is the floor's
 * (1, or N-299's 0 where the entities marked themselves), the entities' where it is not.
 *
 * E-575: where the backend blends with two sources (env.dualSource: WebGL's WEBGL_blend_func_extended, WebGPU's
 * 'dual-source-blending'), each light half also gets a twin that adds its unshaded half in the same draw
 * (LIGHT_EDGES_DUAL_BLEND), placed right after it in the light's host and hidden: showUnshadedEdges swaps them in while
 * the unshaded layer is drawn, five draws becoming three.
 * @param {{ GpuProgram: Function, GlProgram: Function, useWebGpu: boolean, dualSource?: boolean, entityMark?: boolean,
 *   mixed?: boolean }} env
 * @param {Geometry} geometry the canvas quad
 * @param {import('../vendor/pixi.min.js').TextureSource} light
 * @param {import('../vendor/pixi.min.js').TextureSource} unshaded the unshaded pass's target
 * @param {{ host: Container, meshes: Mesh[], share: UniformGroup|null }} lightEdges lightEdgesHost's: where the twins go
 * @returns {{ host: Container, meshes: Mesh[], dual: Mesh[] }} meshes: every one that reads the targets (to rebind after
 *   a resize), the twins among them; dual: the twins, floor's then entities' (none without dual-source blending)
 */
export function unshadedEdgesHost(env, geometry, light, unshaded, lightEdges) {
  const host = new Container();
  host.label = 'weed-unshaded-edges';
  const mesh = (kind) => variantMesh(env, kind, geometry, edgeResources(env, kind, light, unshaded, lightEdges.share));
  let added;
  if (env.mixed === true) {
    added = [mesh('unshadedMixed')];
    host.addChild(added[0]);
  } else {
    added = [mesh('unshadedFloor'), mesh('unshadedEntity')];
    const reference = floorReference(env);
    host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_MASK_ACTIVE, reference, 15));
    host.addChild(added[0]);
    host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_INVERSE_ACTIVE, reference, 15));
    host.addChild(added[1]);
    host.addChild(stencilStep('weed-light-edges-stencil', STENCIL_OFF, 0, 15));
  }
  const dual = [];
  if (env.dualSource === true) {
    const kinds = env.mixed === true ? ['lightUnshadedMixed'] : ['lightUnshadedFloor', 'lightUnshadedEntity'];
    for (let i = 0; i < kinds.length; i++) {
      const twin = mesh(kinds[i]);
      twin.visible = false;
      const half = lightEdges.meshes[i];
      half.parent.addChildAt(twin, half.parent.getChildIndex(half) + 1);
      dual.push(twin);
    }
    const last = dual[dual.length - 1];
    last.parent.addChildAt(dualBlendResetStep(), last.parent.getChildIndex(last) + 1);
  }
  return { host, meshes: [...added, ...dual], dual };
}

/**
 * E-575: after the twins, WebGL's blend function back to Pixi's 'normal'. Pixi sets a blend function only for a draw
 * that blends, so the twins' (src1 factors) stayed in the context for the draws after them that do not, the next
 * frame's G-buffer passes among them; with src1 factors set, a draw into more targets than
 * MAX_DUAL_SOURCE_DRAW_BUFFERS (1) is an error (EXT_blend_func_extended) and drew nothing: the entities lost their
 * faces' light. WebGPU's blend is each pipeline's.
 */
function dualBlendResetStep() {
  return new RenderStep('weed-dual-blend-reset', (renderer) => {
    if (renderer.gl) renderer.state.setBlendMode('normal');
  });
}

/**
 * Which draws show the unshaded layer this frame. `on`: it is drawn; `multiply`: the light's halves multiply (the
 * lighting layer's blend; another blend keeps the two draws, the twins blend one way only). With twins both, they draw
 * in the light halves' place and the unshaded host stays hidden; otherwise the light halves and, when on, the host.
 * @param {{ meshes: Mesh[] }} lightEdges lightEdgesHost's
 * @param {{ host: Container, dual: Mesh[] }} unshadedEdges unshadedEdgesHost's
 * @param {boolean} on
 * @param {boolean} multiply
 */
export function showUnshadedEdges(lightEdges, unshadedEdges, on, multiply) {
  const dual = on && multiply && unshadedEdges.dual.length > 0;
  for (let i = 0; i < unshadedEdges.dual.length; i++) {
    if (lightEdges.meshes[i].visible === dual) lightEdges.meshes[i].visible = !dual;
    if (unshadedEdges.dual[i].visible !== dual) unshadedEdges.dual[i].visible = dual;
  }
  const hostOn = on && !dual;
  if (unshadedEdges.host.visible !== hostOn) unshadedEdges.host.visible = hostOn;
}

/**
 * The canvas quad's geometry: aPosition from `positionBuffer` (8 floats, unshadedComposite.js unshadedQuadPositions),
 * aUV the texture's corners.
 * @param {import('../vendor/pixi.min.js').Buffer} positionBuffer
 */
export function lightEdgesQuad(positionBuffer) {
  return new Geometry({
    attributes: {
      aPosition: { buffer: positionBuffer, format: 'float32x2', stride: 8, offset: 0 },
      aUV: [0, 0, 1, 0, 1, 1, 0, 1],
    },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });
}
