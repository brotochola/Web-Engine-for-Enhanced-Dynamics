/**
 * N-303 CR-15: shader text that the engine's programs share, written once. A file of src/shaders names a chunk on a
 * line of its own, `// #include <name>`, and withShaderChunks puts the chunk there when the renderer loads the file
 * (fetchEngineShader, from a fetch or from a bundle's embed alike). The programs the engine writes in JS take the
 * constants.
 */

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
 * A sprite pixel's atlas UV (GLSL 300, from the varyings): its place in the frame, or a tiled place, world-anchored
 * where vTileInv is positive and local where it is negative. DX-ONEPATH step 5: weedAt, the atlas read's coordinate:
 * that UV on the frame's page (vTileInv.z, atlasPages.js).
 */
export const WEED_UV_GLSL = `vec2 weedUv() {
  vec2 t = vLocal;
  if (vTileInv.x > 0.0) t.x = fract(vWorld.x * vTileInv.x + vTileOff.x);
  else if (vTileInv.x < 0.0) t.x = fract(vLocal.x * (-vTileInv.x) + vTileOff.x);
  if (vTileInv.y > 0.0) t.y = fract(vWorld.y * vTileInv.y + vTileOff.y);
  else if (vTileInv.y < 0.0) t.y = fract(vLocal.y * (-vTileInv.y) + vTileOff.y);
  return mix(vAtlasUV.xy, vAtlasUV.zw, t);
}
vec3 weedAt() {
  return vec3(weedUv(), vTileInv.z);
}`;

/** WEED_UV_GLSL's WGSL twin, the varyings passed in; weedPage, the frame's page (the atlas read's array index). */
export const WEED_UV_WGSL = `fn weedUv(vLocal: vec2<f32>, vWorld: vec2<f32>, vAtlasUV: vec4<f32>, vTileInv: vec3<f32>, vTileOff: vec2<f32>) -> vec2<f32> {
  var t = vLocal;
  if (vTileInv.x > 0.0) { t.x = fract(vWorld.x * vTileInv.x + vTileOff.x); }
  else if (vTileInv.x < 0.0) { t.x = fract(vLocal.x * (-vTileInv.x) + vTileOff.x); }
  if (vTileInv.y > 0.0) { t.y = fract(vWorld.y * vTileInv.y + vTileOff.y); }
  else if (vTileInv.y < 0.0) { t.y = fract(vLocal.y * (-vTileInv.y) + vTileOff.y); }
  return mix(vAtlasUV.xy, vAtlasUV.zw, t);
}
fn weedPage(vTileInv: vec3<f32>) -> i32 {
  return i32(vTileInv.z + 0.5);
}`;

/**
 * N-563: the atlas read of a fill whose texture repeats, with the mip level of the place before fract. The GPU takes a
 * level from how far apart the coordinates of neighbouring pixels are, and fract jumps a whole frame at each repeat's
 * edge: texture() drew a line of the smallest levels there, the mean colour of the frame and its neighbours. The offset
 * and the sign of vTileInv do not change a level. WEED_GRAD is 2 to the renderer's mipmapBias (mipmapBias.js).
 *
 * And the read stops half a texel of the coarser of the two levels it blends short of the frame's edge (`edge`: a
 * texel there spans up to twice `texels`, the level-0 texels a pixel covers), or the filter reached past the frame's
 * few extruded pixels, into what lies beside it in the atlas.
 */
const WEED_REPEAT_GLSL = `const float WEED_GRAD = 1.0;
vec4 weedRepeat() {
  vec2 inv = vTileInv.xy;
  vec2 place = mix(mix(vLocal, vLocal * inv, lessThan(inv, vec2(0.0))), vWorld * inv, greaterThan(inv, vec2(0.0)));
  vec2 frame = vAtlasUV.zw - vAtlasUV.xy;
  vec2 gx = dFdx(place) * frame * WEED_GRAD;
  vec2 gy = dFdy(place) * frame * WEED_GRAD;
  vec2 size = vec2(textureSize(uTexture, 0).xy);
  float texels = max(length(gx * size), length(gy * size));
  vec2 edge = min(vec2(max(texels, 0.5)) / size, abs(frame) * 0.5);
  vec2 uv = clamp(weedUv(), min(vAtlasUV.xy, vAtlasUV.zw) + edge, max(vAtlasUV.xy, vAtlasUV.zw) - edge);
  return textureGrad(uTexture, vec3(uv, vTileInv.z), gx, gy);
}`;

/** WEED_REPEAT_GLSL's WGSL twin, the varyings passed in. */
const WEED_REPEAT_WGSL = `const WEED_GRAD: f32 = 1.0;
fn weedRepeat(vLocal: vec2<f32>, vWorld: vec2<f32>, vAtlasUV: vec4<f32>, vTileInv: vec3<f32>, vTileOff: vec2<f32>) -> vec4<f32> {
  let inv = vTileInv.xy;
  let place = select(select(vLocal, vLocal * inv, inv < vec2<f32>(0.0)), vWorld * inv, inv > vec2<f32>(0.0));
  let frame = vAtlasUV.zw - vAtlasUV.xy;
  let gx = dpdx(place) * frame * WEED_GRAD;
  let gy = dpdy(place) * frame * WEED_GRAD;
  let size = vec2<f32>(textureDimensions(uTexture));
  let texels = max(length(gx * size), length(gy * size));
  let edge = min(vec2<f32>(max(texels, 0.5)) / size, abs(frame) * 0.5);
  let uv = clamp(weedUv(vLocal, vWorld, vAtlasUV, vTileInv, vTileOff), min(vAtlasUV.xy, vAtlasUV.zw) + edge,
    max(vAtlasUV.xy, vAtlasUV.zw) - edge);
  return textureSampleGrad(uTexture, uSampler, uv, weedPage(vTileInv), gx, gy);
}`;

/** The chunks a shader file can include, by the name its include line gives. */
const SHADER_CHUNKS = {
  'pixiGroups.wgsl': PIXI_GROUPS_WGSL,
  'weedUv.glsl': WEED_UV_GLSL,
  'weedUv.wgsl': WEED_UV_WGSL,
  'weedRepeat.glsl': WEED_REPEAT_GLSL,
  'weedRepeat.wgsl': WEED_REPEAT_WGSL,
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
