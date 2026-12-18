/**
 * N-303 CR-15: shader text that the engine's programs share, written once. A file of src/shaders names a chunk on a
 * line of its own, `// #include <name>`, and withShaderChunks puts the chunk there when the renderer loads the file
 * (fetchEngineShader, from a fetch or from a bundle's embed alike). The programs the engine writes in JS take the
 * constants.
 */

import {
  GPU_DRAW, GPU_ENDS, GPU_FLAG, GPU_FLIGHT, GPU_FLOOR, GPU_FRAME_MS, GPU_LANDING_TABLE, GPU_RECIPE_HAS, GPU_RECIPE_HAS_MORE,
  GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_RECIPE_UNIT, GPU_WORD_INDEX_BITS, GPU_WORD_ROW_SHIFT,
} from '../util/gpuParticleLayout.js';

/**
 * Pixi's mesh groups as every engine WGSL mesh program declares them: group 0, the renderer's globals; group 1, the
 * mesh's transform, colour and rounding (pixiGroupsLayout in webgpu/pixiMeshWgsl.js lays them out).
 */
export const PIXI_GROUPS_WGSL = `struct GlobalUniforms {
  uProjectionMatrix: mat3x3<f32>,
  uWorldTransformMatrix: mat3x3<f32>,
  uWorldColorAlpha: vec4<f32>,
  uResolution: vec2<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;

struct LocalUniforms {
  uTransformMatrix: mat3x3<f32>,
  uColor: vec4<f32>,
  uRound: f32,
}
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;`;

/**
 * E-600: where a corner of a quad lies in its texture, worked out in the vertex shader for both axes: its place in the
 * frame (0..1), or, where the texture repeats, the repeats counted from the world's origin (tileInv positive) or from
 * the quad's corner (negative). weedRepeats says which axes repeat (1 or 0), with the frame's page of the atlas
 * (atlasPages.js) beside them. The fragment is left with a floor: nearly no sprite repeats its texture, and the colour
 * pass spent a fifth of its time asking each pixel.
 */
const WEED_PLACE_GLSL = `vec2 weedPlace(vec2 local, vec2 world, vec2 tileInv, vec2 tileOff) {
  vec2 tiled = mix(-local, world, greaterThan(tileInv, vec2(0.0))) * tileInv + tileOff;
  return mix(local, tiled, notEqual(tileInv, vec2(0.0)));
}
vec3 weedRepeats(vec2 tileInv, float page) {
  return vec3(vec2(notEqual(tileInv, vec2(0.0))), page);
}`;

/**
 * A sprite pixel's atlas UV (GLSL 300, from the varyings weedPlace and weedRepeats fill): its place in the frame, the
 * whole repeats taken off. DX-ONEPATH step 5: weedAt, the atlas read's coordinate: that UV on the frame's page.
 */
export const WEED_UV_GLSL = `vec2 weedUv() {
  return mix(vAtlasUV.xy, vAtlasUV.zw, vPlace - floor(vPlace) * vRepeat.xy);
}
vec3 weedAt() {
  return vec3(weedUv(), vRepeat.z);
}`;

/**
 * WEED_PLACE_GLSL's and WEED_UV_GLSL's WGSL twins, the varyings passed in; weedPage, the frame's page (the atlas read's
 * array index).
 */
export const WEED_UV_WGSL = `fn weedPlace(local: vec2<f32>, world: vec2<f32>, tileInv: vec2<f32>, tileOff: vec2<f32>) -> vec2<f32> {
  let tiled = select(-local, world, tileInv > vec2<f32>(0.0)) * tileInv + tileOff;
  return select(local, tiled, tileInv != vec2<f32>(0.0));
}
fn weedRepeats(tileInv: vec2<f32>, page: f32) -> vec3<f32> {
  return vec3<f32>(select(vec2<f32>(0.0), vec2<f32>(1.0), tileInv != vec2<f32>(0.0)), page);
}
fn weedUv(vAtlasUV: vec4<f32>, vRepeat: vec3<f32>, vPlace: vec2<f32>) -> vec2<f32> {
  return mix(vAtlasUV.xy, vAtlasUV.zw, vPlace - floor(vPlace) * vRepeat.xy);
}
fn weedPage(vRepeat: vec3<f32>) -> i32 {
  return i32(vRepeat.z + 0.5);
}`;

/**
 * N-563: the atlas read of a texture that repeats, with the mip level of the place before the repeats come off: `dx` and
 * `dy`, vPlace's derivatives times 2 to the read's mip bias, which the caller takes (a branch may hold this read, not
 * them). The GPU takes a level from how far apart the coordinates of neighbouring pixels are, and a place jumps a whole
 * frame at each repeat's edge: texture() drew a line of the smallest levels there, the mean colour of the frame and its
 * neighbours.
 *
 * And the read stops half a texel of the coarser of the two levels it blends short of the frame's edge (`edge`: a
 * texel there spans up to twice `texels`, the level-0 texels a pixel covers), or the filter reached past the frame's
 * few extruded pixels, into what lies beside it in the atlas.
 */
export const WEED_REPEAT_GLSL = `vec4 weedRepeat(vec2 dx, vec2 dy) {
  vec2 frame = vAtlasUV.zw - vAtlasUV.xy;
  vec2 gx = dx * frame;
  vec2 gy = dy * frame;
  vec2 size = vec2(textureSize(uTexture, 0).xy);
  float texels = max(length(gx * size), length(gy * size));
  vec2 edge = min(vec2(max(texels, 0.5)) / size, abs(frame) * 0.5);
  vec2 uv = clamp(weedUv(), min(vAtlasUV.xy, vAtlasUV.zw) + edge, max(vAtlasUV.xy, vAtlasUV.zw) - edge);
  return textureGrad(uTexture, vec3(uv, vRepeat.z), gx, gy);
}`;

/** WEED_REPEAT_GLSL's WGSL twin, the varyings passed in. */
export const WEED_REPEAT_WGSL = `fn weedRepeat(vAtlasUV: vec4<f32>, vRepeat: vec3<f32>, vPlace: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> vec4<f32> {
  let frame = vAtlasUV.zw - vAtlasUV.xy;
  let gx = dx * frame;
  let gy = dy * frame;
  let size = vec2<f32>(textureDimensions(uTexture));
  let texels = max(length(gx * size), length(gy * size));
  let edge = min(vec2<f32>(max(texels, 0.5)) / size, abs(frame) * 0.5);
  let uv = clamp(weedUv(vAtlasUV, vRepeat, vPlace), min(vAtlasUV.xy, vAtlasUV.zw) + edge, max(vAtlasUV.xy, vAtlasUV.zw) - edge);
  return textureSampleGrad(uTexture, uSampler, uv, weedPage(vRepeat), gx, gy);
}`;

/**
 * F4: groups of `[name, value]` pairs of one GLSL type ('uint', 'int' or 'float') as constant declarations, a few to a
 * line and each group from a line of its own: GLSL's `const uint A = 1u, B = 2u;`, WGSL's `const A = 1u; const B = 2u;`.
 * WGSL's ints and floats are abstract: each takes the type of the expression it is in, as a literal does.
 */
function constants(type, groups, wgsl) {
  const literal = type === 'uint' ? (v) => `${v >>> 0}u` : (v) => (type === 'float' && Number.isInteger(v) ? `${v}.0` : `${v}`);
  const lines = [];
  for (const pairs of groups) {
    for (let at = 0; at < pairs.length; at += 5) {
      const line = pairs.slice(at, at + 5).map(([name, value]) => `${name} = ${literal(value)}`);
      lines.push(wgsl ? line.map((d) => `const ${d};`).join(' ') : `const ${type} ${line.join(', ')};`);
    }
  }
  return lines.join('\n');
}

const named = (prefix, object) => Object.entries(object).map(([k, v]) => [`${prefix}${k}`, v]);
const rowMask = (shift) => (1 << shift) - 1;

/**
 * F4, N-696: the GPU particles' layout as gpuParticleLayout.js has it, for both particle shaders and the variants made
 * from them: the recipe's bits (HAS_; HAS_MORE: GPU_RECIPE_HAS_MORE, the bits whose fields are in the sixth texel), the
 * draws (DRAW_), the flags (FLAG_), the floor word (FLOOR_), the flight (FLIGHT_), the units, a particle's word, and the
 * rows of the textures WebGL keeps them in. Each in the type its uses take: GLSL's ints index textures by
 * gl_InstanceID and a call's row.
 */
function particleConstants(wgsl) {
  const { FADE_MS, SHARE_ONE, ...floorBits } = GPU_FLOOR;
  const { DRAG_STEPS, ...flight } = GPU_FLIGHT;
  const uints = [
    [...named('HAS_', GPU_RECIPE_HAS), ['HAS_MORE', GPU_RECIPE_HAS_MORE]], named('DRAW_', GPU_DRAW), named('FLAG_', GPU_FLAG),
    named('FLOOR_', floorBits),
    [
      ['WORD_INDEX_BITS', GPU_WORD_INDEX_BITS], ['WORD_INDEX_MASK', rowMask(GPU_WORD_INDEX_BITS)],
      ['ENDS_ROW_SHIFT', GPU_ENDS.ROW_SHIFT], ['ENDS_ROW_MASK', rowMask(GPU_ENDS.ROW_SHIFT)],
      ['LANDING_ROW_SHIFT', GPU_LANDING_TABLE.ROW_SHIFT], ['LANDING_ROW_MASK', rowMask(GPU_LANDING_TABLE.ROW_SHIFT)],
    ],
  ];
  const ints = [[
    ['WORD_ROW_SHIFT', GPU_WORD_ROW_SHIFT], ['WORD_ROW_MASK', rowMask(GPU_WORD_ROW_SHIFT)],
    ['RECIPE_ROW_SHIFT', GPU_RECIPE_ROW_SHIFT], ['RECIPE_ROW_MASK', rowMask(GPU_RECIPE_ROW_SHIFT)], ['RECIPE_TEXELS', GPU_RECIPE_TEXELS],
    ['SLOTS_ROW_SHIFT', GPU_LANDING_TABLE.SLOTS_ROW_SHIFT], ['SLOTS_ROW_MASK', rowMask(GPU_LANDING_TABLE.SLOTS_ROW_SHIFT)],
    ['ENDS_WORDS', GPU_ENDS.WORDS], ['ENDS_END_F', GPU_ENDS.END_F], ['FLIGHT_DRAG_STEPS', DRAG_STEPS],
  ]];
  const floats = [
    [['FRAME_MS', GPU_FRAME_MS], ...named('', GPU_RECIPE_UNIT), ['FLOOR_FADE_MS', FADE_MS], ['FLOOR_SHARE_ONE', SHARE_ONE]],
    named('FLIGHT_', flight),
  ];
  return `// src/util/gpuParticleLayout.js's numbers (shaderChunks.js particleConstants)
${constants('uint', uints, wgsl)}
${constants('int', ints, wgsl)}
${constants('float', floats, wgsl)}`;
}

/** The chunks a shader file can include, by the name its include line gives. */
const SHADER_CHUNKS = {
  'pixiGroups.wgsl': PIXI_GROUPS_WGSL,
  'weedPlace.glsl': WEED_PLACE_GLSL,
  'weedUv.glsl': WEED_UV_GLSL,
  'weedUv.wgsl': WEED_UV_WGSL,
  'weedRepeat.glsl': WEED_REPEAT_GLSL,
  'weedRepeat.wgsl': WEED_REPEAT_WGSL,
  'gpuParticleConstants.glsl': particleConstants(false),
  'gpuParticleConstants.wgsl': particleConstants(true),
};

const INCLUDE_LINE = /^\/\/ #include ([\w.]+)$/gm;

/**
 * `source` (LF) with each `// #include <name>` line replaced by that chunk; a name that is not a chunk throws.
 * @param {string} source
 * @returns {string}
 */
export function withShaderChunks(source) {
  if (source.indexOf('// #include ') < 0) return source;
  return source.replace(INCLUDE_LINE, (line, name) => {
    const chunk = SHADER_CHUNKS[name];
    if (chunk === undefined) {
      throw new Error(`WeedJS: a shader includes "${name}", which is not an engine chunk (${Object.keys(SHADER_CHUNKS).join(', ')})`);
    }
    return chunk;
  });
}
