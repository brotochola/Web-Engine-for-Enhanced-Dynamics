/**
 * DX-FACES: a sprite that is a flat face of a volume. A decoration can say where its surface looks and how high it is, and
 * the light pass then lights it as a surface in 3D instead of as the floor under its pixels.
 *
 * What a face carries, in two u32 columns that reach the GPU in the row's tile offsets as code / FACE_CODE_SCALE (a face is
 * never a tiled sprite), 24 bits each (N-271: pieces on one wall but anchored apart must land on one plane, so the depth
 * reads them finer than the face map's bytes):
 * - its normal, octahedral, 12 bits each from 1 to 4093 (±1/2 falls on a step: walls turned 45 degrees are common), so
 *   that 0 reads "no face";
 * - the height of the sprite's position above the floor, in steps of 1/FACE_ROW_Z_UNITS px, in its low FACE_INNER_Z_SHIFT
 *   bits (up to 32 767 px), and in its top 3 its innerZ (DX-FACEDEPTH: 0 a wall, 1 to 7 what is stuck on it, in stacking
 *   order: the depth's tie on a shared plane, pixelDepth.js).
 *
 * The frame's picture of them is the face map: the same instances drawn again at the light pass's resolution in painter
 * order, RGBA8: the normal's two bytes, then the height's two. A sprite that is no face writes 0, so a person in front of a
 * wall takes the wall out of the picture there.
 *
 * Space: the scene's floor. x along the screen, y across the floor towards the camera (screen y / groundScaleY), z up. A
 * px of height rises heightScaleY px on the screen.
 */

import { resolveHeightScaleY } from '../util/cameraView.js';
import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from './depthFootTerms.js';
import { MAPS_MARKS_GLSL, MAPS_TABLE_GLSL, MAPS_TABLE_WGSL, twinGlsl, twinWgsl, withTwinGlsl } from './twinTexel.js';
import { hasOnce, requireMarks } from './shaderEdit.js';
import { WEED_UV_GLSL } from './shaderChunks.js';

/** The face map texel's height steps a px (15 bits: 4 095 px). */
const FACE_Z_UNITS = 8;
/**
 * N-271: a face row's codes reach the GPU as code / FACE_CODE_SCALE in its tile offsets: exact in a float32 to 2^24. The
 * shaders read offset · FACE_CODE_SCALE as it is (N-698: + 0.5 before the cast rounds an odd code past 2^23 one up).
 */
export const FACE_CODE_SCALE = 65536;
/** N-271: the normal's octahedral u and v in a face row, 12 bits each: FACE_OCT_MID + FACE_OCT_HALF · u. */
export const FACE_OCT_MID = 2047;
export const FACE_OCT_HALF = 2046;
/** N-271: a face row's height steps a px. */
export const FACE_ROW_Z_UNITS = 64;
/** DX-FACEDEPTH: where a face's innerZ starts in its height code; the heights below it, up to FACE_Z_HEIGHT_MAX_CODE. */
export const FACE_INNER_Z_SHIFT = 21;
export const FACE_Z_HEIGHT_MAX_CODE = (1 << FACE_INNER_Z_SHIFT) - 1;
/** The highest innerZ a face carries (a wall's things stacked on it). */
export const FACE_INNER_Z_MAX = 7;

/**
 * DX-GBUF (plan §6.4): the face map's codes beyond a normal. A normal's bytes are 1..253, so (0, 0) is "no face" (the
 * floor), (1, 0) an unshaded pixel (DX-UNSHADED, where no unshaded pass draws it) and (254, 254) a pixel lit as drawn at its place in 3D (FLAT: a sprite
 * with normals 'flat', or a standing card). A height's top bit (FACE_K_BIT, of its 16) marks a sprite's own normal (its
 * map's or its heights'), which shows as much as the lamps' share of the light (plan §5.4): heights hold 15 bits.
 */
export const FACE_FLAT_CODE = 254;
export const FACE_K_BIT = 32768;
/**
 * DX-FLOORNORMALS: (0, FACE_COVER_CODE) in the face map's normal bytes: a pixel lit as the floor (no face: a sprite lying
 * on it, a decoration on its foot) that the floor's relief must not show through. Written instead of (0, 0) only where
 * a floor layer brings maps (faceMap.frag.glsl's FLOORCOVER); the light pass reads the floor's relief where it finds
 * (0, 0), the floor itself.
 */
export const FACE_COVER_CODE = 1;
export const FACE_Z_MAX_CODE = FACE_K_BIT - 1;

/**
 * DX-GBUF (plan §6.4): the G-buffer's second target, the entity ids map (RGBA8, the face map's size). R·256 + G: the
 * entity whose sprite covers the pixel (gbufWord.js gbufEntityId), 0 where none does (the floor, a decoration, a face);
 * B: its flags (FACE_IDS_SELF: it shades itself, DX-SELFSHADOW) in bit 0, N-185: its id's bits 16-19 in bits 1-4 (0
 * under 65 536 entities: the id is R·256 + G + floor(B / 2)·65536); A: 1 where written. Written in painter order with the
 * face map's coverage (alpha 0.5 and up), by a pass of its own (the fallback where the MRT target cannot be made) or in the face map's (MRT). The
 * light pass reads it for a pixel's self-shadow (its own heights alone) and to skip its own entity's shadow in the maps,
 * which keep their highest caster's id: a caster's own shadow never paints its own sprite.
 */
export const FACE_IDS_SELF = 1;

/**
 * N-510: the least cover an ids texel holds in its alpha, of 255: the first over one half, so the light's alpha, which the
 * light pass copies from it (EDGES), still says an entity lit the texel (lightEdges.js tells the kinds at 0.5).
 */
const IDS_COVER_MIN = 128;

/**
 * The ids map's texel of a word (GLSL 300, after weedUv's alpha test): the entity's id and its flags. A word's own
 * selfShadow (gbufWord.js bits 22-23: 0 the asset's way, 1 on, 2 off) decides FACE_IDS_SELF, the asset's way being a
 * render's (its frame's base a contact: `render`). N-510: its alpha is how much of the texel the sprite covers (`cover`).
 */
const IDS_TEXEL_GLSL = `vec4 idsTexel(vec2 gbuf, bool isRender, float cover) {
  uint word = uint(gbuf.x);
  uint low = word & 65535u;
  // N-185: the id, entity + 1: the word's low part (1..65535) and y's high part (gbufWord.js gbufIdHigh, y over 256).
  uint id = low != 0u ? low + uint(gbuf.y * (1.0 / 256.0)) * 65535u : 0u;
  uint selfMode = (word >> 22u) & 3u;
  bool selfOn = id != 0u && (selfMode == 1u || (selfMode == 0u && isRender));
  return vec4(float((id >> 8u) & 255u) / 255.0, float(id & 255u) / 255.0, float((selfOn ? ${FACE_IDS_SELF}u : 0u) | ((id >> 16u) << 1u)) / 255.0, max(cover, ${IDS_COVER_MIN}.0 / 255.0));
}`;

/**
 * DX-UNSHADED (GLSL 300): 1 for an unshaded pixel, its entity's (its word's unshaded bit, gbufWord.js GBUF_UNSHADED_BIT)
 * or its sheet's (the maps table's mark, its instance's vMapsWin); 0 for any other.
 */
const UNSHADED_OF_GLSL = `float unshadedOf(vec2 gbuf) {
  return ((uint(gbuf.x) >> 21u) & 1u) != 0u || twinUnshaded(vMapsWin) ? 1.0 : 0.0;
}`;

/**
 * faceMap.frag.glsl with its blocks for a batch's options: GBUF (the words: normals and surface) and UNSHADED / !UNSHADED
 * (DX-UNSHADED: an unshaded pixel writes nothing, the unshaded pass draws it; without the pass, the face map's code),
 * FLOORCOVER (DX-FLOORNORMALS: what is lit as the floor writes FACE_COVER_CODE, so the floor's relief does not show
 * through it), and the twin texel's helpers (twinTexel.js) at its "// weed:twin" line.
 * @param {string} faceFrag
 * @param {{ gbuf?: boolean, unshaded?: boolean, floorCover?: boolean }} [opts]
 */
export function faceFragmentGlsl(faceFrag, { gbuf = false, unshaded = false, floorCover = false } = {}) {
  const flagged = shaderWithFlag(shaderWithFlag(faceFrag, 'UNSHADED', unshaded), '!UNSHADED', !unshaded);
  return withTwinGlsl(shaderWithFlag(shaderWithFlag(flagged, 'GBUF', gbuf), 'FLOORCOVER', floorCover));
}

/**
 * DX-UNSHADED (was DX-EMISSIVE v2, plan §6.9, F10): the unshaded pass's fragment shader (WebGL), over faceMapVertex's
 * outputs with words: an unshaded pixel writes its colour, any other black with its alpha, both premultiplied and blended
 * normally in painter order, so a sprite in front of a flame covers it in proportion to its alpha. The unshaded layer adds
 * it where the light is short (unshadedComposite.js). N-266: with `depth` (the batch's pixel depth) it is drawn as the
 * canvas is, in two passes with the colour pass's depth (pixelDepth.js gbufDepthFragment): the opaque one (`edge` false)
 * keeps the solid pixels that are not unshaded, black, writing the depth; the edge one (`edge` true) the soft and the
 * unshaded ones, testing it. So a lit sprite in front of an unshaded one covers it there as on the canvas, whichever the
 * painter drew last.
 * @param {{ depth?: boolean, edge?: boolean }} [opts]
 * @returns {string}
 */
export function faceUnshadedFragment({ depth = false, edge = false } = {}) {
  const cut = !depth
    ? ''
    : edge
      ? '  float ad = t.a * abs(vColor.a);\n  if (ad <= 0.0 || (ad >= 0.5 && unshadedOf(vGbuf) <= 0.0)) discard;\n  // weed:depth\n'
      : '  if (texture(uTexture, vec3(uv, vRepeat.z)).a * vColor.a < 0.5) discard;\n  if (unshadedOf(vGbuf) > 0.0) discard;\n';
  return `#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
in vec2 vWorld;
in vec4 vAtlasUV;
in vec3 vRepeat;
in vec2 vPlace;
flat in vec2 vGbuf;
flat in vec4 vMapsWin;
${depth ? 'flat in float vMapScale;\nuniform vec4 uFaceSpace;\n' : ''}uniform lowp sampler2DArray uTexture;
uniform sampler2D uMaps;
out vec4 finalColor;

${WEED_UV_GLSL}

${twinGlsl()}
${UNSHADED_OF_GLSL}

void main() {
  vec2 uv = weedUv();
  vec4 t = texture(uTexture, vec3(uv, vRepeat.z));
${cut}  float s = unshadedOf(vGbuf);
  // N-418: an additive frame's (a negative alpha) colour added, alpha 0.
  finalColor = vec4(t.rgb * vColor.rgb * abs(vColor.a) * s, max(t.a * vColor.a, 0.0));
}
`;
}

/**
 * E-457: the unshaded mask's fragment shader (WebGL), over unshadedMaskVertex's outputs: each instance that can be
 * unshaded marks its whole quad in the stencil, with no colour (the mask's colour mask is off) and no work a pixel, so
 * the GPU marks it as it rasterizes. The unshaded pass then draws every instance only where it is marked: elsewhere none
 * adds anything to its colour (a pixel that is not unshaded writes black with its alpha, which the unshaded layer does not
 * read), so the target's colour is what drawing them all everywhere gave. A mask cut to the unshaded pixels (a texture
 * read and a discard a pixel), and Pixi's mask, which draws it again to pop it, cost the stress scene more than they saved.
 * @returns {string}
 */
export function faceUnshadedMaskFragment() {
  return `#version 300 es
precision highp float;
out vec4 finalColor;

void main() {
  finalColor = vec4(0.0);
}
`;
}

/**
 * E-457: which instances the unshaded mask draws (GLSL, in faceMapVertex's main with words): one whose word is unshaded
 * (gbufWord.js GBUF_UNSHADED_BIT) or whose frame's sheet is (DX-UNSHADED: the maps table's mark). Any other goes off the
 * target, so the mask fills the unshaded instances' quads alone. E-400: as soon as its texture is known, first thing in
 * the vertex after it (most of the batch: the rest of its work is not done).
 */
const UNSHADED_MASK_CUT_GLSL = `  if (((uint(aInstGbuf.x) >> 21u) & 1u) == 0u && !twinUnshaded(twinWindow(int(aInstTexId + 0.5)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
`;

/**
 * E-457: faceMapVertex's output (with words) as the unshaded mask's vertex shader: the instances that cannot be unshaded
 * go off the target (UNSHADED_MASK_CUT_GLSL). The others' place is computed as the unshaded pass's, so the mask covers the
 * pixels it draws.
 * @param {string} source faceMapVertex(..., { gbuf: true })
 * @returns {string}
 */
export function unshadedMaskVertex(source) {
  const tid = '  int tid = int(aInstTexId + 0.5);\n';
  if (!hasOnce(source, tid)) throw new Error('WeedJS: the unshaded mask needs one tid in the sprite vertex shader');
  return source.replace(tid, () => tid + UNSHADED_MASK_CUT_GLSL);
}

/**
 * DX-GBUF (plan §6.4, MRT): faceMap.frag.glsl writing the face map and the entity ids map in one pass,
 * two colour targets (WebGL 2's draw buffers): the face texel at location 0 as faceMap.frag.glsl writes it, the ids texel
 * at 1 (the ids texel), for the same coverage.
 * @param {string} faceFrag faceMap.frag.glsl
 * @returns {string}
 */
export function faceGbufFragment(faceFrag, { unshaded = false, floorCover = false } = {}) {
  const src = faceFragmentGlsl(faceFrag, { gbuf: true, unshaded, floorCover });
  const out = 'out vec4 finalColor;\n';
  const cut = '  if (texture(uTexture, vec3(uv, vRepeat.z)).a * vColor.a < 0.5) discard;\n';
  const measuredCut = '  float cover = texture(uTexture, vec3(uv, vRepeat.z)).a * vColor.a;\n  if (cover < 0.5) discard;\n  // weed:depth\n';
  requireMarks(src, [out, cut], `the G-buffer's one pass needs faceMap.frag.glsl`);
  return src
    .replace(
      out,
      () => `layout(location = 0) out vec4 finalColor;\nlayout(location = 1) out vec4 finalIds;\n\n${IDS_TEXEL_GLSL}\n`,
    )
    .replace(cut, () => `${measuredCut}  finalIds = idsTexel(vGbuf, vRenderLift.x > 0.5, cover);\n`);
}

/** The words' input of a sprite WGSL's mainVert (DX-GBUF, gbufWord.js): a free location, read or not. */
const GBUF_ATTRIBUTE_WGSL = '  @location(12) aInstGbuf: vec3<f32>,\n';

/**
 * DX-GBUF: a sprite WGSL (instancedSprite.wgsl, its pose form, or either after faceMapWgsl) taking the G-buffer words'
 * stream (aInstGbuf), which every geometry of a batch with words carries: Pixi lays a program's vertex buffers out by the
 * inputs its WGSL declares, and warns of a geometry attribute it does not.
 * @param {string} source
 * @returns {string}
 */
export function gbufAttributeWgsl(source) {
  if (source.includes('aInstGbuf:')) return source;
  const at = '  @location(1) aInstXY: vec2<f32>,\n';
  if (!hasOnce(source, at)) throw new Error('WeedJS: the G-buffer words need the sprite WGSL (aInstXY)');
  return source.replace(at, () => at + GBUF_ATTRIBUTE_WGSL);
}

/**
 * DX-GBUF: gbufAttributeWgsl's twin for a sprite vertex shader in GLSL (instancedSprite.vert.glsl, its pose form, indexed
 * or not): it takes the words' stream whether or not it reads it. WebGL drops an input the program never reads, and Pixi
 * then warned of the geometry's aInstGbuf ("not present in the shader") for every colour program without pixel depth.
 * The words' x (an id + 1 and flags) is never negative, so the kept line never moves a vertex.
 * @param {string} source
 * @returns {string}
 */
export function gbufAttributeGlsl(source) {
  if (source.includes('in vec3 aInstGbuf;')) return source;
  const main = 'void main() {\n';
  const at = '  gl_Position = vec4(clip.xy, aInstDepth, 1.0);\n';
  if (!hasOnce(source, main) || !hasOnce(source, at)) {
    throw new Error('WeedJS: the G-buffer words need the sprite vertex shader (main, its gl_Position)');
  }
  return source
    .replace(main, () => `in vec3 aInstGbuf;\n${main}`)
    .replace(at, () => `${at}  if (aInstGbuf.x < -1.0) gl_Position.x += aInstGbuf.y;\n`);
}

/**
 * The sprite vertex shader for the face map: instancedSprite.vert.glsl or its pose form, indexed or not (spriteIndexed.js
 * keeps these lines). A face's height at each corner comes from its plane: the row holds the height at the sprite's
 * position, and a corner dx, dy px from it is on the plane through there with the row's normal, seen from this view:
 * dy = groundScaleY * dY - heightScaleY * dZ on the screen, dX = dx.
 * DX-GBUF: with `gbuf`, the instance's words (vGbuf, gbufWord.js) and its foot's world y (vFootY: under its lowest row,
 * as a standing card's height counts from there) go on to faceMap.frag.glsl's GBUF block. N-533: the `weed:pieceFoot`
 * mark after it is where a by-row program that draws pieces stands a layer on its character's feet (spriteIndexed.js).
 * @param {string} source
 * @param {{ gbuf?: boolean }} [opts]
 * @returns {string}
 */
export function faceMapVertex(source, { gbuf = false } = {}) {
  const main = 'void main() {\n';
  const end = 'vPlace = weedPlace(vLocal, vWorld, aInstTileInv, aInstTileOff);\n';
  if (!hasOnce(source, main) || !hasOnce(source, end)) {
    throw new Error('WeedJS: the face map needs one main and one vPlace in the sprite vertex shader');
  }
  const gbufDecl = gbuf ? 'in vec3 aInstGbuf;\nflat out vec2 vGbuf;\nout float vFootY;\nflat out vec2 vRenderLift;\n' : '';
  // vRenderLift.x: the frame is a render (its base a contact, frameBase.js lutBaseFloats: the table's third texel's z below
  // 0), whose selfShadow the asset's way is on (plan §5.5). vRenderLift.y (DX-WORLD3D 1c): the instance's z, px of height,
  // which a by-row program sets from its row's lift (spriteIndexed.js) and every face texel adds; 0 for the rest. One
  // varying for both: the WGSL form has no location left for another.
  const gbufOut = gbuf
    ? `  vGbuf = aInstGbuf.xy;
  // The words' z, where a row stands on another's foot; else its quad's bottom (FOOT_SORT_GLSL below may move it).
  vFootY = aInstGbuf.z > -1.0e29 ? aInstGbuf.z
    : world.y - (isShear ? sheared.y : spun.y) + (aInstTrim.y + aInstTrim.w - aInstAnchor.y * aInstSize.y) * abs(aInstScale.y);
  // N-533: a layer of a character of layers stands on the character's feet instead (spriteIndexed.js PIECE_FOOT_GLSL).
  // weed:pieceFoot
${FOOT_SORT_GLSL}${GBUF_LIFT_GLSL}  {
    int gbufTid = int(aInstTexId + 0.5);
    ivec2 gbufLut = textureSize(uTexLut, 0);
    int gbufPer = gbufLut.x > 290 ? gbufLut.x * 96 / 290 : gbufLut.x / 3;
    if (gbufTid >= 0 && gbufTid < gbufPer * gbufLut.y) {
      vRenderLift.x = texelFetch(uTexLut, ivec2(3 * (gbufTid % gbufPer) + 2, gbufTid / gbufPer), 0).z < 0.0 ? 1.0 : 0.0;
    }
  }
`
    : '';
  return source
    .replace(
      main,
      'uniform vec4 uFaceSpace; // heightScaleY, groundScaleY\nflat out vec2 vFaceOct;\nout float vFaceZ;\nflat out float vMapScale;\n' +
        'flat out vec4 vMapsWin;\nflat out vec4 vNormalTurn;\n' + MAPS_MARKS_GLSL + MAPS_TABLE_GLSL + gbufDecl + '\n' + main,
    )
    .replace(
      end,
      end +
        gbufOut +
        `  uint faceCode = uint(aInstTileOff.x * ${FACE_CODE_SCALE}.0);
  vFaceOct = vec2(0.0);
  vFaceZ = 0.0;
  // N-194: a sprite drawn at a scale stands that much taller, so its twin's heights (frame px) scale with it.
  vMapScale = abs(aInstScale.y);
  // E-496: where its frame's maps are in the twin page.
  vMapsWin = twinWindow(int(aInstTexId + 0.5));
  // N-258: its normals turn with it and mirror with a negative scale (a shear turns none: DX-DECOSKEW's marker).
  vNormalTurn = vec4(isShear ? 1.0 : c, isShear ? 0.0 : s, aInstScale.x < 0.0 ? -1.0 : 1.0, aInstScale.y < 0.0 ? -1.0 : 1.0);
  if (faceCode != 0u && aInstTileInv == vec2(0.0)) {
    vec2 faceF = (vec2(float(faceCode >> 12u), float(faceCode & 4095u)) - ${FACE_OCT_MID}.0) / ${FACE_OCT_HALF}.0;
    // The face map keeps the normal in bytes, 127 + 126 u (the texel rounds them).
    vFaceOct = (faceF * 126.0 + 127.0) / 255.0;
    vec3 faceN = vec3(faceF, 1.0 - abs(faceF.x) - abs(faceF.y));
    float faceT = max(-faceN.z, 0.0);
    faceN.x += faceN.x >= 0.0 ? -faceT : faceT;
    faceN.y += faceN.y >= 0.0 ? -faceT : faceT;
    vec2 faceD = world - aInstXY;
    float faceSlope = faceN.z + faceN.y * uFaceSpace.x / uFaceSpace.y;
    float faceDz = abs(faceSlope) > 0.02 ? -(faceN.x * faceD.x + faceN.y * faceD.y / uFaceSpace.y) / faceSlope : 0.0;
    // DX-FACEDEPTH: the height code's low bits; innerZ is in its top ones.
    uint faceHeight = uint(aInstTileOff.y * ${FACE_CODE_SCALE}.0);
    vFaceZ = float(faceHeight & ${FACE_Z_HEIGHT_MAX_CODE}u) / ${FACE_ROW_Z_UNITS}.0 + faceDz;
  }
`,
    );
}

/**
 * faceMapVertex's WGSL form, on the sprite program before spriteIndexedWgsl if it is the indexed one, with the fragment
 * entry `mainFragFace` that writes the map (its texel from weedFace, faceFunctionsWgsl).
 * DX-GBUF: with `gbuf`, the instance's words (vGbuf) and its foot's world y (vFootY), as faceMapVertex passes them.
 * E-457: with `unshadedMask` (and `gbuf`), the unshaded mask's vertex half (unshadedMaskVertex's cut); its entry is
 * mainFragUnshadedMask. DX-UNSHADED: with `unshaded`, the unshaded pass draws the unshaded pixels, so the G-buffer's
 * entries leave them out. DX-FLOORNORMALS: with `floorCover`, what is lit as the floor writes FACE_COVER_CODE.
 * @param {string} source instancedSprite.wgsl or its pose variant (shaderVariants.js)
 * @param {{ gbuf?: boolean, unshaded?: boolean, unshadedMask?: boolean, floorCover?: boolean }} [opts]
 * @returns {string}
 */
export function faceMapWgsl(source, { gbuf = false, unshaded = false, unshadedMask = false, floorCover = false } = {}) {
  return `${faceVertexWgsl(source, { gbuf, unshadedMask })}${faceFunctionsWgsl({ gbuf, unshaded, floorCover })}
// DX-FACES: faceMap.frag.glsl
@fragment
fn mainFragFace(in: VertexOut) -> @location(0) vec4<f32> {
  return weedFace(in);
}
${gbuf ? faceIdsEntryWgsl() : ''}`;
}

/**
 * DX-GBUF: the ids map's texel and its helper (idsTexel, the one pass's entry's), the one pass's entry (MRT) and the
 * unshaded pass's (faceUnshadedFragment's), in a face module with words.
 */
const faceIdsEntryWgsl = () => `
// DX-UNSHADED: 1 for an unshaded pixel (faceMap.js UNSHADED_OF_GLSL), 0 for any other.
fn unshadedOf(gbuf: vec2<f32>, win: vec4<f32>) -> f32 {
  return select(0.0, 1.0, ((u32(gbuf.x) >> 21u) & 1u) != 0u || twinUnshaded(win));
}
${FACE_IDS_ENTRY_WGSL}
// DX-UNSHADED (faceUnshadedFragment): an unshaded pixel's colour, any other black with its alpha.
@fragment
fn mainFragUnshaded(in: VertexOut) -> @location(0) vec4<f32> {
  let uv = weedUv(in.vAtlasUV, in.vRepeat, in.vPlace);
  let t = textureSample(uTexture, uSampler, uv, weedPage(in.vRepeat));
  let s = unshadedOf(in.vGbuf, in.vMapsWin);
  return vec4<f32>(t.rgb * in.vColor.rgb * abs(in.vColor.a) * s, max(t.a * in.vColor.a, 0.0));
}
// E-457 (faceUnshadedMaskFragment): the quad of an instance that can be unshaded, marked in the stencil, no colour.
@fragment
fn mainFragUnshadedMask(in: VertexOut) -> @location(0) vec4<f32> {
  return vec4<f32>(0.0);
}
`;

/** The ids entry and the one pass's (faceIdsEntryWgsl adds the unshaded entries). */
const FACE_IDS_ENTRY_WGSL = `
// DX-GBUF: the ids map's texel of a word (faceMap.js IDS_TEXEL_GLSL).
fn idsTexel(gbuf: vec2<f32>, isRender: bool, cover: f32) -> vec4<f32> {
  let word = u32(gbuf.x);
  let low = word & 65535u;
  // N-185: the id, entity + 1: the word's low part and y's high part (faceMap.js IDS_TEXEL_GLSL).
  let id = select(0u, low + u32(gbuf.y * (1.0 / 256.0)) * 65535u, low != 0u);
  let selfMode = (word >> 22u) & 3u;
  let selfOn = id != 0u && (selfMode == 1u || (selfMode == 0u && isRender));
  return vec4<f32>(f32((id >> 8u) & 255u) / 255.0, f32(id & 255u) / 255.0, f32(select(0u, ${FACE_IDS_SELF}u, selfOn) | ((id >> 16u) << 1u)) / 255.0, max(cover, ${IDS_COVER_MIN}.0 / 255.0));
}

// DX-GBUF (MRT): the face map and the ids map in one pass, two colour targets (faceGbufFragment).
struct WeedGbufOut {
  @location(0) face: vec4<f32>,
  @location(1) ids: vec4<f32>,
}

@fragment
fn mainFragGbuf(in: VertexOut) -> WeedGbufOut {
  var o: WeedGbufOut;
  o.face = weedFace(in);
  o.ids = idsTexel(in.vGbuf, in.vRenderLift.x > 0.5, faceCover);
  return o;
}
`;

/**
 * The face map's vertex half in a sprite WGSL (faceMapWgsl's): its uniform, the face's octahedral bytes and height out,
 * and with `gbuf` the words' input (gbufAttributeWgsl) and outputs. E-457: with `unshadedMask` (and `gbuf`) the
 * unshaded mask's cut (unshadedMaskVertex's).
 * @param {string} source
 * @param {{ gbuf?: boolean, unshadedMask?: boolean }} [opts]
 * @returns {string}
 */
export function faceVertexWgsl(source, { gbuf = false, unshadedMask = false } = {}) {
  const once = (text, find, add) => {
    if (!hasOnce(text, find)) throw new Error(`WeedJS: the face map needs one "${find.trim()}" in the sprite WGSL`);
    return text.replace(find, () => find + add);
  };
  let out = once(source, '  uTileWorld: vec4<f32>,\n', '  uFaceSpace: vec4<f32>, // heightScaleY, groundScaleY\n');
  out = once(
    out,
    '  @location(5) vPlace: vec2<f32>,\n',
    '  @location(6) @interpolate(flat) vFaceOct: vec2<f32>,\n  @location(7) vFaceZ: f32,\n' +
      '  @location(12) @interpolate(flat) vMapScale: f32,\n  @location(15) @interpolate(flat) vMapsWin: vec4<f32>,\n' +
      '  @location(13) @interpolate(flat) vNormalTurn: vec4<f32>,\n' +
      (gbuf
        ? '  @location(9) @interpolate(flat) vGbuf: vec2<f32>,\n  @location(10) vFootY: f32,\n' +
          '  @location(11) @interpolate(flat) vRenderLift: vec2<f32>,\n'
        : ''),
  );
  if (gbuf) out = gbufAttributeWgsl(out);
  // E-457, E-400: the unshaded mask's cut, as soon as the instance's texture is known.
  if (gbuf && unshadedMask) out = once(out, '  let tid = i32(aInstTexId + 0.5);\n', UNSHADED_MASK_CUT_WGSL);
  const gbufOut = gbuf
    ? `  out.vGbuf = aInstGbuf.xy;
  // The words' z, where a row stands on another's foot; else its quad's bottom (FOOT_SORT_WGSL below may move it).
  out.vFootY = select(world.y - select(spun, sheared, isShear).y
    + (aInstTrim.y + aInstTrim.w - aInstAnchor.y * aInstSize.y) * abs(aInstScale.y), aInstGbuf.z, aInstGbuf.z > -1.0e29);
  // N-533: a layer of a character of layers stands on the character's feet instead (spriteIndexed.js pieceWgsl).
  // weed:pieceFoot
${FOOT_SORT_WGSL}  // A render (its base a contact), and the instance's z (faceMapVertex says why).
${GBUF_LIFT_WGSL}  if (tid >= 0 && tid < lutPerRow * i32(lutSize.y)) {
    out.vRenderLift.x = select(0.0, 1.0, textureLoad(uTexLut, vec2<i32>(3 * (tid % lutPerRow) + 2, tid / lutPerRow), 0).z < 0.0);
  }
`
    : '';
  out = once(
    out,
    '  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);\n',
    gbufOut +
      `  let faceCode = u32(aInstTileOff.x * ${FACE_CODE_SCALE}.0);
  out.vFaceOct = vec2<f32>(0.0);
  out.vFaceZ = 0.0;
  // N-194: a scaled sprite's twin heights scale with it (faceMapVertex).
  out.vMapScale = abs(aInstScale.y);
  // E-496: where its frame's maps are in the twin page.
  out.vMapsWin = twinWindow(tid);
  // N-258: its normals turn with it and mirror with a negative scale (faceMapVertex).
  out.vNormalTurn = vec4<f32>(select(c, 1.0, isShear), select(s, 0.0, isShear), select(1.0, -1.0, aInstScale.x < 0.0), select(1.0, -1.0, aInstScale.y < 0.0));
  if (faceCode != 0u && all(aInstTileInv == vec2<f32>(0.0))) {
    let faceF = (vec2<f32>(f32(faceCode >> 12u), f32(faceCode & 4095u)) - ${FACE_OCT_MID}.0) / ${FACE_OCT_HALF}.0;
    // The face map keeps the normal in bytes, 127 + 126 u (faceMapVertex).
    out.vFaceOct = (faceF * 126.0 + 127.0) / 255.0;
    var faceN = vec3<f32>(faceF, 1.0 - abs(faceF.x) - abs(faceF.y));
    let faceT = max(-faceN.z, 0.0);
    faceN.x += select(faceT, -faceT, faceN.x >= 0.0);
    faceN.y += select(faceT, -faceT, faceN.y >= 0.0);
    let faceD = world - aInstXY;
    let faceSlope = faceN.z + faceN.y * uniforms.uFaceSpace.x / uniforms.uFaceSpace.y;
    var faceDz = 0.0;
    if (abs(faceSlope) > 0.02) {
      faceDz = -(faceN.x * faceD.x + faceN.y * faceD.y / uniforms.uFaceSpace.y) / faceSlope;
    }
    // DX-FACEDEPTH: the height code's low bits (faceMapVertex).
    let faceHeight = u32(aInstTileOff.y * ${FACE_CODE_SCALE}.0);
    out.vFaceZ = f32(faceHeight & ${FACE_Z_HEIGHT_MAX_CODE}u) / ${FACE_ROW_Z_UNITS}.0 + faceDz;
  }
`,
  );
  return out;
}

/** E-457: UNSHADED_MASK_CUT_GLSL in WGSL (faceVertexWgsl's unshadedMask), right after its tid (E-400). */
const UNSHADED_MASK_CUT_WGSL = `  if (((u32(aInstGbuf.x) >> 21u) & 1u) == 0u && !twinUnshaded(twinWindow(tid))) {
    var weedMaskOff: VertexOut;
    weedMaskOff.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return weedMaskOff;
  }
`;

/** DX-GBUF's WGSL helper (faceMap.frag.glsl heightNormal): normals 'height', the heights' Sobel. */
const FACE_GBUF_HELPERS_WGSL = `
// DX-GBUF: normals 'height', the Sobel of the heights around texel c (faceMap.frag.glsl heightNormal), a row of three at a
// time (E-519: twinTexel.js twinRow3).
fn faceHeightNormal(c: vec2<i32>, z: f32) -> vec3<f32> {
  let top = twinRow3(c + vec2<i32>(0, -1), z);
  let mid = twinRow3(c, z);
  let bot = twinRow3(c + vec2<i32>(0, 1), z);
  let gx = (top.z + 2.0 * mid.z + bot.z - top.x - 2.0 * mid.x - bot.x) / 8.0;
  let gy = (bot.x + 2.0 * bot.y + bot.z - top.x - 2.0 * top.y - top.z) / 8.0;
  return normalize(vec3<f32>(-gx, gy, 1.0));
}
`;

/**
 * N-482 (the face map's vertex, GLSL): a row of no entity (word id 0) with no foot of its own stands on the line the
 * painter sorts it at, the foot pixel depth stands it on (pixelDepth.js DEPTH_FOOT_GLSL: its y plus its depth foot code),
 * not the bottom of its quad: a tuft of grass on its root; a floor sheet hung from the world's north edge (houseLight's,
 * faceLight's: sorted behind everything) has every pixel below that line, so none rises over it and each is lit as the
 * floor under it (faceMap.frag.glsl). N-505: so does an owned decoration (its owner's id, gpuPack.c gbuf_owner_word),
 * whose code is its owner's line: a tree's crown stands on its trunk's base, a card rising from it. Only decorations that
 * are no face carry a code (a sprite's V offset is 0 unless it is tiled), so an entity's own rows keep their quad's foot.
 */
const FOOT_SORT_GLSL = `  // N-482, N-505: a row with a painter's foot code stands on it (faceMap.js FOOT_SORT_GLSL).
  if (aInstGbuf.z <= -1.0e29) {
    uint sortFoot = uint(aInstTileOff.y * ${FACE_CODE_SCALE}.0);
    if (sortFoot != 0u && aInstTileOff.x == 0.0 && aInstTileInv == vec2(0.0)) {
      vFootY = aInstXY.y + (float(sortFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;
    } else if ((uint(aInstGbuf.x) & 65535u) == 0u) {
      vFootY = aInstXY.y;
    }
  }
`;

/**
 * DX-WORLD3D 1c: the G-buffer's packed varying at its default (not a render, no z), which a by-row program replaces with
 * its row's z (spriteIndexed.js gbufLiftGlsl, gbufLiftWgsl).
 */
export const GBUF_LIFT_GLSL = '  vRenderLift = vec2(0.0);\n';
/** GBUF_LIFT_GLSL in WGSL. */
export const GBUF_LIFT_WGSL = '  out.vRenderLift = vec2<f32>(0.0);\n';

/** FOOT_SORT_GLSL in WGSL. */
const FOOT_SORT_WGSL = `  // N-482, N-505: a row with a painter's foot code stands on it (faceMap.js FOOT_SORT_GLSL).
  if (aInstGbuf.z <= -1.0e29) {
    let sortFoot = u32(aInstTileOff.y * ${FACE_CODE_SCALE}.0);
    if (sortFoot != 0u && aInstTileOff.x == 0.0 && all(aInstTileInv == vec2<f32>(0.0))) {
      out.vFootY = aInstXY.y + (f32(sortFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;
    } else if ((u32(aInstGbuf.x) & 65535u) == 0u) {
      out.vFootY = aInstXY.y;
    }
  }
`;

/**
 * N-482 (WGSL; faceMap.frag.glsl's twin): a row of no entity without maps (a decoration, a particle) is no face and stands
 * on its foot (FOOT_SORT_WGSL): its height over that foot, which the light pass lights as the floor there (lightingBasic's
 * floor path).
 */
const FLOOR_FOOT_WGSL = ` else if (noFace && !twinHas(in.vMapsWin) && uniforms.uFaceSpace.x > 0.0) {
    z = max(in.vFootY - in.vWorld.y, 0.0) / uniforms.uFaceSpace.x;
  }`;

/**
 * The face map's fragment functions in WGSL (faceMap.frag.glsl): the twin page's binding (group 2, binding 5: the indexed
 * program takes 4), the octahedral codes, the texel, and weedFace, which discards what the map does not take and returns
 * the texel of what it does. DX-GBUF: with `gbuf`, an entity's sprite as its normals and surface say. DX-FLOORNORMALS:
 * with `floorCover`, what is lit as the floor writes FACE_COVER_CODE (faceMap.frag.glsl's FLOORCOVER).
 * @param {{ gbuf?: boolean, unshaded?: boolean, floorCover?: boolean }} [opts]
 * @returns {string}
 */
export function faceFunctionsWgsl({ gbuf = false, unshaded = false, floorCover = false } = {}) {
  const flat = `vec2<f32>(${FACE_FLAT_CODE}.0 / 255.0)`;
  // DX-FLOORNORMALS: what is lit as the floor, (0, FACE_COVER_CODE) with relief on.
  const cover = floorCover ? `vec4<f32>(0.0, ${FACE_COVER_CODE}.0 / 255.0, 0.0, 0.0)` : 'vec4<f32>(0.0)';
  const gbufBlock = gbuf
    ? `  // DX-GBUF (plan §5.4): an entity's sprite as its normals and surface say (faceMap.frag.glsl's GBUF block).
  let word = u32(in.vGbuf.x);
${unshaded ? '  // DX-UNSHADED: an unshaded entity writes nothing here.\n  if (((word >> 21u) & 1u) != 0u) { discard; }\n' : ''}  if (noFace && (word & 65535u) != 0u) {
    let flags = (word >> 16u) & 63u;
    let normals = flags & 3u;
    if (twinPresent(m)) {
      let zm = twinZ(m);
      // N-257: a frame without heights stands as its surface says (faceMap.frag.glsl).
      var zw = 0.0;
      if (twinHeights(in.vMapsWin)) { zw = zm * in.vMapScale; }
      else if ((flags & 4u) == 0u && uniforms.uFaceSpace.x > 0.0) { zw = max(in.vFootY - in.vWorld.y, 0.0) / uniforms.uFaceSpace.x; }
      if (normals == 3u) { return faceTexel(${flat}, zw + in.vRenderLift.y, false); }
      var n = twinStoredNormal(m, tc);
      // The Sobel reads the frame's own heights or relief (DX-RELIEF); a normal map alone keeps its own normals. 
      if (normals == 2u && (twinHeights(in.vMapsWin) || twinRelief(in.vMapsWin))) { n = faceHeightNormal(tc, zm); }
      n = turnNormal(n, in.vNormalTurn);
      return faceTexel(faceOctEncode(vec3<f32>(n.x, n.z * sc.y - n.y * sc.x, n.y * sc.y + n.z * sc.x)), zw + in.vRenderLift.y, true);
    }
    // OL-4: where the camera shows no height (heightScaleY 0) nothing stands: the sprite lies on the floor, or (N-532) in
    // the air is a card at its z.
    if ((flags & 4u) == 0u && (uniforms.uFaceSpace.x > 0.0 || in.vRenderLift.y > 0.0)) {
      let rise = select(0.0, max(in.vFootY - in.vWorld.y, 0.0) / uniforms.uFaceSpace.x, uniforms.uFaceSpace.x > 0.0);
      return faceTexel(${flat}, rise + in.vRenderLift.y, false);
    }
    return ${cover};
  }
`
    : '';
  return `
// DX-MAPS: the atlas's twin page (spriteMaps.js). Binding 5: the indexed program takes 4.
@group(2) @binding(5) var uMaps: texture_2d<f32>;

${twinWgsl()}
${MAPS_TABLE_WGSL}
fn faceOctDecode(bytes: vec2<f32>) -> vec3<f32> {
  let f = (bytes - 127.0) / 126.0;
  var n = vec3<f32>(f, 1.0 - abs(f.x) - abs(f.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  return normalize(n);
}

fn faceOctEncode(v: vec3<f32>) -> vec2<f32> {
  let n = v / (abs(v.x) + abs(v.y) + abs(v.z));
  var p = n.xy;
  if (n.z < 0.0) {
    p = (1.0 - abs(p.yx)) * vec2<f32>(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
  }
  return floor(p * 126.0 + 127.5) / 255.0;
}

// The face map's texel: a normal's bytes or a code, a height in eighths of a px (15 bits), the top bit a sprite's own
// normal (faceMap.frag.glsl faceTexel).
fn faceTexel(oct: vec2<f32>, z: f32, k: bool) -> vec4<f32> {
  let q = floor(clamp(z * ${FACE_Z_UNITS}.0, 0.0, ${FACE_Z_MAX_CODE}.0)) + select(0.0, ${FACE_K_BIT}.0, k);
  return vec4<f32>(oct, floor(q / 256.0) / 255.0, (q % 256.0) / 255.0);
}

// N-258: a frame's normal as its sprite draws it, mirrored and turned (faceMap.frag.glsl turnNormal; t: vNormalTurn).
fn turnNormal(n: vec3<f32>, t: vec4<f32>) -> vec3<f32> {
  let f = n.xy * t.zw;
  return vec3<f32>(f.x * t.x + f.y * t.y, f.y * t.x - f.x * t.y, n.z);
}
${FACE_GBUF_HELPERS_WGSL}
// N-510: how much of the pixel the sprite covers, left by weedFace for the ids map's alpha (idsTexel).
var<private> faceCover: f32;

// DX-FACES (faceMap.frag.glsl): what this pixel is, in painter order, or a discard where the sprite is not opaque.
fn weedFace(in: VertexOut) -> vec4<f32> {
  let uv = weedUv(in.vAtlasUV, in.vRepeat, in.vPlace);
  let t = textureSample(uTexture, uSampler, uv, weedPage(in.vRepeat));
  let tc = twinCoord(uv, in.vMapsWin);
  let m = twinTexel(uv, in.vMapsWin);
  if (t.a * in.vColor.a < 0.5) { discard; }
  faceCover = t.a * in.vColor.a;
  // DX-UNSHADED: a pixel of an unshaded sheet, face or not: (1/255, 0) in the face map, or nothing (unshaded: the unshaded
  // pass draws it).
  if (twinUnshaded(in.vMapsWin)) {
    ${unshaded ? 'discard;' : 'return vec4<f32>(1.0 / 255.0, 0.0, 0.0, 0.0);'}
  }
  var oct = in.vFaceOct;
  var z = in.vFaceZ;
  let noFace = all(oct == vec2<f32>(0.0));
  let sc = normalize(vec2<f32>(uniforms.uFaceSpace.y, uniforms.uFaceSpace.x));
${gbufBlock}  if (noFace && twinPresent(m)) {
    var stored = twinStoredNormal(m, tc);
    let n = turnNormal(stored, in.vNormalTurn);
    oct = faceOctEncode(vec3<f32>(n.x, n.z * sc.y - n.y * sc.x, n.y * sc.y + n.z * sc.x));
    // N-257: without words a frame without heights lies on the floor (faceMap.frag.glsl).
    z = select(0.0, twinZ(m) * in.vMapScale, twinHeights(in.vMapsWin));
  }${gbuf ? `${FLOOR_FOOT_WGSL}
  // DX-WORLD3D 1c: a raised instance's heights are its own plus its z (faceMap.frag.glsl faceTexel).
  z += in.vRenderLift.y;` : ''}
${floorCover
    ? `  var weedTexel = faceTexel(oct, z, false);
  if (all(oct == vec2<f32>(0.0))) { weedTexel.g = ${FACE_COVER_CODE}.0 / 255.0; }
  return weedTexel;`
    : '  return faceTexel(oct, z, false);'}
}
`;
}


/** A shader source with its `// #if NAME` ... `// #endif NAME` blocks kept (on) or cut (off). */
export function shaderWithFlag(source, name, on) {
  const block = new RegExp(`^[ \\t]*// #if ${name}\\s*\\n([\\s\\S]*?)^[ \\t]*// #endif ${name}[^\\n]*\\n`, 'gm');
  return source.replace(block, on ? '$1' : '');
}

/**
 * The light pass's source with its blocks kept or cut: FACES (DX-FACES and DX-MAPS), SUNMAP / !SUNMAP (DX-SHADOW3D's
 * sun map), SELFSHADOW (DX-SELFSHADOW, inside FACES), LAMPMAP (DX-SHADOW3D's lamps' map) and IDS (DX-GBUF's entity ids
 * map, with FACES: a pixel's self-shadow counts its own heights, and its own entity's shadow in the maps is skipped), in
 * the GLSL and the WGSL alike. DX-PIXELSHADOW: PIXELART / !PIXELART (lighting.pixelArt: each world pixel shaded whole at
 * its centre, the maps read with one tap). DX-LIGHTEDGES: EDGES / !EDGES (the floor's texels leave alpha 0, an entity's
 * how much of the texel it covers, 0.5 to 1 (N-510), for lightEdges.js; without it every texel's alpha is 1). N-277:
 * DITHER / !DITHER (lighting.dither: half an 8-bit step of noise on the light's output; without it, the light as it is).
 * OL-4: WALLS (lighting.walls: each lamp's light times what its row of the walls' texture lets through,
 * src/render/visibility/lampWallRow.js; with FACES and IDS, since a wall's own pixels are told by their id).
 * lighting.shadowSamples: the shadow maps' taps a point averages, 1 to 9 of the 3 x 3 texels around it (pixelArt takes 1),
 * kept by SHADOW_TAP_CENTER and the pairs SHADOW_TAPS_X, _Y, _DIAGONAL and _ANTIDIAGONAL, with SHADOW_TAP_WEIGHT written
 * as 1 over their count (shadowTapsOf says which taps each count takes). E-423: SELFSHADOW_DDA / !SELFSHADOW_DDA
 * (lighting.selfShadowMarch: 'everyCell' walks every cell the ray crosses, 'steps' reads it at fixed steps), inside SELFSHADOW,
 * cut first (SELFSHADOW's end mark would match theirs). DX-FLOORNORMALS: FLOORNORMALS / !FLOORNORMALS (with FACES: the floor's
 * relief tilts each lamp's and the sun's light on the floor, src/render/floorNormals.js), cut last. N-185: WIDEIDS / !WIDEIDS
 * (gbufWord.js gbufWideIds: a scene past 65 536 entities reads its ids' bits 16-19, B's bits 1-4 in the ids map, G's low 4
 * in the shadow maps, whose high 4 are then the opacity), cut first.
 * @param {string} source lightingBasic.frag.glsl or lightingBasic.wgsl
 * @param {{ faces: boolean, sunMap: boolean, selfShadow?: boolean, selfShadowMarch?: 'steps' | 'everyCell', lampMap?: boolean,
 *   ids?: boolean, pixelArt?: boolean, edges?: boolean, dither?: boolean, walls?: boolean, shadowSamples?: number,
 *   floorNormals?: boolean, wideIds?: boolean }} flags
 */
export function lightingSource(source, {
  faces, sunMap, selfShadow = false, selfShadowMarch = 'steps', lampMap = false, ids = false, pixelArt = false, edges = false,
  dither = false, walls = false, shadowSamples = 5, floorNormals = false, wideIds = false,
}) {
  const dda = selfShadowMarch === 'everyCell';
  const ids16 = shaderWithFlag(shaderWithFlag(source, 'WIDEIDS', wideIds), '!WIDEIDS', !wideIds);
  const marched = shaderWithFlag(shaderWithFlag(ids16, 'SELFSHADOW_DDA', dda), '!SELFSHADOW_DDA', !dda);
  const withSun = shaderWithFlag(shaderWithFlag(shaderWithFlag(marched, 'FACES', faces), 'SUNMAP', sunMap), '!SUNMAP', !sunMap);
  const withLamps = shaderWithFlag(shaderWithFlag(withSun, 'SELFSHADOW', faces && selfShadow), 'LAMPMAP', lampMap);
  const withIds = shaderWithFlag(shaderWithFlag(withLamps, 'IDS', faces && ids), '!IDS', !(faces && ids));
  const withEdges = shaderWithFlag(shaderWithFlag(withIds, 'EDGES', edges), '!EDGES', !edges);
  const withWalls = shaderWithFlag(withEdges, 'WALLS', walls && faces && ids);
  const withDither = shaderWithFlag(shaderWithFlag(withWalls, 'DITHER', dither), '!DITHER', !dither);
  const withPixelArt = shaderWithFlag(shaderWithFlag(withDither, 'PIXELART', pixelArt), '!PIXELART', !pixelArt);
  const taps = shadowTapsOf(pixelArt ? 1 : shadowSamples);
  let out = shaderWithFlag(withPixelArt, 'SHADOW_TAP_CENTER', taps.center);
  out = shaderWithFlag(out, 'SHADOW_TAPS_X', taps.x);
  out = shaderWithFlag(out, 'SHADOW_TAPS_Y', taps.y);
  out = shaderWithFlag(out, 'SHADOW_TAPS_DIAGONAL', taps.diagonal);
  out = shaderWithFlag(out, 'SHADOW_TAPS_ANTIDIAGONAL', taps.antidiagonal);
  const relief = faces && floorNormals;
  out = shaderWithFlag(shaderWithFlag(out, 'FLOORNORMALS', relief), '!FLOORNORMALS', !relief);
  // A literal with its point in GLSL and WGSL alike (GLSL ES has no int-to-float conversion): 1.000000000 for one tap.
  return out.replace(/SHADOW_TAP_WEIGHT/g, (1 / taps.count).toFixed(9));
}

/**
 * lighting.shadowSamples' taps of the 3 x 3 texels around a point, each count laid out as evenly as it can be, every one
 * symmetric about the point: 1 the centre; 2 its left and right; 3 those and the centre; 4 the cross's arms; 5 the cross
 * (arms and centre); 6 the arms and one diagonal pair; 7 those and the centre; 8 the ring; 9 every texel. 2, 3, 6 and 7
 * soften an edge more along their row or diagonal than across it. A count outside 1..9 is clamped, a fraction rounded.
 * @param {number} samples
 * @returns {{ count: number, center: boolean, x: boolean, y: boolean, diagonal: boolean, antidiagonal: boolean }}
 */
export function shadowTapsOf(samples) {
  const r = Math.round(Number(samples));
  const n = r >= 1 ? (r <= 9 ? r : 9) : 1;
  return { count: n, center: (n & 1) === 1, x: n >= 2, y: n >= 4, diagonal: n >= 6, antidiagonal: n >= 8 };
}

/**
 * Whether a scene's light can take faces (lit: `enabled`) and the px a px of height rises (the camera's).
 * DX-BARRIOS: no lighting.faces any more; whether faces are in use is DecorationPool.facesInUse().
 */
export function resolveFaces(lighting, camera = null) {
  const heightScaleY = resolveHeightScaleY(camera);
  return { enabled: !!(lighting && lighting.enabled), heightScaleY };
}

/**
 * @param {number} nx
 * @param {number} ny
 * @param {number} nz
 * @returns {number} faceOct, 24 bits (12 a component); 0 for a zero vector (no face)
 */
export function encodeFaceNormal(nx, ny, nz) {
  const sum = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  if (!(sum > 0)) return 0;
  let u = nx / sum;
  let v = ny / sum;
  if (nz < 0) {
    const fu = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
    v = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
    u = fu;
  }
  return (Math.round(u * FACE_OCT_HALF + FACE_OCT_MID) << 12) | Math.round(v * FACE_OCT_HALF + FACE_OCT_MID);
}

/** What the shaders decode: a unit normal, in `out`. */
export function decodeFaceNormal(code, out) {
  const fx = (((code >>> 12) & 4095) - FACE_OCT_MID) / FACE_OCT_HALF;
  const fy = ((code & 4095) - FACE_OCT_MID) / FACE_OCT_HALF;
  let z = 1 - Math.abs(fx) - Math.abs(fy);
  const t = z < 0 ? -z : 0;
  const x = fx + (fx >= 0 ? -t : t);
  const y = fy + (fy >= 0 ? -t : t);
  const len = Math.sqrt(x * x + y * y + z * z);
  out[0] = x / len;
  out[1] = y / len;
  out[2] = (z = z / len);
  return out;
}

/**
 * @param {number} z the face's height at its position, px (0 to FACE_Z_HEIGHT_MAX_CODE / FACE_ROW_Z_UNITS)
 * @param {number} [innerZ] DX-FACEDEPTH: 0 a wall, 1 to FACE_INNER_Z_MAX what is stuck on it (clamped)
 * @returns {number} faceZ, 24 bits: the height in its low FACE_INNER_Z_SHIFT bits, innerZ above
 */
export function encodeFaceHeight(z, innerZ = 0) {
  const code = Math.round(z * FACE_ROW_Z_UNITS);
  const h = code < 0 ? 0 : code > FACE_Z_HEIGHT_MAX_CODE ? FACE_Z_HEIGHT_MAX_CODE : code;
  const k = innerZ | 0;
  return ((k < 0 ? 0 : k > FACE_INNER_Z_MAX ? FACE_INNER_Z_MAX : k) << FACE_INNER_Z_SHIFT) | h;
}

/** DX-FACEDEPTH: a faceZ's parts, { height (px), innerZ }. */
export function decodeFaceHeight(code) {
  return { height: (code & FACE_Z_HEIGHT_MAX_CODE) / FACE_ROW_Z_UNITS, innerZ: code >>> FACE_INNER_Z_SHIFT };
}
