// DX-GPUDECALS (GPU_DECALS_PLAN.md, design 6): the decals GPU particles leave where they stay on the floor
// (stayOnTheFloor), made on the renderer from the recipes their particles are drawn from, in two stages.
//
// 1. The landing table. The frame a call that stays is first read, one POINTS draw over its particles writes each one's
//    landing into its ring's table (gpuParticleLayout.js GPU_LANDING_TABLE): when (ms on the ring's epoch; Infinity:
//    its life ends in the air), where, and its tag. Its vertex main is gpuParticle's own, walked to the end of the life.
// 2. The stamps. Every frame, a draw a (page, k) of each ring stamps into a decal page the particles whose landing falls
//    in the frame's window, (last frame's now, now]: k × k candidates a particle, one a tile of the round about where it
//    lands, each drawn into its tile's slot when the page table puts that tile on this page. A call is listed from its
//    soonest landing (firstLandingBound) until the frame after its end, on every page its box has tiles on.
//
// The colour draws read the same table: a particle that stays is drawn until the frame after the one that stamped it
// (gpuParticle.vert.glsl). The windows tile the clock (a frame's now is the next one's prevNow, the same float), so each
// landing is stamped once, and its particle is drawn over its stain for one frame.

import {
  Buffer, BufferUsage, Container, Geometry, GlProgram, GpuProgram, Matrix, Mesh, RenderTexture, Shader, State, UniformGroup,
} from '../vendor/pixi.min.js';
import { gpuParticleGpuProgram } from './gpuParticleBatch.js';
import { GpuRingArray, WORDS_SHAPE } from './gpuRingArray.js';
import { particleUnsnapGlsl, particleUnsnapWgsl } from './pixelSnap.js';
import { releasePixiBindGroupsOnResource } from './releasePixiBindGroups.js';
import { replaceOnce, requireMarks } from './shaderEdit.js';
import { GPU_HALF_VALUES } from '../util/gpuParticleRecord.js';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLAG, GPU_FLIGHT, GPU_FLOOR, GPU_FRAME_MS, GPU_LANDING_TABLE, GPU_RECIPE, GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT, GPU_RECIPE_WORDS, GPU_RING, GPU_WORD_INDEX_BITS,
} from '../util/gpuParticleLayout.js';

export const LANDING_VERT_ENTRY = 'mainLandingVert';
export const LANDING_FRAG_ENTRY = 'mainLandingFrag';
export const STAMP_VERT_ENTRY = 'mainStampVert';
export const STAMP_FRAG_ENTRY = 'mainStampFrag';

const VERTEX = 'the landing stamps need the GPU particles\' vertex shader';
const WGSL = 'the landing stamps need the GPU particles\' WGSL';

const INF = Infinity;
/** The most tiles a side of a particle's round of candidates: a picture wider than 7 tiles is cut at its edge. */
export const MOST_STAMP_SIDE = 8;
/** Half a picture's diagonal where the atlas does not say, px. */
const UNKNOWN_HALF_PX = 32;
/** Floats of a frame's row in the texture lookup (instancedSpriteBatch.js TEX_LUT_FLOATS): its width and height first. */
export const LUT_FLOATS = 12;
/** What the soonest landing is moved earlier by, ms: float rounding of the birth and the delay it is drawn with. */
const BOUND_SLACK_MS = 1;
/** A word's bit that puts its particle's window at (-inf, now]: the first frame its call is listed. */
const FRESH = 0x80000000;
const IDENTITY = new Matrix();
const EMPTY_F32 = new Float32Array(0);

// ---------------------------------------------------------------------------------------------------------------------
// The shaders: gpuParticle's text, edited at marks (shaderEdit.js), as gpuParticleLights.js does.

const MAIN_GLSL = 'void main() {\n';
const VPAGE_GLSL = 'flat out float vPage;\n';
const VPAGE_START_GLSL = '  vPage = 0.0;\n';
const WORD_GLSL = '  uint particle = texelFetch(uWords, ivec2(gl_InstanceID & WORD_ROW_MASK, gl_InstanceID >> WORD_ROW_SHIFT), 0).r;\n';
const BASE_GLSL = '  uint base = baseOf(when.y, particle & WORD_INDEX_MASK);\n';
const AGE_GLSL = '  float age = uGpuParticles.x - birth;\n';
const ALIVE_GLSL = `  if (age < 0.0 || age >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // unborn or dead: outside clip space, no fragments
    return;
  }
`;
const T_GLSL = '  float t = age / FRAME_MS;\n';
const WALKED = '      y = y0 + vy * walk.x;\n';
const HIDE_GLSL = `          if (uLanding.y > 0.5) {
            // Stamped by an earlier frame: its landing is at or before that frame's now, and the texel is its own.
            uint landingSlot = (texelFetch(uLandingSlots, ivec2(call & SLOTS_ROW_MASK, call >> SLOTS_ROW_SHIFT), 0).r + (particle & WORD_INDEX_MASK)) & uint(uLanding.z);
            uvec4 landing = texelFetch(uLandings, ivec2(landingSlot & LANDING_ROW_MASK, landingSlot >> LANDING_ROW_SHIFT), 0);
            if (landing.w == base && uintBitsToFloat(landing.x) <= uLanding.x) drawn = 0.0;
          }
`;
const ATLAS_PAGE_GLSL = `    vPage = floor(t1.z / 65536.0);
    trim = vec4(t1.z - vPage * 65536.0, t1.w, t2.xy);
`;
const WORLD_GLSL = '  vec2 world = vec2(local.x * c - local.y * s, local.x * s + local.y * c) + center;\n';

const UNIFORMS_END_WGSL = '  uLanding: vec4<f32>,\n}\n';
const TABLE_BINDING_WGSL = '@group(2) @binding(9) var uLandings: texture_2d<u32>;\n';
const MAIN_WGSL = `@vertex
fn mainVert(
  @location(0) aQuad: vec2<f32>,
  @builtin(instance_index) instance: u32,
) -> VertexOut {
  var out: VertexOut;
  out.vLocal = aQuad;
  out.vColor = vec4<f32>(0.0);
  out.vAtlasUV = vec4<f32>(0.0);
  out.vPage = 0.0;
`;
const WORD_WGSL = '  let particle = uWords[instance];\n';
const BASE_WGSL = '  let base = baseOf(when.y, particle & WORD_INDEX_MASK);\n';
const AGE_WGSL = '  var age = uniforms.uGpuParticles.x - birth;\n';
const ALIVE_WGSL = `  if (age < 0.0 || age >= life) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
`;
const T_WGSL = '  let t = age / FRAME_MS;\n';
const HIDE_WGSL = `          if (uniforms.uLanding.y > 0.5) {
            // Stamped by an earlier frame: its landing is at or before that frame's now, and the texel is its own.
            let landingSlot = (uLandingSlots[call] + (particle & WORD_INDEX_MASK)) & u32(uniforms.uLanding.z);
            let landing = textureLoad(uLandings, vec2<u32>(landingSlot & LANDING_ROW_MASK, landingSlot >> LANDING_ROW_SHIFT), 0);
            if (landing.w == base && bitcast<f32>(landing.x) <= uniforms.uLanding.x) { drawn = 0.0; }
          }
`;
const ATLAS_PAGE_WGSL = `    out.vPage = floor(t1.z / 65536.0);
    trim = vec4<f32>(t1.z - out.vPage * 65536.0, t1.w, t2.xy);
`;
const WORLD_WGSL = '  let world = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c) + center;\n';

// Where a landing lands in the table: the call row's first slot, plus the particle's index, in the ring.
const TABLE_SLOT_GLSL = '(texelFetch(uLandingSlots, ivec2(call & SLOTS_ROW_MASK, call >> SLOTS_ROW_SHIFT), 0).r + (particle & WORD_INDEX_MASK)) & uint(uLanding.z)';
const TABLE_SLOT_WGSL = '(uLandingSlots[call] + (particle & WORD_INDEX_MASK)) & u32(uniforms.uLanding.z)';

/**
 * The landing pass's vertex shader (WebGL): gpuParticle.vert.glsl's main walked to the end of the particle's life (2^23
 * frames at most, where a frame count is still a whole float), a point on its slot's texel of the landing table. Its
 * landing is the frame after it came to rest, if that is within its life: the same whole frames as the colour draws walk
 * (floorWalk takes whole flights from t, so t - walk.z is exact), the same float. Without one, Infinity.
 * @param {string} source gpuParticle.vert.glsl
 */
export function landingVertex(source) {
  requireMarks(source, [MAIN_GLSL, AGE_GLSL, ALIVE_GLSL, T_GLSL, WALKED], VERTEX);
  let text = replaceOnce(source, T_GLSL, '', VERTEX);
  text = replaceOnce(text, AGE_GLSL + ALIVE_GLSL, `  float t = min(life / FRAME_MS, 8388608.0);
  float age = t * FRAME_MS;
  uint tableSlot = ${TABLE_SLOT_GLSL};
  vec3 tableTexel = vec3(float(tableSlot & LANDING_ROW_MASK) + 0.5, float(tableSlot >> LANDING_ROW_SHIFT) + 0.5, 1.0);
  vec3 tableClip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * tableTexel;
  gl_Position = vec4(tableClip.x, tableClip.y, 0.0, 1.0);
  gl_PointSize = 1.0;
  vLanding = uvec4(0x7f800000u, 0u, 0u, base);
`, VERTEX);
  const main = text.indexOf(MAIN_GLSL);
  const walked = text.indexOf(WALKED) + WALKED.length;
  return `${text.slice(0, main)}// DX-GPUDECALS: its landing (GPU_LANDING_TABLE): when, x, y as floats' bits, and its tag.
flat out uvec4 vLanding;

${text.slice(main, walked)}      if (walk.z >= 0.0 && (t - walk.z + 1.0) * FRAME_MS < life) {
        vLanding = uvec4(floatBitsToUint(birth + (t - walk.z + 1.0) * FRAME_MS), floatBitsToUint(x), floatBitsToUint(y), base);
      }
    }
  }
}
`;
}

/** The landing pass's fragment shader (WebGL): the landing, as it is, into the RGBA32UI table. */
export const LANDING_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uvec4 vLanding;
out uvec4 finalLanding;

void main() {
  finalLanding = vLanding;
}
`;

/**
 * landingVertex and LANDING_FRAGMENT for gpuParticle.wgsl: LANDING_VERT_ENTRY and LANDING_FRAG_ENTRY.
 * @param {string} source gpuParticle.wgsl
 */
export function landingWgsl(source) {
  requireMarks(source, [MAIN_WGSL, AGE_WGSL, ALIVE_WGSL, T_WGSL, WALKED], WGSL);
  let text = replaceOnce(source, T_WGSL, '', WGSL);
  text = replaceOnce(text, AGE_WGSL + ALIVE_WGSL, `  let t = min(life / FRAME_MS, 8388608.0);
  var age = t * FRAME_MS;
  let tableSlot = ${TABLE_SLOT_WGSL};
  let tableTexel = vec3<f32>(f32(tableSlot & LANDING_ROW_MASK) + 0.5, f32(tableSlot >> LANDING_ROW_SHIFT) + 0.5, 1.0);
  let tableClip = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix * tableTexel;
  out.position = vec4<f32>(tableClip.x, tableClip.y, 0.0, 1.0);
  out.landing = vec4<u32>(0x7f800000u, 0u, 0u, base);
`, WGSL);
  text = replaceOnce(text, MAIN_WGSL, `// DX-GPUDECALS: a particle's landing (GPU_LANDING_TABLE): when, x, y as floats' bits, and its tag.
struct LandingOut {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) landing: vec4<u32>,
}

@vertex
fn ${LANDING_VERT_ENTRY}(
  @location(0) aQuad: vec2<f32>,
  @builtin(instance_index) instance: u32,
) -> LandingOut {
  var out: LandingOut;
`, WGSL);
  return `${text.slice(0, text.indexOf(WALKED) + WALKED.length)}      if (walk.z >= 0.0 && (t - walk.z + 1.0) * FRAME_MS < life) {
        out.landing = vec4<u32>(bitcast<u32>(birth + (t - walk.z + 1.0) * FRAME_MS), bitcast<u32>(x), bitcast<u32>(y), base);
      }
    }
  }
  return out;
}

@fragment
fn ${LANDING_FRAG_ENTRY}(in: LandingOut) -> @location(0) vec4<u32> {
  return in.landing;
}
`;
}

/** `value` (a float expression) as `type`, a float or an integer type of either language. */
const asType = (type, value) => (type === 'float' || type === 'f32' ? value : `${type}(${value})`);

/** The type the stamp fragment (GLSL) takes its input `name` as: float where it does not say. */
function glslInType(fragment, name) {
  const found = new RegExp(`\\bin\\s+(?:(?:highp|mediump|lowp)\\s+)?(\\w+)\\s+${name}\\s*;`).exec(fragment);
  return found ? found[1] : 'float';
}

/** The fields of the stamp fragment's DecalStampOut (WGSL), by location, and its position's name. */
function stampOutFields(fragment) {
  const struct = /struct\s+DecalStampOut\s*\{([\s\S]*?)\}/.exec(fragment);
  if (!struct) throw new Error('WeedJS: the landing stamps need the decal stamp fragment\'s struct DecalStampOut');
  const at = { position: /@builtin\(position\)\s+(\w+)\s*:/.exec(struct[1])?.[1] ?? 'position' };
  const names = ['uv', 'page', 'color', 'mode', 'pagePos', 'slot'];
  for (let k = 0; k < names.length; k++) {
    const field = new RegExp(`@location\\(${k}\\)\\s+(?:@interpolate\\([^)]*\\)\\s+)?(\\w+)\\s*:\\s*([\\w<>]+)`).exec(struct[1]);
    at[names[k]] = { name: field ? field[1] : names[k], type: field ? field[2] : 'f32' };
  }
  return at;
}

/**
 * The landing stamp's vertex shader (WebGL): instance i is candidate i % k² of word i / k² of its page's list (k:
 * uStamp.z). Out (no fragments) unless its particle's landing (the table's texel, its own by the tag) is in this frame's
 * window and the candidate's tile is on this page (uPage.x) in the page table; otherwise the particle as it looks when it
 * lands (the colour draw's main at that age), on the page in its tile's slot, for the decal stamp fragment (PAGES'
 * decalStampFrag: the inputs are its).
 * @param {string} source gpuParticle.vert.glsl
 * @param {string} fragment the decal stamp fragment (GLSL)
 */
export function stampVertex(source, fragment) {
  requireMarks(source, [VPAGE_GLSL, VPAGE_START_GLSL, WORD_GLSL, BASE_GLSL, AGE_GLSL, HIDE_GLSL, ATLAS_PAGE_GLSL, WORLD_GLSL], VERTEX);
  const page = glslInType(fragment, 'vPage');
  const mode = glslInType(fragment, 'vMode');
  let text = replaceOnce(source, VPAGE_GLSL, `flat out ${page} vPage;
// DX-GPUDECALS: a landing stamp's (gpuParticleLandings.js). The decal pages' table (a world tile's word: page << 16 |
// slot + 1), this page (its index, slots a side, texels a slot side, texels a side) and the stamp's numbers (world px a
// tile, page texels a world px, the tiles a side of a particle's round of candidates).
uniform highp usampler2D uPageTable;
uniform vec4 uPage;
uniform vec4 uStamp;
out vec2 vUv;
flat out ${mode} vMode;
out vec2 vPagePos;
flat out vec4 vSlot;
`, VERTEX);
  text = replaceOnce(text, VPAGE_START_GLSL, `  vPage = ${asType(page, '0.0')};\n`, VERTEX);
  text = replaceOnce(text, WORD_GLSL, `  // A candidate: a word's particle, in one tile of the k × k round about where it lands.
  uint stampSide = uint(uStamp.z);
  uint stampQ = uint(gl_InstanceID) % (stampSide * stampSide);
  uint stampAt = (uint(gl_InstanceID) - stampQ) / (stampSide * stampSide);
  uint stampWord = texelFetch(uWords, ivec2(int(stampAt) & WORD_ROW_MASK, int(stampAt) >> WORD_ROW_SHIFT), 0).r;
  uint particle = stampWord & ${FRESH - 1}u;
`, VERTEX);
  text = replaceOnce(text, BASE_GLSL, `${BASE_GLSL}  // Its landing in this frame's window: (prevNow, now], or (-inf, now] in the first frame its call is listed (the
  // word's bit 31); the texel its own.
  uint stampSlot = ${TABLE_SLOT_GLSL};
  uvec4 stampTexel = texelFetch(uLandings, ivec2(stampSlot & LANDING_ROW_MASK, stampSlot >> LANDING_ROW_SHIFT), 0);
  float stampL = uintBitsToFloat(stampTexel.x);
  if (stampTexel.w != base || !(stampL <= uGpuParticles.x) || (stampWord < ${FRESH}u && stampL <= uLanding.x)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // The candidate's tile, and its slot where the page table has the tile on this page.
  uint stampColumn = stampQ % stampSide;
  float stampTileX = floor((uintBitsToFloat(stampTexel.y) - 0.5 * (uStamp.z - 1.0) * uStamp.x) / uStamp.x) + float(stampColumn);
  float stampTileY = floor((uintBitsToFloat(stampTexel.z) - 0.5 * (uStamp.z - 1.0) * uStamp.x) / uStamp.x) + float((stampQ - stampColumn) / stampSide);
  ivec2 stampTile = ivec2(int(stampTileX), int(stampTileY));
  ivec2 tableSize = textureSize(uPageTable, 0);
  uint stampPage = 0u;
  if (stampTile.x >= 0 && stampTile.y >= 0 && stampTile.x < tableSize.x && stampTile.y < tableSize.y) stampPage = texelFetch(uPageTable, stampTile, 0).r;
  if (stampPage == 0u || (stampPage >> 16u) != uint(uPage.x)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  uint pageSlot = (stampPage & 65535u) - 1u;
  uint pageColumn = pageSlot % uint(uPage.y);
  vec2 slotOrigin = vec2(float(pageColumn) * uPage.z, float((pageSlot - pageColumn) / uint(uPage.y)) * uPage.z);
`, VERTEX);
  text = replaceOnce(text, AGE_GLSL, '  float age = stampL - birth;\n', VERTEX);
  text = replaceOnce(text, HIDE_GLSL, '', VERTEX);
  text = replaceOnce(text, ATLAS_PAGE_GLSL, `    float atlasPage = floor(t1.z / 65536.0);
    vPage = ${asType(page, 'atlasPage')};
    trim = vec4(t1.z - atlasPage * 65536.0, t1.w, t2.xy);
`, VERTEX);
  const world = text.indexOf(WORLD_GLSL);
  return `${text.slice(0, world)}${WORLD_GLSL}  // On the page from its tile's low corner; none where its picture does not reach the tile (a streak's may).
  vec2 tileLow = vec2(stampTile) * uStamp.x;
  vec2 nearest = clamp(center, tileLow, tileLow + uStamp.x);
  if (streak <= 0.0 && length(center - nearest) > 0.5 * length(size * abs(vec2(sx, sy)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 pagePos = slotOrigin + (world - tileLow) * uStamp.y;
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(pagePos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vUv = mix(uv.xy, uv.zw, aQuad);
  vColor = vec4(rgb, clamp(alpha, 0.0, 1.0));
  vMode = (bits & FLAG_DECAL_MULTIPLIES) != 0u ? ${asType(mode, '1.0')} : ${asType(mode, '0.0')};
  vPagePos = pagePos;
  vSlot = vec4(slotOrigin, slotOrigin + uPage.z);
}
`;
}

/**
 * stampVertex for gpuParticle.wgsl (STAMP_VERT_ENTRY), joined to the decal stamp fragment (PAGES' decalStampFragWgsl:
 * DecalStampOut and STAMP_FRAG_ENTRY). Binding 10 is the page table (gpuParticleGpuProgram's pageTable).
 * @param {string} source gpuParticle.wgsl
 * @param {string} fragment the decal stamp fragment (WGSL)
 */
export function stampWgsl(source, fragment) {
  requireMarks(source, [UNIFORMS_END_WGSL, TABLE_BINDING_WGSL, MAIN_WGSL, WORD_WGSL, BASE_WGSL, AGE_WGSL, HIDE_WGSL, ATLAS_PAGE_WGSL, WORLD_WGSL], WGSL);
  const at = stampOutFields(fragment);
  let text = replaceOnce(source, UNIFORMS_END_WGSL, `  uLanding: vec4<f32>,
  // DX-GPUDECALS: a landing stamp's (see gpuParticleLandings.js stampVertex).
  uPage: vec4<f32>,
  uStamp: vec4<f32>,
}
`, WGSL);
  text = replaceOnce(text, TABLE_BINDING_WGSL, `${TABLE_BINDING_WGSL}@group(2) @binding(10) var uPageTable: texture_2d<u32>;\n`, WGSL);
  text = replaceOnce(text, MAIN_WGSL, `@vertex
fn ${STAMP_VERT_ENTRY}(
  @location(0) aQuad: vec2<f32>,
  @builtin(instance_index) instance: u32,
) -> DecalStampOut {
  var out: DecalStampOut;
`, WGSL);
  text = replaceOnce(text, WORD_WGSL, `  let stampSide = u32(uniforms.uStamp.z);
  let stampQ = instance % (stampSide * stampSide);
  let stampAt = (instance - stampQ) / (stampSide * stampSide);
  let stampWord = uWords[stampAt];
  let particle = stampWord & ${FRESH - 1}u;
`, WGSL);
  text = replaceOnce(text, BASE_WGSL, `${BASE_WGSL}  let stampSlot = ${TABLE_SLOT_WGSL};
  let stampTexel = textureLoad(uLandings, vec2<u32>(stampSlot & LANDING_ROW_MASK, stampSlot >> LANDING_ROW_SHIFT), 0);
  let stampL = bitcast<f32>(stampTexel.x);
  if (stampTexel.w != base || !(stampL <= uniforms.uGpuParticles.x) || (stampWord < ${FRESH}u && stampL <= uniforms.uLanding.x)) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let stampColumn = stampQ % stampSide;
  let stampTileX = floor((bitcast<f32>(stampTexel.y) - 0.5 * (uniforms.uStamp.z - 1.0) * uniforms.uStamp.x) / uniforms.uStamp.x) + f32(stampColumn);
  let stampTileY = floor((bitcast<f32>(stampTexel.z) - 0.5 * (uniforms.uStamp.z - 1.0) * uniforms.uStamp.x) / uniforms.uStamp.x) + f32((stampQ - stampColumn) / stampSide);
  let stampTile = vec2<i32>(i32(stampTileX), i32(stampTileY));
  let tableSize = textureDimensions(uPageTable);
  var stampPage = 0u;
  if (stampTile.x >= 0 && stampTile.y >= 0 && stampTile.x < i32(tableSize.x) && stampTile.y < i32(tableSize.y)) { stampPage = textureLoad(uPageTable, stampTile, 0).r; }
  if (stampPage == 0u || (stampPage >> 16u) != u32(uniforms.uPage.x)) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let pageSlot = (stampPage & 65535u) - 1u;
  let pageColumn = pageSlot % u32(uniforms.uPage.y);
  let slotOrigin = vec2<f32>(f32(pageColumn) * uniforms.uPage.z, f32((pageSlot - pageColumn) / u32(uniforms.uPage.y)) * uniforms.uPage.z);
`, WGSL);
  text = replaceOnce(text, AGE_WGSL, '  var age = stampL - birth;\n', WGSL);
  text = replaceOnce(text, HIDE_WGSL, '', WGSL);
  text = replaceOnce(text, ATLAS_PAGE_WGSL, `    let atlasPage = floor(t1.z / 65536.0);
    out.${at.page.name} = ${asType(at.page.type, 'atlasPage')};
    trim = vec4<f32>(t1.z - atlasPage * 65536.0, t1.w, t2.xy);
`, WGSL);
  const multiplies = asType(at.mode.type, '1.0');
  const normal = asType(at.mode.type, '0.0');
  text = `${text.slice(0, text.indexOf(WORLD_WGSL))}${WORLD_WGSL}  let tileLow = vec2<f32>(stampTile) * uniforms.uStamp.x;
  let nearest = clamp(center, tileLow, tileLow + uniforms.uStamp.x);
  if (streak <= 0.0 && length(center - nearest) > 0.5 * length(size * abs(vec2<f32>(sx, sy)))) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let pagePos = slotOrigin + (world - tileLow) * uniforms.uStamp.y;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(pagePos, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  out.${at.uv.name} = mix(uv.xy, uv.zw, aQuad);
  out.${at.color.name} = vec4<f32>(rgb, clamp(alpha, 0.0, 1.0));
  out.${at.mode.name} = ${normal};
  if ((bits & FLAG_DECAL_MULTIPLIES) != 0u) { out.${at.mode.name} = ${multiplies}; }
  out.${at.pagePos.name} = pagePos;
  out.${at.slot.name} = vec4<f32>(slotOrigin, slotOrigin + uniforms.uPage.z);
  return out;
}

${fragment}`;
  return at.position === 'position' ? text : text.split('out.position').join(`out.${at.position}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// What a call's recipe says on the CPU.

const HALF = GPU_HALF_VALUES;

/** The least value of a range word (two halves: its low end, its span). */
function rangeLeast(word) {
  const span = HALF[word >>> 16];
  return span < 0 ? HALF[word & 0xffff] + span : HALF[word & 0xffff];
}

/** The most value of a range word. */
function rangeMost(word) {
  const span = HALF[word >>> 16];
  return span > 0 ? HALF[word & 0xffff] + span : HALF[word & 0xffff];
}

/** The largest size of a range word's values. */
function rangeMostSize(word) {
  return Math.max(Math.abs(rangeLeast(word)), Math.abs(rangeMost(word)));
}

/**
 * A flight's numbers, kept here rather than passed: a double passed to a call TurboFan does not inline, or returned from
 * one, is a heap number made each call (the bound is worked out for every call that stays).
 */
const FLIGHT = new Float64Array(4);
/** A call's reach, as stampReach writes it and stampSide reads it. */
const REACH = new Float64Array(1);
const FLIGHT_Z0 = 0;
const FLIGHT_VZ = 1;
const FLIGHT_G = 2;
const FLIGHT_D = 3;

/** The shaders' flightFrames (gpuParticle.vert.glsl), in doubles, of FLIGHT's numbers: whole frames. */
function flightFrames() {
  const z0 = FLIGHT[FLIGHT_Z0];
  const vz = FLIGHT[FLIGHT_VZ];
  const g = FLIGHT[FLIGHT_G];
  const d = FLIGHT[FLIGHT_D];
  const dragged = d >= GPU_FLIGHT.DRAG_MIN;
  const rise = dragged ? vz : vz - 0.5 * g;
  const under = rise * rise + 2 * g * z0;
  if (rise < 0 ? under < 0 : g <= 0) return z0 + rise - g > 0 ? GPU_FLIGHT.NEVER : 0;
  let n = rise < 0 ? (2 * z0) / (Math.sqrt(under) - rise) : (rise + Math.sqrt(under)) / g;
  if (dragged) {
    const terminal = -g / d;
    const extra = vz - terminal;
    if (g > 0) {
      const line = (z0 + extra / d) / -terminal;
      n = extra > 0 ? Math.min(n, line) : Math.max(n, line);
    }
    for (let k = 0; k < GPU_FLIGHT.DRAG_STEPS; k++) {
      const left = Math.exp(-d * n);
      n -= (z0 + terminal * n + (extra * (1 - left)) / d) / Math.min(terminal + extra * left, -1e-6);
    }
  }
  return Math.ceil(n - GPU_FLIGHT.SLACK);
}

/** What the least rebound is taken down by: the GPU's floats may make a rebound a little slower than doubles do. */
const REBOUND_MARGIN = 0.999;

/**
 * The least frames an undragged particle of a call with gravity `g` > 0 spends on rebounds before it rests (the shaders'
 * floorWalk): each one bounces at least the floor word's bounces, at least its bounciness (the draws add to both), and
 * comes down the first time at least as fast as the slowest fall, from the lowest height `z0` thrown nearest to level
 * (its speed g·n + g - vz is at least sqrt(rise² + 2·g·z0) + g/2, rise = vz - g/2, n its whole frames). A faster
 * rebound flies longer and comes down faster, so a chain from the least speeds is the shortest; a flight from the floor
 * at r + g is 2·r/g + 1 frames, whole, and comes down at r + g at least. `z0` and `g` are FLIGHT's; the words, the
 * recipe's at `r`.
 */
function reboundFrames(recipeBits, r) {
  const z0 = FLIGHT[FLIGHT_Z0];
  const g = FLIGHT[FLIGHT_G];
  const vzWord = recipeBits[r + GPU_RECIPE.VZ];
  const floor = recipeBits[r + GPU_RECIPE.FLOOR];
  const bounces = (floor >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
  const bounciness = ((floor >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
  if (bounces === 0 || !(bounciness > 0)) return 0;
  const weakest = Math.max(GPU_FLIGHT.MIN_REBOUND_FRAMES * g, GPU_FLIGHT.MIN_REBOUND);
  const rise = Math.min(Math.max(0, rangeLeast(vzWord) - 0.5 * g), rangeMost(vzWord) - 0.5 * g);
  let rebound = (Math.sqrt(rise * rise + 2 * g * z0) + g * (0.5 - GPU_FLIGHT.SLACK)) * bounciness * REBOUND_MARGIN;
  let frames = 0;
  for (let k = 0; k < bounces && rebound > weakest; k++) {
    frames += Math.ceil((2 * rebound) / g + 1 - GPU_FLIGHT.SLACK);
    rebound = (rebound + g * (1 - GPU_FLIGHT.SLACK)) * bounciness * REBOUND_MARGIN;
  }
  return frames;
}

/**
 * The soonest any particle of the call at recipe word `r` can land, ms on its ring's epoch: no particle of it lands
 * before. -Infinity where the recipe does not bound it; Infinity where none comes down.
 *
 * A particle lands the frame after it comes to rest, after its first flight and its rebounds, and that flight is the
 * shortest from the lowest height at the lowest vz: a flight ends later from higher up or thrown higher. Without drag,
 * the rebounds every particle makes are added (reboundFrames). Drag slows a fall: from vz ≤ 0, a flight with more drag
 * ends later (its speed is higher at every moment), and one with any drag later than the stepped one without; from
 * vz > 0, no sooner than from 0. So the bound takes the least drag with min(vz, 0) where some particle has drag, and
 * the first flight only; with gravity that lifts and drag, none. The frame after the rest is left out, and a ms, for
 * the GPU's floats, whose whole frames may round the other way.
 * @param {Float32Array} recipes the ring's recipes as floats
 * @param {Uint32Array} recipeBits the same words
 * @param {number} r the call's first recipe word
 * @param {Float32Array|Float64Array} out where the bound is written, at `at`
 * @param {number} at
 */
export function firstLandingBound(recipes, recipeBits, r, out, at) {
  const g = recipes[r + GPU_RECIPE.GRAVITY_F];
  const vz = rangeLeast(recipeBits[r + GPU_RECIPE.VZ]);
  const drag = recipeBits[r + GPU_RECIPE.DRAG];
  FLIGHT[FLIGHT_Z0] = Math.max(rangeLeast(recipeBits[r + GPU_RECIPE.Z]), 0);
  FLIGHT[FLIGHT_G] = g;
  let frames = 0;
  if (!(rangeMost(drag) >= GPU_FLIGHT.DRAG_MIN)) {
    FLIGHT[FLIGHT_VZ] = vz;
    FLIGHT[FLIGHT_D] = 0;
    frames = flightFrames();
    if (g > 0 && frames < GPU_FLIGHT.NEVER) frames += reboundFrames(recipeBits, r);
  } else if (g > 0) {
    const least = rangeLeast(drag);
    FLIGHT[FLIGHT_VZ] = Math.min(vz, 0);
    FLIGHT[FLIGHT_D] = least >= GPU_FLIGHT.DRAG_MIN ? least : 0;
    frames = flightFrames();
  } else {
    out[at] = -INF;
    return;
  }
  if (frames >= GPU_FLIGHT.NEVER) {
    out[at] = INF;
    return;
  }
  const delay = Math.max(rangeLeast(recipeBits[r + GPU_RECIPE.DELAY]), 0) * GPU_RECIPE_UNIT.LIFE_MS;
  out[at] = recipes[r + GPU_RECIPE.BIRTH_F] + delay + frames * GPU_FRAME_MS - BOUND_SLACK_MS;
}

/**
 * How far a picture of the call at recipe word `r` reaches from where it lands, px: half the diagonal of its largest
 * frame (each animation's first frame in the assets' lookups; 32 px for one they do not have) at its largest scale;
 * Infinity for a streak, which is stretched along its flight.
 * @param {Uint32Array} recipeBits
 * @param {number} r
 * @param {Float32Array} lut the texture lookup (assets.texLut)
 * @param {Float32Array} animStart the anim-start lookup (assets.gpuAnimStartRgba)
 * @param {Float32Array|Float64Array} out where the reach is written, at `at`
 * @param {number} at
 */
export function stampReach(recipeBits, r, lut, animStart, out, at) {
  const frame0 = recipeBits[r + GPU_RECIPE.FRAME_0_HAS];
  const has = frame0 >>> 16;
  if ((has & GPU_RECIPE_HAS.STREAK) !== 0) {
    out[at] = INF;
    return;
  }
  let scale = rangeMostSize(recipeBits[r + GPU_RECIPE.SCALE_X]);
  if ((has & GPU_RECIPE_HAS.SCALE_X_TO) !== 0) scale = Math.max(scale, rangeMostSize(recipeBits[r + GPU_RECIPE.SCALE_X_TO]));
  if ((has & GPU_RECIPE_HAS.SCALE_Y) !== 0) scale = Math.max(scale, rangeMostSize(recipeBits[r + GPU_RECIPE.SCALE_Y]));
  if ((has & GPU_RECIPE_HAS.SCALE_Y_TO) !== 0) scale = Math.max(scale, rangeMostSize(recipeBits[r + GPU_RECIPE.SCALE_Y_TO]));
  const frames = ((recipeBits[r + GPU_RECIPE.EASES] & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1;
  let half = -INF;
  for (let f = 0; f < frames; f++) {
    let anim = frame0 & 0xffff;
    if (f === 1) anim = recipeBits[r + GPU_RECIPE.FRAME_1];
    else if (f > 1) {
      const pair = recipeBits[r + GPU_RECIPE.FRAMES_23 + ((f - 2) >> 1)];
      anim = (f & 1) !== 0 ? pair >>> 16 : pair & 0xffff;
    }
    // Half its first frame's diagonal, here rather than in a call that returns a double.
    const a = anim * 4;
    const id = a < animStart.length ? Math.round(animStart[a]) : -1;
    let frameHalf = UNKNOWN_HALF_PX;
    if (id >= 0 && (id + 1) * LUT_FLOATS <= lut.length) {
      const w = lut[id * LUT_FLOATS];
      const h = lut[id * LUT_FLOATS + 1];
      frameHalf = 0.5 * Math.sqrt(w * w + h * h);
    }
    half = Math.max(half, frameHalf);
  }
  out[at] = half * scale;
}

/**
 * The tiles a side of the round of candidates of a call's particles: 1 where its box lies in one tile (the box holds
 * every picture of the call: writeGpuCall grows it by the largest), else enough that a picture reaching `reach` px from
 * where it lands is inside the round (2 up to a tile wide), at most MOST_STAMP_SIDE. The box is `boxes`' four numbers
 * from `b` (min x, min y, max x, max y), the reach `reaches[at]`: numbers read where they lie, not passed.
 * @param {Float32Array|Float64Array} boxes
 * @param {number} b
 * @param {Float32Array|Float64Array} reaches
 * @param {number} at
 * @param {number} tile the tiles' side, px
 */
export function stampSide(boxes, b, reaches, at, tile) {
  if (Math.floor(boxes[b] / tile) === Math.floor(boxes[b + 2] / tile) && Math.floor(boxes[b + 1] / tile) === Math.floor(boxes[b + 3] / tile)) return 1;
  return Math.max(2, Math.min(MOST_STAMP_SIDE, Math.ceil((2 * reaches[at]) / tile) + 1));
}

// ---------------------------------------------------------------------------------------------------------------------
// The draws.

/** A power of two of at least `n` items, 1 024 the least. */
function itemsFor(n) {
  let items = 1024;
  while (items < n) items *= 2;
  return items;
}

/** A growing word array, its GPU copy and the shader that binds it as uWords. */
function wordsArray(items, label, textures) {
  const bits = new Uint32Array(items);
  return { bits, array: new GpuRingArray(bits, WORDS_SHAPE, label, textures) };
}

/** A mesh of `geometry` drawn by `program` over `resources` (the ring's own, plus its own words and uniforms). */
function makeMesh(geometry, program, resources, gpu, state) {
  const shader = new Shader({ [gpu ? 'gpuProgram' : 'glProgram']: program, resources });
  const mesh = new Mesh({ geometry, shader, state });
  mesh.cullable = false;
  mesh.visible = false;
  return mesh;
}

/** The quad of the colour draws: a stamp is the same picture. */
function quadGeometry() {
  const geometry = new Geometry({
    attributes: {
      aQuad: {
        buffer: new Buffer({ data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), usage: BufferUsage.VERTEX }), format: 'float32x2', stride: 8, offset: 0,
      },
    },
    indexBuffer: new Buffer({ data: new Uint32Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.INDEX }),
  });
  geometry.instanceCount = 0;
  return geometry;
}

/** One point an instance: the landing pass. */
function pointGeometry() {
  const geometry = new Geometry({
    attributes: { aQuad: { buffer: new Buffer({ data: new Float32Array(2), usage: BufferUsage.VERTEX }), format: 'float32x2', stride: 8, offset: 0 } },
    indexBuffer: new Buffer({ data: new Uint32Array(1), usage: BufferUsage.INDEX }),
    topology: 'point-list',
  });
  geometry.instanceCount = 0;
  return geometry;
}

/** The landing pass's state: an integer target, so the landing as it is (no blend). */
function landingPassState() {
  const state = new State();
  state.blend = false;
  state.depthTest = false;
  state.culling = false;
  return state;
}

/** A stamp list's state: premultiplied, ONE and ONE_MINUS_SRC_ALPHA (the stamp fragment's). */
function stampListState() {
  const state = new State();
  state.blend = true;
  state.blendMode = 'normal';
  state.depthTest = false;
  state.culling = false;
  return state;
}

/** A ring's landing table, `width` × `height` texels (RGBA32UI, one a slot); one texel: buildPipelinesAhead's. */
function landingTable(width, height, label) {
  return RenderTexture.create({
    width, height, format: 'rgba32uint', scaleMode: 'nearest', antialias: false, autoGenerateMipmaps: false, resolution: 1, label,
  });
}

/** The resources of a ring's draws that its landings' draws bind as well. */
function ringResources(draw) {
  const own = draw.meshes[0].shader.resources;
  return {
    uTexture: own.uTexture, uSampler: own.uSampler, uTexLut: own.uTexLut, uAnimStart: own.uAnimStart, uEnds: own.uEnds,
    uRecipes: draw.recipes.source, uLandingSlots: draw.slots.source,
  };
}

/** A list entry's state: as written; written fresh last frame (to write again without the bit); added this frame. */
const LIST_MARK = Object.freeze({ STEADY: 0, WAS_FRESH: 1, ADDED_FRESH: 2, ADDED: 3 });

/** The listed calls of a ring whose stamps take k tiles a side on one page, their particles' words and their draw. */
class StampList {
  /**
   * @param {RingLandings} owner
   * @param {number} page
   * @param {number} side k
   */
  constructor(owner, page, side) {
    const { landings, draw } = owner;
    this.page = page;
    this.side = side;
    /** The calls (absolute counts), each one's particles, where its words start, and its mark (LIST_MARK). */
    this.calls = new Uint32Array(16);
    this.counts = new Uint32Array(16);
    this.starts = new Uint32Array(16);
    this.marks = new Uint8Array(16);
    this.n = 0;
    this.wordCount = 0;
    const label = `${draw.label}-stamps-p${page}-k${side}`;
    this.label = label;
    const words = wordsArray(1024, `${label}-words`, landings.textures);
    this.words = words.bits;
    this.array = words.array;
    this.uniforms = new UniformGroup({
      uGpuParticles: { value: new Float32Array(4), type: 'vec4<f32>' },
      uTowardsCamera: { value: new Float32Array([0, 0, 1, 0]), type: 'vec4<f32>' },
      uLanding: { value: new Float32Array([-INF, 1, owner.ring.capacity - 1, 0]), type: 'vec4<f32>' },
      uPage: { value: new Float32Array(4), type: 'vec4<f32>' },
      uStamp: { value: new Float32Array([landings.tileSize, landings.tilePx / landings.tileSize, side, 0]), type: 'vec4<f32>' },
    });
    this.geometry = quadGeometry();
    this.mesh = makeMesh(this.geometry, landings.stampProgram(), {
      ...ringResources(draw), uWords: this.array.source, uLandings: owner.table.source, uPageTable: landings.pages.pageTableSource,
      uniforms: this.uniforms,
    }, landings.gpu, stampListState());
    this.mesh.label = label;
    draw.followers.push(this.mesh.shader);
    landings.hostOf(page).addChild(this.mesh);
  }

  /** A call listed this frame: `fresh`, its window is (-inf, now] in it. */
  add(call, count, fresh) {
    if (this.n === this.calls.length) {
      const grown = this.calls.length * 2;
      this.calls = growU32(this.calls, grown);
      this.counts = growU32(this.counts, grown);
      this.starts = growU32(this.starts, grown);
      const marks = new Uint8Array(grown);
      marks.set(this.marks);
      this.marks = marks;
    }
    this.calls[this.n] = call;
    this.counts[this.n] = count;
    this.marks[this.n] = fresh ? LIST_MARK.ADDED_FRESH : LIST_MARK.ADDED;
    this.n++;
  }

  /**
   * The calls that left out (RingLandings' rows), the words again from the first change (a call gone, one added, one
   * whose fresh frame was the last), sent; the draw set for this frame. Returns the candidates it draws.
   */
  update(owner) {
    const { rowOn, rowCall } = owner;
    const rowMask = owner.ring.callRows - 1;
    const { calls, counts, marks } = this;
    let changed = -1;
    let kept = 0;
    for (let e = 0; e < this.n; e++) {
      const call = calls[e];
      const row = call & rowMask;
      if (rowOn[row] === 0 || rowCall[row] !== call) {
        if (changed < 0) changed = kept;
        continue;
      }
      if (marks[e] !== LIST_MARK.STEADY && changed < 0) changed = kept;
      calls[kept] = call;
      counts[kept] = counts[e];
      marks[kept] = marks[e];
      kept++;
    }
    this.n = kept;
    if (changed >= 0) this._rewrite(changed, owner);
    const shows = this.wordCount > 0;
    this.mesh.visible = shows;
    if (!shows) return 0;
    const { clocks } = owner.draw;
    const group = this.uniforms.uniforms;
    group.uGpuParticles[0] = clocks[1];
    group.uLanding[0] = clocks[0];
    const page = owner.landings.pages.pages[this.page];
    group.uPage[0] = this.page;
    group.uPage[1] = page.slotsPerSide;
    group.uPage[2] = owner.landings.tilePx;
    group.uPage[3] = page.sizePx;
    this.uniforms.update();
    const resources = this.mesh.shader.resources;
    const table = owner.landings.pages.pageTableSource;
    if (resources.uPageTable !== table) resources.uPageTable = table;
    this.geometry.instanceCount = this.wordCount * this.side * this.side;
    owner.landings.pages.mark(this.page);
    return this.geometry.instanceCount;
  }

  /** The words of the calls from entry `from` on, written and sent. */
  _rewrite(changed, owner) {
    const { calls, counts, marks, starts } = this;
    let from = changed;
    let total = from > 0 ? starts[from - 1] + counts[from - 1] : 0;
    for (let e = from; e < this.n; e++) total += counts[e];
    if (total > this.words.length) {
      const words = wordsArray(itemsFor(total), `${this.label}-words`, owner.landings.textures);
      this.mesh.shader.resources.uWords = words.array.source;
      this.array.destroy();
      this.array = words.array;
      this.words = words.bits;
      from = 0;
    }
    const words = this.words;
    const rowMask = owner.ring.callRows - 1;
    let at = from > 0 ? starts[from - 1] + counts[from - 1] : 0;
    const first = at;
    for (let e = from; e < this.n; e++) {
      starts[e] = at;
      const high = ((calls[e] & rowMask) << GPU_WORD_INDEX_BITS | (marks[e] === LIST_MARK.ADDED_FRESH ? FRESH : 0)) >>> 0;
      const end = at + counts[e];
      for (let i = 0; at < end; i++, at++) words[at] = (high | i) >>> 0;
      marks[e] = marks[e] === LIST_MARK.ADDED_FRESH ? LIST_MARK.WAS_FRESH : LIST_MARK.STEADY;
    }
    this.wordCount = at;
    if (at > first) this.array.send(first, at - first);
  }

  destroy(owner) {
    const shader = this.mesh.shader;
    const followers = owner.draw.followers;
    const at = followers.indexOf(shader);
    if (at >= 0) followers.splice(at, 1);
    this.mesh.removeFromParent();
    this.mesh.destroy();
    shader.destroy();
    this.geometry.destroy(true);
    this.array.destroy();
  }
}

function growU32(array, length) {
  const grown = new Uint32Array(length);
  grown.set(array);
  return grown;
}

function growF32(array, length) {
  const grown = new Float32Array(length);
  grown.set(array);
  return grown;
}

/** Pages a call's box has tiles on (scratch of _list): at most this many are kept. */
const CALL_PAGES = new Int32Array(64);

/** One ring's landings: its table, its landing pass, its calls that stay, and its stamp lists. */
class RingLandings {
  /**
   * @param {GpuParticleLandings} landings
   * @param {object} draw the ring's RingDraw (gpuParticleBatch.js)
   * @param {number} seen calls before this absolute count were read by a RingLandings before this one (the layers were
   *   made again), whose stamps of them are on the pages: -1 for none
   */
  constructor(landings, draw, seen) {
    this.landings = landings;
    this.draw = draw;
    this.ring = draw.ring;
    /** Calls read so far, an absolute count; whether `seen` holds one. */
    this.taken = 0;
    this.seen = seen >>> 0;
    this.hasSeen = seen >= 0;
    /** @type {RenderTexture|null} the landing table, made with the ring's first call that stays */
    this.table = null;
    /** The landing pass: its words this frame (the particles of the calls first read), their array, mesh and target. */
    this.passWords = new Uint32Array(0);
    this.passCount = 0;
    /** @type {GpuRingArray|null} */
    this.passArray = null;
    /** @type {Geometry|null} */
    this.passGeometry = null;
    /** @type {Mesh|null} */
    this.passMesh = null;
    this.passRoot = new Container();
    this.passOptions = { container: this.passRoot, target: null, clear: false, transform: IDENTITY };
    /** The calls that stay and have not left, oldest first: each one's count, k, soonest landing, box, state. */
    this.liveCalls = new Uint32Array(64);
    this.liveSides = new Uint8Array(64);
    this.liveWaits = new Float32Array(64);
    this.liveBoxes = new Float32Array(64 * 4);
    /** 0: waiting for its soonest landing; 1: listed. And whether a reader before this one read it (the layers made again). */
    this.liveListed = new Uint8Array(64);
    this.liveSeen = new Uint8Array(64);
    this.liveCount = 0;
    /** Per call row: whether its call is listed, and which call that is (the lists drop the others). */
    this.rowOn = new Uint8Array(this.ring.callRows);
    this.rowCall = new Uint32Array(this.ring.callRows);
    /** @type {StampList[]} */
    this.lists = [];
    /** Calls listed this frame. */
    this.listed = 0;
  }

  /** This frame: the calls read since the last one (their landings), those that leave or are listed, the lists drawn. */
  update() {
    const { ring, draw } = this;
    const { header, callRows, readableCalls } = ring;
    // DX-GPCLEAR: the mark first, as the lists read it.
    const cleared = Atomics.load(header, GPU_RING.CLEARED) >>> 0;
    const published = Atomics.load(header, GPU_RING.CALLS) >>> 0;
    const epochGen = Atomics.load(header, GPU_RING.EPOCH_GEN) >>> 0;
    // Only the calls the ring's draw has read: their recipes are on the GPU.
    const calls = draw.calls.taken >>> 0;
    let from = this.taken;
    if (((calls - from) >>> 0) > readableCalls) from = (calls - readableCalls) >>> 0;
    if (((cleared - from) | 0) > 0 && ((calls - cleared) | 0) >= 0) from = cleared;
    this.passCount = 0;
    for (let call = from; call !== calls; call = (call + 1) >>> 0) this._read(call, epochGen);
    if (from !== calls && this.table !== null) draw.slots.send(from, (calls - from) >>> 0);
    this.taken = calls;
    if (this.passCount > 0) this._landingPass();
    this._leaveOrList(published, cleared, epochGen, callRows, readableCalls);
    let candidates = 0;
    for (let l = 0; l < this.lists.length; l++) candidates += this.lists[l].update(this);
    return candidates;
  }

  /** Call `call` read: one that stays on the floor has its landings drawn, its box claimed, and waits to be listed. */
  _read(call, epochGen) {
    const { ring, draw, landings } = this;
    const { callRows, capacity, recipeBits, recipes, callBits, calls: floats } = ring;
    const row = call & (callRows - 1);
    const r = row * GPU_RECIPE_WORDS;
    const floor = recipeBits[r + GPU_RECIPE.FLOOR];
    if ((floor & GPU_FLOOR.STAY) === 0 || (floor & GPU_FLOOR.DESPAWN) !== 0) return;
    if ((recipeBits[r + GPU_RECIPE.EASES] & GPU_FLAG.HEIGHTED) === 0) return;
    const c = row * GPU_CALL_WORDS;
    if (callBits[c + GPU_CALL.EPOCH_GEN] !== epochGen) return; // an epoch's that ended
    if (this.table === null) this._makeTable();
    const count = callBits[c + GPU_CALL.COUNT];
    draw.landingSlots[row] = callBits[c + GPU_CALL.FIRST] & (capacity - 1);
    // Its particles into the landing pass.
    if (this.passCount + count > this.passWords.length) this._growPass(this.passCount + count);
    const words = this.passWords;
    const high = row << GPU_WORD_INDEX_BITS;
    for (let i = 0; i < count; i++) words[this.passCount++] = (high | i) >>> 0;
    // It waits for its soonest landing, its box's tiles claimed.
    if (this.liveCount === this.liveCalls.length) this._growLive();
    const k = this.liveCount;
    const b = k * 4;
    const boxes = this.liveBoxes;
    boxes[b] = floats[c + GPU_CALL.MIN_X_F];
    boxes[b + 1] = floats[c + GPU_CALL.MIN_Y_F];
    boxes[b + 2] = floats[c + GPU_CALL.MAX_X_F];
    boxes[b + 3] = floats[c + GPU_CALL.MAX_Y_F];
    this.liveCalls[k] = call;
    firstLandingBound(recipes, recipeBits, r, this.liveWaits, k);
    stampReach(recipeBits, r, landings.lut(), landings.animStart(), REACH, 0);
    this.liveSides[k] = stampSide(boxes, b, REACH, 0, landings.tileSize);
    this.liveListed[k] = 0;
    this.liveSeen[k] = this.hasSeen && ((call - this.seen) | 0) < 0 ? 1 : 0;
    this.liveCount++;
    // One whose particles never come down stamps nothing: it holds no tile.
    if (this.liveWaits[k] < INF) landings.claim(boxes, b);
  }

  /**
   * The live calls that left (written over, cleared, their epoch's ended, or ended by the last frame's now: their last
   * landing was in an earlier window) let their tiles go; those whose soonest landing came are listed, on every page
   * their box has tiles on, in the list of their k.
   */
  _leaveOrList(published, cleared, epochGen, callRows, readableCalls) {
    const { ring, landings, liveCalls, liveSides, liveWaits, liveBoxes, liveListed, liveSeen, rowOn, rowCall } = this;
    const { callBits, calls: floats } = ring;
    const prevNow = this.draw.clocks[0];
    const now = this.draw.clocks[1];
    let stay = 0;
    let listed = 0;
    for (let k = 0; k < this.liveCount; k++) {
      const call = liveCalls[k];
      const row = call & (callRows - 1);
      const c = row * GPU_CALL_WORDS;
      const b = k * 4;
      if (((published - call) >>> 0) > readableCalls || ((call - cleared) | 0) < 0
        || callBits[c + GPU_CALL.EPOCH_GEN] !== epochGen || floats[c + GPU_CALL.END_F] <= prevNow) {
        if (liveWaits[k] < INF) landings.release(liveBoxes, b);
        if (liveListed[k] !== 0 && rowCall[row] === call) rowOn[row] = 0;
        continue;
      }
      if (liveListed[k] === 0 && liveWaits[k] <= now) {
        // Read before by the reader these replace, and listed by it already: its window is not fresh.
        const fresh = !(liveSeen[k] !== 0 && liveWaits[k] <= prevNow);
        this._list(call, row, liveSides[k], b, fresh);
        liveListed[k] = 1;
      }
      if (liveListed[k] !== 0) listed++;
      if (stay !== k) {
        liveCalls[stay] = call;
        liveSides[stay] = liveSides[k];
        liveWaits[stay] = liveWaits[k];
        liveListed[stay] = liveListed[k];
        liveSeen[stay] = liveSeen[k];
        const s = stay * 4;
        liveBoxes[s] = liveBoxes[b];
        liveBoxes[s + 1] = liveBoxes[b + 1];
        liveBoxes[s + 2] = liveBoxes[b + 2];
        liveBoxes[s + 3] = liveBoxes[b + 3];
      }
      stay++;
    }
    this.liveCount = stay;
    this.listed = listed;
  }

  /** Call `call` into the list of its k on each page its box at word `b` has tiles on. */
  _list(call, row, side, b, fresh) {
    const { landings, liveBoxes } = this;
    const { tileWord } = landings.pages;
    const tile = landings.tileSize;
    const tilesX = landings.tilesX;
    const x0 = Math.max(0, Math.floor(liveBoxes[b] / tile));
    const y0 = Math.max(0, Math.floor(liveBoxes[b + 1] / tile));
    const x1 = Math.min(tilesX - 1, Math.floor(liveBoxes[b + 2] / tile));
    const y1 = Math.min(landings.tilesY - 1, Math.floor(liveBoxes[b + 3] / tile));
    let pages = 0;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const word = tileWord[tx + ty * tilesX];
        if (word === 0) continue;
        const page = word >>> 16;
        let known = false;
        for (let p = 0; p < pages; p++) known = known || CALL_PAGES[p] === page;
        if (!known && pages < CALL_PAGES.length) CALL_PAGES[pages++] = page;
      }
    }
    const count = this.ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT];
    for (let p = 0; p < pages; p++) this._listOf(CALL_PAGES[p], side).add(call, count, fresh);
    this.rowOn[row] = 1;
    this.rowCall[row] = call;
  }

  /** The ring's list of stamps k tiles a side on page `page`, made the first time. */
  _listOf(page, side) {
    const lists = this.lists;
    for (let l = 0; l < lists.length; l++) if (lists[l].page === page && lists[l].side === side) return lists[l];
    const list = new StampList(this, page, side);
    lists.push(list);
    return list;
  }

  /** The ring's landing table and its pass, made with its first call that stays (gpuParticleBatch.js binds it). */
  _makeTable() {
    const { ring, draw, landings } = this;
    const width = Math.min(ring.capacity, 1 << GPU_LANDING_TABLE.ROW_SHIFT);
    const table = landingTable(width, ring.capacity / width, `${draw.label}-landings`);
    // Its texels are the landings drawn once: a texture collected while unused would lose them.
    table.source.autoGarbageCollect = false;
    this.table = table;
    this.passOptions.target = table;
    draw.setLandingTable(table.source);
    const words = wordsArray(1024, `${draw.label}-landing-words`, landings.textures);
    this.passWords = words.bits;
    this.passArray = words.array;
    this.passGeometry = pointGeometry();
    this.passMesh = makeMesh(this.passGeometry, landings.landingProgram(), {
      ...ringResources(draw), uWords: this.passArray.source, uLandings: draw.noLandings,
      uniforms: new UniformGroup({
        uGpuParticles: { value: new Float32Array(4), type: 'vec4<f32>' },
        uTowardsCamera: { value: new Float32Array([0, 0, 1, 0]), type: 'vec4<f32>' },
        uLanding: { value: new Float32Array([-INF, 1, ring.capacity - 1, 0]), type: 'vec4<f32>' },
      }),
    }, landings.gpu, landingPassState());
    this.passMesh.label = `${draw.label}-landing-pass`;
    this.passMesh.visible = true;
    draw.followers.push(this.passMesh.shader);
    this.passRoot.addChild(this.passMesh);
  }

  _growPass(n) {
    const words = wordsArray(itemsFor(n), `${this.draw.label}-landing-words`, this.landings.textures);
    words.bits.set(this.passWords.subarray(0, this.passCount));
    this.passMesh.shader.resources.uWords = words.array.source;
    this.passArray.destroy();
    this.passArray = words.array;
    this.passWords = words.bits;
  }

  _growLive() {
    const grown = this.liveCalls.length * 2;
    this.liveCalls = growU32(this.liveCalls, grown);
    this.liveWaits = growF32(this.liveWaits, grown);
    this.liveBoxes = growF32(this.liveBoxes, grown * 4);
    for (const name of ['liveSides', 'liveListed', 'liveSeen']) {
      const bytes = new Uint8Array(grown);
      bytes.set(this[name]);
      this[name] = bytes;
    }
  }

  /** The landings of the calls first read this frame, into the table: their slots are sent already. */
  _landingPass() {
    this.passArray.send(0, this.passCount);
    this.passGeometry.instanceCount = this.passCount;
    this.landings.worker._submitRender(this.passOptions);
  }

  /** What it made goes, and the tiles its calls hold are let go (`pages` false: the pages are gone already). */
  destroy(pages) {
    const { draw } = this;
    if (pages) {
      const boxes = this.liveBoxes;
      for (let k = 0; k < this.liveCount; k++) {
        if (this.liveWaits[k] < INF) this.landings.release(boxes, k * 4);
      }
    }
    this.liveCount = 0;
    for (let l = 0; l < this.lists.length; l++) this.lists[l].destroy(this);
    this.lists.length = 0;
    if (this.passMesh !== null) {
      const shader = this.passMesh.shader;
      const at = draw.followers.indexOf(shader);
      if (at >= 0) draw.followers.splice(at, 1);
      this.passMesh.destroy();
      shader.destroy();
      this.passGeometry.destroy(true);
      this.passArray.destroy();
      this.passMesh = null;
      this.passGeometry = null;
      this.passArray = null;
    }
    this.passRoot.destroy({ children: false });
    if (this.table !== null) {
      // The ring's draws bind none before the table goes (N-475: a source destroyed while bound warns, and empties it).
      if (!draw.destroyed) draw.setLandingTable(draw.noLandings);
      releasePixiBindGroupsOnResource(this.table.source);
      this.table.destroy(true);
      this.table = null;
    }
  }
}

/**
 * The landings of every GPU particle layer's rings into the decal pages (DecalPages): `new GpuParticleLandings(worker,
 * pages)`, `update(clock)` once a frame after particleLayers.update() (which reads the clock and lists the calls),
 * `destroy()` with the scene, before the pages go. Made before the renderer is; with particle.decals off it is never
 * updated, and a particle that stays leaves as one that despawns (gpuParticle.vert.glsl, uLanding.y).
 */
export class GpuParticleLandings {
  /**
   * @param {object} worker the PixiRenderer: its particleLayers, assets, engine shaders and _submitRender
   * @param {object|null} pages the decal pages (DecalPages): created, tileSize, tilePx, tilesX, tilesY, pages, tileWord,
   *   pageTableSource, onPageCreated, offPageCreated, claimBox, releaseBox, mark; nothing is drawn until they are created
   */
  constructor(worker, pages) {
    this.worker = worker;
    this.pages = pages;
    /** Landing candidates the last frame's stamps drew: k² a listed particle. */
    this.candidates = 0;
    /** Calls that stay on the floor in the stamps' lists the last frame. */
    this.listed = 0;
    /** @type {RingLandings[]} */
    this._rings = [];
    /** The particle layers' batches as last looked at, and how many there were. */
    this._batches = [];
    this._batchCount = 0;
    /** Per page: the container of its landing stamps, first in its stampRoot. */
    this._hosts = [];
    /** Whether onPageCreated has our hook, and the hook: a page made gets its landings' host. */
    this._watching = false;
    this._onPage = (page) => (typeof page === 'number' ? this.hostOf(page) : this.hostOf(page.index, page.stampRoot));
    /** The page the last claim got: the next one's hint. */
    this._hint = -1;
    /** Calls each ring's reader had read, kept for the one made when the layers are made again (no stamp twice). */
    this._readUpTo = new WeakMap();
    /** @type {GlProgram|GpuProgram|null} */
    this._landingProgram = null;
    /** @type {GlProgram|GpuProgram|null} */
    this._stampProgram = null;
    /** The decal tiles' sizes and the grid's, the pages' (read at the first update after they are made). */
    this.tileSize = 0;
    this.tilePx = 0;
    this.tilesX = 0;
    this.tilesY = 0;
  }

  /** Whether the draws are WebGPU's. */
  get gpu() {
    return this.worker._useWebGpu === true;
  }

  /** WebGL's ring textures (particleLayers'); null on WebGPU. */
  get textures() {
    return this.gpu ? null : this.worker.particleLayers._textures;
  }

  lut() {
    return this.worker.assets?.texLut || EMPTY_F32;
  }

  animStart() {
    return this.worker.assets?.gpuAnimStartRgba || EMPTY_F32;
  }

  /** Once a frame, after the particle layers' update. `clock`: theirs (its rings' windows come from their batches). */
  update(clock) {
    this.candidates = 0;
    this.listed = 0;
    const pages = this.pages;
    if (pages === null || pages.created === false) return;
    if (!this._watching) this._start();
    this._followBatches();
    const rings = this._rings;
    let candidates = 0;
    let listed = 0;
    for (let r = 0; r < rings.length; r++) {
      candidates += rings[r].update();
      listed += rings[r].listed;
    }
    this.candidates = candidates;
    this.listed = listed;
  }

  _start() {
    const { pages } = this;
    this.tileSize = pages.tileSize;
    this.tilePx = pages.tilePx;
    this.tilesX = pages.tilesX;
    this.tilesY = pages.tilesY;
    pages.onPageCreated(this._onPage);
    this._watching = true;
  }

  /** A ring each of the decal batches' rings: those of destroyed draws let go, new ones taken. */
  _followBatches() {
    const rings = this._rings;
    for (let r = rings.length - 1; r >= 0; r--) {
      if (!rings[r].draw.destroyed) continue;
      this._readUpTo.set(rings[r].ring, rings[r].taken);
      rings[r].destroy(true);
      rings.splice(r, 1);
    }
    const batches = this.worker.particleLayers.batches;
    if (batches === this._batches && batches.length === this._batchCount) return;
    this._batches = batches;
    this._batchCount = batches.length;
    for (let b = 0; b < batches.length; b++) {
      if (!batches[b].decals) continue;
      for (const draw of batches[b].rings) {
        if (rings.some((r) => r.draw === draw)) continue;
        const seen = this._readUpTo.get(draw.ring);
        rings.push(new RingLandings(this, draw, seen === undefined ? -1 : seen));
      }
    }
  }

  /** The container of page `p`'s landing stamps, first among its stampRoot's children (`root`, where given). */
  hostOf(p, root = this.pages.pages[p].stampRoot) {
    let host = this._hosts[p];
    if (host === undefined) {
      host = new Container();
      host.label = `decal-landings-p${p}`;
      this._hosts[p] = host;
    }
    if (host.parent !== root) root.addChildAt(host, 0);
    return host;
  }

  /** A call's box (`boxes`' four numbers from `b`): its tiles claimed and pinned while it is listed or waits. */
  claim(boxes, b) {
    const page = this.pages.claimBox(boxes, b, this._hint, true);
    if (page >= 0) this._hint = page;
  }

  release(boxes, b) {
    this.pages.releaseBox(boxes, b);
  }

  landingProgram() {
    if (this._landingProgram !== null) return this._landingProgram;
    const shaders = this.worker._engineShaders;
    this._landingProgram = this.gpu
      ? gpuParticleGpuProgram(GpuProgram, landingWgsl(shaders.gpuParticle), LANDING_FRAG_ENTRY, 'gpu-particle-landings', LANDING_VERT_ENTRY)
      : GlProgram.from({ vertex: landingVertex(shaders.gpuParticleVert), fragment: LANDING_FRAGMENT, name: 'gpu-particle-landings' });
    return this._landingProgram;
  }

  stampProgram() {
    if (this._stampProgram !== null) return this._stampProgram;
    const shaders = this.worker._engineShaders;
    const fragment = this.gpu ? shaders.decalStampFragWgsl : shaders.decalStampFrag;
    if (!fragment) throw new Error('WeedJS: the landing stamps need the decal stamp fragment (decalStampFrag), not loaded');
    // From the source without the pixel snap (a nearest atlas's): a stamp lands at its true place on the page.
    this._stampProgram = this.gpu
      ? gpuParticleGpuProgram(GpuProgram, stampWgsl(particleUnsnapWgsl(shaders.gpuParticle), fragment), STAMP_FRAG_ENTRY, 'gpu-particle-stamps', STAMP_VERT_ENTRY, true)
      : GlProgram.from({ vertex: stampVertex(particleUnsnapGlsl(shaders.gpuParticleVert), fragment), fragment, name: 'gpu-particle-stamps' });
    return this._stampProgram;
  }

  /**
   * E-660: WebGPU: the pipelines of the landing pass and of the stamp lists, built ahead with the frame's others (pixiWorker
   * _buildPipelinesAhead), not in the frame of the first call that stays on the floor and of its first landing, which
   * waited for their compile. Their targets come later (a ring's landing table, the decal pages): a one-texel landing
   * table stands in for the tables, made and destroyed here, and `page` for the pages. The geometries and states are
   * the draws' own kinds, made for this and let go here.
   * @param {(geometry: Geometry, program: GpuProgram, state: State, surface: RenderTexture) => void} build asks for the
   *   pipeline of a draw into `surface`
   * @param {RenderTexture} page a decal page's stand-in (DecalPages.buildPipelinesAhead)
   */
  buildPipelinesAhead(build, page) {
    const table = landingTable(1, 1, 'gpu-particle-landings-ahead');
    const points = pointGeometry();
    const quad = quadGeometry();
    try {
      build(points, this.landingProgram(), landingPassState(), table);
      build(quad, this.stampProgram(), stampListState(), page);
    } finally {
      points.destroy(true);
      quad.destroy(true);
      table.destroy(true);
    }
  }

  /** With the scene, before the pages go: what it made, and its calls' tiles let go. Works with nothing made. */
  destroy() {
    const pagesLive = this.pages !== null && this._watching;
    if (pagesLive) this.pages.offPageCreated(this._onPage);
    this._watching = false;
    for (let r = 0; r < this._rings.length; r++) this._rings[r].destroy(pagesLive);
    this._rings.length = 0;
    for (let p = 0; p < this._hosts.length; p++) {
      const host = this._hosts[p];
      if (host === undefined) continue;
      host.removeFromParent();
      host.destroy({ children: false });
    }
    this._hosts.length = 0;
    this._batches = [];
    this._batchCount = 0;
    this.candidates = 0;
    this.listed = 0;
  }
}

