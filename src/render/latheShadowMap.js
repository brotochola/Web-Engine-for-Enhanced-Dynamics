/**
 * DX-LATHE (item 2 of the world3d plan): lathe casters in the shadow maps. A lathe is the round volume a frame's picture
 * implies (latheProfile.js: LATHE_RINGS rings, each a centre and a radius), cast instead of the frame's card: a crown's or a
 * lamp's head's shadow is its own from any light, the disc under a tree at noon. The sprite still draws and takes light as
 * it does; the lathe only casts.
 *
 * One unit lathe (latheMesh: LATHE_SEGMENTS segments by LATHE_RINGS - 1 bands and a top cap, built once, in static
 * buffers) drawn instanced, an instance a lathe caster row (LATHE_CASTER_*). Each vertex is its ring's point on the floor
 * plus its height, placed from the row (lathePoint):
 * - the sun's map (LATHE_SUN_VERTEX, latheSunWgsl): it lands by the sun's step, (x, y) - z (kx, ky), and keeps its height
 *   with the volumes' fragment (sunShadowMap.js VOLUME_MAP_FRAGMENT; WebGPU, volumeMapWgsl's): max of heights by the depth
 *   test, the caster's id a texel;
 * - a lamp's tile (LATHE_LAMP_VERTEX, latheLampWgsl), an instance a lathe stamp row (the casters within the lamp's reach,
 *   as pre-render lists them for the cards, never the lamp's own entity): it lands along the lamp's ray, L + (P - L) E /
 *   (E - z), into the tile's floor half by lampPanoUv, drawn with w = (E - z) / E, and takes the volumes' lamp fragment
 *   (VOLUME_LAMP_FRAGMENT; volumeLampWgsl's), whose texel's own ray meets the lathe's triangle (N-276). As the volumes do,
 *   a lathe casts into the floor half only.
 * - the alpha cut (a row's LATHE_CAST_ALPHA): each fragment finds where the camera draws its point in the picture (the
 *   anchor's drawn point plus (x, y · floorScaleY - z · heightScaleY), z as the picture shows it) and is discarded where
 *   the picture's alpha is clear there; the front and back of a crown share that texel column, so its holes go through.
 *   One program a light and backend: a full lathe's fragments skip the test on a flat varying.
 *
 * Who owns what: the vertex and index buffers, the profiles' texture and the programs belong to the renderer that makes
 * them (the Pixi worker's shadow maps); the profiles' texture is destroyed and remade when the atlas is rebuilt, the
 * buffers and programs when the renderer is. Nothing here holds a GPU object.
 */

import { LATHE_PROFILE_FLOATS, LATHE_RINGS, LATHE_TEXELS } from './latheProfile.js';
import { CASTER_ID_GLSL, CASTER_ID_WGSL, SUN_MAP_ZMAX, VOLUME_MAP_FRAGMENT } from './sunShadowMap.js';
import { VOLUME_LAMP_FRAGMENT, volumeLampWgsl, volumeMapWgsl } from './volumeShadowMap.js';
import { LAMP_MAP_MAX_STRETCH, LAMP_PANO_GLSL, LAMP_PANO_WGSL, lampClipZGlsl, lampClipZWgsl } from './lampShadowMap.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { ATLAS_VIEW } from './atlasPages.js';
import { replaceOnce } from './shaderEdit.js';
import { PIXI_GROUPS_WGSL } from './shaderChunks.js';

/**
 * A lathe caster row, the instance the programs draw (pre-render's caster scans write them; floats, three vec4 attributes):
 * - aLathePose: LATHE_CASTER_X, LATHE_CASTER_Y the entity's point as the sprite's x, y (world px, y on the screen, the
 *   anchor's point on the floor); LATHE_CASTER_Z its height over the floor (px of height, Transform.z; 0 before it exists);
 *   LATHE_CASTER_FRAME the frame's texture id, which is also its profile's row (below 0: none, casts nothing);
 * - aLatheShape: LATHE_CASTER_SCALE_X, LATHE_CASTER_SCALE_Y the sprite's scale (a negative x mirrors the rings' centres);
 *   LATHE_CASTER_ANCHOR_X, LATHE_CASTER_ANCHOR_Y its anchor (0..1, setAnchor's);
 * - aLatheCast: LATHE_CASTER_ENTITY its entity (the maps' caster id, gbufWord.js); LATHE_CASTER_HEIGHT the caster's height
 *   scale (setSprite's heightScale; 0 or less casts nothing); LATHE_CASTER_FLAGS its flags (LATHE_CAST_ALPHA); and
 *   LATHE_CASTER_TILE, on a lamp's row, its stamp light's tile + 1 (0 on the sun's rows).
 */
export const LATHE_CASTER_FLOATS = 12;
export const LATHE_CASTER_X = 0;
export const LATHE_CASTER_Y = 1;
export const LATHE_CASTER_Z = 2;
export const LATHE_CASTER_FRAME = 3;
export const LATHE_CASTER_SCALE_X = 4;
export const LATHE_CASTER_SCALE_Y = 5;
export const LATHE_CASTER_ANCHOR_X = 6;
export const LATHE_CASTER_ANCHOR_Y = 7;
export const LATHE_CASTER_ENTITY = 8;
export const LATHE_CASTER_HEIGHT = 9;
export const LATHE_CASTER_FLAGS = 10;
export const LATHE_CASTER_TILE = 11;
/** A lathe caster row's flag: the lathe is cut by the picture's alpha as the camera sees it (setLathe({ alphaCut })). */
export const LATHE_CAST_ALPHA = 1;

/**
 * The programs' attributes as a Pixi Geometry gives them: the unit lathe's vertices (latheMesh), and the caster rows, an
 * instance each (LATHE_CASTER_FLOATS floats, three vec4). The WGSL locations are these, in this order.
 */
export const LATHE_ATTRIBUTES = Object.freeze({
  aLatheVertex: Object.freeze({ format: 'float32x3', stride: 12, offset: 0, instance: false, location: 0 }),
  aLathePose: Object.freeze({ format: 'float32x4', stride: 4 * LATHE_CASTER_FLOATS, offset: 0, instance: true, location: 1 }),
  aLatheShape: Object.freeze({ format: 'float32x4', stride: 4 * LATHE_CASTER_FLOATS, offset: 16, instance: true, location: 2 }),
  aLatheCast: Object.freeze({ format: 'float32x4', stride: 4 * LATHE_CASTER_FLOATS, offset: 32, instance: true, location: 3 }),
});

/** Segments round a lathe's ring (its rings are LATHE_RINGS, latheProfile.js). */
export const LATHE_SEGMENTS = 16;
/** The unit lathe's vertices: every ring's segments and the top cap's centre. */
export const LATHE_MESH_VERTICES = LATHE_RINGS * LATHE_SEGMENTS + 1;
/** Its indices: two triangles a segment of each band, one a segment of the cap. */
export const LATHE_MESH_INDICES = ((LATHE_RINGS - 1) * 2 + 1) * LATHE_SEGMENTS * 3;

/**
 * The unit lathe, built once for its static buffers: each vertex its ring and its segment's cosine and sine (the cap's
 * centre 0, 0: on the axis), so the vertex shader turns no angle; the indices (two triangles a band's segment, the cap's
 * fan round its centre). No bottom cap: the floor under a caster adds nothing to a map that keeps the highest point.
 * @returns {{ vertices: Float32Array, indices: Uint16Array }}
 */
export function latheMesh() {
  const vertices = new Float32Array(LATHE_MESH_VERTICES * 3);
  for (let k = 0; k < LATHE_RINGS; k++) {
    for (let j = 0; j < LATHE_SEGMENTS; j++) {
      const a = (2 * Math.PI * j) / LATHE_SEGMENTS;
      const v = (k * LATHE_SEGMENTS + j) * 3;
      vertices[v] = k;
      vertices[v + 1] = Math.cos(a);
      vertices[v + 2] = Math.sin(a);
    }
  }
  const centre = LATHE_MESH_VERTICES - 1;
  vertices[centre * 3] = LATHE_RINGS - 1;
  const indices = new Uint16Array(LATHE_MESH_INDICES);
  let at = 0;
  for (let k = 0; k + 1 < LATHE_RINGS; k++) {
    for (let j = 0; j < LATHE_SEGMENTS; j++) {
      const a = k * LATHE_SEGMENTS + j;
      const b = k * LATHE_SEGMENTS + ((j + 1) % LATHE_SEGMENTS);
      indices[at++] = a;
      indices[at++] = b;
      indices[at++] = b + LATHE_SEGMENTS;
      indices[at++] = a;
      indices[at++] = b + LATHE_SEGMENTS;
      indices[at++] = a + LATHE_SEGMENTS;
    }
  }
  const last = (LATHE_RINGS - 1) * LATHE_SEGMENTS;
  for (let j = 0; j < LATHE_SEGMENTS; j++) {
    indices[at++] = last + j;
    indices[at++] = last + ((j + 1) % LATHE_SEGMENTS);
    indices[at++] = centre;
  }
  return { vertices, indices };
}

/**
 * Where vertex (ring, cos, sin) of a lathe caster row stands in 3D, as the programs place it (LATHE_POINT_GLSL and
 * LATHE_POINT_WGSL are its twins; the tests keep the three equal): out[0], out[1] its floor point (x, y over floorScaleY),
 * out[2] its height (px), and out[3], out[4] where the camera draws it in the frame's picture (its px, untrimmed: the
 * alpha cut's texel). Ring k stands k / (rings - 1) of the frame's rows over its lowest row (a px of height heightScaleY
 * screen px, times the caster's height scale, plus the row's z); its centre `centre - anchorX · width` px from the anchor
 * (mirrored with the scale), its radius round it on the floor; its axis on the anchor's floor point unless anchorY is 1,
 * there the base's depth radius north of the lowest row (N-530, instancedSpriteShadow.vert.glsl's atAnchor). The debug
 * view's lathes draw from it.
 * @param {ArrayLike<number>} rows lathe caster rows (LATHE_CASTER_*)
 * @param {number} at the row's first float
 * @param {ArrayLike<number>} profiles the profiles (latheProfile.js), a row LATHE_PROFILE_FLOATS, by texture id
 * @param {number} sizeX the frame's untrimmed size (its texture's orig)
 * @param {number} sizeY
 * @param {number} ring the vertex (latheMesh)
 * @param {number} cos
 * @param {number} sin
 * @param {ArrayLike<number>} terms uLatheTerms (writeLatheTerms): kx, ky, 1 / floorScaleY, heightScaleY
 * @param {Float64Array|Float32Array|number[]} out five floats
 * @returns {boolean} whether the row casts (out is left as it is when not)
 */
export function lathePoint(rows, at, profiles, sizeX, sizeY, ring, cos, sin, terms, out) {
  const frame = rows[at + LATHE_CASTER_FRAME];
  const heightScale = rows[at + LATHE_CASTER_HEIGHT];
  if (frame < -0.5 || !(heightScale > 0)) return false;
  const p = Math.round(frame) * LATHE_PROFILE_FLOATS;
  const count = profiles[p];
  if (!(count > 1.5)) return false;
  const k = Math.round(ring);
  const centre = profiles[p + 4 + 2 * k];
  const radius = profiles[p + 5 + 2 * k];
  const sx = rows[at + LATHE_CASTER_SCALE_X];
  const sy = rows[at + LATHE_CASTER_SCALE_Y];
  const ax = rows[at + LATHE_CASTER_ANCHOR_X];
  const ay = rows[at + LATHE_CASTER_ANCHOR_Y];
  const x = rows[at + LATHE_CASTER_X];
  const y = rows[at + LATHE_CASTER_Y];
  const invG = terms[2];
  const rise = (ring / (count - 1)) * (profiles[p + 1] - profiles[p + 2]) * Math.abs(sy);
  const zPic = rise / terms[3];
  const axisY = Math.abs(ay - 1) >= 1e-3
    ? y * invG
    : (y + (profiles[p + 1] - ay * sizeY) * sy) * invG - profiles[p + 3] * Math.abs(sy);
  const offX = (centre - ax * sizeX) * sx + radius * Math.abs(sx) * cos;
  const offY = radius * Math.abs(sx) * sin;
  out[0] = x + offX;
  out[1] = axisY + offY;
  out[2] = zPic * heightScale + rows[at + LATHE_CASTER_Z];
  out[3] = ax * sizeX + offX / sx;
  out[4] = ay * sizeY + ((axisY + offY) / invG - y - rise) / sy;
  return true;
}

/**
 * The programs' terms (uLatheTerms), written when they differ: the sun's landing shift a px of height (sunShadowMap.js
 * sunMapTerms' kx, ky; the lamps' programs leave them unread), 1 / floorScaleY and heightScaleY.
 * @param {Float32Array} out uLatheTerms
 * @param {ArrayLike<number>} terms sunMapTerms
 * @param {Float64Array} scales [1 / floorScaleY, heightScaleY]: in an array, since a double passed to a call TurboFan leaves
 *   out is boxed (CLAUDE.md's E-85)
 * @returns {boolean} whether any changed (the uniform group needs an update)
 */
export function writeLatheTerms(out, terms, scales) {
  const kx = Math.fround(terms[0]);
  const ky = Math.fround(terms[1]);
  const invG = Math.fround(scales[0]);
  const hs = Math.fround(scales[1]);
  if (out[0] === kx && out[1] === ky && out[2] === invG && out[3] === hs) return false;
  out[0] = kx;
  out[1] = ky;
  out[2] = invG;
  out[3] = hs;
  return true;
}

/** The smallest w (1 / the stretch) a vertex under a lamp is drawn with: the volumes' (volumeShadowMap.js MIN_W). */
const MIN_W = (1 / LAMP_MAP_MAX_STRETCH).toFixed(6);
const ZMAX = `${SUN_MAP_ZMAX}.0`;

// lathePoint in GLSL: the attributes, the profiles' and the texture table's reads, the point and the alpha cut's varyings.
const LATHE_POINT_GLSL = `const int LATHE_TEXELS = ${LATHE_TEXELS};
in vec3 aLatheVertex; // its ring; its segment's cosine and sine (0, 0: the cap's centre)
in vec4 aLathePose; // the row: x, y (world px, the anchor's point), z (px of height), texture id
in vec4 aLatheShape; // scale x, y; anchor x, y
in vec4 aLatheCast; // entity, height scale, flags, a lamp's tile + 1
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform sampler2D uTexLut;
// DX-LATHE: the frames' profiles (latheProfile.js), a row a texture id, LATHE_TEXELS texels each, wrapped in groups.
uniform sampler2D uLathe;
uniform vec4 uLatheTerms; // the sun's kx, ky; 1 / floorScaleY; heightScaleY
out vec2 vCutQ;
flat out vec4 vCutUV;
flat out float vCutPage;

ivec2 latheTexel(int row, int texel) {
  int perRow = max(textureSize(uLathe, 0).x / LATHE_TEXELS, 1);
  return ivec2(LATHE_TEXELS * (row % perRow) + texel, row / perRow);
}

// The vertex in 3D (latheShadowMap.js lathePoint, its JS twin): floor x, floor y (y over floorScaleY), height; w 0 when the
// row casts nothing. With the alpha cut, the picture's point the camera draws it at, as the trim's 0..1 (vCutQ).
vec4 lathePoint() {
  vCutQ = vec2(0.0);
  vCutUV = vec4(0.0);
  vCutPage = -1.0;
  int tid = int(aLathePose.w + 0.5);
  ivec2 lutSize = textureSize(uTexLut, 0);
  // N-111: lutPerRow textureIds a row (instancedSpriteBatch.js).
  int lutPerRow = lutSize.x > 290 ? lutSize.x * 96 / 290 : lutSize.x / 3;
  if (aLathePose.w < -0.5 || tid >= lutPerRow * lutSize.y || aLatheCast.y <= 0.0) return vec4(0.0);
  vec4 head = texelFetch(uLathe, latheTexel(tid, 0), 0);
  if (head.x < 1.5) return vec4(0.0);
  int k = int(aLatheVertex.x + 0.5);
  vec4 pair = texelFetch(uLathe, latheTexel(tid, 1 + k / 2), 0);
  vec2 ring = (k & 1) == 0 ? pair.xy : pair.zw;
  ivec2 lutAt = ivec2(3 * (tid % lutPerRow), tid / lutPerRow);
  vec4 t0 = texelFetch(uTexLut, lutAt, 0);
  vec2 size = t0.xy;
  vec2 scale = aLatheShape.xy;
  vec2 anchor = aLatheShape.zw;
  float invG = uLatheTerms.z;
  // The screen px the ring stands over the frame's lowest row, and the height they show.
  float rise = aLatheVertex.x / (head.x - 1.0) * (head.y - head.z) * abs(scale.y);
  float zPic = rise / uLatheTerms.w;
  // N-530: on the anchor unless anchorY is 1; there the measured base's depth radius north of the lowest row.
  bool atAnchor = abs(anchor.y - 1.0) >= 1e-3;
  float axisY = atAnchor ? aLathePose.y * invG
    : (aLathePose.y + (head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y);
  vec2 off = vec2((ring.x - anchor.x * size.x) * scale.x, 0.0) + ring.y * abs(scale.x) * aLatheVertex.yz;
  vec3 p = vec3(aLathePose.x + off.x, axisY + off.y, zPic * aLatheCast.y + aLathePose.z);
  if ((int(aLatheCast.z + 0.5) & ${LATHE_CAST_ALPHA}) != 0) {
    // Where the camera draws the point, from the anchor's drawn point: its floor offset, less its height as the picture
    // shows it (before the caster's height scale, so the cut stays on the art).
    vec4 t1 = texelFetch(uTexLut, lutAt + ivec2(1, 0), 0);
    vec4 t2 = texelFetch(uTexLut, lutAt + ivec2(2, 0), 0);
    float page = floor(t1.z / 65536.0);
    vec4 trim = vec4(t1.z - page * 65536.0, t1.w, t2.xy);
    vec2 content = anchor * size + vec2(off.x, p.y / invG - aLathePose.y - rise) / scale;
    vCutQ = (content - trim.xy) / max(trim.zw, vec2(1e-6));
    vCutUV = vec4(t0.zw, t1.xy);
    vCutPage = page;
  }
  return vec4(p, 1.0);
}
`;

/** The sun's map's lathe vertex shader (WebGL), for LATHE_SUN_FRAGMENT. Its uniforms: uLatheTerms, uCam (as the cards'). */
export const LATHE_SUN_VERTEX = `#version 300 es
precision highp float;
precision highp int;
${LATHE_POINT_GLSL}uniform vec4 uCam;
out float vSunZ;
flat out float vSunId;
${CASTER_ID_GLSL}
void main() {
  vec4 p = lathePoint();
  vSunId = casterEntityId(aLatheCast.x);
  vSunZ = p.z;
  if (p.w < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  // Along the sun's ray to the floor (sunShadowMap.js), drawn where the floor there is drawn; the depth keeps the highest.
  vec2 land = p.xy - p.z * uLatheTerms.xy;
  vec2 screen = (vec2(land.x, land.y / uLatheTerms.z) - uCam.xy) * uCam.z;
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(screen, 1.0);
  gl_Position = vec4(clip.xy, 1.0 - 2.0 * clamp(vSunZ / ${ZMAX}, 0.0, 1.0), 1.0);
}
`;

/**
 * The lamps' map's lathe vertex shader (WebGL), for LATHE_LAMP_FRAGMENT: an instance a lathe stamp row, its tile's lamp
 * (row 0 of uLampTiles: floor point, height, reach) and rect (row 1: x0, y0, the half's side), as the cards read them.
 */
export const LATHE_LAMP_VERTEX = `#version 300 es
precision highp float;
precision highp int;
${LATHE_POINT_GLSL}uniform sampler2D uLampTiles;
out vec3 vLampP;
out vec3 vTileUvW;
flat out float vSunId;
flat out vec4 vLamp;
${CASTER_ID_GLSL}${LAMP_PANO_GLSL}
void main() {
  vec4 p = lathePoint();
  vSunId = casterEntityId(aLatheCast.x);
  vLampP = p.xyz;
  vTileUvW = vec3(-1.0, -1.0, 1.0);
  vLamp = vec4(0.0, 0.0, 1.0, 1.0);
  int tile = int(aLatheCast.w + 0.5) - 1;
  vec4 lamp = tile >= 0 ? texelFetch(uLampTiles, ivec2(tile, 0), 0) : vec4(0.0);
  if (p.w < 0.5 || tile < 0 || lamp.z <= 0.0 || lamp.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  // Along the lamp's ray, into the tile's floor half, drawn with w = 1 / its stretch (volumeShadowMap.js says why).
  float room = lamp.z - p.z;
  float w = room > lamp.z * ${MIN_W} ? room / lamp.z : ${MIN_W};
  vec2 land = lamp.xy + (p.xy - lamp.xy) / w;
  vec2 tuv = lampPanoUv(land - lamp.xy, lamp.w);
  vec4 rect = texelFetch(uLampTiles, ivec2(tile, 1), 0);
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(rect.yz + tuv * rect.w, 1.0);
  gl_Position = vec4(clip.xy * w, ${lampClipZGlsl('w')}, w);
  vTileUvW = vec3(tuv * w, w);
  vLamp = lamp;
}
`;

// The alpha cut's test in GLSL, before the volumes' fragment's own body.
const CUT_GLSL = `in vec2 vCutQ;
flat in vec4 vCutUV;
flat in float vCutPage;
uniform lowp sampler2DArray uTexture;
// DX-LATHE: a full lathe (vCutPage -1) keeps every fragment; a cut one only where the picture is opaque at its point.
bool latheCutClear() {
  if (vCutPage < -0.5) return false;
  if (vCutQ.x < 0.0 || vCutQ.y < 0.0 || vCutQ.x > 1.0 || vCutQ.y > 1.0) return true;
  return textureLod(uTexture, vec3(mix(vCutUV.xy, vCutUV.zw, vCutQ), vCutPage), 0.0).a < 0.5;
}
`;
const ID_IN_GLSL = 'flat in float vSunId;\n';
const CUT_TEST_GLSL = '  if (latheCutClear()) discard;\n';

/** The sun's map's lathe fragment (WebGL): the volumes' (VOLUME_MAP_FRAGMENT) after the alpha cut. */
export const LATHE_SUN_FRAGMENT = replaceOnce(
  replaceOnce(VOLUME_MAP_FRAGMENT, ID_IN_GLSL, ID_IN_GLSL + CUT_GLSL, "the lathes' sun fragment"),
  'void main() {\n',
  `void main() {\n${CUT_TEST_GLSL}`,
  "the lathes' sun fragment",
);

const DERIVATIVES_GLSL = '  vec3 dqy = dFdy(vLampP);\n';
/**
 * The lamps' map's lathe fragment (WebGL): the volumes' (VOLUME_LAMP_FRAGMENT), the alpha cut after its point's derivatives
 * (taken before any fragment of the quad is discarded).
 */
export const LATHE_LAMP_FRAGMENT = replaceOnce(
  replaceOnce(VOLUME_LAMP_FRAGMENT, ID_IN_GLSL, ID_IN_GLSL + CUT_GLSL, "the lathes' lamp fragment"),
  DERIVATIVES_GLSL,
  DERIVATIVES_GLSL + CUT_TEST_GLSL,
  "the lathes' lamp fragment",
);

// The volumes' WGSL fragments, as volumeMapWgsl and volumeLampWgsl append them to a mesh source (MAP_TEXEL_WGSL and the
// entries mainFragMap, mainFragLamp, mainFragLampCache): built from the marks those edits need alone and cut after them,
// so the lathes run the volumes' very code.
const STUB_END = '// weed:latheStubEnd\n';
const POSITION_WGSL = '  out.position = vec4<f32>(clip.xy, 0.5, 1.0);\n';
const MESH_UV_WGSL = '  @location(7) vMeshUV: vec2<f32>,\n';
function volumeFragmentWgsl(build, marks) {
  const out = build(marks.join('') + STUB_END);
  return out.slice(out.indexOf(STUB_END) + STUB_END.length);
}
const VOLUME_SUN_FRAGMENT_WGSL = volumeFragmentWgsl(volumeMapWgsl, [MESH_UV_WGSL, POSITION_WGSL]);
const VOLUME_LAMP_FRAGMENT_WGSL = volumeFragmentWgsl(volumeLampWgsl, [
  '  uSunShadow: vec4<f32>,\n',
  '@group(2) @binding(4) var<uniform> sunShadow: SunShadowUniforms;\n',
  MESH_UV_WGSL,
  '  @location(3) aVert3: vec4<f32>,\n',
  POSITION_WGSL,
]);

// lathePoint in WGSL (LATHE_POINT_GLSL's twin), with the bindings it reads.
const LATHE_POINT_WGSL = `const LATHE_TEXELS = ${LATHE_TEXELS};

fn latheTexel(row: i32, texel: i32) -> vec2<i32> {
  let perRow = max(i32(textureDimensions(uLathe, 0).x) / LATHE_TEXELS, 1);
  return vec2<i32>(LATHE_TEXELS * (row % perRow) + texel, row / perRow);
}

struct LathePoint {
  p: vec4<f32>,
  cutQ: vec2<f32>,
  cutUV: vec4<f32>,
  cutPage: f32,
}

// The vertex in 3D and the alpha cut's picture point (LATHE_POINT_GLSL's lathePoint says how).
fn lathePoint(vert: vec3<f32>, pose: vec4<f32>, shape: vec4<f32>, caster: vec4<f32>) -> LathePoint {
  var o: LathePoint;
  o.p = vec4<f32>(0.0);
  o.cutQ = vec2<f32>(0.0);
  o.cutUV = vec4<f32>(0.0);
  o.cutPage = -1.0;
  let tid = i32(pose.w + 0.5);
  let lutSize = textureDimensions(uTexLut, 0);
  let lutPerRow = select(i32(lutSize.x) / 3, i32(lutSize.x) * 96 / 290, i32(lutSize.x) > 290);
  if (pose.w < -0.5 || tid >= lutPerRow * i32(lutSize.y) || caster.y <= 0.0) { return o; }
  let head = textureLoad(uLathe, latheTexel(tid, 0), 0);
  if (head.x < 1.5) { return o; }
  let k = i32(vert.x + 0.5);
  let pair = textureLoad(uLathe, latheTexel(tid, 1 + k / 2), 0);
  let ring = select(pair.zw, pair.xy, (k & 1) == 0);
  let lutAt = vec2<i32>(3 * (tid % lutPerRow), tid / lutPerRow);
  let t0 = textureLoad(uTexLut, lutAt, 0);
  let size = t0.xy;
  let scale = shape.xy;
  let anchor = shape.zw;
  let invG = lathe.uLatheTerms.z;
  let rise = vert.x / (head.x - 1.0) * (head.y - head.z) * abs(scale.y);
  let zPic = rise / lathe.uLatheTerms.w;
  let atAnchor = abs(anchor.y - 1.0) >= 1e-3;
  let axisY = select((pose.y + (head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y), pose.y * invG, atAnchor);
  let off = vec2<f32>((ring.x - anchor.x * size.x) * scale.x, 0.0) + ring.y * abs(scale.x) * vert.yz;
  o.p = vec4<f32>(pose.x + off.x, axisY + off.y, zPic * caster.y + pose.z, 1.0);
  if ((i32(caster.z + 0.5) &${LATHE_CAST_ALPHA}) != 0) {
    let t1 = textureLoad(uTexLut, lutAt + vec2<i32>(1, 0), 0);
    let t2 = textureLoad(uTexLut, lutAt + vec2<i32>(2, 0), 0);
    let page = floor(t1.z / 65536.0);
    let trim = vec4<f32>(t1.z - page * 65536.0, t1.w, t2.xy);
    let content = anchor * size + vec2<f32>(off.x, o.p.y / invG - pose.y - rise) / scale;
    o.cutQ = (content - trim.xy) / max(trim.zw, vec2<f32>(1e-6));
    o.cutUV = vec4<f32>(t0.zw, t1.xy);
    o.cutPage = page;
  }
  return o;
}

// DX-LATHE: a full lathe (page -1) keeps every fragment; a cut one only where the picture is opaque at its point.
fn latheCutClear(q: vec2<f32>, uv: vec4<f32>, page: f32) -> bool {
  if (page < -0.5) { return false; }
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) { return true; }
  return textureSampleLevel(uTexture, uSampler, mix(uv.xy, uv.zw, q), i32(page + 0.5), 0.0).a < 0.5;
}
`;

/** A lathe program's WGSL head: Pixi's groups, the lathes' bindings, the vertex outputs (`outs`), lathePoint. */
function latheHeadWgsl(bindings, outs) {
  return `${PIXI_GROUPS_WGSL}

@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uTexLut: texture_2d<f32>;
// DX-LATHE: the frames' profiles (latheProfile.js).
@group(2) @binding(3) var uLathe: texture_2d<f32>;
struct LatheUniforms {
  uLatheTerms: vec4<f32>, // the sun's kx, ky; 1 / floorScaleY; heightScaleY
  uCam: vec4<f32>, // the camera, as the cards' (the sun's map)
}
@group(2) @binding(4) var<uniform> lathe: LatheUniforms;
${bindings}
struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vCutQ: vec2<f32>,
  @location(1) @interpolate(flat) vCutUV: vec4<f32>,
  @location(2) @interpolate(flat) vCutPage: f32,
  @location(3) @interpolate(flat) vSunId: f32,
${outs}}

${CASTER_ID_WGSL}
${LATHE_POINT_WGSL}
@vertex
fn mainVert(
  @location(0) aLatheVertex: vec3<f32>,
  @location(1) aLathePose: vec4<f32>,
  @location(2) aLatheShape: vec4<f32>,
  @location(3) aLatheCast: vec4<f32>,
) -> VertexOut {
  var out: VertexOut;
  let l = lathePoint(aLatheVertex, aLathePose, aLatheShape, aLatheCast);
  out.vCutQ = l.cutQ;
  out.vCutUV = l.cutUV;
  out.vCutPage = l.cutPage;
  out.vSunId = casterEntityId(aLatheCast.x);
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
`;
}

const CUT_TEST_WGSL = '  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n';

/**
 * The sun's map's lathe program in WGSL (LATHE_SUN_VERTEX's twin), with the volumes' map fragment `mainFragMap` after the
 * alpha cut.
 * @returns {string}
 */
export function latheSunWgsl() {
  const entry = 'fn mainFragMap(in: VertexOut) -> @location(0) vec4<f32> {\n';
  return `${latheHeadWgsl('', '  @location(4) vSunZ: f32,\n')}  out.vSunZ = l.p.z;
  if (l.p.w < 0.5) {
    out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  // Along the sun's ray to the floor, drawn where the floor there is drawn (LATHE_SUN_VERTEX).
  let land = l.p.xy - l.p.z * lathe.uLatheTerms.xy;
  let screen = (vec2<f32>(land.x, land.y / lathe.uLatheTerms.z) - lathe.uCam.xy) * lathe.uCam.z;
  let clip = mvp * vec3<f32>(screen, 1.0);
  out.position = vec4<f32>(clip.xy, 1.0 - clamp(out.vSunZ / ${ZMAX}, 0.0, 1.0), 1.0);
  return out;
}
${replaceOnce(VOLUME_SUN_FRAGMENT_WGSL, entry, entry + CUT_TEST_WGSL, "the lathes' sun WGSL")}`;
}

/**
 * The lamps' map's lathe program in WGSL (LATHE_LAMP_VERTEX's twin): the tiles' texture as group 2's binding 6, the
 * volumes' lamp fragment `mainFragLamp` with the alpha cut after its point's derivatives.
 * @returns {string}
 */
export function latheLampWgsl() {
  const entry = 'fn mainFragLamp(in: VertexOut) -> LampVolumeOut {\n  let texel = lampVolumeTexel(in);\n';
  const bindings = "// The tiles' lamps (row 0: floor point, height, reach) and rects (row 1), lampShadowMap.js.\n"
    + `@group(2) @binding(6) var uLampTiles: texture_2d<f32>;\n${LAMP_PANO_WGSL}`;
  const outs = '  @location(4) vLampP: vec3<f32>,\n  @location(5) vTileUvW: vec3<f32>,\n  @location(6) @interpolate(flat) vLamp: vec4<f32>,\n';
  return `${latheHeadWgsl(bindings, outs)}  out.vLampP = l.p.xyz;
  out.vTileUvW = vec3<f32>(-1.0, -1.0, 1.0);
  out.vLamp = vec4<f32>(0.0, 0.0, 1.0, 1.0);
  let tile = i32(aLatheCast.w + 0.5) - 1;
  var lamp = vec4<f32>(0.0);
  if (tile >= 0) { lamp = textureLoad(uLampTiles, vec2<i32>(tile, 0), 0); }
  if (l.p.w < 0.5 || tile < 0 || lamp.z <= 0.0 || lamp.w <= 0.0) {
    out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  // Along the lamp's ray, into the tile's floor half (LATHE_LAMP_VERTEX).
  let room = lamp.z - l.p.z;
  let w = select(${MIN_W}, room / lamp.z, room > lamp.z * ${MIN_W});
  let land = lamp.xy + (l.p.xy - lamp.xy) / w;
  let tuv = lampPanoUv(land - lamp.xy, lamp.w);
  let rect = textureLoad(uLampTiles, vec2<i32>(tile, 1), 0);
  let clip = mvp * vec3<f32>(rect.yz + tuv * rect.w, 1.0);
  out.position = vec4<f32>(clip.xy * w, ${lampClipZWgsl('w')}, w);
  out.vTileUvW = vec3<f32>(tuv * w, w);
  out.vLamp = lamp;
  return out;
}
${replaceOnce(VOLUME_LAMP_FRAGMENT_WGSL, entry, entry + CUT_TEST_WGSL, "the lathes' lamp WGSL")}`;
}

/**
 * The lathe programs on WebGPU (latheSunWgsl, latheLampWgsl): Pixi's two groups and group 2 the atlas and its sampler (the
 * alpha cut), the texture table, the profiles, the lathes' uniforms (`lathe`: uLatheTerms, uCam) and, with `lampTiles`, the
 * tiles' texture as binding 6.
 * @param {string} fragEntry 'mainFragMap' (the sun's map) or 'mainFragLamp' (the lamps')
 */
export function latheMapGpuProgram(GpuProgram, source, fragEntry, name, { lampTiles = false } = {}) {
  const vf = gpuStageVF();
  const f = gpuStageF();
  const group2 = { uTexture: 0, uSampler: 1, uTexLut: 2, uLathe: 3, lathe: 4 };
  if (lampTiles) group2.uLampTiles = 6;
  const data = { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false };
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: ATLAS_VIEW, multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        { binding: 2, visibility: vf, texture: { ...data } },
        { binding: 3, visibility: vf, texture: { ...data } },
        { binding: 4, visibility: vf, buffer: { type: 'uniform' } },
        ...(lampTiles ? [{ binding: 6, visibility: vf, texture: { ...data } }] : []),
      ],
    ],
  });
}
