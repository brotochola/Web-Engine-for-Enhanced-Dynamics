/**
 * DX-LATHE (item 2 of the world3d plan): lathe casters in the shadow maps. A lathe is the round volume a frame's picture
 * implies (latheProfile.js: LATHE_RINGS rings, each a centre and a radius), cast instead of the frame's card: a crown's or a
 * lamp's head's shadow is its own from any light, the disc under a tree at noon. The sprite still draws and takes light as
 * it does; the lathe only casts.
 *
 * A caster whose record (casterWays.js) says CASTER_WAY_LATHE for a light keeps its keyed caster row; the cards' programs
 * draw nothing for that kind (their kind >= 3 test), and compactLatheRows copies its rows into the lathes' own instances.
 * One unit lathe (latheMesh: LATHE_SEGMENTS segments by LATHE_RINGS - 1 bands and a top cap, built once, in static buffers)
 * is drawn instanced over them, its programs made of the cards' own head (instancedSpriteShadow.vert.glsl's, as
 * spriteIndexedVertex reads a keyed row's statics, record and animation by key, up to its anchor), so a lathe takes its
 * frame, scale, anchor and height as a card does. Each vertex is its ring's point on the floor plus its height (lathePoint):
 * - the sun's map (latheSunVertex, latheSunWgsl): it lands by the sun's step, (x, y) - z (kx, ky), and keeps its height
 *   with the volumes' fragment (sunShadowMap.js VOLUME_MAP_FRAGMENT; WebGPU, volumeMapWgsl's): max of heights by the depth
 *   test, the caster's id a texel;
 * - a lamp's tile (latheLampVertex, latheLampWgsl), an instance a stamp row (the casters within the lamp's reach, as
 *   pre-render lists them for the cards, never the lamp's own entity): it lands along the lamp's ray, L + (P - L) E /
 *   (E - z), into the tile's floor half by lampPanoUv, drawn with w = (E - z) / E, and takes the volumes' lamp fragment
 *   (VOLUME_LAMP_FRAGMENT; volumeLampWgsl's), whose texel's own ray meets the lathe's triangle (N-276). As the volumes do,
 *   a lathe casts into the floor half only.
 * - the alpha cut (the record's CASTER_WAY_LATHE_ALPHA): each fragment finds where the camera draws its point in the
 *   picture (the anchor's drawn point plus (x, y · floorScaleY - z · heightScaleY), z as the picture shows it) and is
 *   discarded where the picture's alpha is clear there; the front and back of a crown share that texel column, so its
 *   holes go through. One program a light and backend: a full lathe's fragments skip the test on a flat varying.
 *
 * Who owns what: the vertex and index buffers and the programs belong to the renderer that makes them (pixi/latheCasters.js);
 * the profiles' texture to its assets (made and destroyed with the atlas's texture table). Nothing here holds a GPU object.
 */

import { LATHE_PROFILE_FLOATS, LATHE_RINGS, LATHE_TEXELS } from './latheProfile.js';
import { CASTER_ID_WGSL, SUN_MAP_ZMAX, VOLUME_MAP_FRAGMENT, sunMapVertex, sunMapWgsl } from './sunShadowMap.js';
import { VOLUME_LAMP_FRAGMENT, volumeLampWgsl, volumeMapWgsl } from './volumeShadowMap.js';
import {
  LAMP_MAP_MAX_STRETCH, lampClipZGlsl, lampClipZWgsl, lampHeadGlsl, lampPartsWgsl, lampTileGlsl, lampTileWgsl,
} from './lampShadowMap.js';
import {
  CASTER_WAY_LATHE, CASTER_WAY_LATHE_ALPHA, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SET, PIECE_CAST_LAYER0, floatFrameWord,
} from './gpuQueueLayout.js';
import { replaceOnce, requireMarks } from './shaderEdit.js';

/** Segments round a lathe's ring (its rings are LATHE_RINGS, latheProfile.js). */
export const LATHE_SEGMENTS = 16;
/** The unit lathe's vertices: every ring's segments and the top cap's centre. */
export const LATHE_MESH_VERTICES = LATHE_RINGS * LATHE_SEGMENTS + 1;
/** Its indices: two triangles a segment of each band, one a segment of the cap. */
export const LATHE_MESH_INDICES = ((LATHE_RINGS - 1) * 2 + 1) * LATHE_SEGMENTS * 3;
/** The profiles' texture's binding in group 2 of the lathes' WebGPU programs (sunShadowGpuProgram's `lathe`). */
export const LATHE_BINDING = 11;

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
 * A lathe caster's pose as lathePoint reads it (the programs take the same values from the keyed row and its statics):
 * LATHE_POSE_X, LATHE_POSE_Y the entity's point as its sprite's (world px, y on the screen, the anchor's point on the
 * floor); LATHE_POSE_Z its height (px of height, Transform.z); its scale (a negative x mirrors the rings' centres); its
 * anchor (0..1); its height scale (setSprite's heightScale; 0 or less casts nothing).
 */
export const LATHE_POSE_FLOATS = 8;
export const LATHE_POSE_X = 0;
export const LATHE_POSE_Y = 1;
export const LATHE_POSE_Z = 2;
export const LATHE_POSE_SCALE_X = 3;
export const LATHE_POSE_SCALE_Y = 4;
export const LATHE_POSE_ANCHOR_X = 5;
export const LATHE_POSE_ANCHOR_Y = 6;
export const LATHE_POSE_HEIGHT = 7;

/**
 * Where vertex (ring, cos, sin) of a lathe stands in 3D, as the programs place it (LATHE_GLSL's and LATHE_WGSL's lathePoint
 * are its twins; the tests keep them equal): out[0], out[1] its floor point (x, y over floorScaleY), out[2] its height (px),
 * and out[3], out[4] where the camera draws it in the frame's picture (its px, untrimmed: the alpha cut's texel). Ring k
 * stands k / (rings - 1) of the frame's rows over its lowest row (a px of height heightScaleY screen px, times the caster's
 * height scale, plus its z); its centre `centre - anchorX · width` px from the anchor (mirrored with the scale), its radius
 * round it on the floor; its axis on the anchor's floor point unless anchorY is 1, there the base's depth radius north of
 * the lowest row (N-530, instancedSpriteShadow.vert.glsl's atAnchor). The debug view's lathes draw from it.
 * @param {ArrayLike<number>} pose LATHE_POSE_* floats
 * @param {ArrayLike<number>} profiles profiles (latheProfile.js), LATHE_PROFILE_FLOATS each
 * @param {number} profileAt the frame's profile's first float
 * @param {number} sizeX the frame's untrimmed size (its texture's orig)
 * @param {number} sizeY
 * @param {number} ring the vertex (latheMesh)
 * @param {number} cos
 * @param {number} sin
 * @param {ArrayLike<number>} terms 1 / floorScaleY, heightScaleY
 * @param {Float64Array|Float32Array|number[]} out five floats
 * @returns {boolean} whether the lathe casts (out is left as it is when not)
 */
export function lathePoint(pose, profiles, profileAt, sizeX, sizeY, ring, cos, sin, terms, out) {
  const heightScale = pose[LATHE_POSE_HEIGHT];
  if (!(heightScale > 0) || !(profileAt >= 0) || profileAt + LATHE_PROFILE_FLOATS > profiles.length) return false;
  const p = profileAt;
  const count = profiles[p];
  if (!(count > 1.5)) return false;
  const k = Math.round(ring);
  const centre = profiles[p + 4 + 2 * k];
  const radius = profiles[p + 5 + 2 * k];
  const sx = pose[LATHE_POSE_SCALE_X];
  const sy = pose[LATHE_POSE_SCALE_Y];
  const ax = pose[LATHE_POSE_ANCHOR_X];
  const ay = pose[LATHE_POSE_ANCHOR_Y];
  const x = pose[LATHE_POSE_X];
  const y = pose[LATHE_POSE_Y];
  const invG = terms[0];
  const rise = (ring / (count - 1)) * (profiles[p + 1] - profiles[p + 2]) * Math.abs(sy);
  const axisY = Math.abs(ay - 1) >= 1e-3
    ? y * invG
    : (y + (profiles[p + 1] - ay * sizeY) * sy) * invG - profiles[p + 3] * Math.abs(sy);
  const offX = (centre - ax * sizeX) * sx + radius * Math.abs(sx) * cos;
  const offY = radius * Math.abs(sx) * sin;
  out[0] = x + offX;
  out[1] = axisY + offY;
  out[2] = (rise / terms[1]) * heightScale + pose[LATHE_POSE_Z];
  out[3] = ax * sizeX + offX / sx;
  out[4] = ay * sizeY + ((axisY + offY) / invG - y - rise) / sy;
  return true;
}

/**
 * This frame's lathe casters' rows for `light` (0 the sun, 1 the lamps): of the keyed caster rows the caster batch's commit
 * wrote (KeyedCasterRows.commit, its rowsData), the ones whose record (casterWays.js, by the row's key) says
 * CASTER_WAY_LATHE for that light, copied whole into `out` (the programs read a keyed row and its statics as the cards do).
 * A piece's cast code is none (setLathe refuses a character of layers). Run only while some record is a lathe
 * (CasterWayTable.lathes): a loop over the frame's rows, a record read a row.
 * @param {Float32Array} src the committed rows
 * @param {number} rows how many
 * @param {number} rowFloats GPU_KEYED_CASTER_FLOATS (the sun's) or GPU_KEYED_STAMP_FLOATS (a lamp's stamp rows)
 * @param {Uint32Array} ways the records by key (CASTER_WAY_RECORD_WORDS each)
 * @param {number} light 0 the sun, 1 the lamps
 * @param {Float32Array} out
 * @returns {number} how many rows are lathes' (past out's room, the caller grows it and asks again)
 */
export function compactLatheRows(src, rows, rowFloats, ways, light, out) {
  const keys = (ways.length / CASTER_WAY_RECORD_WORDS) | 0;
  const cap = (out.length / rowFloats) | 0;
  const shift = light === 0 ? 0 : 3;
  let n = 0;
  for (let r = 0; r < rows; r++) {
    const at = r * rowFloats;
    const slot = src[at + 2] | 0;
    if (slot < 0 || slot >= keys) continue;
    const w0 = ways[slot * CASTER_WAY_RECORD_WORDS];
    if ((w0 & CASTER_WAY_SET) === 0 || ((w0 >>> shift) & 7) !== CASTER_WAY_LATHE) continue;
    if ((floatFrameWord(src[at + 3]) & PIECE_CAST_LAYER0) !== 0) continue;
    if (n < cap) {
      const to = n * rowFloats;
      for (let f = 0; f < rowFloats; f++) out[to + f] = src[at + f];
    }
    n++;
  }
  return n;
}

/** The smallest w (1 / the stretch) a vertex under a lamp is drawn with: the volumes' (volumeShadowMap.js MIN_W). */
const MIN_W = (1 / LAMP_MAP_MAX_STRETCH).toFixed(6);
const ZMAX = `${SUN_MAP_ZMAX}.0`;
const CUT_BIT = `${CASTER_WAY_LATHE_ALPHA >>> 0}u`;

// lathePoint and the alpha cut's varyings in GLSL, before the cards' main (their uniforms in scope: uSunK, uGroundInvScaleY).
const LATHE_GLSL = `// DX-LATHE: the frames' profiles (latheProfile.js), a row a texture id, LATHE_TEXELS texels each, wrapped in groups.
uniform highp sampler2D uLathe;
out vec2 vCutQ;
flat out vec4 vCutUV;
flat out float vCutPage;
const int LATHE_TEXELS = ${LATHE_TEXELS};

ivec2 latheTexel(int row, int texel) {
  int perRow = max(textureSize(uLathe, 0).x / LATHE_TEXELS, 1);
  return ivec2(LATHE_TEXELS * (row % perRow) + texel, row / perRow);
}

// Vertex v (ring, cos, sin: latheMesh) of frame tid's lathe in 3D (latheShadowMap.js lathePoint, its JS twin): its floor x,
// floor y (over floorScaleY) and height in p, where the camera draws it in the picture (untrimmed px) in pic; false when
// the frame has no profile or the caster no height.
bool lathePoint(int tid, vec3 v, vec2 xy, float z, float heightScale, vec2 scale, vec2 anchor, vec2 size, out vec3 p, out vec2 pic) {
  p = vec3(0.0);
  pic = vec2(0.0);
  if (tid < 0 || heightScale <= 0.0) return false;
  ivec2 at = latheTexel(tid, 0);
  if (at.y >= textureSize(uLathe, 0).y) return false;
  vec4 head = texelFetch(uLathe, at, 0);
  if (head.x < 1.5) return false;
  int k = int(v.x + 0.5);
  vec4 pair = texelFetch(uLathe, latheTexel(tid, 1 + k / 2), 0);
  vec2 ring = (k & 1) == 0 ? pair.xy : pair.zw;
  float invG = uGroundInvScaleY;
  // The screen px the ring stands over the frame's lowest row, and the height they show.
  float rise = v.x / (head.x - 1.0) * (head.y - head.z) * abs(scale.y);
  // N-530: on the anchor unless anchorY is 1; there the measured base's depth radius north of the lowest row.
  bool atAnchor = abs(anchor.y - 1.0) >= 1e-3;
  float axisY = atAnchor ? xy.y * invG : (xy.y + (head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y);
  vec2 off = vec2((ring.x - anchor.x * size.x) * scale.x, 0.0) + ring.y * abs(scale.x) * v.yz;
  p = vec3(xy.x + off.x, axisY + off.y, rise / uSunK.w * heightScale + z);
  // Where the camera draws the point, from the anchor's drawn point: its floor offset, less its height as the picture shows
  // it (before the caster's height scale, so the cut stays on the art).
  pic = anchor * size + vec2(off.x, p.y / invG - xy.y - rise) / scale;
  return true;
}

// The alpha cut's varyings: the picture's point as its trim's 0..1, its UVs and page; a full lathe's page -1 (no test).
void latheCut(vec2 pic, vec4 trim, vec4 uv, float page, bool cut) {
  vCutQ = cut ? (pic - trim.xy) / max(trim.zw, vec2(1e-6)) : vec2(0.0);
  vCutUV = uv;
  vCutPage = cut ? page : -1.0;
}

`;

// The cards' head (theirs to their anchor) made a lathe's: the unit lathe's vertex instead of the card's quad.
const QUAD_GLSL = 'in vec2 aQuad;\n';
const MAIN_GLSL = 'void main() {\n';
const AFTER_ANCHOR = '  // weed:afterAnchor\n';
function latheHeadGlsl(head, what, extra = '') {
  requireMarks(head, [QUAD_GLSL, MAIN_GLSL], what);
  return head
    .replace(QUAD_GLSL, "in vec3 aLatheVertex; // its ring; its segment's cosine and sine (latheMesh)\nvec2 aQuad;\n")
    .replace(MAIN_GLSL, `${extra}${LATHE_GLSL}${MAIN_GLSL}  aQuad = vec2(0.0);\n`);
}

// The lathe's point from the cards' head's values (its frame, pose, statics and record), or the vertex left off-screen.
const POINT_GLSL = `  vec3 lp;
  vec2 lpic;
  if (!lathePoint(tid, aLatheVertex, aInstXY, aInstShadow.w, height, aInstScale, aInstAnchor, aInstSize, lp, lpic)) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  latheCut(lpic, aInstTrim, aInstUV, aInstPage, (weedW.x & ${CUT_BIT}) != 0u);
`;

/**
 * The sun's map's lathe vertex shader (WebGL), for LATHE_SUN_FRAGMENT: sunMapVertex's head over keyed caster rows (its
 * statics, record and frame by key), then each vertex of a caster whose sun kind is CASTER_WAY_LATHE placed by lathePoint and
 * landed along the sun's ray, its depth the volumes' (the highest kept).
 * @param {string} source spriteIndexedVertex(instancedSpriteShadow.vert.glsl, { shadow: true, casterRows: true })
 */
export function latheSunVertex(source) {
  const card = sunMapVertex(source);
  requireMarks(card, [AFTER_ANCHOR], "the sun map's lathes need the sprite shadow vertex shader");
  return `${latheHeadGlsl(card.slice(0, card.indexOf(AFTER_ANCHOR)), "the sun map's lathes need the sprite shadow vertex shader")}  // DX-LATHE: only a lathe's rows come here (compactLatheRows); its kind for the sun, read again, keeps a card off.
  if (sunKind != ${CASTER_WAY_LATHE}) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
${POINT_GLSL}  vSunZ = lp.z;
  // Along the sun's ray to the floor (sunShadowMap.js), drawn where the floor there is drawn; the depth keeps the highest.
  vec2 land = lp.xy - lp.z * uSunK.xy;
  vec2 screen = (vec2(land.x, land.y / uGroundInvScaleY) - uCam.xy) * uCam.z;
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(screen, 1.0);
  gl_Position = vec4(clip.xy, 1.0 - 2.0 * clamp(vSunZ / ${ZMAX}, 0.0, 1.0), 1.0);
}
`;
}

/**
 * The lamps' map's lathe vertex shader (WebGL), for LATHE_LAMP_FRAGMENT: the lamp cards' head over keyed stamp rows, its
 * tile's lamp (row 0 of uLampTiles: floor point, height, reach) and rect (row 1: x0, y0, the half's side), then each vertex
 * of a caster whose lamp kind is CASTER_WAY_LATHE landed along the lamp's ray into the tile's floor half. The ceiling's pass
 * draws none (as the volumes, a lathe casts into the floor half only).
 * @param {string} source spriteIndexedVertex(instancedSpriteShadow.vert.glsl, { shadow: true, casterRows: true, light: true })
 */
export function latheLampVertex(source) {
  const what = "the lamps' map's lathes need the sprite shadow vertex shader";
  const head = latheHeadGlsl(lampHeadGlsl(source, what), what, 'out vec3 vLampP;\nflat out vec4 vLamp;\n');
  return `${head}  // DX-LATHE: only a lathe's rows come here (compactLatheRows); its kind for the lamps, read again, keeps a card off.
${lampTileGlsl(` || lampKind != ${CASTER_WAY_LATHE} || uTileWorld.z > 0.5`)}${POINT_GLSL}  vLampP = lp;
  vLamp = lamp;
  vSunZ = lp.z;
  // Along the lamp's ray, into the tile's floor half, drawn with w = 1 / its stretch (volumeShadowMap.js says why).
  float room = lamp.z - lp.z;
  float w = room > lamp.z * ${MIN_W} ? room / lamp.z : ${MIN_W};
  vec2 land = lamp.xy + (lp.xy - lamp.xy) / w;
  vec2 tuv = lampPanoUv(land - lamp.xy, lamp.w);
  vec4 rect = texelFetch(uLampTiles, ivec2(tile, 1), 0);
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(rect.yz + tuv * rect.w, 1.0);
  gl_Position = vec4(clip.xy * w, ${lampClipZGlsl('w')}, w);
  vTileUvW = vec3(tuv * w, w);
}
`;
}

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

// LATHE_GLSL's lathePoint and the alpha cut's test in WGSL, with the profiles' binding.
const LATHE_WGSL = `// DX-LATHE: the frames' profiles (latheProfile.js).
@group(2) @binding(${LATHE_BINDING}) var uLathe: texture_2d<f32>;
const LATHE_TEXELS = ${LATHE_TEXELS};

fn latheTexel(row: i32, texel: i32) -> vec2<i32> {
  let perRow = max(i32(textureDimensions(uLathe, 0).x) / LATHE_TEXELS, 1);
  return vec2<i32>(LATHE_TEXELS * (row % perRow) + texel, row / perRow);
}

struct LathePoint {
  on: bool,
  p: vec3<f32>,
  pic: vec2<f32>,
}

// Vertex v of frame tid's lathe in 3D and where the camera draws it (LATHE_GLSL's lathePoint says how).
fn lathePoint(tid: i32, v: vec3<f32>, xy: vec2<f32>, z: f32, heightScale: f32, scale: vec2<f32>, anchor: vec2<f32>, size: vec2<f32>) -> LathePoint {
  var o: LathePoint;
  o.on = false;
  o.p = vec3<f32>(0.0);
  o.pic = vec2<f32>(0.0);
  if (tid < 0 || heightScale <= 0.0) { return o; }
  let at = latheTexel(tid, 0);
  if (at.y >= i32(textureDimensions(uLathe, 0).y)) { return o; }
  let head = textureLoad(uLathe, at, 0);
  if (head.x < 1.5) { return o; }
  let k = i32(v.x + 0.5);
  let pair = textureLoad(uLathe, latheTexel(tid, 1 + k / 2), 0);
  let ring = select(pair.zw, pair.xy, (k & 1) == 0);
  let invG = uniforms.uGroundInvScaleY;
  let rise = v.x / (head.x - 1.0) * (head.y - head.z) * abs(scale.y);
  let atAnchor = abs(anchor.y - 1.0) >= 1e-3;
  let axisY = select((xy.y + (head.y - anchor.y * size.y) * scale.y) * invG - head.w * abs(scale.y), xy.y * invG, atAnchor);
  let off = vec2<f32>((ring.x - anchor.x * size.x) * scale.x, 0.0) + ring.y * abs(scale.x) * v.yz;
  o.p = vec3<f32>(xy.x + off.x, axisY + off.y, rise / uniforms.uSunK.w * heightScale + z);
  o.pic = anchor * size + vec2<f32>(off.x, o.p.y / invG - xy.y - rise) / scale;
  o.on = true;
  return o;
}

// DX-LATHE: a full lathe (page -1) keeps every fragment; a cut one only where the picture is opaque at its point.
fn latheCutClear(q: vec2<f32>, uv: vec4<f32>, page: f32) -> bool {
  if (page < -0.5) { return false; }
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) { return true; }
  return textureSampleLevel(uTexture, uSampler, mix(uv.xy, uv.zw, q), i32(page + 0.5), 0.0).a < 0.5;
}
`;

const QUAD_WGSL = '  @location(0) aQuad: vec2<f32>,\n';
const BODY_WGSL = '  var out: VertexOut;\n';
const CUT_OUTS_WGSL = '  @location(10) vCutQ: vec2<f32>,\n  @location(11) @interpolate(flat) vCutUV: vec4<f32>,\n  @location(12) @interpolate(flat) vCutPage: f32,\n';

// The cards' WGSL head (theirs to their anchor) made a lathe's: the unit lathe's vertex, the cut's outputs after `struct`.
function latheHeadWgsl(head, struct, outs, what) {
  requireMarks(head, [QUAD_WGSL, BODY_WGSL, struct], what);
  return head
    .replace(QUAD_WGSL, "  @location(0) aLatheVertex: vec3<f32>, // its ring; its segment's cosine and sine (latheMesh)\n")
    .replace(BODY_WGSL, `${BODY_WGSL}  let aQuad = vec2<f32>(0.0);\n`)
    .replace(struct, struct + CUT_OUTS_WGSL + outs);
}

// The lathe's point from the cards' head's values, or the vertex left off-screen; the cut's outputs.
const POINT_WGSL = `  let lp = lathePoint(tid, aLatheVertex, aInstXY, aInstShadow.w, height, aInstScale, aInstAnchor, aInstSize);
  if (!lp.on) {
    clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
    return out;
  }
  let lcut = (weedW.x & ${CUT_BIT}) != 0u;
  out.vCutQ = select(vec2<f32>(0.0), (lp.pic - aInstTrim.xy) / max(aInstTrim.zw, vec2<f32>(1e-6)), lcut);
  out.vCutUV = aInstUV;
  out.vCutPage = select(-1.0, aInstPage, lcut);
`;
const CUT_TEST_WGSL = '  if (latheCutClear(in.vCutQ, in.vCutUV, in.vCutPage)) { discard; }\n';

/**
 * The sun's map's lathe program in WGSL (latheSunVertex's twin), with the volumes' map fragment `mainFragMap` after the
 * alpha cut. Bound with sunShadowGpuProgram's `statics` and `lathe`.
 * @param {string} source spriteIndexedWgsl(instancedSpriteShadow.wgsl, { shadow: true, casterRows: true })
 * @returns {string}
 */
export function latheSunWgsl(source) {
  const what = "the sun map's lathes need the sprite shadow WGSL";
  const card = sunMapWgsl(source);
  requireMarks(card, [AFTER_ANCHOR], what);
  const head = latheHeadWgsl(card.slice(0, card.indexOf(AFTER_ANCHOR)), '  @location(8) @interpolate(flat) vSunId: f32,\n', '', what);
  const entry = 'fn mainFragMap(in: VertexOut) -> @location(0) vec4<f32> {\n';
  return `${head}  // DX-LATHE: only a lathe's rows come here (latheSunVertex).
  if (sunKind != ${CASTER_WAY_LATHE}) {
    clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
    return out;
  }
${POINT_WGSL}  out.vSunZ = lp.p.z;
  // Along the sun's ray to the floor, drawn where the floor there is drawn (latheSunVertex).
  let land = lp.p.xy - lp.p.z * uniforms.uSunK.xy;
  let screen = (vec2<f32>(land.x, land.y / uniforms.uGroundInvScaleY) - uniforms.uCam.xy) * uniforms.uCam.z;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(screen, 1.0);
  out.position = vec4<f32>(clip.xy, 1.0 - clamp(out.vSunZ / ${ZMAX}, 0.0, 1.0), 1.0);
  return out;
}
${CASTER_ID_WGSL}
${LATHE_WGSL}
${replaceOnce(VOLUME_SUN_FRAGMENT_WGSL, entry, entry + CUT_TEST_WGSL, "the lathes' sun WGSL")}`;
}

/**
 * The lamps' map's lathe program in WGSL (latheLampVertex's twin), with the volumes' lamp fragment `mainFragLamp`, the
 * alpha cut after its point's derivatives. Bound with sunShadowGpuProgram's `statics`, `lampTiles` and `lathe`.
 * @param {string} source spriteIndexedWgsl(instancedSpriteShadow.wgsl, { shadow: true, casterRows: true, light: true })
 * @returns {string}
 */
export function latheLampWgsl(source) {
  const what = "the lamps' map's lathes need the sprite shadow WGSL";
  const { head: lampHead } = lampPartsWgsl(source, what);
  const outs = '  @location(13) vLampP: vec3<f32>,\n  @location(14) @interpolate(flat) vLamp: vec4<f32>,\n';
  const head = latheHeadWgsl(lampHead, '  @location(9) @interpolate(flat) vLampE: f32,\n', outs, what);
  const entry = 'fn mainFragLamp(in: VertexOut) -> LampVolumeOut {\n  let texel = lampVolumeTexel(in);\n';
  return `${head}  // DX-LATHE: only a lathe's rows come here (latheLampVertex).
${lampTileWgsl(` || lampKind != ${CASTER_WAY_LATHE} || uniforms.uTileWorld.z > 0.5`)}${POINT_WGSL}  out.vLampP = lp.p;
  out.vLamp = lamp;
  out.vSunZ = lp.p.z;
  // Along the lamp's ray, into the tile's floor half (latheLampVertex).
  let room = lamp.z - lp.p.z;
  let w = select(${MIN_W}, room / lamp.z, room > lamp.z * ${MIN_W});
  let land = lamp.xy + (lp.p.xy - lamp.xy) / w;
  let tuv = lampPanoUv(land - lamp.xy, lamp.w);
  let rect = textureLoad(uLampTiles, vec2<i32>(tile, 1), 0);
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(rect.yz + tuv * rect.w, 1.0);
  out.position = vec4<f32>(clip.xy * w, ${lampClipZWgsl('w')}, w);
  out.vTileUvW = vec3<f32>(tuv * w, w);
  return out;
}
${CASTER_ID_WGSL}
${LATHE_WGSL}
${replaceOnce(VOLUME_LAMP_FRAGMENT_WGSL, entry, entry + CUT_TEST_WGSL, "the lathes' lamp WGSL")}`;
}
