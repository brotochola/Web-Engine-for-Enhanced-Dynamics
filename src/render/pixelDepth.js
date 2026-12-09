/**
 * DX-DEPTH (plan §6.5, F5): depth that corrects the painter. The painter still orders the entities by their feet, in one
 * pass with blending; the depth each pixel tests is its place on the floor instead of its row's place in that order:
 * a pixel of a sprite with a height map (the atlas's twin page, DX-MAPS) at its own height,
 *   floor y = (screen y + heightScaleY · z) / floorScaleY,
 * a pixel of a sprite flat on the floor (surface 'floor', DX-GBUF) its own screen y's, every other pixel its sprite's foot.
 * Nearer the camera (further down the floor) is less deep, so with the depth test (less) a pixel the painter drew late but
 * that stands behind another is not drawn: a person behind the barn's roof is hidden by it even when their feet are
 * further south than the barn's anchor.
 *
 * Only opaque pixels write it (alpha 0.5 and up), every pixel compares. One pass cannot choose per pixel whether to write
 * depth, so the entities draw in two (F5 v2): the opaque pass (the batch's own mesh) draws the opaque pixels, writing
 * depth; the edge pass (its edge mesh, right after it, the same instances) draws the soft edges and the unshaded pixels,
 * testing depth without writing it, blended over what is there in painter order. A soft edge of a sprite behind is then
 * hidden by an opaque one in front whatever the painter's order, and one in front blends over it.
 *
 * The depth's 23 bits, nearer first: the zIndex band (3 bits, DX-GBUF's word: a higher zIndex is always in front, as the
 * painter has it, R-0169), the floor place (13 bits over the view's floor span and a margin), then the painter's order in
 * 7 bits (the instance index's low bits: rows on the same floor place tie in painter order, a later one in front). Without
 * the words every band is 0.
 *
 * DX-FACEDEPTH: where faces are on (a decoration carries a normal), a face writes the depth of its plane, worked out in the
 * vertex (a plane is linear on the screen), brought nearer by its innerZ · FACE_INNER_Z_TIE floor px (the wall 0, what is
 * stuck on it 1 to 7, carried in its row; N-271), and its painter step is 0. Every depth is then continuous (no floor() of the floor place), so a face and a height map's
 * pixel meet on one scale. The opaque pass is two programs over the same instances: the frames with heights write their
 * pixels' depth (gl_FragDepth), every other instance the depth its vertices wrote, so its fragments keep the early depth
 * test (E-378). The batch draws the vertex-depth one first (InstancedSpriteBatch's vdepthMesh).
 *
 * N-450: a sprite's foot is where the painter sorts it, not always where it is drawn. A decoration that is no face carries
 * how far below its drawn y that is (its y plus sortOffsetY, or its parent's sort line plus sortOffsetY: a water tank on a
 * roof, sorted at its house's front) in its row's V tile offset (depthFootCode); without it the roof's plane, nearer than
 * the tank's drawn y, hid it.
 *
 * WebGL (pixelDepthVertex, pixelDepthFragment) and WebGPU (pixelDepthWgsl).
 */

import { DEPTH_FOOT_BIAS, DEPTH_FOOT_MAX, DEPTH_FOOT_UNITS } from './depthFootTerms.js';
import { TEX_LUT_FLAG_BITS, TEX_LUT_FLAGS_PER_ROW } from './frameBase.js';
import { FACE_CODE_SCALE, FACE_INNER_Z_SHIFT, FACE_OCT_HALF, FACE_OCT_MID, FACE_ROW_Z_UNITS, FACE_Z_HEIGHT_MAX_CODE } from './faceMap.js';
import { MAPS_MARKS_GLSL, MAPS_TABLE_GLSL, MAPS_TABLE_WGSL, twinGlsl, twinWgsl } from './twinTexel.js';
import { hasOnce, requireMarks } from './shaderEdit.js';
import { pieceDepthFootGlsl } from './spriteIndexed.js';

/** The floor span's margin past the view, floor px: a tall object's top in view stands this far past its floor place. */
export const PIXEL_DEPTH_MARGIN = 1024;
/** Floor places the depth tells apart (13 bits), zIndex bands (3 bits) and painter steps (7 bits): 23 bits in all. */
export const PIXEL_DEPTH_FLOOR_STEPS = 8192;
export const PIXEL_DEPTH_BANDS = 8;
export const PIXEL_DEPTH_PAINTER_STEPS = 128;
/**
 * DX-FACEDEPTH, N-271: how much nearer each step of innerZ (a wall's things stacked on it: 1 to 7) brings a face, in floor
 * px. It was 16 of the painter's 128 steps, 0.05 floor px at zoom 1.2 and less zoomed in, under the plane's own rounding:
 * a piece anchored apart on its wall lands up to ~0.07 floor px off it with exact data (faceMap.js's 24-bit codes). At
 * innerZ 7 a piece stands 1.75 floor px off its wall, under a px of the world: nothing that is not stuck on the wall
 * stands that close to it.
 */
export const FACE_INNER_Z_TIE = 0.25;

/**
 * N-450: the depth foot code (depthFootTerms.js; wasm/preRenderEmit.c depth_foot_code is this function's twin) of a
 * foot `dy` world px below the drawn y (a float32, as DecorationComponent.depthFootDy holds it); 0 when it
 * rounds to 0 or is not a number.
 * @param {number} dy
 * @returns {number}
 */
export function depthFootCode(dy) {
  const r = Math.floor(Math.fround(dy) * DEPTH_FOOT_UNITS + 0.5);
  if (!(r !== 0 && r === r)) return 0;
  if (r <= -DEPTH_FOOT_BIAS) return 1;
  if (r >= DEPTH_FOOT_MAX - DEPTH_FOOT_BIAS) return DEPTH_FOOT_MAX;
  return DEPTH_FOOT_BIAS + r;
}

/**
 * The y the depth programs stand an instance on (DEPTH_FOOT_GLSL in JS, from a render-queue row): its y, plus its foot
 * code's px where it carries one (no tile multiplier, U 0, V a code).
 * @param {number} y the row's y
 * @param {number} tileMulX
 * @param {number} tileMulY
 * @param {number} tileOffU the row's U tile offset (the queue's u32)
 * @param {number} tileOffV its V tile offset
 * @returns {number}
 */
export function depthFootY(y, tileMulX, tileMulY, tileOffU, tileOffV) {
  const fy = Math.fround(y);
  if (tileOffV === 0 || tileOffU !== 0 || tileMulX !== 0 || tileMulY !== 0) return fy;
  return Math.fround(fy + (tileOffV - DEPTH_FOOT_BIAS) / DEPTH_FOOT_UNITS);
}

/**
 * N-450 (GLSL, in a sprite vertex after its place): the local depthFootY, the world y of the foot the instance stands on
 * for the depth: its y, or with a depth foot code (depthFootCode: U 0, untiled) the painter's foot.
 */
const DEPTH_FOOT_GLSL = `
  // N-450: the foot the painter sorts this sprite at (pixelDepth.js depthFootCode).
  float depthFootY = aInstXY.y;
  {
    uint dfFoot = uint(aInstTileOff.y * ${FACE_CODE_SCALE}.0 + 0.5);
    if (dfFoot != 0u && aInstTileOff.x == 0.0 && aInstTileInv == vec2(0.0)) {
      depthFootY += (float(dfFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;
    }
  }`;

/** DEPTH_FOOT_GLSL in WGSL (the vertex's `depthFootY`). */
const DEPTH_FOOT_WGSL = `  // N-450: the foot the painter sorts this sprite at (pixelDepth.js depthFootCode).
  var depthFootY = aInstXY.y;
  let dfFoot = u32(aInstTileOff.y * ${FACE_CODE_SCALE}.0 + 0.5);
  if (dfFoot != 0u && aInstTileOff.x == 0.0 && all(aInstTileInv == vec2<f32>(0.0))) {
    depthFootY += (f32(dfFoot) - ${DEPTH_FOOT_BIAS}.0) / ${DEPTH_FOOT_UNITS}.0;
  }
`;

/** The terms the programs read (uDepth): 1 / floorScaleY, heightScaleY, the view's nearest-to-north floor y, 1 / range. */
export function pixelDepthTerms(out, floorScaleY, heightScaleY, viewTopY, viewHeight, margin = PIXEL_DEPTH_MARGIN) {
  const invG = floorScaleY > 0 ? 1 / floorScaleY : 1;
  const top = viewTopY * invG - margin;
  const range = viewHeight * invG + 2 * margin;
  out[0] = invG;
  out[1] = heightScaleY;
  out[2] = top;
  out[3] = range > 0 ? 1 / range : 0;
  return out;
}

/**
 * H-EDGE: whether this instance's frame is plain (vPlain 1.0, GLSL): its soft-or-glow bit clear in its row's flags texel
 * (frameBase.js TEX_LUT_SOFT_OR_GLOW), read after the vertex shader's own LUT read (its tid, lutSize and lutPerRow), and
 * with `gbuf` no unshaded bit in its word (DX-UNSHADED). A table without the texel reads as not plain.
 */
function plainGlsl(gbuf) {
  return `
  vPlain = 0.0;
  if (tid >= 0 && tid < lutPerRow * lutSize.y && lutSize.x > 3 * lutPerRow) {
    // Past TEX_LUT_FLAGS_PER_ROW frames a row, each group of them has two flags texels of its own (textureLutLayout).
    int weedRowSlot = tid % lutPerRow;
    int weedG = weedRowSlot / ${TEX_LUT_FLAGS_PER_ROW};
    int weedSlot = weedRowSlot - ${TEX_LUT_FLAGS_PER_ROW} * weedG;
    {
      vec4 weedFlags = texelFetch(uTexLut, ivec2(3 * lutPerRow + 2 * weedG, tid / lutPerRow), 0);
      int weedC = weedSlot / ${TEX_LUT_FLAG_BITS};
      float weedF = weedC == 0 ? weedFlags.x : (weedC == 1 ? weedFlags.y : (weedC == 2 ? weedFlags.z : weedFlags.w));
      if (((uint(weedF) >> uint(weedSlot - ${TEX_LUT_FLAG_BITS} * weedC)) & 1u) == 0u) vPlain = 1.0;
    }
  }${gbuf ? '\n  if (((uint(aInstGbuf.x + 0.5) >> 21u) & 1u) != 0u) vPlain = 0.0;' : ''}`;
}

/** DEPTH_BODY's depth from the floor place, the band and the painter step (GLSL and WGSL alike). */
const DEPTH_FORMULA = `((${PIXEL_DEPTH_BANDS - 1}.0 - band) * ${PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS}.0
      + (${PIXEL_DEPTH_FLOOR_STEPS - 1}.0 - floor(u * ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0)) * ${PIXEL_DEPTH_PAINTER_STEPS}.0
      + (${PIXEL_DEPTH_PAINTER_STEPS - 1}.0 - painter)) / ${PIXEL_DEPTH_BANDS * PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS}.0`;

/**
 * DX-FACEDEPTH: DEPTH_FORMULA without the floor() of the floor place, where faces are on: a face's depth comes from its
 * vertices, interpolated, so every depth is on that one continuous scale.
 */
/**
 * N-462: an unshaded pixel (a lamp's halo, a fire), which the edge pass draws testing the depth, goes in front of anything
 * at its own floor place: one floor step nearer, at the last painter step. Its painter step is the instance's low bits,
 * which wrap every PIXEL_DEPTH_PAINTER_STEPS, so a halo drawn a few instances after its own lamp post landed behind it
 * whenever the post's step was near the wrap, and the queue's rows move every frame: the post went dark now and then
 * (Predator by night, light3d, zoom 1: 59 frames of 600).
 */
const GLOW_IN_FRONT_GLSL = `    if (glow) {
      u = min(u + 1.0 / ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0, 1.0);
      painter = ${PIXEL_DEPTH_PAINTER_STEPS - 1}.0;
    }
`;
const GLOW_IN_FRONT_WGSL = `  if (glow) {
    u = min(u + 1.0 / ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0, 1.0);
    painter = ${PIXEL_DEPTH_PAINTER_STEPS - 1}.0;
  }
`;

const DEPTH_FORMULA_FACES = `((${PIXEL_DEPTH_BANDS - 1}.0 - band) * ${PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS}.0
      + (${PIXEL_DEPTH_FLOOR_STEPS - 1}.0 - u * ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0) * ${PIXEL_DEPTH_PAINTER_STEPS}.0
      + (${PIXEL_DEPTH_PAINTER_STEPS - 1}.0 - painter)) / ${PIXEL_DEPTH_BANDS * PIXEL_DEPTH_FLOOR_STEPS * PIXEL_DEPTH_PAINTER_STEPS}.0`;

/**
 * DX-FACEDEPTH (GLSL, in the vertex after its place): a face's floor place at this vertex, from its plane (the face map's
 * vFaceZ: faceMap.js faceMapVertex) brought nearer by innerZ · FACE_INNER_Z_TIE (the face height's top bits), and its
 * painter step 0. A
 * sprite that is no face keeps its foot's place, or with `gbuf` its own when it lies on the floor (surface 'floor'). All of
 * these are linear on the screen: the vertex writes them, the fragment interpolates them (vDepthFloor).
 */
function facesDepthGlsl(gbuf) {
  return `${facesDepthCoreGlsl(gbuf)}
  vDepthFloor = depthFloor;
  vPainter.x = depthPainter;`;
}

/**
 * N-189: the painter step (GLSL): the instance index's low bits, counted from the batch's first instance. gl_InstanceID
 * starts at 0 in each draw, and a batch drawn in chunks (GPU particles among the entities: gpuParticleChunks.js) draws
 * from an instance; instanceRangeDraw.js sets uWeedFirstInstance for those draws, so a chunk's steps go on from the one
 * before it, as the G-buffer pass's do over the whole batch.
 */
const PAINTER_STEP_GLSL = `float((gl_InstanceID + uWeedFirstInstance) & ${PIXEL_DEPTH_PAINTER_STEPS - 1})`;
const FIRST_INSTANCE_DECL = 'uniform int uWeedFirstInstance;\n';

/** `source`'s declarations with FIRST_INSTANCE_DECL, once. */
const firstInstanceDecl = (source) => (source.includes(FIRST_INSTANCE_DECL) ? '' : FIRST_INSTANCE_DECL);

/**
 * facesDepthGlsl's work without its outputs (GLSL, in a sprite vertex after its place, and after DEPTH_FOOT_GLSL): the
 * locals depthFloor and depthPainter, from uDepth (x: 1 / floorScaleY, y: heightScaleY; a uniform, or a local of that
 * name).
 */
function facesDepthCoreGlsl(gbuf) {
  return `
  float depthFloor = depthFootY * uDepth.x;
  float depthPainter = ${PAINTER_STEP_GLSL};
  {
    uint dfCode = uint(aInstTileOff.x * ${FACE_CODE_SCALE}.0 + 0.5);
    if (dfCode != 0u && aInstTileInv == vec2(0.0)) {
      vec2 dfF = (vec2(float(dfCode >> 12u), float(dfCode & 4095u)) - ${FACE_OCT_MID}.0) / ${FACE_OCT_HALF}.0;
      vec3 dfN = vec3(dfF, 1.0 - abs(dfF.x) - abs(dfF.y));
      float dfT = max(-dfN.z, 0.0);
      dfN.x += dfN.x >= 0.0 ? -dfT : dfT;
      dfN.y += dfN.y >= 0.0 ? -dfT : dfT;
      uint dfHeight = uint(aInstTileOff.y * ${FACE_CODE_SCALE}.0 + 0.5);
      float dfInner = float(dfHeight >> ${FACE_INNER_Z_SHIFT}u);
      vec2 dfD = world - aInstXY;
      float dfSlope = dfN.z + dfN.y * uDepth.y * uDepth.x;
      float dfDz = abs(dfSlope) > 0.02 ? -(dfN.x * dfD.x + dfN.y * dfD.y * uDepth.x) / dfSlope : 0.0;
      float dfZ = float(dfHeight & ${FACE_Z_HEIGHT_MAX_CODE}u) / ${FACE_ROW_Z_UNITS}.0 + dfDz;
      depthFloor = (world.y + uDepth.y * dfZ) * uDepth.x + dfInner * ${FACE_INNER_Z_TIE.toFixed(4)};
      depthPainter = 0.0;
    }${gbuf ? ` else {
      uint dfw = uint(aInstGbuf.x + 0.5);
      if ((dfw & 65535u) != 0u && ((dfw >> 18u) & 1u) != 0u) depthFloor = world.y * uDepth.x;
    }` : ''}
  }`;
}

/**
 * DX-FACEDEPTH's opaque pass in two programs over the same instances (GLSL, after facesDepthGlsl): `cull` 'flat' keeps the
 * instances whose frames have heights (they write gl_FragDepth, a pixel's own height), 'heights' the others, whose depth
 * the vertex writes (gl_Position.z: a face's plane, a foot, the floor), so their fragments keep the early depth test
 * (E-378). 'none': every instance (the edge pass).
 */
function cullGlsl(cull, gbuf) {
  if (cull === 'flat') return '\n  if (!twinHeights(vMapsWin)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);';
  if (cull !== 'heights') return '';
  return `
  if (twinHeights(vMapsWin)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  } else {
    float band = ${gbuf ? `min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0)` : '0.0'};
    float u = clamp((depthFloor - uDepth.z) * uDepth.w, 0.0, 1.0);
    float painter = depthPainter;
    gl_Position.z = (${DEPTH_FORMULA_FACES}) * 2.0 - 1.0;
  }`;
}

/**
 * A sprite vertex shader (instancedSprite.vert.glsl, or its indexed forms) passing on its foot's floor y, its painter step
 * (the instance index's low bits), with `gbuf` its words (the zIndex band and the surface), and H-EDGE's vPlain.
 * DX-FACEDEPTH: with `faces`, each vertex's floor place (vDepthFloor: facesDepthGlsl) and a face's innerZ as its painter
 * step; `cull` ('flat', 'heights', with `faces`) one of the opaque pass's two programs (cullGlsl). E-378: `plainEdge`
 * (the edge pass, with a nearest atlas and no mipmaps) leaves out the instances of plain frames at a tint alpha of 1:
 * their texels' alphas are 0 or 128/255 and up (no FRAME_SOFT), so each pixel is the opaque pass's or nothing, and the
 * edge pass rasterized them only to discard every pixel (H-EDGE). Under a full tint alpha a texel of 128 to 254
 * (FRAME_HALF) falls under 0.5 and is the edge pass's, so those instances stay.
 * @param {string} source
 * @param {{ gbuf?: boolean, faces?: boolean, cull?: 'none'|'flat'|'heights', plainEdge?: boolean }} [opts]
 */
export function pixelDepthVertex(source, { gbuf = false, faces = false, cull = 'none', plainEdge = false } = {}) {
  const decl = 'out vec2 vTileOff;\n';
  const pos = 'gl_Position = vec4(clip.xy, aInstDepth, 1.0);';
  requireMarks(source, [decl, pos], `pixel depth needs the sprite vertex shader`);
  if (plainEdge && !(source.includes('float instA = ') && source.includes('uniform vec4 uColor;'))) {
    throw new Error('WeedJS: the edge pass\'s plain cull needs the sprite vertex shader\'s instA and uColor');
  }
  const plainEdgeCull = plainEdge
    ? '\n  if (vPlain > 0.5 && instA * uColor.a >= 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);'
    : '';
  const words = gbuf
    ? `${source.includes('in vec3 aInstGbuf;') ? '' : 'in vec3 aInstGbuf;\n'}flat out vec2 vDepthWord;\n`
    : '';
  // N-482: the floor mark's cull reads the frame's marks with or without faces, and the words.
  const floorMark = cull === 'floorMark';
  if (floorMark && !gbuf) throw new Error('WeedJS: the floor mark (N-482) needs the words');
  const facesDecl = faces ? `out float vDepthFloor;\n${MAPS_MARKS_GLSL}` : floorMark ? MAPS_MARKS_GLSL : '';
  // N-194: vPainter's y is the sprite's |scale y|, by which its twin's heights (frame px) become world heights.
  // N-482: vFootFloor flat (one an instance), so the floor mark's vertex and the opaque pass's pixel read the same.
  // N-534: a by-row program that draws pieces stands their layers on the root (spriteIndexed.js pieceDepthFootGlsl).
  return pieceDepthFootGlsl(source
    .replace(
      decl,
      () => `${decl}flat out float vFootFloor;\nflat out float vFootRy;\nflat out vec2 vPainter;\nflat out float vPlain;\nflat out vec4 vMapsWin;\nuniform vec4 uDepth;\n${firstInstanceDecl(source)}${words}${MAPS_TABLE_GLSL}${facesDecl}`,
    )
    .replace(
      pos,
      () => `${pos}${DEPTH_FOOT_GLSL}\n  vFootFloor = depthFootY * uDepth.x;\n${FOOT_RY_GLSL}\n  vPainter = vec2(${PAINTER_STEP_GLSL}, abs(aInstScale.y));\n  vMapsWin = twinWindow(tid);` +
        (gbuf ? '\n  vDepthWord = aInstGbuf.xy;' : '') + plainGlsl(gbuf) + plainEdgeCull +
        (faces ? facesDepthGlsl(gbuf) + (floorMark ? '' : cullGlsl(cull, gbuf)) : '') + (floorMark ? floorMarkGlsl(faces) : ''),
    ));
}

/**
 * N-262: how far, on the floor, a pixel with heights may stand in front of or behind its sprite's foot: half its frame's
 * feet's depth (frameBase.js lutBaseFloats: the texture table's third texel's zw, [cx + 1, rx] in frame px for feet, whose
 * ellipse is 0.6 as deep as wide; a round trunk's rx is negative and a render's first float, so neither is held: a tree's
 * crown does stand past its trunk), times the sprite's |scale x|. 0: none (the floor place as the height map says).
 */
const FOOT_RY_GLSL = `  {
    ivec2 footLut = textureSize(uTexLut, 0);
    int footPer = footLut.x > 290 ? footLut.x * 96 / 290 : footLut.x / 3;
    vec2 footBase = tid >= 0 && tid < footPer * footLut.y
      ? texelFetch(uTexLut, ivec2(3 * (tid % footPer) + 2, tid / footPer), 0).zw
      : vec2(0.0);
    vFootRy = footBase.x > 0.0 && footBase.y > 0.0 ? 0.6 * footBase.y * abs(aInstScale.x) : 0.0;
  }`;

/** N-262: FOOT_RY_GLSL in WGSL (the vertex's `footRy`). */
const FOOT_RY_WGSL = `  let footLut = vec2<i32>(textureDimensions(uTexLut));
  let footPer = select(footLut.x / 3, footLut.x * 96 / 290, footLut.x > 290);
  var footBase = vec2<f32>(0.0);
  if (tid >= 0 && tid < footPer * footLut.y) {
    footBase = textureLoad(uTexLut, vec2<i32>(3 * (tid % footPer) + 2, tid / footPer), 0).zw;
  }
  let footRy = select(0.0, 0.6 * footBase.y * abs(aInstScale.x), footBase.x > 0.0 && footBase.y > 0.0);
`;

/** N-262 for the G-buffer's depth: FOOT_RY_GLSL into a local (gbufFootRy) instead of the colour pass's output. */
const GBUF_FOOT_RY_GLSL = FOOT_RY_GLSL
  .replace('  {\n', '  float gbufFootRy = 0.0;\n  {\n')
  .replace('    vFootRy = ', '    gbufFootRy = ');
if (!GBUF_FOOT_RY_GLSL.includes('gbufFootRy = footBase')) throw new Error('WeedJS: GBUF_FOOT_RY_GLSL lost its anchor');

/**
 * H-EDGE: the pixels a pass draws nothing for, known from the texture's alpha times the tint's (`ad`, GLSL and WGSL alike),
 * so they leave before the twin page and the depth. The opaque pass keeps none under 0.5 (whether it glows or not). The
 * edge pass draws a pixel of alpha 0 as nothing: its colour is premultiplied 0 (the atlas's alpha is premultiplied on
 * upload, and the tint's alpha scales the colour too), it writes no depth, and a zero blends to the pixel under it. Nor
 * does it draw a solid one (alpha 0.5 and up) unless it glows, which an instance of a plain frame (`plain`, the vertex
 * stage's vPlain: no soft texel, no unshaded sheet or word) never does.
 */
const EARLY_DISCARD = (edge, plain = 'vPlain') => (edge ? `ad <= 0.0 || (ad >= 0.5 && ${plain} > 0.5)` : 'ad < 0.5');

/**
 * N-482: the floor mark (lightEdges.js), a draw of its own after the entities': the opaque pixels of each row lit as the
 * floor under it, which the face map writes as the floor (faceMap.frag.glsl: no entity id, no face, no maps, not
 * unshaded: a decoration, a particle), mark the canvas's stencil as the floor's where they are the pixel on the canvas.
 * They wrote depth (so they hide what stands behind them) and the light's composite took them for an entity's: at night
 * a tuft of grass beside a lit person took the person's light. The mark draws each such row at its own depth less
 * FLOOR_MARK_BIAS, tested (less) and not written: it passes where the pixel itself is on the canvas, not where
 * something nearer covers it. Such a row has no heights, so its depth is one an instance: the vertex writes it
 * (floorMarkGlsl, floorMarkWgsl) and sends every other row off the screen, and the pixel only cuts at alpha 0.5 (no depth
 * written there, so the early depth test holds: per pixel, the mark cost 0.46 ms a frame of the GTX 1650's 7.5 in
 * Predator light3d). The bias is three steps of a 24-bit depth (1.5 of the painter's, 2^-23 each): more than the
 * vertex's rounding (WebGL takes the depth through clip space; about one step), under the two painter steps a thing in
 * front at the same floor place stands nearer by.
 */
export const FLOOR_MARK_BIAS = 3 / 16777216;

/**
 * N-482: the floor mark's vertex (GLSL, after the sprite's place and, with `faces`, facesDepthGlsl): a row lit as the floor
 * (no entity id, not unshaded, no maps, no face) at its depth less FLOOR_MARK_BIAS, any other off the screen. Its depth
 * is the opaque pass's for it: with faces the plane formula on its vertex's floor place (the vertex-depth program's),
 * without them its foot's (the pixel's, whose floor place is the flat vFootFloor).
 */
function floorMarkGlsl(faces) {
  return `
  {
    // N-482: the floor mark (pixelDepth.js FLOOR_MARK_BIAS): a row lit as the floor, a hair nearer than its depth.
    uint fmWord = uint(aInstGbuf.x + 0.5);
    if ((fmWord & 65535u) != 0u || ((fmWord >> 21u) & 1u) != 0u || twinHas(vMapsWin) || twinUnshaded(vMapsWin)
      || (aInstTileInv == vec2(0.0) && aInstTileOff.x != 0.0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    } else {
      float band = min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
      float u = clamp((${faces ? 'depthFloor' : 'vFootFloor'} - uDepth.z) * uDepth.w, 0.0, 1.0);
      float painter = ${faces ? 'depthPainter' : 'vPainter.x'};
      gl_Position.z = ((${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA}) - ${FLOOR_MARK_BIAS.toExponential(17)}) * 2.0 - 1.0;
    }
  }`;
}

/** floorMarkGlsl in WGSL (after out.vMapsWin and out.vDepthFoot and, with `faces`, facesDepthCoreWgsl). */
function floorMarkWgsl(faces) {
  return `  {
    // N-482: the floor mark (pixelDepth.js FLOOR_MARK_BIAS): a row lit as the floor, a hair nearer than its depth.
    let fmWord = u32(aInstGbuf.x + 0.5);
    if ((fmWord & 65535u) != 0u || ((fmWord >> 21u) & 1u) != 0u || twinHas(out.vMapsWin) || twinUnshaded(out.vMapsWin)
      || (all(aInstTileInv == vec2<f32>(0.0)) && aInstTileOff.x != 0.0)) {
      out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    } else {
      let band = min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
      let u = clamp((${faces ? 'depthFloor' : 'out.vDepthFoot.x'} - uniforms.uDepth.z) * uniforms.uDepth.w, 0.0, 1.0);
      let painter = ${faces ? 'depthPainter' : 'out.vDepthFoot.y'};
      out.position.z = (${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA}) - ${FLOOR_MARK_BIAS.toExponential(17)};
    }
  }
`;
}

/**
 * The fragment's depth body (GLSL): the floor place, the depth, and the pass's pixels: `edge` false (the opaque pass)
 * keeps the opaque pixels that do not glow, true (the edge pass) the others. H-EDGE: the texture's alpha comes first, and
 * a pixel the pass draws nothing for leaves before the twin page and the depth (EARLY_DISCARD). DX-FACEDEPTH: with
 * `faces`, the floor place the vertex wrote (vDepthFloor) unless the pixel has its own height, without floor().
 */
function depthBodyGlsl({ edge, gbuf, faces }) {
  const surface = gbuf && !faces ? '    if ((dw & 65535u) != 0u && ((dw >> 18u) & 1u) != 0u) floorY = vWorld.y * uDepth.x;\n' : '';
  return `  {
    // DX-DEPTH: this pixel's place on the floor: at its own height when its frame has a height map, its own when the
    // sprite lies flat, else its sprite's foot; the zIndex band first and the painter's order last (pixelDepth.js).
    vec2 uvd = weedUv();
    // E-596: the twin page's level for this pixel's rate (twinTexel.js twinLevel), read before any discard.
    int twinL = twinLevel(fwidth(uvd * vec2(textureSize(uTexture, 0))));
    float ad = texture(uTexture, vec3(uvd, vTileInv.z)).a * abs(vColor.a);
    if (${EARLY_DISCARD(edge)}) discard;
    // E-422: only a frame with heights reads the twin page (one without keeps its surface's place below); the heights mark
    // implies a window (mapsTable.js), so this one test is the read's only branch. E-596: on its level.
    vec4 md = twinHeights(vMapsWin) ? twinRawAt(twinCoord(uvd, vMapsWin), twinL) : vec4(0.0);
    float zd = twinZ(md) * vPainter.y;
    // DX-UNSHADED: an unshaded sheet's pixel (the maps table's mark) or entity's writes no depth: the edge pass draws it.
    bool glow = twinUnshaded(vMapsWin);
    float band = 0.0;
    float floorY = ${faces ? 'vDepthFloor' : 'vFootFloor'};
${gbuf
    ? `    uint dw = uint(vDepthWord.x + 0.5);
    glow = glow || ((dw >> 21u) & 1u) != 0u;
    band = min(vDepthWord.y, ${PIXEL_DEPTH_BANDS - 1}.0);
${surface}`
    : ''}    // N-257: a frame without heights (a normal or relief map alone) keeps its surface's place, as one without maps.
    if (twinPresent(md) && twinHeights(vMapsWin) && !glow) {
      floorY = (vWorld.y + uDepth.y * zd) * uDepth.x;
      // N-262: within its feet's footprint (vFootRy floor px either side of its foot, FOOT_RY_GLSL): a height map's error
      // put a person's head in front of a lamp they stood just behind.
      if (vFootRy > 0.0) floorY = clamp(floorY, vFootFloor - vFootRy, vFootFloor + vFootRy);
    }
    float u = clamp((floorY - uDepth.z) * uDepth.w, 0.0, 1.0);
    float painter = vPainter.x;
${GLOW_IN_FRONT_GLSL}    gl_FragDepth = (${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA});
    // F5 v2: only opaque pixels write depth; the edge pass draws the soft and the unshaded ones, testing it.
    bool solid = ad >= 0.5 && !glow;
    if (${edge ? 'solid' : '!solid'}) discard;
  }
`;
}

/**
 * DX-FACEDEPTH (E-378): the opaque pass's fragment for the instances whose depth the vertex wrote (pixelDepthVertex with
 * cull 'heights'): it keeps the opaque pixels that are not unshaded and writes no depth of its own.
 */
function vertexDepthBodyGlsl(gbuf) {
  return `  {
    float ad = texture(uTexture, weedAt()).a * abs(vColor.a);
    bool glow = twinUnshaded(vMapsWin)${gbuf ? ' || ((uint(vDepthWord.x + 0.5) >> 21u) & 1u) != 0u' : ''};
    if (ad < 0.5 || glow) discard;
  }
`;
}

/**
 * N-480: the opaque pass draws each of its pixels whole. A pixel of alpha 0.5 and up is the opaque pass's: it writes depth,
 * so the light composite counts it the entity's and lights it with the entity's light. Blended, a linear atlas's edge
 * pixel (alpha 0.5 to 0.99) carried that much of the floor under it, lit as the entity: at night a light ring round each
 * person over their own dark shadow. Drawn whole (the texture's colour without its alpha, the tint's alpha kept: an entity
 * drawn see-through on purpose stays so), it is all sprite, as its depth says; the soft rim under 0.5 is the edge pass's,
 * lit as the floor. The colour is the sprite's premultiplied output (instancedSprite.frag.glsl: the texture's alpha times
 * the tint's), so dividing by its alpha and multiplying by the tint's takes the texture's alpha out. An additive colour
 * (alpha 0 out) stays as it was. After the sprite's own output line; a source without it (the additive variant) keeps
 * its colour.
 *
 * Only where a texel of the atlas covers at most WHOLE_PIXEL_TEXEL_PX px of the screen (the uv's rate, read at the top of
 * the shader in uniform control flow): a linear atlas's edge is then a ramp of a px or two, the line the light got wrong.
 * A texture drawn much larger (a 4 px white square stretched into a room's floor: faceLight) has a wide soft edge, which
 * drawn whole lost half its fade.
 */
export const WHOLE_PIXEL_TEXEL_PX = 4;
const SPRITE_OUT_GLSL = '  finalColor = vec4(t.rgb * vColor.rgb * ia, a);\n';
const WHOLE_RATE_GLSL = '  // N-480: the atlas texels a screen px here (pixelDepth.js WHOLE_PIXEL_TEXEL_PX), before any discard.\n'
  + '  vec2 weedTexelRate = fwidth(weedUv() * vec2(textureSize(uTexture, 0)));\n';
const WHOLE_PIXEL_GLSL = '  // N-480: drawn whole (pixelDepth.js SPRITE_OUT_GLSL).\n'
  + `  if (finalColor.a > 0.0 && max(weedTexelRate.x, weedTexelRate.y) >= ${(1 / WHOLE_PIXEL_TEXEL_PX).toFixed(4)}) {\n`
  + '    finalColor = vec4(finalColor.rgb * (abs(vColor.a) / finalColor.a), abs(vColor.a));\n  }\n';

/** WHOLE_PIXEL_GLSL after the sprite's output line, once, when the source has it (its rate then read first: `main`). */
function wholePixelGlsl(source, main) {
  if (!hasOnce(source, SPRITE_OUT_GLSL)) return source;
  return source.replace(SPRITE_OUT_GLSL, () => SPRITE_OUT_GLSL + WHOLE_PIXEL_GLSL).replace(main, () => main + WHOLE_RATE_GLSL);
}

/**
 * A sprite fragment shader writing that depth (gl_FragDepth, first thing, so every path that draws writes it) and keeping
 * its pass's pixels: `edge` false, the opaque pass (alpha 0.5 and up, not glowing, each drawn whole: WHOLE_PIXEL_GLSL);
 * true, the edge pass (the others). DX-FACEDEPTH: `faces` reads the vertex's floor place; `vertexDepth` is the opaque
 * program whose depth the vertex wrote (cull 'heights'), without gl_FragDepth. N-482: `floorMark`, the floor mark's
 * (its vertex cull 'floorMark' wrote the depth and kept the rows lit as the floor): the opaque pass's cut alone, no
 * gl_FragDepth (the early depth test holds); its colour is not written (the mark's host turns the colour off).
 * @param {string} source
 * @param {{ edge?: boolean, gbuf?: boolean, faces?: boolean, vertexDepth?: boolean, floorMark?: boolean }} [opts]
 */
export function pixelDepthFragment(source, { edge = false, gbuf = false, faces = false, vertexDepth = false, floorMark = false } = {}) {
  const decl = 'uniform lowp sampler2DArray uTexture;\n';
  const main = 'void main() {\n';
  requireMarks(source, [decl, main], `pixel depth needs the sprite fragment shader`);
  if (floorMark) {
    if (edge || vertexDepth) throw new Error('WeedJS: the floor mark (N-482) is a pass of its own');
    return source.replace(main, () => `${main}  // N-482: the floor mark (pixelDepth.js FLOOR_MARK_BIAS): the opaque pass's pixels.\n`
      + '  if (texture(uTexture, weedAt()).a * abs(vColor.a) < 0.5) discard;\n');
  }
  // N-480: the opaque pass's pixels drawn whole, the rate read before the depth body's discards (inserted last, first).
  if (vertexDepth) {
    return wholePixelGlsl(source
      .replace(decl, () => `${decl}uniform sampler2D uMaps;\n${gbuf ? 'flat in vec2 vDepthWord;\n' : ''}flat in vec4 vMapsWin;\n${twinGlsl()}`)
      .replace(main, () => `${main}${vertexDepthBodyGlsl(gbuf)}`), main);
  }
  const inputs = `uniform sampler2D uMaps;\nuniform vec4 uDepth;\nflat in float vFootFloor;\nflat in float vFootRy;\n${faces ? 'in float vDepthFloor;\n' : ''}flat in vec2 vPainter;\n`
    + `${edge ? 'flat in float vPlain;\n' : ''}${gbuf ? 'flat in vec2 vDepthWord;\n' : ''}flat in vec4 vMapsWin;\n`;
  const out = source
    .replace(decl, () => `${decl}${inputs}${twinGlsl()}`)
    .replace(main, () => `${main}${depthBodyGlsl({ edge, gbuf, faces })}`);
  return edge ? out : wholePixelGlsl(out, main);
}

// DX-DEPTH: the depth body in WGSL, a function of the fragment's inputs (vDepthFoot: the foot's floor y, the painter step;
// vDepthWord: the words; DX-FACEDEPTH vDepthFloor), returning the depth and whether the pixel is the opaque pass's (1) or
// the edge pass's (0).
const depthWgsl = ({ gbuf, faces }) => `
// DX-DEPTH: the atlas's twin page (spriteMaps.js), read where the colour is (pixelDepth.js).
@group(2) @binding(5) var uMaps: texture_2d<f32>;

${twinWgsl()}
${MAPS_TABLE_WGSL}
struct WeedDepthOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
}

// DX-DEPTH: this pixel's depth (its floor place, its zIndex band, its painter step: pixelDepth.js) and whether it is opaque
// and does not glow (the opaque pass's pixels; the edge pass draws the others). H-EDGE: a pixel the pass draws nothing for
// (EARLY_DISCARD; edge: the pass) leaves before the twin page and the depth.
fn weedPixelDepth(in: VertexOut, edge: bool) -> vec2<f32> {
  let uvd = weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff);
  // E-596: the twin page's level for this pixel's rate, before the discard (fwidth in uniform control flow).
  let twinL = twinLevel(fwidth(uvd * vec2<f32>(textureDimensions(uTexture))));
  let ad = textureSample(uTexture, uSampler, uvd, weedPage(in.vTileInv)).a * abs(in.vColor.a);
  if (select(${EARLY_DISCARD(false)}, ${EARLY_DISCARD(true, 'in.vPlain')}, edge)) { discard; }
  // E-422: only a frame with heights reads the twin page, one test (the GLSL's twin). E-596: on its level.
  var md = vec4<f32>(0.0);
  if (twinHeights(in.vMapsWin)) { md = twinRawAt(twinCoord(uvd, in.vMapsWin), twinL); }
  let zd = twinZ(md) * in.vDepthFoot.z;
  var glow = twinUnshaded(in.vMapsWin);
  var band = 0.0;
  var floorY = ${faces ? 'in.vDepthFloor' : 'in.vDepthFoot.x'};
${gbuf
    ? `  let dw = u32(in.vDepthWord.x + 0.5);
  glow = glow || ((dw >> 21u) & 1u) != 0u;
  band = min(in.vDepthWord.y, ${PIXEL_DEPTH_BANDS - 1}.0);
${faces ? '' : '  if ((dw & 65535u) != 0u && ((dw >> 18u) & 1u) != 0u) { floorY = in.vWorld.y * uniforms.uDepth.x; }\n'}`
    : ''}  if (twinPresent(md) && twinHeights(in.vMapsWin) && !glow) {
    floorY = (in.vWorld.y + uniforms.uDepth.y * zd) * uniforms.uDepth.x;
    // N-262: within its feet's footprint (the GLSL's twin).
    if (in.vDepthFoot.w > 0.0) { floorY = clamp(floorY, in.vDepthFoot.x - in.vDepthFoot.w, in.vDepthFoot.x + in.vDepthFoot.w); }
  }
  var u = clamp((floorY - uniforms.uDepth.z) * uniforms.uDepth.w, 0.0, 1.0);
  var painter = in.vDepthFoot.y;
${GLOW_IN_FRONT_WGSL}  let depth = (${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA});
  return vec2<f32>(depth, select(0.0, 1.0, ad >= 0.5 && !glow));
}

// N-480: the opaque pass's pixel drawn whole: the sprite's premultiplied colour without its texture's alpha, the tint's
// kept, where a texel covers at most WHOLE_PIXEL_TEXEL_PX screen px; an additive colour (alpha 0) as it was
// (pixelDepth.js WHOLE_PIXEL_GLSL's twin). Called first in an entry, in uniform control flow (fwidth).
fn weedWholePixel(c: vec4<f32>, in: VertexOut) -> vec4<f32> {
  let rate = fwidth(weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff) * vec2<f32>(textureDimensions(uTexture)));
  if (c.a <= 0.0 || max(rate.x, rate.y) < ${(1 / WHOLE_PIXEL_TEXEL_PX).toFixed(4)}) { return c; }
  let ia = abs(in.vColor.a);
  return vec4<f32>(c.rgb * (ia / c.a), ia);
}

// DX-FACEDEPTH (E-378): whether a pixel of an instance whose depth the vertex wrote is the opaque pass's: opaque, and not
// unshaded (vertexDepthBodyGlsl's WGSL).
fn weedVertexDepthKeep(in: VertexOut) -> bool {
  let ad = textureSample(uTexture, uSampler, weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff), weedPage(in.vTileInv)).a * abs(in.vColor.a);
  var glow = twinUnshaded(in.vMapsWin);
${gbuf ? '  glow = glow || ((u32(in.vDepthWord.x + 0.5) >> 21u) & 1u) != 0u;\n' : ''}  return ad >= 0.5 && !glow;
}
`;

const FRAGMENT_ENTRY_WGSL = /@fragment\nfn (\w+)\(in: VertexOut\) -> @location\(0\) vec4<f32> \{/g;

/** H-EDGE: plainGlsl in WGSL (out.vPlain), after mainVert's own LUT read (its tid, lutSize and lutPerRow). */
function plainWgsl(gbuf) {
  return `  out.vPlain = 0.0;
  if (tid >= 0 && tid < lutPerRow * i32(lutSize.y) && i32(lutSize.x) > 3 * lutPerRow) {
    // Past TEX_LUT_FLAGS_PER_ROW frames a row, each group of them has two flags texels of its own (textureLutLayout).
    let weedRowSlot = tid % lutPerRow;
    let weedG = weedRowSlot / ${TEX_LUT_FLAGS_PER_ROW};
    let weedSlot = weedRowSlot - ${TEX_LUT_FLAGS_PER_ROW} * weedG;
    {
      let weedFlags = textureLoad(uTexLut, vec2<i32>(3 * lutPerRow + 2 * weedG, tid / lutPerRow), 0);
      let weedC = weedSlot / ${TEX_LUT_FLAG_BITS};
      let weedF = select(select(select(weedFlags.w, weedFlags.z, weedC == 2), weedFlags.y, weedC == 1), weedFlags.x, weedC == 0);
      if (((u32(weedF) >> u32(weedSlot - ${TEX_LUT_FLAG_BITS} * weedC)) & 1u) == 0u) { out.vPlain = 1.0; }
    }
  }
${gbuf ? '  if (((u32(aInstGbuf.x + 0.5) >> 21u) & 1u) != 0u) { out.vPlain = 0.0; }\n' : ''}`;
}

/** DX-FACEDEPTH: facesDepthGlsl and cullGlsl in WGSL (after out.vMapsWin and out.vDepthFoot). */
function facesDepthWgsl(gbuf, cull) {
  const keep = cull === 'flat'
    ? '  if (!twinHeights(out.vMapsWin)) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }\n'
    : cull === 'heights'
      ? `  if (twinHeights(out.vMapsWin)) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  } else {
    let band = ${gbuf ? `min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0)` : '0.0'};
    let u = clamp((depthFloor - uniforms.uDepth.z) * uniforms.uDepth.w, 0.0, 1.0);
    let painter = depthPainter;
    out.position.z = ${DEPTH_FORMULA_FACES};
  }
`
      : '';
  return `${facesDepthCoreWgsl(gbuf)}
  out.vDepthFloor = depthFloor;
  out.vDepthFoot.y = depthPainter;
${keep}`;
}

/**
 * facesDepthCoreGlsl in WGSL: the locals depthFloor and depthPainter, from uniforms.uDepth (after the sprite's place, and
 * after DEPTH_FOOT_WGSL).
 */
function facesDepthCoreWgsl(gbuf) {
  return `  var depthFloor = depthFootY * uniforms.uDepth.x;
  var depthPainter = f32(weedInstance & ${PIXEL_DEPTH_PAINTER_STEPS - 1}u);
  let dfCode = u32(aInstTileOff.x * ${FACE_CODE_SCALE}.0 + 0.5);
  if (dfCode != 0u && all(aInstTileInv == vec2<f32>(0.0))) {
    let dfF = (vec2<f32>(f32(dfCode >> 12u), f32(dfCode & 4095u)) - ${FACE_OCT_MID}.0) / ${FACE_OCT_HALF}.0;
    var dfN = vec3<f32>(dfF, 1.0 - abs(dfF.x) - abs(dfF.y));
    let dfT = max(-dfN.z, 0.0);
    dfN.x += select(dfT, -dfT, dfN.x >= 0.0);
    dfN.y += select(dfT, -dfT, dfN.y >= 0.0);
    let dfHeight = u32(aInstTileOff.y * ${FACE_CODE_SCALE}.0 + 0.5);
    let dfInner = f32(dfHeight >> ${FACE_INNER_Z_SHIFT}u);
    let dfD = world - aInstXY;
    let dfSlope = dfN.z + dfN.y * uniforms.uDepth.y * uniforms.uDepth.x;
    var dfDz = 0.0;
    if (abs(dfSlope) > 0.02) { dfDz = -(dfN.x * dfD.x + dfN.y * dfD.y * uniforms.uDepth.x) / dfSlope; }
    let dfZ = f32(dfHeight & ${FACE_Z_HEIGHT_MAX_CODE}u) / ${FACE_ROW_Z_UNITS}.0 + dfDz;
    depthFloor = (world.y + uniforms.uDepth.y * dfZ) * uniforms.uDepth.x + dfInner * ${FACE_INNER_Z_TIE.toFixed(4)};
    depthPainter = 0.0;
  }${gbuf ? ` else {
    let dfw = u32(aInstGbuf.x + 0.5);
    if ((dfw & 65535u) != 0u && ((dfw >> 18u) & 1u) != 0u) { depthFloor = world.y * uniforms.uDepth.x; }
  }` : ''}`;
}

/**
 * pixelDepthVertex and pixelDepthFragment in one, for the sprite WGSL (instancedSprite.wgsl or its pose variant,
 * after spriteIndexedWgsl for the indexed program, after gbufAttributeWgsl with `gbuf`): uDepth closes the sprite uniform
 * group's struct (Pixi lays a group out in its entries' order, and the batch adds uDepth last), the foot's floor y, the
 * painter step (the instance index) and the words go to the fragment, and every fragment entry keeps its name for the
 * opaque pass and gets one `<name>Edge` for the edge pass, each writing the floor depth (@builtin(frag_depth): a depth
 * attachment in the target) and discarding the other pass's pixels. The twin page is group 2's binding 5 (`maps`).
 * DX-FACEDEPTH: `faces` and `cull` as pixelDepthVertex's (vDepthFloor at location 6); with cull 'heights' each entry is
 * the vertex-depth opaque program's, writing no depth of its own (no `<name>Edge`). E-378: `plainEdge` as
 * pixelDepthVertex's, for a module only the edge pass's program uses (one vertex entry serves every entry of a module).
 * N-482: cull 'floorMark' (with `gbuf`), the floor mark's module: its vertex keeps the rows lit as the floor at their depth
 * less FLOOR_MARK_BIAS (floorMarkWgsl), and each entry is `<name>FloorMark`, the opaque pass's cut alone.
 * @param {string} source
 * @param {{ gbuf?: boolean, faces?: boolean, cull?: 'none'|'flat'|'heights'|'floorMark', plainEdge?: boolean }} [opts]
 *   `gbuf`: the source takes aInstGbuf
 * @returns {string}
 */
export function pixelDepthWgsl(source, { gbuf = false, faces = false, cull = 'none', plainEdge = false } = {}) {
  const floorMark = cull === 'floorMark';
  if (floorMark && !gbuf) throw new Error('WeedJS: the floor mark (N-482) needs the words');
  const once = (text, find, add, what) => {
    if (!hasOnce(text, find)) throw new Error(`WeedJS: pixel depth needs the sprite WGSL (${what})`);
    return text.replace(find, () => find + add);
  };
  if (plainEdge && !(source.includes('let instA = ') && source.includes('localUniforms.uColor'))) {
    throw new Error('WeedJS: the edge pass\'s plain cull needs the sprite WGSL\'s instA and uColor');
  }
  const plainEdgeCull = plainEdge
    ? '  if (out.vPlain > 0.5 && instA * localUniforms.uColor.a >= 1.0) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }\n'
    : '';
  let out = once(source, '  uTileWorld: vec4<f32>,\n', '  uDepth: vec4<f32>,\n', 'uTileWorld');
  out = once(
    out,
    '  @location(5) vTileOff: vec2<f32>,\n',
    '  @location(8) @interpolate(flat) vDepthFoot: vec4<f32>,\n' +
      (gbuf ? '  @location(13) @interpolate(flat) vDepthWord: vec2<f32>,\n' : '') +
      '  @location(14) @interpolate(flat) vPlain: f32,\n  @location(15) @interpolate(flat) vMapsWin: vec4<f32>,\n' +
      (faces ? '  @location(6) vDepthFloor: f32,\n' : ''),
    'vTileOff',
  );
  out = once(out, '  @location(1) aInstXY: vec2<f32>,\n', '  @builtin(instance_index) weedInstance: u32,\n', 'aInstXY');
  out = once(
    out,
    '  out.position = vec4<f32>(clip.xy, aInstDepth, 1.0);\n',
    // N-194: z, the sprite's |scale y|, by which its twin's heights (frame px) become world heights.
    `${DEPTH_FOOT_WGSL}${FOOT_RY_WGSL}  out.vDepthFoot = vec4<f32>(depthFootY * uniforms.uDepth.x, f32(weedInstance & ${PIXEL_DEPTH_PAINTER_STEPS - 1}u), abs(aInstScale.y), footRy);\n` +
      (gbuf ? '  out.vDepthWord = aInstGbuf.xy;\n' : '') + '  out.vMapsWin = twinWindow(tid);\n' + plainWgsl(gbuf) +
      plainEdgeCull + (faces ? facesDepthWgsl(gbuf, floorMark ? 'none' : cull) : '') + (floorMark ? floorMarkWgsl(faces) : ''),
    'out.position',
  );
  const entries = [];
  out = out.replace(FRAGMENT_ENTRY_WGSL, (whole, name) => {
    entries.push(name);
    return `fn ${name}Color(in: VertexOut) -> vec4<f32> {`;
  });
  if (entries.length === 0) throw new Error('WeedJS: pixel depth needs the sprite WGSL (a fragment entry)');
  let wrappers = '';
  for (const name of entries) {
    if (floorMark) {
      // N-482: the floor mark's entry: the opaque pass's cut alone (its vertex wrote the depth and kept the rows lit as the
      // floor), its colour not written. The colour first, in uniform control flow.
      wrappers += `
@fragment
fn ${name}FloorMark(in: VertexOut) -> @location(0) vec4<f32> {
  let c = ${name}Color(in);
  if (textureSample(uTexture, uSampler, weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff), weedPage(in.vTileInv)).a * abs(in.vColor.a) < 0.5) {
    discard;
  }
  return c;
}
`;
      continue;
    }
    if (faces && cull === 'heights') {
      // The colour first: its textureSample comes before the discard, in uniform control flow.
      wrappers += `
@fragment
fn ${name}(in: VertexOut) -> @location(0) vec4<f32> {
  let c = weedWholePixel(${name}Color(in), in);
  if (!weedVertexDepthKeep(in)) { discard; }
  return c;
}
`;
      continue;
    }
    for (const [entry, keep, edge] of [[name, 'd.y < 0.5', false], [`${name}Edge`, 'd.y > 0.5', true]]) {
      // The colour first: its textureSample comes before the discard, in uniform control flow. N-480: the opaque pass's
      // drawn whole.
      wrappers += `
@fragment
fn ${entry}(in: VertexOut) -> WeedDepthOut {
  var o: WeedDepthOut;
  o.color = ${edge ? `${name}Color(in)` : `weedWholePixel(${name}Color(in), in)`};
  let d = weedPixelDepth(in, ${edge});
  if (${keep}) { discard; }
  o.depth = d.x;
  return o;
}
`;
    }
  }
  return out + depthWgsl({ gbuf, faces }) + wrappers;
}

/**
 * N-274: the G-buffer's one pass (faceMap.js's MRT: the face map and the ids map) takes the depth the colour pass takes, in
 * a depth attachment of its own at its size, tested (less) and written: each texel describes the surface the canvas
 * shows there, whatever order the painter drew them in. Before, the pass drew back to front with no depth, and where
 * pixel depth put a house in front of a wall the painter drew later, the light pass lit and shadowed the hidden wall over
 * the house. Its depth terms ride in uFaceSpace (x heightScaleY, y floorScaleY, z the view's top floor place, w 1 / its
 * span: pixelDepthTerms' third and fourth). N-266: with the colour pass's formula too: DEPTH_FORMULA_FACES (continuous) when
 * the batch's depth reads faces, else DEPTH_FORMULA, whose floor place goes in steps and leaves a tie within a step to the
 * painter's order; with the continuous one a near tie went the other way in rows, as the canvas never did (a lamp post
 * 3 px before a person, depthPairScene).
 */
const GBUF_DEPTH_TERMS_GLSL = 'vec4 uDepth = vec4(1.0 / uFaceSpace.y, uFaceSpace.x, uFaceSpace.z, uFaceSpace.w);';
const GBUF_DEPTH_TERMS_WGSL = 'let weedDepth = vec4<f32>(1.0 / uniforms.uFaceSpace.y, uniforms.uFaceSpace.x, uniforms.uFaceSpace.z, uniforms.uFaceSpace.w);';

/** `find` once in `text`, `add` after it; a source without it (or with two) throws. */
function gbufOnce(text, find, add, what) {
  if (!hasOnce(text, find)) throw new Error(`WeedJS: the G-buffer's depth needs the face map's shader (${what})`);
  return text.replace(find, () => find + add);
}

/**
 * E-378: the G-buffer pass in two programs, as the colour pass's opaque one is (DX-FACEDEPTH): a texel's depth is per
 * pixel only where its frame has heights, and a program that writes gl_FragDepth turns early depth off for every one of
 * its fragments. GBUF_SPLIT_PIXEL is the program as N-274 made it, over the instances whose depth is per pixel;
 * GBUF_SPLIT_VERTEX the others, their depth written by the vertex (gl_Position.z), so a texel behind one already drawn is
 * rejected before its fragment runs. A vertex's depth is the one its fragments worked out: a frame without heights stands
 * at its vertex's floor place (a face's plane, the floor, its foot), which is linear on the screen with faces (the
 * continuous formula); without faces the formula steps, so there only an instance on its foot (no face, not lying on the
 * floor) is the vertex program's, its depth one value over its quad. Each program sends the other's instances off the
 * target first thing in its vertex.
 */
export const GBUF_SPLIT_NONE = 0;
export const GBUF_SPLIT_PIXEL = 1;
export const GBUF_SPLIT_VERTEX = 2;

/**
 * E-378 (GLSL, right after the sprite vertex's `tid`): an instance the program does not draw goes off the target, before
 * any other work. `vertex`: the program keeps the instances whose depth is their vertices' (GBUF_SPLIT_VERTEX); else the
 * others. `faces`: the batch's depth reads faces (the continuous formula).
 */
function gbufSplitCullGlsl(vertex, faces) {
  const stepped = faces
    ? ''
    : `
    uint gbufFace = uint(aInstTileOff.x * ${FACE_CODE_SCALE}.0 + 0.5);
    uint gbufWord = uint(aInstGbuf.x + 0.5);
    if ((gbufFace != 0u && aInstTileInv == vec2(0.0)) || ((gbufWord & 65535u) != 0u && ((gbufWord >> 18u) & 1u) != 0u)) gbufVertex = false;`;
  return `  {
    // E-378: whether this instance's depth is its vertices' (pixelDepth.js GBUF_SPLIT_VERTEX).
    bool gbufVertex = !twinHeights(twinWindow(tid));${stepped}
    if (${vertex ? '!gbufVertex' : 'gbufVertex'}) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
  }
`;
}

/** gbufSplitCullGlsl in WGSL (right after mainVert's `tid`, its `out` declared). */
function gbufSplitCullWgsl(vertex, faces) {
  const stepped = faces
    ? ''
    : `
    let gbufFace = u32(aInstTileOff.x * ${FACE_CODE_SCALE}.0 + 0.5);
    let gbufWord = u32(aInstGbuf.x + 0.5);
    if ((gbufFace != 0u && all(aInstTileInv == vec2<f32>(0.0))) || ((gbufWord & 65535u) != 0u && ((gbufWord >> 18u) & 1u) != 0u)) { gbufVertex = false; }`;
  return `  {
    // E-378: whether this instance's depth is its vertices' (pixelDepth.js GBUF_SPLIT_VERTEX).
    var gbufVertex = !twinHeights(twinWindow(tid));${stepped}
    if (${vertex ? '!gbufVertex' : 'gbufVertex'}) {
      out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
      return out;
    }
  }
`;
}

/**
 * N-274: the G-buffer's vertex shader (faceMap.js faceMapVertex with words) with each vertex's floor place and painter step
 * (vGbufFloor, vGbufPainter), as the colour pass's depth has them (facesDepthCoreGlsl).
 * E-378: `split` GBUF_SPLIT_PIXEL or GBUF_SPLIT_VERTEX, one of the pass's two programs (gbufSplitCullGlsl); the vertex one
 * writes the depth in gl_Position.z, by the formula `faces` picks (gbufDepthFragment's).
 * @param {string} source
 * @param {{ split?: number, faces?: boolean }} [opts]
 * @returns {string}
 */
export function gbufDepthVertex(source, { split = GBUF_SPLIT_NONE, faces = true } = {}) {
  const main = 'void main() {\n';
  if (!hasOnce(source, main)) throw new Error('WeedJS: the G-buffer\'s depth needs the face map\'s shader (main)');
  let out = source.replace(main, () => `out float vGbufFloor;\nflat out vec3 vGbufPainter;\n${firstInstanceDecl(source)}${main}`);
  if (split !== GBUF_SPLIT_NONE) {
    out = gbufOnce(out, '  int tid = int(aInstTexId + 0.5);\n', gbufSplitCullGlsl(split === GBUF_SPLIT_VERTEX, faces), 'its tid');
  }
  const z = split === GBUF_SPLIT_VERTEX
    ? `    // E-378: this vertex's depth, as gbufDepthFragment works it out for its fragments.
    {
      float band = min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
      float u = clamp((depthFloor - uDepth.z) * uDepth.w, 0.0, 1.0);
      float painter = depthPainter;
      gl_Position.z = (${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA}) * 2.0 - 1.0;
    }
`
    : '';
  return gbufOnce(
    out,
    'vTileOff = aInstTileOff;\n',
    `  {\n    ${GBUF_DEPTH_TERMS_GLSL}${DEPTH_FOOT_GLSL}${facesDepthCoreGlsl(true)}\n${GBUF_FOOT_RY_GLSL}\n    vGbufFloor = depthFloor;\n    // N-262: the painter step, the sprite's foot on the floor and its feet's half depth (the colour pass's clamp)\n    vGbufPainter = vec3(depthPainter, depthFootY * uDepth.x, gbufFootRy);\n${z}  }\n`,
    'vTileOff',
  );
}

/**
 * N-274: the G-buffer's fragment shader (faceMap.js faceGbufFragment) writing that depth for every texel it keeps: the
 * floor place its vertex wrote, or its own height where its frame has a height map, the zIndex band of its words.
 * @param {string} source
 * @param {{ faces?: boolean }} [opts] whether the batch's depth reads faces (the colour pass's formula, N-266)
 * @returns {string}
 */
export function gbufDepthFragment(source, { faces = true } = {}) {
  const main = 'void main() {\n';
  const cut = '  if (texture(uTexture, vec3(uv, vTileInv.z)).a * vColor.a < 0.5) discard;\n';
  if (!hasOnce(source, main)) throw new Error('WeedJS: the G-buffer\'s depth needs the face map\'s fragment (main)');
  const depth = `in float vGbufFloor;
flat in vec3 vGbufPainter;

// N-274: this texel's depth, as the colour pass's (pixelDepth.js depthBodyGlsl with faces).
float weedGbufDepth(vec2 uv) {
  ${GBUF_DEPTH_TERMS_GLSL}
  vec4 md = twinTexel(uv, vMapsWin);
  uint dw = uint(vGbuf.x + 0.5);
  bool glow = twinUnshaded(vMapsWin) || ((dw >> 21u) & 1u) != 0u;
  float floorY = vGbufFloor;
  if (twinPresent(md) && twinHeights(vMapsWin) && !glow) {
    floorY = (vWorld.y + uDepth.y * twinZ(md) * vMapScale) * uDepth.x;
    // N-262: within its feet's footprint, as the colour pass's.
    if (vGbufPainter.z > 0.0) floorY = clamp(floorY, vGbufPainter.y - vGbufPainter.z, vGbufPainter.y + vGbufPainter.z);
  }
  float band = min(vGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
  float u = clamp((floorY - uDepth.z) * uDepth.w, 0.0, 1.0);
  float painter = vGbufPainter.x;
  return ${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA};
}

`;
  // N-266: the unshaded pass's edge fragment has its own cut, and a marker where the depth goes.
  const at = source.includes(cut) ? cut : '  // weed:depth\n';
  return gbufOnce(source.replace(main, () => depth + main), at, '  gl_FragDepth = weedGbufDepth(uv);\n', 'its alpha cut');
}

/** The unshaded pass's entry in a face module with words (faceMap.js faceIdsEntryWgsl), as N-266 replaces it. */
const UNSHADED_ENTRY_WGSL = `fn mainFragUnshaded(in: VertexOut) -> @location(0) vec4<f32> {
  let uv = weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff);
  let t = textureSample(uTexture, uSampler, uv, weedPage(in.vTileInv));
  let s = unshadedOf(in.vGbuf, in.vMapsWin);
  return vec4<f32>(t.rgb * in.vColor.rgb * abs(in.vColor.a) * s, max(t.a * in.vColor.a, 0.0));
}
`;

/**
 * N-266: the unshaded pass's two entries with the colour pass's depth (faceMap.js faceUnshadedFragment with depth): the
 * opaque one (the solid pixels that are not unshaded, black, writing it) and the edge one (the soft and the unshaded ones,
 * testing it).
 */
const UNSHADED_DEPTH_ENTRY_WGSL = `fn mainFragUnshaded(in: VertexOut) -> WeedUnshadedOut {
  let uv = weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff);
  let t = textureSample(uTexture, uSampler, uv, weedPage(in.vTileInv));
  let s = unshadedOf(in.vGbuf, in.vMapsWin);
  if (t.a * in.vColor.a < 0.5 || s > 0.0) { discard; }
  var o: WeedUnshadedOut;
  o.color = vec4<f32>(0.0, 0.0, 0.0, t.a * in.vColor.a);
  o.depth = weedGbufDepth(in);
  return o;
}

@fragment
fn mainFragUnshadedEdge(in: VertexOut) -> WeedUnshadedOut {
  let uv = weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff);
  let t = textureSample(uTexture, uSampler, uv, weedPage(in.vTileInv));
  let s = unshadedOf(in.vGbuf, in.vMapsWin);
  let ad = t.a * abs(in.vColor.a);
  if (ad <= 0.0 || (ad >= 0.5 && s <= 0.0)) { discard; }
  var o: WeedUnshadedOut;
  o.color = vec4<f32>(t.rgb * in.vColor.rgb * abs(in.vColor.a) * s, select(ad, 0.0, in.vColor.a < 0.0));
  o.depth = weedGbufDepth(in);
  return o;
}

struct WeedUnshadedOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
}
`;

/**
 * N-274: gbufDepthVertex and gbufDepthFragment in WGSL, over faceMap.js faceMapWgsl with words (indexed or not): the
 * floor place and painter step out of the vertex (locations 8 and 14, free in the face map's), and the one pass's entry
 * (mainFragGbuf) writing the depth (@builtin(frag_depth)).
 * E-378: `split` as gbufDepthVertex's. The vertex program's module (GBUF_SPLIT_VERTEX) writes the depth in out.position.z
 * and its entries write none (one vertex entry serves every entry of a module: the other program has its own).
 * @param {string} source
 * @param {{ faces?: boolean, split?: number }} [opts] `faces`: whether the batch's depth reads faces (the colour pass's
 *   formula, N-266)
 * @returns {string}
 */
export function gbufDepthWgsl(source, { faces = true, split = GBUF_SPLIT_NONE } = {}) {
  let out = gbufOnce(
    source,
    '  @location(5) vTileOff: vec2<f32>,\n',
    '  @location(8) vGbufFloor: f32,\n  @location(14) @interpolate(flat) vGbufPainter: vec3<f32>,\n',
    'vTileOff',
  );
  if (!out.includes('@builtin(instance_index) weedInstance: u32')) {
    out = gbufOnce(out, '  @location(1) aInstXY: vec2<f32>,\n', '  @builtin(instance_index) weedInstance: u32,\n', 'aInstXY');
  }
  if (split !== GBUF_SPLIT_NONE) {
    out = gbufOnce(out, '  let tid = i32(aInstTexId + 0.5);\n', gbufSplitCullWgsl(split === GBUF_SPLIT_VERTEX, faces), 'its tid');
  }
  const z = split === GBUF_SPLIT_VERTEX
    ? `    // E-378: this vertex's depth, as weedGbufDepth works it out for its fragments.
    {
      let band = min(aInstGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
      let u = clamp((depthFloor - weedDepth.z) * weedDepth.w, 0.0, 1.0);
      let painter = depthPainter;
      out.position.z = ${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA};
    }
`
    : '';
  out = gbufOnce(
    out,
    '  out.position = vec4<f32>(clip.xy, aInstDepth, 1.0);\n',
    `  {\n    ${GBUF_DEPTH_TERMS_WGSL}\n${DEPTH_FOOT_WGSL}${facesDepthCoreWgsl(true).split('uniforms.uDepth').join('weedDepth')}\n${FOOT_RY_WGSL}    out.vGbufFloor = depthFloor;\n    // N-262: the painter step, the foot and its feet's half depth (the colour pass's clamp).\n    out.vGbufPainter = vec3<f32>(depthPainter, depthFootY * weedDepth.x, footRy);\n${z}  }\n`,
    'out.position',
  );
  if (split === GBUF_SPLIT_VERTEX) return out;
  out = gbufOnce(out, '  @location(1) ids: vec4<f32>,\n', '  @builtin(frag_depth) depth: f32,\n', 'the one pass\'s outputs');
  out = gbufOnce(out, 'fn mainFragGbuf(in: VertexOut) -> WeedGbufOut {\n  var o: WeedGbufOut;\n', '  o.depth = weedGbufDepth(in);\n', 'mainFragGbuf');
  // N-266: the unshaded pass's entry, where the module has one, writes the same depth (a texel under half covered cut).
  if (hasOnce(out, UNSHADED_ENTRY_WGSL)) out = out.replace(UNSHADED_ENTRY_WGSL, () => UNSHADED_DEPTH_ENTRY_WGSL);
  return `${out}
// N-274: this texel's depth, as the colour pass's (pixelDepth.js weedPixelDepth with faces).
fn weedGbufDepth(in: VertexOut) -> f32 {
  ${GBUF_DEPTH_TERMS_WGSL}
  let uvd = weedUv(in.vLocal, in.vWorld, in.vAtlasUV, in.vTileInv, in.vTileOff);
  let md = twinTexel(uvd, in.vMapsWin);
  let dw = u32(in.vGbuf.x + 0.5);
  let glow = twinUnshaded(in.vMapsWin) || ((dw >> 21u) & 1u) != 0u;
  var floorY = in.vGbufFloor;
  if (twinPresent(md) && twinHeights(in.vMapsWin) && !glow) {
    floorY = (in.vWorld.y + weedDepth.y * twinZ(md) * in.vMapScale) * weedDepth.x;
    // N-262: within its feet's footprint, as the colour pass's.
    let gp = in.vGbufPainter;
    if (gp.z > 0.0) { floorY = clamp(floorY, gp.y - gp.z, gp.y + gp.z); }
  }
  let band = min(in.vGbuf.y, ${PIXEL_DEPTH_BANDS - 1}.0);
  let u = clamp((floorY - weedDepth.z) * weedDepth.w, 0.0, 1.0);
  let painter = in.vGbufPainter.x;
  return ${faces ? DEPTH_FORMULA_FACES : DEPTH_FORMULA};
}
`;
}
