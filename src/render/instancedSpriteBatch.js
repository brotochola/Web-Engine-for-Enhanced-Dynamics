/**
 * Shared SoA → one instanced Mesh upload for ENTITIES / cast shadows / custom layers.
 * Pixi v8 Geometry + Shader + Mesh.
 * Atlas is PMA-on-upload (Pixi ImageSource default). Fragment must:
 *   - scale rgb by instance alpha (vColor.a) so soft particles / smoke fade
 *   - NOT multiply by tex.a again (tex.rgb already has it) — that darkens trails
 * blendMode 'normal' expects PMA (ONE, ONE_MINUS_SRC_ALPHA).
 *
 * GPU record stays interleaved AoS (vertex fetch). CPU pack is compact: LUT
 * size/uv/trim and tint unpack live in the vertex shader (texelFetch uTexLut).
 */

import {
  Container,
  Geometry,
  Mesh,
  Shader,
  GpuProgram,
  GlProgram,
  Buffer,
  BufferUsage,
  State,
  Texture,
  TextureSource,
} from '../vendor/pixi.min.js';

import {
  instancedSpriteGpuProgram,
  instancedSpriteIndexedGpuProgram,
  instancedSpriteOpaqueGpuProgram,
  instancedSpriteShadowGpuProgram,
} from './webgpu/instancedSpriteWgsl.js';
import { glProgramFrom } from './webgl/glProgram.js';
import { pickInstancedSpriteFragmentGlsl } from './webgl/instancedSpriteGlsl.js';
import {
  GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS, GPU_INDEXED_STATIC_FLOATS, GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS,
  GPU_INDEXED_TEX_WORD, GPU_POSE_FLOATS, GPU_STATIC_FLOATS, gpuIndexedStaticRows, gpuIndexedUpdateRows, makePackContext,
  PIECE_CAST_LAYER0, PIECE_CAST_ROOT_STEP,
} from './gpuQueueLayout.js';
import { RenderStep, STENCIL_MARK, STENCIL_MASK_ACTIVE, STENCIL_MASK_ADD, STENCIL_OFF, stencilStep } from './renderStep.js';
import { ENTITY_MARK_ENTRY, entityMarkGlsl, entityMarkWgsl } from './lightEdges.js';
import {
  opaqueKeyedRowsWasm, opaqueKeyedSlotsWasm,
  GPU_KEYED_EXTRA_POSES_WORD, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_WORDS, keyedExtraWords, keyedHeldMergeWasm, keyedPoseDiffWasm, keyedPoseTakeWasm, packInstancedRowsWasm,
  packKeyedAllByRowWasm, packKeyedAllWasm, packKeyedRowsByRowWasm, packKeyedRowsWasm, packSplitRowsWasm, resetKeyedHeld,
} from './gpuPackClient.js';
import {
  faceFragmentGlsl, faceGbufFragment, faceMapVertex, faceMapWgsl, faceUnshadedFragment,
  faceUnshadedMaskFragment, gbufAttributeGlsl, gbufAttributeWgsl, unshadedMaskVertex,
} from './faceMap.js';
import { FRAME_UNSCANNED, TEX_LUT_FLAG_BITS, TEX_LUT_FLAGS_PER_ROW, TEX_LUT_SOFT_OR_GLOW, lutBaseFloats } from './frameBase.js';
import {
  OPAQUE_FRAGMENTS_KEPT, OPAQUE_FRAME_MASK, OPAQUE_INNER_DEPTH_PAST, OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_KEYED_ROW_FLOATS,
  OPAQUE_MAX_ROWS, OPAQUE_POSE_TEXELS, OPAQUE_RECT_FLOATS, OPAQUE_ROW_FLOATS, OPAQUE_SLOT_FLOATS, buildOpaqueRows,
  opaqueFragment, opaqueFragmentWgsl, opaqueInnerGlsl, opaqueInnerWgsl, opaqueKeyedDepthWgsl, opaquePassPays,
  opaquePoseTextureRows, opaqueRowVertex, opaqueSlotsVertexWgsl, opaqueVertex, opaqueVertexWgsl,
} from './opaquePass.js';
import {
  GBUF_SPLIT_NONE, GBUF_SPLIT_PIXEL, GBUF_SPLIT_VERTEX, gbufDepthFragment, gbufDepthVertex, gbufDepthWgsl, pixelDepthFragment,
  pixelDepthTerms, pixelDepthVertex, pixelDepthWgsl,
} from './pixelDepth.js';
import {
  GBUF_STATICS_MARK, POSE_ROW_FLOATS, POSE_TEX_TEXELS, STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW, poseBlockFloats,
  spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl, staticsTextureHeight,
} from './spriteIndexed.js';
import { ANIM_PIECE, ANIM_RECORD } from './animRecord.js';
import { GBUF_FOOT_NONE } from './gbufWord.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../util/wasmMemoryMap.js';

/** Compact instance floats: xy, scale, anchor, rotCS, depth, packedARGB, texId, tileInv, tileOff.
 *  tileInv sign: + WORLD (1/period), - LOCAL (worldVis/period), 0 stretch. tileOff is UV 0..1.
 *  A split batch holds the same terms in two streams (below). */
export const INSTANCED_SPRITE_FLOATS = 15;
// E-82, E-82b. A split batch is a plain batch in two streams. The pose (x, y, rotC, rotS) goes up every frame; the
// statics (scale, anchor, depth, tint, texture, tile terms) only when they change: when the queue's staticGen, the rows
// packed, the type filter or the screen scale differ from what the static buffer holds. 16 bytes a sprite on a frame whose
// statics hold, the same 60 as a plain batch on one whose statics change.
export const POSE_STATIC_FLOATS = GPU_STATIC_FLOATS;
export const SPLIT_POSE_FLOATS = GPU_POSE_FLOATS;

export const BATCH_SPACE = Object.freeze({ WORLD: 0, SCREEN: 1 });
export const BATCH_DEPTH = Object.freeze({ INDEX: 0 });

/**
 * DX-FACES, DX-GBUF: the batch's passes over its own instances for the light (InstancedSpriteBatch._auxMesh): the face
 * map, the entity ids map, both in one pass (MRT), the unshaded colour (DX-UNSHADED). Their names and fragment entries
 * (WGSL).
 */
export const AUX_FACE = 0;
export const AUX_GBUF = 1;
export const AUX_UNSHADED = 2;
/** E-457: the unshaded mask, the quads of the instances that can be unshaded in the stencil, where the unshaded pass draws. */
export const AUX_UNSHADED_MASK = 3;
/**
 * N-266: with pixel depth the unshaded pass is two, as the canvas's colour is: AUX_UNSHADED the solid pixels that are not
 * unshaded (black, writing the depth), this one the soft and the unshaded ones (testing it).
 */
export const AUX_UNSHADED_EDGE = 4;
/**
 * E-378: with pixel depth the G-buffer's one pass is two programs (pixelDepth.js GBUF_SPLIT_*): this one the instances
 * whose depth is their vertices' (early depth on), drawn first; AUX_GBUF the instances whose depth is per pixel.
 */
export const AUX_GBUF_VDEPTH = 5;
/**
 * E-378: the G-buffer's one program with pixel depth as N-274 made it (every fragment writes its depth), for the frames
 * where the two programs do not pay (_gbufSplitPays).
 */
export const AUX_GBUF_WHOLE = 6;
const AUX_NAMES = ['face', 'gbuf', 'unshaded', 'unshadedMask', 'unshadedEdge', 'gbufVdepth', 'gbufWhole'];
const AUX_ENTRIES = [
  'mainFragFace', 'mainFragGbuf', 'mainFragUnshaded', 'mainFragUnshadedMask', 'mainFragUnshadedEdge', 'mainFragGbuf',
  'mainFragGbuf',
];
/**
 * E-378: the G-buffer's two programs pay where the instances are few for the target's pixels: the second program costs a
 * vertex pass over every instance, the vertex-depth one saves fill (no fragment depth, early depth). On from this many
 * target texels an instance (the pass's texels over the frame's instances), off again under GBUF_SPLIT_OFF_PIXELS. Set
 * from three scenes on the GTX 1650 and the Radeon (Vega): houseLightScene (about 11 700: the pass -35 % and -17 %) pays,
 * Predator at crowd 2.5 (15) and the barrio (44) do not (+5 to +15 %).
 */
const GBUF_SPLIT_ON_PIXELS = 1024;
const GBUF_SPLIT_OFF_PIXELS = 768;
/**
 * E-457: the unshaded pass's stencil between its meshes (renderStep.js): the stencil mode, its reference and the colour mask
 * for the meshes after it. The mask is not popped: the target's next render clears the stencil, and the last step turns the
 * test off.
 */
const unshadedStencilStep = (mode, reference, colorMask) =>
  stencilStep('weed-unshaded-stencil', mode, reference, colorMask, true);

/** E-448: what the opaque mesh draws: a split frame's rows (its poses copied each frame), a by-row keyed frame's. */
const OPAQUE_KIND_POSE = 0;
const OPAQUE_KIND_KEYED_ROWS = 1;
/** E-448: frames a batch skips building its opaque rows after a frame where the pass did not pay (a quarter second). */
const OPAQUE_RECHECK_FRAMES = 15;

/**
 * DX-ONEPATH: what a scattered record costs, in rows of its table rewritten densely. A keyed frame's changes reach the GPU
 * as records it scatters (a statics update, a texture update, a quad of poses: a draw of an instance each into the
 * texture on WebGL, a thread each on WebGPU) or as one contiguous upload of the table's rows they span (texSubImage2D on
 * WebGL, writeBuffer on WebGPU: a statics row a key, 48 bytes, or a quad of poses, 64), whichever costs less: the frame
 * goes dense once records x KEYED_SCATTER_COST reach the rows the upload would span. 8 from what the costs give: a dense
 * row is its bytes at upload speed (2 to 3 ns on the GPU at 20 GB/s), a scattered record an instance of a tiny instanced
 * draw (some 20 ns: the churn case's 75 000 statics updates cost the GPU 18 to 32 % of a 6 ms frame, R-2220) plus a
 * record's bytes, a fourth (a pose quad's) to a third (a statics row's) more than the row's. One constant for the statics
 * and the poses, to be tuned by measurement.
 */
export const KEYED_SCATTER_COST = 8;

/**
 * DX-ONEPATH: the fewest records a keyed frame lists before its statics must go up densely, whatever span the dense frame
 * before it had (a churn of tens of thousands of statics a frame lists an eighth of its span; a frame of a few changes
 * after a small dense one lists them all).
 */
const KEYED_RECORDS_FLOOR = 4096;

/**
 * DX-ONEPATH step 2: a keyed frame this batch cannot draw (a miss, a declined pack) keeps the frame before on screen and
 * asks pre-render for a frame with every row marked (the keyed header's DRAWN 0). When that frame cannot be drawn either,
 * the batch keeps its frames for KEYED_ASK_WAIT_MIN frames before it asks again, twice as many after another such
 * answer, up to KEYED_ASK_WAIT_MAX (pre-render goes back to its marks since the last frame drawn meanwhile): never a
 * request a frame for good.
 */
export const KEYED_ASK_WAIT_MIN = 60;
export const KEYED_ASK_WAIT_MAX = 3840;

const EMPTY_UPLOAD_OPTS = Object.freeze({
  space: BATCH_SPACE.WORLD,
  zoom: 1,
  cameraX: 0,
  cameraY: 0,
  resolution: 1,
  depthMode: BATCH_DEPTH.INDEX,
  depthDenom: 0,
  worldHeight: 1,
  sortKey: null,
  texLut: null,
  texLutCount: 0,
  textures: null,
  type: null,
  includeType: -1,
  excludeType0: -1,
  excludeType1: -1,
  indices: null,
  indexCount: 0,
});

// E-387: the G-buffer columns a keyed pack has not been handed (setGbufColumns): none.
const NO_GBUF_U8 = new Uint8Array(0);
const NO_GBUF_I16 = new Int16Array(0);

/**
 * Per-textureId LUT: origW, origH, u0, v0, u1, v1, trimX, trimY, trimW, trimH, and the frame's base (frameBase.js
 * lutBaseFloats: where it stands, read by the shadow passes only).
 */
export const TEX_LUT_FLOATS = 12;
/** RGBA32F texels per textureId in the LUT (12 floats). */
export const TEX_LUT_RGBA_WIDTH = 3;
/**
 * N-111. The LUT's most rows: WebGL 2's promised MAX_TEXTURE_SIZE, so the texture uploads on every GPU (SwiftShader's
 * limit is 8 192, a phone's often 4 096). Past it each row holds several textureIds; the shaders read
 * textureSize(uTexLut).x / TEX_LUT_RGBA_WIDTH of them a row.
 */
export const TEX_LUT_MAX_ROWS = 2048;

/**
 * N-111. The LUT texture for `count` textureIds: `perRow` of them a row (1 until count passes `maxRows`), `width` texels
 * (TEX_LUT_RGBA_WIDTH each, then H-EDGE's flags texel: frameBase.js TEX_LUT_SOFT_OR_GLOW, and N-418's additive one where a
 * frame is: lutFlagTexels) and `height` rows. textureId t is at texel (TEX_LUT_RGBA_WIDTH * (t % perRow), t / perRow), its
 * row's flags at (TEX_LUT_RGBA_WIDTH * perRow, t / perRow), its additive flags one texel on.
 * @param {number} count
 * @param {number} [maxRows]
 * @param {number} [flags] the flags texels a row (1, or 2 with the additive one)
 * @returns {{ perRow: number, width: number, height: number }}
 */
export function textureLutLayout(count, maxRows = TEX_LUT_MAX_ROWS, flags = 1) {
  const n = Math.max(1, count | 0);
  const perRow = Math.ceil(n / maxRows);
  const width = perRow * TEX_LUT_RGBA_WIDTH + flags;
  if (width > maxRows) {
    throw new Error(
      `WeedJS: the atlas has ${n} frames; its texture table holds at most ${Math.floor((maxRows - 1) / TEX_LUT_RGBA_WIDTH) * maxRows} (${maxRows} x ${maxRows} texels)`
    );
  }
  return { perRow, width, height: Math.ceil(n / perRow) };
}

function writeLutSlot(lut, base, tex) {
  if (typeof tex.updateUvs === 'function') tex.updateUvs();
  const orig = tex.orig;
  const origW = (orig && orig.width) || tex.width || 0;
  const origH = (orig && orig.height) || tex.height || 0;
  const uvs = tex.uvs;
  const trim = tex.trim;
  // Guard: Pixi sometimes leaves raw frame pixels in uvs before source size is known
  const srcW = tex.source?.width || tex.frame?.width || 1;
  const srcH = tex.source?.height || tex.frame?.height || 1;
  let u0 = uvs.x0;
  let v0 = uvs.y0;
  let u1 = uvs.x2;
  let v1 = uvs.y2;
  if (u1 > 1.5 || v1 > 1.5 || u0 > 1.5 || v0 > 1.5) {
    u0 = uvs.x0 / srcW;
    v0 = uvs.y0 / srcH;
    u1 = uvs.x2 / srcW;
    v1 = uvs.y2 / srcH;
  }
  lut[base] = origW;
  lut[base + 1] = origH;
  lut[base + 2] = u0;
  lut[base + 3] = v0;
  lut[base + 4] = u1;
  lut[base + 5] = v1;
  if (trim) {
    lut[base + 6] = trim.x;
    lut[base + 7] = trim.y;
    lut[base + 8] = trim.width;
    lut[base + 9] = trim.height;
  } else {
    lut[base + 6] = 0;
    lut[base + 7] = 0;
    lut[base + 8] = origW;
    lut[base + 9] = origH;
  }
  // DX-SHADOW3D: where the frame stands (set by the Pixi worker from the atlas's json), else [0, 0].
  lutBaseFloats(tex.weedBase, lut, base + 10, tex.weedArtFloor);
  // DX-SHADOW3D: a render's footprint row (the Pixi worker's footprint texture), + 1, in its base's spare float, negative
  // for a render that casts its card for the sun (frameBase.js lutBaseFloats), the art floor's code kept in the fraction.
  if (tex.weedFootSlot >= 0 && lut[base + 10] < 0) {
    const y = lut[base + 11];
    const fraction = y === -0.5 ? 0 : Math.abs(y);
    lut[base + 11] = (y < 0 ? -1 : 1) * (tex.weedFootSlot + 1 + fraction);
  }
}

/** E-448: a texture's frame's solid texels (alpha 255: its json base's `solidTexels`), 0 when its scan did not count them. */
function frameSolid(tex) {
  const n = tex && tex.weedBase ? tex.weedBase.solidTexels : undefined;
  return typeof n === 'number' && n > 0 ? n : 0;
}

/**
 * E-576: a texture's frame's largest solid rectangle (its json base's `solidRect`, frameBase.js frameSolidRect: texels
 * from the frame's corner) into `out` at `at` in the frame's 0..1, and its area past the inner draw's half-texel insets
 * (opaquePass.js opaqueInnerWgsl), in texels; 0 (and `out` left at 0) without one, or with one that does not fit the frame
 * as the atlas packed it (its table's UVs span the frame's rectangle unturned).
 * @param {object} tex
 * @param {Float32Array} out
 * @param {number} at
 * @returns {number}
 */
function frameSolidRectInto(tex, out, at) {
  const r = tex && tex.weedBase ? tex.weedBase.solidRect : undefined;
  if (!Array.isArray(r) || r.length !== 4 || tex.rotate) return 0;
  const fw = tex.frame?.width || 0;
  const fh = tex.frame?.height || 0;
  const x = +r[0];
  const y = +r[1];
  const w = +r[2];
  const h = +r[3];
  if (!(fw > 0 && fh > 0 && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= fw && y + h <= fh)) return 0;
  out[at] = x / fw;
  out[at + 1] = y / fh;
  out[at + 2] = w / fw;
  out[at + 3] = h / fh;
  return (w - 1) * (h - 1);
}

/** H-EDGE: what a texture's frame's texels hold (frameBase.js FRAME_*: its json base's `texels`, else FRAME_UNSCANNED). */
function frameTexels(tex) {
  const t = tex && tex.weedBase ? tex.weedBase.texels : undefined;
  return typeof t === 'number' ? t & 255 : FRAME_UNSCANNED;
}

/**
 * H-EDGE: a CPU LUT's frames' texels (frameBase.js FRAME_*), a byte a slot, for the LUTs buildTextureLut made: kept beside
 * the LUT, so it stays TEX_LUT_FLOATS a textureId for every reader (sunShadowMap.js compactColumnRows bounds its ids by
 * its length). packTextureLutRgba puts their soft-or-glow bit in each row's flags texel; textureLutTexels reads them.
 */
const LUT_TEXELS = new WeakMap();
/** E-448: a CPU LUT's frames' solid texels, beside it as its texels are (textureLutSolid). */
const LUT_SOLID = new WeakMap();
/** E-576: a CPU LUT's frames' solid rectangles and their areas, beside it as its texels are (textureLutSolidRects). */
const LUT_RECTS = new WeakMap();

/**
 * H-EDGE: what each textureId's frame's texels hold (frameBase.js FRAME_SOFT, FRAME_HALF, FRAME_GLOW, FRAME_UNSCANNED), a
 * byte a textureId, for a LUT buildTextureLut made; null for any other.
 * @param {Float32Array} lut
 * @returns {Uint8Array|null}
 */
export function textureLutTexels(lut) {
  return (lut && LUT_TEXELS.get(lut)) || null;
}

/**
 * E-448: each textureId's frame's solid texels (alpha 255; 0 where its scan did not count them), for a LUT
 * buildTextureLut made; null for any other.
 * @param {Float32Array} lut
 * @returns {Float32Array|null}
 */
export function textureLutSolid(lut) {
  return (lut && LUT_SOLID.get(lut)) || null;
}

/**
 * E-576: each textureId's frame's largest solid rectangle (OPAQUE_RECT_FLOATS a textureId, in its frame's 0..1; zeros
 * without one) and its area past the inner draw's insets (texels; frameSolidRectInto), for a LUT buildTextureLut made;
 * null for any other.
 * @param {Float32Array} lut
 * @returns {{ rects: Float32Array, area: Float32Array }|null}
 */
export function textureLutSolidRects(lut) {
  return (lut && LUT_RECTS.get(lut)) || null;
}

/** The CPU LUT of `flatTextures`: TEX_LUT_FLOATS a textureId, one slot at least; H-EDGE's texels beside it (textureLutTexels). */
export function buildTextureLut(flatTextures, fallbackTexture) {
  const n = flatTextures?.length || 0;
  const lut = new Float32Array(Math.max(1, n) * TEX_LUT_FLOATS);
  const texels = new Uint8Array(Math.max(1, n)).fill(FRAME_UNSCANNED);
  const solid = new Float32Array(Math.max(1, n));
  const rects = new Float32Array(Math.max(1, n) * OPAQUE_RECT_FLOATS);
  const rectArea = new Float32Array(Math.max(1, n));
  const fb = fallbackTexture || Texture.WHITE;
  for (let i = 0; i < n; i++) {
    const tex = flatTextures[i];
    if (!tex) {
      console.warn(
        `[InstancedSpriteBatch] flatTextures[${i}] missing; LUT slot falls back to WHITE`
      );
      writeLutSlot(lut, i * TEX_LUT_FLOATS, fb);
    } else {
      writeLutSlot(lut, i * TEX_LUT_FLOATS, tex);
      texels[i] = frameTexels(tex);
      solid[i] = frameSolid(tex);
      rectArea[i] = frameSolidRectInto(tex, rects, i * OPAQUE_RECT_FLOATS);
    }
  }
  if (n === 0) {
    console.warn('[InstancedSpriteBatch] flatTextures empty; LUT falls back to WHITE');
    writeLutSlot(lut, 0, fb);
  }
  LUT_TEXELS.set(lut, texels);
  LUT_SOLID.set(lut, solid);
  LUT_RECTS.set(lut, { rects, area: rectArea });
  return lut;
}

/**
 * N-418: the flags texels a row of the texture table holds: 1, or 2 when a frame is additive (`additive`: a flag a
 * textureId), the second holding those frames' bits as the first holds the soft-or-glow ones. The sprite vertex shader reads
 * it where the table is that wide, and sends such a frame's alpha negative: its colour is added (alpha 0 out).
 * @param {Uint8Array|null} additive
 * @returns {number}
 */
export function lutFlagTexels(additive) {
  return additive !== null && additive !== undefined && additive.includes(1) ? 2 : 1;
}

/**
 * Pack CPU LUT (12 floats/id) into the RGBA32F texture of textureLutLayout(count, maxRows, lutFlagTexels(additive)) for
 * vertex texelFetch. The slots past `count` in the last row stay 0 (a zero size). H-EDGE: each row's flags texel holds its
 * frames' soft-or-glow bits (frameBase.js TEX_LUT_SOFT_OR_GLOW, TEX_LUT_FLAG_BITS a channel), set for every frame of a LUT
 * that has no texels (textureLutTexels); N-418: the next one, where there is one, the additive frames' bits.
 * @param {Uint8Array|null} [additive] a flag a textureId: the frames whose colour is added
 */
export function packTextureLutRgba(lut, count, maxRows = TEX_LUT_MAX_ROWS, additive = null) {
  const n = Math.max(1, count | 0);
  const flags = lutFlagTexels(additive);
  const { perRow, width, height } = textureLutLayout(n, maxRows, flags);
  const out = new Float32Array(width * height * 4);
  const srcN = lut ? (lut.length / TEX_LUT_FLOATS) | 0 : 0;
  const texels = textureLutTexels(lut);
  for (let i = 0; i < n; i++) {
    const row = (i / perRow) | 0;
    const slot = i % perRow;
    const dst = (row * width + slot * TEX_LUT_RGBA_WIDTH) * 4;
    if (slot < TEX_LUT_FLAGS_PER_ROW && (texels === null || i >= texels.length || (texels[i] & TEX_LUT_SOFT_OR_GLOW) !== 0)) {
      out[(row * width + perRow * TEX_LUT_RGBA_WIDTH) * 4 + ((slot / TEX_LUT_FLAG_BITS) | 0)] += 2 ** (slot % TEX_LUT_FLAG_BITS);
    }
    if (flags > 1 && slot < TEX_LUT_FLAGS_PER_ROW && i < additive.length && additive[i] === 1) {
      out[(row * width + perRow * TEX_LUT_RGBA_WIDTH + 1) * 4 + ((slot / TEX_LUT_FLAG_BITS) | 0)] += 2 ** (slot % TEX_LUT_FLAG_BITS);
    }
    if (i < srcN) {
      const s = i * TEX_LUT_FLOATS;
      out[dst] = lut[s];
      out[dst + 1] = lut[s + 1];
      out[dst + 2] = lut[s + 2];
      out[dst + 3] = lut[s + 3];
      out[dst + 4] = lut[s + 4];
      out[dst + 5] = lut[s + 5];
      out[dst + 6] = lut[s + 6];
      out[dst + 7] = lut[s + 7];
      out[dst + 8] = lut[s + 8];
      out[dst + 9] = lut[s + 9];
      out[dst + 10] = lut[s + 10];
      out[dst + 11] = lut[s + 11];
    }
  }
  return out;
}

/** A one-texture LUT for a batch made before the atlas has one, a source per backend (made once each). */
const _dummyLut = { gpu: null, gl: null };
export function dummyLutSource(useWebGpu) {
  const key = useWebGpu ? 'gpu' : 'gl';
  if (_dummyLut[key]) return _dummyLut[key];
  const source = TextureSource.from({
    resource: packTextureLutRgba(null, 1),
    width: textureLutLayout(1).width,
    height: 1,
    format: 'rgba32float',
    scaleMode: 'nearest',
    addressMode: 'clamp-to-edge',
    autoGenerateMipmaps: false,
  });
  source.uploadMethodId = useWebGpu ? 'external' : 'unknown';
  _dummyLut[key] = source;
  return source;
}

export class InstancedSpriteBatch {
  /**
   * @param {object} opts
   * @param {number} opts.capacity
   * @param {string} opts.label
   * @param {import('../vendor/pixi.min.js').TextureSource} opts.atlasSource
   * @param {boolean} [opts.depthTest=true]
   * @param {boolean} [opts.depthMask=true]
   * @param {boolean} [opts.premultiplyAlpha=true] - true → normal PMA out; false → additive (glows)
   * @param {string} [opts.blendMode='normal'] - Pixi State blend mode
   * @param {boolean} [opts.useWebGpu=true] - compile GpuProgram vs GlProgram
   * @param {object} opts.shaders - fetched engine sources (`sprite` or spriteVert/frag*)
   * @param {object|null} [opts.statics] - E-162, a split batch: what it keeps indexed frames' statics in, with which it
   *   also commits them (commitIndexed). WebGL: Pixi's RGBA32UI texture helper (`maxSize`, `make`, `upload`:
   *   pixiWorker._gpuRecordTexture); WebGPU: `{ maxStorageBytes }`, the device's storage binding size. DX-ONEPATH: a by-row
   *   keyed batch's changed poses go through `scatterPoses(source, records, count, block)`, and the texture rows of the
   *   poses and the statics a keyed batch rewrites densely through `upload` (WebGL) or `writeRange(source, data,
   *   byteOffset, bytes)` (WebGPU)
   * @param {boolean} [opts.posesByRow=false] - E-201: a keyed batch's frames drawn by queue row: each instance carries its
   *   queue row, the programs fetch its pose from the queue's own pose columns, uploaded whole (the statics helper's
   *   `make` and `upload` into a texture on WebGL; E-567, on WebGPU its `writeBlocks` into a storage buffer within
   *   `maxStorageBytes`)
   * @param {object|null} [opts.keyed] - E-177, a split batch with `statics` whose helper scatters (`scatter`) and that
   *   packs through the kernel: the render-queue memory's keyed regions (renderQueueMemory.js pixiKey*: `keyBase`,
   *   `keyRows`, `updatesByte`, `headerByte`; E-492: `heldByte`, the words the texture holds, keyRows keys; E-193:
   *   `marksByte` and `markRows`, the pack's marks, a bit a queue row), so its
   *   frames go keyed: the poses and the slot pairs in draw order, the sprites' statics by entity in the texture, sent
   *   when the emit marked them changed and the texture does not hold them already. Each upload then needs the
   *   queue's frame number and buffer (`keyedFrame`, `keyedBuffer`, set by the caller). E-191: `shadowByte` (-1 for none),
   *   the shadow stream's region, which enableKeyedShadows turns on for the sun's pass over these instances. DX-ONEPATH:
   *   `extraByte`, the pack's further results (the instance stream changed, the keys it sent); `posesByte`, `posesBlock`,
   *   `poseRecordsByte` and `poseRecordCap`, the poses a by-row batch's GPU holds and the pose diff's records
   *   (renderQueueMemory.js pixiKeyPoses, pixiKeyPoseRecords), without which every row's pose goes up every frame
   * @param {object|null} [opts.opaquePass] - E-448 (opaquePass.js): the instances whose frames are binary drawn first,
   *   nearest first, unblended, writing depth (opaqueHost, which the caller puts right before the batch's own mesh), and
   *   the batch's own mesh testing it: on WebGL the record texture helper its pose texture is made with and copied into
   *   (pixiWorker._gpuRecordTexture: `make`, `fromBuffer`), on WebGPU (E-569) `{ maxStorageBytes, depthPast }`, the device's
   *   storage binding size, which the pose and slot streams it reads as storage must fit, and (E-578) the inner draw's depth
   *   past its row's for the canvas's depth format (opaqueInnerWgsl; OPAQUE_INNER_DEPTH_PAST without it); null: none. Only a split batch with
   *   normal premultiplied blending, without pixel depth or G-buffer words, takes it (opaqueOn), on its split frames and
   *   its keyed frames (drawn by queue row on WebGL, by their pose stream on WebGPU), not its indexed ones; its target
   *   needs a depth buffer
   * @param {boolean} [opts.depthFaces=false] - DX-FACEDEPTH: with pixel depth, the depth programs read faces from the start
   *   (setDepthFaces)
   * @param {import('../vendor/pixi.min.js').TextureSource|null} [opts.mapsTable] - E-496: the maps table (mapsTable.js),
   *   each frame's window in the twin page, which every program that reads the twin page reads (pixel depth, the passes
   *   for the light); setMapsTable changes it
   * @param {boolean} [opts.heightFrames=true] - E-500: whether some frame of the maps table has heights (setHeightFrames)
   * @param {boolean} [opts.stencilMark=false] - N-299 (lightEdges.js): where the entities write no depth, they mark the
   *   target's stencil in a draw of their own (markHost, which the caller puts after the batch's mesh): the same instances
   *   and vertex shaders, the colour off, the solid texels marked 'always, replace with 1'; a premultiplied batch without
   *   pixel depth only (stencilMarkOn)
   * @param {boolean} [opts.floorMark=false] - N-482 (lightEdges.js, pixelDepth.js FLOOR_MARK_BIAS): with pixel depth and the
   *   words, the rows lit as the floor (a decoration or particle with no face and no maps) mark the stencil as the floor's
   *   where they are the pixel on the canvas, in the same draw of their own (markHost, depth tested), so the light's edges
   *   light them as the floor; a premultiplied batch with pixel depth from the start only (floorMarkOn)
   * @param {object|null} [opts.keyShare] - DX-ONEPATH step 2: a keyed batch that draws another queue's rows (a custom
   *   layer's, the additive glows') against `owner`'s statics, a keyed batch made before it: the same table and texture
   *   (bound as its atlas is), the same held words and pack scratch (Pixi packs one batch at a time), the owner's keyed
   *   header (its DRAWN and SINCE: one pre-render frame feeds every queue). Its rows' keys are the entities' (one key, one
   *   statics row, whichever queue holds it this frame); its keyless rows take `keyBase` plus their draw slot, a range of
   *   the table of their own, or with `tail` the end of the owner's slot range (the glows: the entities' queue rows that
   *   the owner's list leaves out). `poses`: a by-row batch reads the owner's pose texture (the same queue's rows) and
   *   uploads none of its own. `sendAll`: the owner's frames are pre-render's (packGpuSprites 'preRender'), whose pack
   *   keeps no held words, so this one sends every marked and keyless row too. `gbufFlags`, `gbufSelf`: the columns the
   *   owner's statics take each slot's G-buffer word from (null: none), so a key's statics are the same bytes from every
   *   batch. Needs `split`, `statics` (the owner's helper), `gpuPack` and `data` in the render-queue memory; no options of
   *   the owner's alone (pixel depth, G-buffer words, the opaque pass)
   */
  constructor({
    capacity,
    label,
    atlasSource,
    depthTest = true,
    depthMask = true,
    premultiplyAlpha = true,
    blendMode = 'normal',
    lutSource = null,
    useWebGpu = true,
    shaders = null,
    shadowCast = false,
    data = null,
    gpuPack = null,
    split = false,
    arena = null,
    statics = null,
    keyed = null,
    posesByRow = false,
    pixelDepth = null,
    gbuf = false,
    opaquePass = null,
    mapsTable = null,
    animClips = null,
    animClock = null,
    depthFaces = false,
    heightFrames = true,
    stencilMark = false,
    floorMark = false,
    keyShare = null,
  }) {
    this.capacity = Math.max(1, capacity | 0);
    // N-299: whether the batch marks the stencil (the option, for a premultiplied batch without pixel depth).
    this.stencilMarkOn = stencilMark === true && premultiplyAlpha !== false && !(pixelDepth && pixelDepth.maps) && !shadowCast;
    // N-482: whether its rows lit as the floor mark the stencil (the option, for a premultiplied batch with pixel depth and
    // the words). The mark's programs, mesh and host are N-299's (markHost), the depth tested.
    this.floorMarkOn = floorMark === true && premultiplyAlpha !== false && !!(pixelDepth && pixelDepth.maps) && gbuf === true
      && !shadowCast && !this.stencilMarkOn;
    this._vertexUsage = BufferUsage.VERTEX | BufferUsage.COPY_DST;
    this.shadowCast = !!shadowCast;
    this.split = !!split && !this.shadowCast;
    // DX-GBUF (plan §6.4): each instance's G-buffer words (gbufWord.js), GPU_GBUF_FLOATS a sprite in a stream of their own
    // that every geometry the batch draws carries (aInstGbuf), uploaded after each frame's rows (commitGbuf). The G-buffer
    // pass reads them. Off, the batch's geometries and programs are as they always were.
    this.gbuf = !!gbuf && !this.shadowCast;
    this._gbufData = new Float32Array(this.gbuf ? this.capacity * GPU_GBUF_FLOATS : 0);
    // The instances whose words the CPU copy holds as zeros (commitGbuf with none), so a run of frames without words
    // uploads its zeros once.
    this._gbufZeros = 0;
    // E-387: whether the last upload's keyed pack wrote this frame's words (packedGbuf), from setGbufColumns' columns.
    this.gbufPacked = false;
    // E-455 step 3: whether it put them in the slots' statics instead (a keyed frame without bands), and the instances
    // whose words the CPU copy holds as GBUF_STATICS_MARK (commitGbufFromStatics), so a run of such frames uploads none.
    this.gbufInStatics = false;
    this._gbufMarked = 0;
    // E-455: the batch's drawn frames (each _finishUpload, so every pack that writes its shared rows counts), the one whose
    // commit took the keyed pack's words (-1: none; the frame after compares with them in place), the CPU copy's count at
    // the last commit, its generation (one more each time it changes), and each ring slot's: the generation its buffer
    // holds and how many instances' words it holds of it.
    this._drawSerial = 0;
    this._gbufPackedSerial = -1;
    this._gbufCount = 0;
    this._gbufGen = 1;
    this._ringGbufGen = new Int32Array(2);
    this._ringGbufCount = new Int32Array(2);
    // The ring slot the last upload drew from: its gbuf buffer is the one this frame's words go to.
    this._lastRing = 0;
    // E-162: a split batch given `statics` also takes indexed frames: the poses, a slot stream (each instance's statics
    // row and depth) and every queue row's statics in row order, in a texture (WebGL) or a storage buffer (WebGPU).
    this.indexed = this.split && statics !== null;
    // DX-ONEPATH step 2: the keyed batch whose statics this one shares (keyShare), or null; its keyed regions are the
    // owner's but for the key base of its keyless rows (no pose regions: a follower diffs no poses of its own).
    const keyOwner = keyShare !== null && keyShare.owner instanceof InstancedSpriteBatch && keyShare.owner.keyed
      && keyShare.owner._keyOwner === null && this.indexed ? keyShare.owner : null;
    this._keyOwner = keyOwner;
    this._keyTail = keyOwner !== null && keyShare.tail === true;
    this._keySendAll = keyOwner !== null && keyShare.sendAll === true;
    this._keyShareMissWarned = false;
    if (keyOwner !== null) {
      keyed = { ...keyOwner._keyedRegions, keyBase: this._keyTail ? keyOwner._keyedPack.keyBase : keyShare.keyBase | 0,
        posesByte: -1, posesBlock: 0, poseRecordsByte: -1, poseRecordCap: 0 };
    }
    // The keyed regions it was made with (a follower's are taken from them), and the queue frame whose poses its pose
    // texture or buffer holds (0: none yet; a follower that reads them checks it).
    this._keyedRegions = keyed;
    this._posesFrame = 0;
    this._floats = this.split ? SPLIT_POSE_FLOATS : INSTANCED_SPRITE_FLOATS;
    if (this.shadowCast) this._floats += 7;
    this._strideBytes = this._floats * 4;
    // W30: in a private memory (sharedCopy.createPrivateArena) when Pixi passes one, so the copies out of the
    // render-queue memory run as memory.copy (copyIn); else arrays of the batch's own. E-448: a split batch that
    // may draw the opaque pass copies its pose buffer into a texture in whole texture rows (opaquePass.js), so its data
    // reaches the last one (WebGL; WebGPU reads the buffer itself).
    const dataFloats = Math.max(this.capacity * this._floats, opaquePass !== null && this.split && !useWebGpu
      ? opaquePoseTextureRows(this.capacity, this._floats) * OPAQUE_POSE_TEXELS * 4
      : 0);
    this.data = (arena && arena.f32(dataFloats)) || new Float32Array(dataFloats);
    // Its bits, over the same words: in the arena, from the array's own place in it, not from the arena's start (so is
    // staticDataU32).
    this.dataU32 = new Uint32Array(this.data.buffer, this.data.byteOffset, this.data.length);
    // W9d: a plain sprite batch may pack through gpuPack.wasm (`gpuPack`, gpuPackClient.bindGpuPack) into rows
    // of the render-queue memory (`data`); they are copied into `this.data` before the upload, as
    // _commitPackedBatch copies pre-render's. Uploading from the shared rows themselves made every other
    // worker slower in Predator (E-123: physics +9.5 %, spatial +6.3 %, 4/4). A split batch packs the same
    // region as its two streams, the poses first.
    const shared = !this.shadowCast && data instanceof Float32Array && data.length >= this.capacity * INSTANCED_SPRITE_FLOATS ? data : null;
    this._sharedRows = shared || new Float32Array(0);
    this._gpuPack = shared && gpuPack ? gpuPack : null;
    this._sharedPose = shared && this.split ? shared.subarray(0, this.capacity * SPLIT_POSE_FLOATS) : new Float32Array(0);
    this._sharedStatic = shared && this.split
      ? new Float32Array(shared.buffer, shared.byteOffset + this.capacity * SPLIT_POSE_FLOATS * 4, this.capacity * POSE_STATIC_FLOATS)
      : new Float32Array(0);
    // The static stream (E-82): its CPU copy, the key of what it holds, and the version each ring
    // slot's GPU copy holds (-1: none).
    this.staticData = (this.split && arena && arena.f32(this.capacity * POSE_STATIC_FLOATS))
      || new Float32Array(this.split ? this.capacity * POSE_STATIC_FLOATS : 0);
    this.staticDataU32 = new Uint32Array(this.staticData.buffer, this.staticData.byteOffset, this.staticData.length);
    // W30: the arena's copy, the shared buffer it copies from and the arena's own (null: TypedArray.set).
    this._copy = arena ? arena.copy : null;
    this._copySource = arena ? arena.source : null;
    this._arenaBuffer = arena ? arena.buffer : null;
    this._staticVersion = 0;
    this._slotStaticVersion = [-1, -1];
    this._stGen = 0;
    this._stRows = -1;
    this._stScale = NaN;
    this._stFilter = -1;
    // E-162: the slot stream's CPU copy, the statics rows' (whole texture rows), and the generation and rows the
    // statics texture holds (_ixRows -1: nothing yet).
    const slotFloats = this.indexed ? this.capacity * GPU_INDEXED_SLOT_FLOATS : 0;
    // E-177: a keyed batch's statics texture holds a row for every key: the scene's entities, then a slot per row.
    this.keyed = this.indexed && keyed !== null && (keyed.keyRows | 0) > 0 && this._gpuPack !== null
      && typeof statics.scatter === 'function' && keyed.headerByte >= 0;
    // E-201: a keyed batch drawn by queue row: each instance carries its queue row, and the keyed programs fetch its pose
    // from uPoses, the queue's own pose columns (x, y, rotC, rotS: four blocks of _poseBlock floats; their bits in an
    // RGBA32UI texture through the statics helper on WebGL; E-567, on WebGPU a storage buffer the helper writes block by
    // block), instead of a pose stream gathered in the painter's order (16 bytes a drawn row read at random, which kept
    // WebGPU's keyed pack at 2.2 ms a call in Predator light3d against WebGL's 1.6).
    this.posesByRow = this.keyed && !!posesByRow && !!this._gpuPack.spritesKeyedRows && (useWebGpu
      ? typeof statics.writeBlocks === 'function' && !!shaders?.sprite
        && statics.maxStorageBytes >= poseBlockFloats(this.capacity) * 16
      : typeof statics.make === 'function' && typeof statics.upload === 'function' && !!shaders?.spriteVert);
    this._poseBlock = this.posesByRow ? poseBlockFloats(this.capacity) : 0;
    this._poseTexRows = this._poseBlock / POSE_ROW_FLOATS;
    // DX-ONEPATH step 2: a follower that reads its owner's pose texture or buffer (keyShare.poses: the same queue, the same
    // block), and so keeps none of its own.
    this._keyPosesShared = keyOwner !== null && keyShare.poses === true && this.posesByRow && keyOwner.posesByRow
      && keyOwner._poseBlock === this._poseBlock;
    // E-448: whether the batch takes the opaque pass (opaqueOn once made): a split batch with normal premultiplied
    // blending, without pixel depth or G-buffer words, given the pass's helper. On WebGL that is the record texture helper
    // its pose texture is made with; on WebGPU (E-569) the device's storage binding size, which its pose stream and, keyed,
    // its slot stream (read as storage there) must fit.
    this._opWanted = opaquePass !== null && this.split && !!premultiplyAlpha && (blendMode || 'normal') === 'normal'
      && !(pixelDepth && pixelDepth.maps) && !this.gbuf && this.capacity <= OPAQUE_MAX_ROWS
      && (useWebGpu
        ? opaquePass.maxStorageBytes >= this.data.byteLength && opaquePass.maxStorageBytes >= slotFloats * 4
        : typeof opaquePass?.make === 'function' && typeof opaquePass.fromBuffer === 'function');
    // E-578: on WebGPU, the inner draw's depth past its row's (opaquePass.js opaqueInnerWgsl), the helper's for its canvas's
    // depth format (OPAQUE_INNER_DEPTH16_PAST over depth16unorm).
    this._opDepthPast = useWebGpu && opaquePass !== null && opaquePass.depthPast > 0 ? +opaquePass.depthPast : OPAQUE_INNER_DEPTH_PAST;
    // E-569: the streams WebGPU's opaque pass reads as storage (the pose stream; a keyed frame's slots) are made so.
    const storageUsage = this._vertexUsage | BufferUsage.STORAGE;
    this._poseUsage = this._opWanted && useWebGpu ? storageUsage : this._vertexUsage;
    this._slotUsage = this._opWanted && useWebGpu && this.keyed ? storageUsage : this._vertexUsage;
    // In the arena when Pixi passes one (copyIn then runs as memory.copy), a fixed view per block. None for a follower
    // that reads its owner's.
    const poseFloats = this._keyPosesShared ? 0 : this._poseBlock * 4;
    this._poseRows = (poseFloats > 0 && arena && arena.f32(poseFloats)) || new Float32Array(poseFloats);
    this._poseRowsU32 = new Uint32Array(this._poseRows.buffer, this._poseRows.byteOffset, poseFloats);
    this._poseRowBlocks = [0, 1, 2, 3].map((b) => this._poseRows.subarray(b * this._poseBlock, (b + 1) * this._poseBlock));
    this._poseSource = null;
    // DX-ONEPATH step 2: a follower keeps no statics of its own (its owner's texture, held words and dense copy).
    const staticRows = this.indexed && keyOwner === null
      ? Math.max(gpuIndexedStaticRows(this.capacity), this.keyed ? keyed.keyRows | 0 : 0)
      : 0;
    const staticFloats = staticRows * GPU_INDEXED_STATIC_FLOATS;
    this._slotData = (this.indexed && arena && arena.f32(slotFloats)) || new Float32Array(slotFloats);
    // DX-ONEPATH: a keyed batch's statics (made from its zeros, then scattered into) pass through this copy when a frame
    // rewrites a range of them densely (_commitKeyedStatics): in the arena too.
    this._rowStatics = (this.indexed && arena && arena.f32(staticFloats)) || new Float32Array(staticFloats);
    this._rowStaticsU32 = new Uint32Array(this._rowStatics.buffer, this._rowStatics.byteOffset, staticFloats);
    // E-514: an indexed frame's lists of the statics rows that changed (pre-render's diff, room for a quarter of the rows
    // each), copied out of the render-queue memory (WebGL takes no shared view) for the scatter into the statics.
    this._ixUpdateRows = this.indexed && !this.keyed && typeof statics?.scatter === 'function'
      ? gpuIndexedUpdateRows(this.capacity) : 0;
    const ixWords = this._ixUpdateRows * GPU_KEYED_ROW_WORDS;
    const ixCopy = (ixWords > 0 && arena && arena.f32(ixWords)) || new Float32Array(ixWords);
    this._ixUpdates = new Uint32Array(ixCopy.buffer, ixCopy.byteOffset, ixWords);
    const ixTexWords = this._ixUpdateRows * GPU_KEYED_TEX_WORDS;
    const ixTexCopy = (ixTexWords > 0 && arena && arena.f32(ixTexWords)) || new Float32Array(ixTexWords);
    this._ixTexUpdates = new Uint32Array(ixTexCopy.buffer, ixTexCopy.byteOffset, ixTexWords);
    // Frames whose statics went up as lists, and as every row (a test and a probe read them).
    this._ixScattered = 0;
    this._ixWhole = 0;
    // E-177: the keyed pack's regions (gpuPackClient.packKeyedRowsWasm's `keyed`), the slot pairs it writes over the
    // static stream's half of the shared rows, its updates and their copy, and the resync header.
    const k = this.keyed ? keyed : null;
    const buf = this._sharedStatic.buffer;
    // E-387: a keyed batch's G-buffer words, which its keyed pack writes into the render-queue memory after the slot
    // stream (the static stream's half of the shared rows holds POSE_STATIC_FLOATS a row; a keyed frame writes
    // GPU_INDEXED_SLOT_FLOATS of them) and commitGbuf copies into gbufData.
    const gbufAt = this.capacity * GPU_INDEXED_SLOT_FLOATS;
    // DX-ONEPATH step 2: a follower's too, where its statics take each slot's word (keyShare.gbufFlags), which the pack's
    // block names though the form that puts the words in the statics writes none there.
    const followerGbuf = keyOwner !== null && keyShare.gbufFlags instanceof Uint8Array && keyShare.gbufFlags.length > 0;
    this._sharedGbuf = k && (this.gbuf || followerGbuf)
      ? this._sharedStatic.subarray(gbufAt, gbufAt + this.capacity * GPU_GBUF_FLOATS)
      : new Float32Array(0);
    this._keyedPack = {
      keyBase: k ? k.keyBase | 0 : 0,
      // DX-GPUANIM phase 4: the keys whose rows may carry an animation record (the entities'; 0: none).
      recordKeys: k ? k.recordKeys | 0 : 0,
      updatesByte: k ? k.updatesByte | 0 : 0,
      updates: 0,
      // E-189: the texture updates' byte (0: none, the texture-only rows go up whole) and the last pack's count.
      texUpdatesByte: k && k.texUpdatesByte > 0 ? k.texUpdatesByte | 0 : 0,
      texUpdates: 0,
      // E-492: the words the statics hold, a key's each (keyRows keys; byte 0: none, no keyed frame), which the pack
      // compares each row with: one already there goes up no more.
      heldByte: k && k.heldByte > 0 ? k.heldByte | 0 : 0,
      heldKeys: k && k.heldByte > 0 ? k.keyRows | 0 : 0,
      // E-361: their texture words apart, a key's each (byte 0: in the held words).
      heldTexByte: k && k.heldByte > 0 && k.heldTexByte > 0 ? k.heldTexByte | 0 : 0,
      // E-193: the pack's marks, a bit a queue row of markRows (byte 0: none, no keyed frame), its scratch.
      marksByte: k && k.marksByte > 0 ? k.marksByte | 0 : 0,
      markRows: k && k.marksByte > 0 ? k.markRows | 0 : 0,
      // E-387: the G-buffer words' destination, the columns they come from (setGbufColumns; empty: none) and whether
      // the last pack wrote them.
      gbufOut: this._sharedGbuf,
      gbufFlags: NO_GBUF_U8,
      gbufSelf: NO_GBUF_U8,
      gbufZ: NO_GBUF_I16,
      gbufWritten: false,
      // E-455: whether any slot's words differ from what its place held.
      gbufChanged: true,
      // E-569: the index list the last pack read its rows by (0: none, slot k row k), for the opaque rows after it.
      indexByte: 0,
      // DX-GPUANIM phase 6: whether the frame's pieces column is written (pre-render's ROOTS for its buffer), so the by-row
      // pack expands piece roots, and whether the last pack left a root out (its instances past the capacity).
      pieces: false,
      piecesDropped: false,
      // DX-ONEPATH: where the pack says whether its instance stream changed and which keys it sent (0: it says nothing),
      // and what it said last.
      extraByte: k && k.extraByte > 0 ? k.extraByte | 0 : 0,
      streamChanged: true,
      keyMin: 4294967295,
      keyMax: 0,
      // DX-ONEPATH: the records the pack may list before the frame's statics must go up densely (4294967295: no limit),
      // and how many sends it left out of them.
      recordLimit: 4294967295,
      over: 0,
    };
    // DX-ONEPATH step 2: a follower's statics take each slot's G-buffer word from its owner's columns, never instance words
    // (no bands: the words ride in the statics alone).
    if (followerGbuf) {
      this._keyedPack.gbufFlags = keyShare.gbufFlags;
      this._keyedPack.gbufSelf = keyShare.gbufSelf instanceof Uint8Array ? keyShare.gbufSelf : NO_GBUF_U8;
    }
    // E-492: the statics start at zeros (made from them below), and so do the words the pack takes them to hold. A
    // follower's are its owner's, as they are.
    if (k && keyOwner === null) resetKeyedHeld(buf, this._keyedPack);
    // DX-ONEPATH: and the keyed results with them (no texture row's held words stale).
    if (this._keyedPack.extraByte > 0 && keyOwner === null) {
      new Uint32Array(buf, this._keyedPack.extraByte, keyedExtraWords(this._keyedPack.heldKeys)).fill(0);
    }
    // DX-ONEPATH: the held words as floats, which a dense rewrite of the statics copies out (_commitKeyedStatics); it runs
    // where the pack says which keys it sent and the helper can send a range of the statics (a follower's: its owner's).
    const heldWords = k && keyOwner === null && this._keyedPack.heldByte > 0 ? this._keyedPack.heldKeys * GPU_KEYED_HELD_WORDS : 0;
    this._heldWords = heldWords > 0 ? new Float32Array(buf, this._keyedPack.heldByte, heldWords) : new Float32Array(0);
    this._denseStatics = heldWords > 0 && this._keyedPack.extraByte > 0
      && (useWebGpu ? typeof statics.writeRange === 'function' : typeof statics.upload === 'function');
    // DX-ONEPATH: a by-row batch's poses sent as they change (_commitPoseRows): the poses its pose texture or buffer holds,
    // four blocks as the GPU has them (the render-queue memory's pixiKeyPoses, zeros as the GPU's start), the pose diff's
    // records there and their copy here, and its results. Off (every row's pose up every frame, _uploadPoseRows) without
    // the regions or a helper that scatters them (and, on WebGPU, writes a range).
    const poseRegions = this.posesByRow && k !== null && (k.posesByte | 0) > 0 && (k.posesBlock | 0) === this._poseBlock
      && (k.poseRecordsByte | 0) > 0 && (k.poseRecordCap | 0) > 0 && this._keyedPack.extraByte > 0
      && typeof statics.scatterPoses === 'function' && (!useWebGpu || typeof statics.writeRange === 'function');
    const recordWords = poseRegions ? (k.poseRecordCap | 0) * GPU_KEYED_POSE_RECORD_WORDS : 0;
    this._keyPoses = {
      on: poseRegions,
      heldByte: poseRegions ? k.posesByte | 0 : 0,
      block: poseRegions ? this._poseBlock : 0,
      recordsByte: poseRegions ? k.poseRecordsByte | 0 : 0,
      recordCap: poseRegions ? k.poseRecordCap | 0 : 0,
      outByte: poseRegions ? this._keyedPack.extraByte + GPU_KEYED_EXTRA_POSES_WORD * 4 : 0,
      changed: 0,
      quadMin: 4294967295,
      quadMax: 0,
      written: 0,
    };
    // DX-ONEPATH: the last pose diff found most quads changed (a pan's rows shift): a frame whose stream changed then takes
    // the queue's poses as they are (keyed_pose_take) instead of comparing them.
    this._posesShifted = false;
    // DX-ONEPATH: the records a frame of statics may list, from the last frame that went dense (4294967295: none).
    this._staticsRecordHint = 4294967295;
    this._heldPoses = poseRegions ? new Float32Array(buf, k.posesByte, this._poseBlock * 4) : new Float32Array(0);
    this._heldPoses.fill(0);
    this._sharedPoseRecords = poseRegions ? new Uint32Array(buf, k.poseRecordsByte, recordWords) : new Uint32Array(0);
    const recordCopy = (recordWords > 0 && arena && arena.f32(recordWords)) || new Float32Array(recordWords);
    this._poseRecords = new Uint32Array(recordCopy.buffer, recordCopy.byteOffset, recordWords);
    // DX-ONEPATH: the row stream's version in this.data and each ring slot's (-1: another kind of frame's rows), whether the
    // render-queue memory's rows and slots are the last by-row frame's (the pack compares its new ones with them), and how
    // many that frame drew.
    this._rowsVersion = 0;
    this._ringRowsVersion = new Int32Array([-1, -1]);
    this._keyStreamValid = false;
    this._keyStreamCount = -1;
    // DX-ONEPATH: the queue frames known to hold what the GPU holds now: the last one and a bit for each of the 31 before it
    // (bit 0 that one), so a frame pre-render says is the same as one of them (the keyed header's SAME) is kept whole.
    this._sameLast = 0;
    this._sameMask = 0;
    // The scan count of the last frame packed (a kept frame must have the same).
    this._keyStreamScan = -1;
    // DX-ONEPATH: how the keyed frames went up (tests and probes read them): frames whose stream the GPU held, whose poses
    // it held, scattered or took densely, and whose statics it scattered or took densely.
    this.keyedCounts = {
      streamKept: 0, posesKept: 0, posesScattered: 0, posesDense: 0, staticsScattered: 0, staticsDense: 0, framesKept: 0,
      posesTaken: 0,
      // DX-ONEPATH step 2: frames that kept the frame before on screen (a miss, a declined pack, a frame in flight while an
      // all-marked frame is asked for, a wait between asks), and the all-marked frames asked for.
      framesHeld: 0, allMarkedAsks: 0,
    };
    this._sharedSlots = k ? this._sharedStatic.subarray(0, this.capacity * GPU_INDEXED_SLOT_FLOATS) : new Float32Array(0);
    // E-479: a by-row keyed frame's opaque rows, which the kernel writes where a pose stream would go on (a by-row frame
    // writes one float a slot of it), and room for the frames' tables past the slots and the G-buffer words (E-567: on
    // WebGPU too, whose rows are a draw slot each). E-569: a keyed frame drawn by its pose stream (WebGPU) fills that
    // stream, so its rows (a draw slot each) go past the slots and the G-buffer words, and the tables past them.
    const gpuKeyedOpaque = this._opWanted && useWebGpu && this.keyed && !this.posesByRow;
    const opaqueAt = gbufAt + this.capacity * GPU_GBUF_FLOATS;
    this._sharedOpaque = this.posesByRow
      ? this._sharedPose.subarray(this.capacity, this.capacity * (1 + OPAQUE_KEYED_ROW_FLOATS))
      : gpuKeyedOpaque ? this._sharedStatic.subarray(opaqueAt, opaqueAt + this.capacity * OPAQUE_SLOT_FLOATS) : new Float32Array(0);
    this._sharedTables = this.posesByRow
      ? this._sharedStatic.subarray(opaqueAt)
      : gpuKeyedOpaque ? this._sharedStatic.subarray(opaqueAt + this.capacity * OPAQUE_SLOT_FLOATS) : new Float32Array(0);
    // DX-ONEPATH step 2: room for the updates of the most rows any batch that shares these statics packs (`updateRows`:
    // a custom layer may hold more rows than the entities' queue); a follower's go through its owner's.
    const updateRows = k && keyOwner === null ? Math.max(this.capacity, k.updateRows | 0) : 0;
    const updateWords = updateRows * GPU_KEYED_ROW_WORDS;
    this._sharedUpdates = updateWords > 0 ? new Uint32Array(buf, k.updatesByte, updateWords) : new Uint32Array(0);
    const updateCopy = (updateWords > 0 && arena && arena.f32(updateWords)) || new Float32Array(updateWords);
    this._keyUpdates = new Uint32Array(updateCopy.buffer, updateCopy.byteOffset, updateWords);
    this._keyUpdatesF = new Float32Array(updateCopy.buffer, updateCopy.byteOffset, updateWords);
    // E-189: the texture updates, in the render-queue memory and their copy (WebGL takes no shared view).
    const texWords = this._keyedPack.texUpdatesByte > 0 ? updateRows * GPU_KEYED_TEX_WORDS : 0;
    this._sharedTexUpdates = texWords > 0 ? new Uint32Array(buf, this._keyedPack.texUpdatesByte, texWords) : new Uint32Array(0);
    const texCopy = (texWords > 0 && arena && arena.f32(texWords)) || new Float32Array(texWords);
    this._keyTexUpdates = new Uint32Array(texCopy.buffer, texCopy.byteOffset, texWords);
    this._keyTexUpdatesF = new Float32Array(texCopy.buffer, texCopy.byteOffset, texWords);
    this._keyHeader = k ? new Uint32Array(buf, k.headerByte, PIXI_KEYED_HEADER_WORDS) : new Uint32Array(PIXI_KEYED_HEADER_WORDS);
    // The queue frame and buffer of the next upload (the caller's), and the last queue frame the texture took keyed (0:
    // none; E-312: pre-render marks every change after the one the header's DRAWN says, which this batch stores).
    this.keyedFrame = 0;
    this.keyedBuffer = 0;
    this._keyDrawn = 0;
    // DX-ONEPATH step 1(c): a batch made says its statics are new (DRAWN 0: pre-render marks every row) and how it draws
    // its keyed frames (FORM), which pre-render packs them in where it runs the keyed pack. A follower's header is its
    // owner's, which it only reads.
    if (this.keyed && keyOwner === null) {
      Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.DRAWN, 0);
      Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.FORM, this.posesByRow ? PIXI_KEYED_FORM.ROWS : PIXI_KEYED_FORM.POSES);
    }
    // DX-ONEPATH step 2: whether this batch asked pre-render for a frame with every row marked (it stored DRAWN 0 after a
    // frame it could not draw keyed) and waits for it: a frame whose marks count from any other keeps the frame before.
    // The frames left before it asks again after such a frame could not be drawn either, and the wait after the next one
    // (KEYED_ASK_WAIT_MIN to KEYED_ASK_WAIT_MAX). Whether a declined pack was said.
    this._askedAllMarked = false;
    this._askWait = 0;
    this._askBackoff = KEYED_ASK_WAIT_MIN;
    this._keyDeclineWarned = false;
    // DX-GPUANIM phase 6: the last keyed frame's G-buffer word forms (a frame kept from before draws with them again), and
    // whether a root left out of a frame was warned.
    this._keyGbufPacked = false;
    this._keyGbufInStatics = false;
    this._piecesDroppedWarned = false;
    // The piece clips the keyed header's PIECES last said (setPieceClips).
    this._pieceClips = 0;
    // E-191 step 2, DX-ONEPATH step 2: whether the caller draws keyed caster rows (the shadow maps, E-531), registered
    // at load in the header's LIVE word (registerKeyedCasters). On a caster batch, its geometries over each ring slot
    // for those rows (commitKeyedCasterRows: the sun's, then the stamps').
    this.keyedCasters = false;
    // DX-FACES, DX-GBUF: the batch's passes over its own instances for the light (AUX_FACE: the face map; AUX_GBUF: it and the
    // entity ids map in one pass, MRT; AUX_UNSHADED: the unshaded colour; AUX_UNSHADED_MASK: where it is,
    // E-457): each kind's programs (plain, indexed, by row), its state and a mesh per geometry this batch draws (_auxMesh).
    this._aux = AUX_NAMES.map(() => ({ meshes: [], state: null, shader: null, indexed: null, row: null }));
    this._auxShaderList = [];
    // E-457: the unshaded pass's hosts, one an unshaded mesh (a geometry): { mesh, host }, the host holding the unshaded mask
    // and the unshaded mesh it masks (unshadedPass).
    this._unshadedPasses = [];
    // E-378: the G-buffer pass's hosts where it is two programs (gbufMesh), one a per-pixel mesh (a geometry): { mesh, host },
    // the host holding the vertex-depth mesh and then that one.
    this._gbufHosts = [];
    // E-378: whether the G-buffer's two programs draw (_gbufSplitPays, with hysteresis).
    this._gbufSplitOn = true;
    // DX-UNSHADED: the unshaded pass draws the unshaded pixels (unshadedMesh), so the G-buffer's passes leave them out;
    // false: the face map's code for them. Set by the caller before a light pass is first drawn.
    this.unshadedOn = false;
    this._keyedCasterGeometries = null;
    // DX-GPUANIM phase 6 step 7: keyed caster rows with piece roots expanded into their layers' rows
    // (_commitPieceCasterRows): a CPU array that grows as the layers ask, two ring buffers over it and their geometries
    // (sun rows', stamp rows'), made on first use.
    this._pieceCasterData = new Float32Array(0);
    this._pieceCasterBuffers = [];
    this._pieceCasterGeometries = [];
    this._pieceCasterRing = 0;
    // The rows the last keyed commit wrote (`data`, or the expanded rows), which the keyed columns pass reads.
    this.keyedCasterRowsData = this.data;
    // DX-GPUANIM phase 6 step 6: this frame's packed rows when it drew piece roots as their layers (instanceStarts), 0
    // for a frame of a row an instance, -1 for one that kept the frame before's instances.
    this.pieceFrameRows = 0;
    this._ixGen = 0;
    this._ixRows = -1;
    // The slot pairs' generation and slots the CPU copy holds, its version, and each ring slot's GPU copy's (-1: none).
    this._ixSlotsGen = 0;
    this._ixSlots = -1;
    this._slotsVersion = 0;
    this._ringSlotsVersion = [-1, -1];
    this._quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    this._index = [0, 1, 2, 0, 2, 3];
    const labelName = label || 'instanced-sprites';
    this._label = labelName;
    // _packRefused said its reason.
    this._packRefusedWarned = false;
    this._buffers = this._ringBuffers(this.data, labelName, this._poseUsage);
    this._staticBuffers = this.split ? this._ringBuffers(this.staticData, labelName + '-static') : null;
    this._slotBuffers = this.indexed ? this._ringBuffers(this._slotData, labelName + '-slots', this._slotUsage) : null;
    // DX-GBUF: a gbuf buffer a ring slot, each geometry over that slot's.
    this._gbufBuffers = this.gbuf ? this._ringBuffers(this._gbufData, labelName + '-gbuf') : null;
    this._geometries = this._buffers.map((buf, r) => this._withGbuf(
      this._geometryFor(buf, this._staticBuffers ? this._staticBuffers[r] : null), r,
    ));
    // E-162: an indexed frame's geometries, over the same pose buffers and the slot buffers: the indexed program's
    // attributes and no other (a program bound to a geometry with attributes it lacks makes Pixi warn, per pair).
    this._indexedGeometries = this.indexed
      ? this._buffers.map((buf, r) => this._withGbuf(this._indexedGeometryFor(buf, this._slotBuffers[r]), r))
      : null;
    // E-201: a by-row keyed frame's geometries: the queue row from the pose buffer's first floats, the slot stream.
    this._rowGeometries = this.posesByRow
      ? this._buffers.map((buf, r) => this._withGbuf(this._rowGeometryFor(buf, this._slotBuffers[r]), r))
      : null;
    this._ring = 0;
    this.buffer = this._buffers[0];
    this.geometry = this._geometries[0];

    this._useWebGpu = useWebGpu;
    this._engineShaders = shaders;
    this._premultiplyAlpha = premultiplyAlpha;
    // DX-DEPTH (F5, pixelDepth.js): { maps }: the colour programs write each pixel's floor depth (gl_FragDepth on WebGL,
    // frag_depth on WebGPU), tested. On WebGPU every target this batch draws into needs a depth attachment.
    this._pixelDepth = pixelDepth && pixelDepth.maps ? pixelDepth : null;
    this.pixelDepthOn = this._pixelDepth !== null;
    // E-496: the maps table every reader of the twin page binds (uMapsLut); an empty texture reads as no maps.
    this._mapsTable = mapsTable || Texture.EMPTY.source;
    // DX-GPUANIM phase 4: the clip table (animClipTable.js) every program that reads the statics binds (uAnimClips): the
    // GPU picks a keyed sprite's frame from its animation record with it. The keyed rows' shaders made for the shadow maps
    // (makeKeyedRowsShader), which setAnimClips re-points with the batch's own.
    this._animClips = animClips;
    this._animClock = animClock;
    // The resources the statics' readers add: the table, and on WebGL the clock's uniform group.
    this._animRes = animClips ? (animClock ? { uAnimClips: animClips, animClock } : { uAnimClips: animClips }) : {};
    this._keyedRowsShaders = [];
    // DX-FACEDEPTH: whether the depth programs read faces (setDepthFaces): a face's plane depth from its vertices, the
    // depth continuous, and the opaque pass in two programs (E-378): the frames with heights write gl_FragDepth, the
    // vertex-depth twins (plain, indexed, by row) and their mesh (vdepthMesh, right before the batch's own) the others.
    this._depthFaces = depthFaces === true && this._pixelDepth !== null;
    // E-500: whether some frame has heights (setHeightFrames). With faces and none, every instance is the vertex-depth
    // program's: the batch's own program is that one, over every instance, and there is no twin (one walk, not two).
    this._heightFrames = heightFrames !== false;
    this._vdepthShader = null;
    this._vdepthIndexedShader = null;
    this._vdepthRowShader = null;
    this.vdepthMesh = null;
    this._depthTerms = new Float32Array([1, 1, 0, 0]);
    // The light's passes' uFaceSpace: heightScaleY, floorScaleY, and N-274's G-buffer depth's view terms (the third and
    // fourth of _depthTerms), one array for every pass's group.
    this._faceSpace = new Float32Array([1, 1, 0, 0]);
    this._faceGroups = [];

    this._tileWorld = new Float32Array(4);
    this._tileWorld[2] = 1;
    const atlas = atlasSource || Texture.WHITE.source;
    const lut = lutSource || dummyLutSource(useWebGpu);
    // DX-DEPTH (F5 v2): the edge pass's programs (the soft and unshaded pixels, depth tested, not written), a twin of each
    // colour program (plain, indexed, by row) made with it; and its mesh, right after the batch's own (edgeMesh).
    this._edgeShader = null;
    this._edgeIndexedShader = null;
    this._edgeRowShader = null;
    this.edgeMesh = null;
    // N-299 (lightEdges.js): with the stencil mark, each colour program's mark twin (plain, indexed, by row: its vertex
    // shader, the solid texels kept, nothing written: _markTwin), and their mesh between two stencil steps (markHost).
    this._markShader = null;
    this._markIndexedShader = null;
    this._markRowShader = null;
    this.markMesh = null;
    this.markHost = null;
    // E-448: the colour program's sources on WebGL (_makeSpriteShader) and the by-row one's before its depth
    // (_makeRowShader), which the opaque pass's programs are made from (whether the batch takes it: _opWanted, above).
    this._colorVertex = '';
    this._colorFragment = '';
    this._colorRowVertex = '';
    // E-569: on WebGPU, the colour program's WGSL and the indexed one's before the depth (_makeIndexedGpuShader).
    this._colorWgsl = '';
    this._colorIndexedWgsl = '';
    this.shader = this._makeSpriteShader(atlas, lut, label || 'instanced-sprites');
    // E-162: the statics texture and the program that reads it; the mesh draws with it on indexed frames.
    this._statics = this.indexed ? statics : null;
    // DX-ONEPATH step 2: a follower's programs read its owner's statics (and, with keyShare.poses, its poses), made
    // already: the programs below bind them as they would their own.
    this._staticsSource = keyOwner !== null ? keyOwner._staticsSource : null;
    this._staticsHeight = keyOwner !== null ? keyOwner._staticsHeight : 0;
    if (this._keyPosesShared) this._poseSource = keyOwner._poseSource;
    // E-395: the keyed slots' texture and scale (three floats a slot), copied from the keyed updates (the renders' columns
    // over keyed rows pick their rows by them). N-417: a keyed batch keeps it from its first frame (made below with the
    // statics), so it sees every update the statics took: begun when something asked, it waited for updates
    // that never came for a slot that did not change again (a split frame read every row's statics from the queue, not
    // from updates). And it read the updates through their float views (above), which were set to empty arrays here after
    // them: every value it copied was NaN, so the renders' columns over keyed rows found no render (texture 0).
    this._staticsMirror = new Float32Array(0);
    // E-549: the textures that can cast columns from a keyed row (keyedColumnTextures, set with the atlas's table: a flag a
    // textureId) and how many (-1: not set, every update copied; 0: none, nothing copied, nothing reads the copy), and a
    // flag a slot whose copy holds such a texture: the copy took every keyed update, 25 000 a frame in Predator light3d by
    // night (0.5 ms of Pixi's), for the renders' columns, which found no render row there.
    this._columnTex = new Uint8Array(0);
    this._columnTexCount = -1;
    this._columnSlot = new Uint8Array(0);
    this._indexedShader = this.indexed ? this._makeIndexedShader(labelName) : null;
    // E-562: a slot a statics row on either backend (the texture's rows on WebGL, the storage buffer's on WebGPU). A
    // WebGPU batch kept none, so in an atlas with maps its shadow maps took pre-render's full caster rows
    // (shadowMaps.registerKeyedCasters): 88 bytes a caster up each frame against a keyed row's 28 (a lamp's 44).
    const mirrorSlots = !this.keyed || this._staticsSource === null || keyOwner !== null ? 0
      : this._staticsHeight > 0 ? this._staticsHeight * STATICS_TEX_ROW
        : (this._rowStatics.length / GPU_INDEXED_STATIC_FLOATS) | 0;
    if (mirrorSlots > 0) {
      this._staticsMirror = new Float32Array(mirrorSlots * 3);
      this._columnSlot = new Uint8Array(mirrorSlots);
    }
    this._rowShader = this.posesByRow ? this._makeRowShader(labelName) : null;
    this.shadowShader = null;
    if (this.shadowCast && (shaders?.shadowVert || shaders?.shadowWgsl)) {
      const sunUniforms = {
        uTileWorld: { value: this._tileWorld, type: 'vec4<f32>' },
        uSun: { value: new Float32Array([1, 0, 1, 0.4]), type: 'vec4<f32>' },
        uLight: { value: new Float32Array([-1, 0, 0, 0]), type: 'vec4<f32>' },
        uCam: { value: new Float32Array(4), type: 'vec4<f32>' },
        uPointScale: { value: 0, type: 'f32' },
        uGroundInvScaleY: { value: 1, type: 'f32' },
        // DX-SHADOW3D: the sun's card (sunShadowMap.js sunMapTerms): kx, ky, 0, heightScaleY; the columns' direction.
        uSunK: { value: new Float32Array([0, 0, 0, 1]), type: 'vec4<f32>' },
        uSunPerp: { value: new Float32Array([1, 0, 0, 0]), type: 'vec4<f32>' },
      };
      this._sunUniforms = sunUniforms;
      const resources = {
        uTexture: atlas,
        uSampler: atlas.style,
        uTexLut: lut,
        uniforms: sunUniforms,
      };
      if (this._useWebGpu && shaders.shadowWgsl) {
        const gpuProgram = instancedSpriteShadowGpuProgram(
          GpuProgram,
          shaders.shadowWgsl,
          (label || 'instanced-sprites') + '-sun'
        );
        this.shadowShader = new Shader({ gpuProgram, resources });
      } else if (shaders.shadowVert) {
        const glProgram = glProgramFrom(
          GlProgram,
          shaders.shadowVert,
          pickInstancedSpriteFragmentGlsl(true, shaders),
          (label || 'instanced-sprites') + '-sun'
        );
        this.shadowShader = new Shader({ glProgram, resources });
      }
    }

    const state = new State();
    state.blend = true;
    state.blendMode = blendMode || 'normal';
    state.depthTest = !!depthTest || this._pixelDepth !== null;
    state.depthMask = depthMask !== false || this._pixelDepth !== null;
    state.culling = false;

    this.mesh = new Mesh({
      geometry: this.geometry,
      shader: this.shader,
      state,
      label: label || 'instanced-sprites',
    });
    this.mesh.blendMode = state.blendMode;
    if (this._edgeShader !== null) {
      // DX-DEPTH (F5 v2): the edge pass, its pixels blended as the batch's, depth tested and not written.
      const edgeState = new State();
      edgeState.blend = true;
      edgeState.blendMode = state.blendMode;
      edgeState.depthTest = true;
      edgeState.depthMask = false;
      edgeState.culling = false;
      this.edgeMesh = new Mesh({ geometry: this.geometry, shader: this._edgeShader, state: edgeState, label: `${labelName}-edge` });
      this.edgeMesh.blendMode = state.blendMode;
      this.edgeMesh.cullable = false;
    }
    // DX-FACEDEPTH: with faces from the start, the opaque pass's vertex-depth mesh (setDepthFaces makes it later).
    if (this._vdepthShader !== null) this.vdepthMesh = this._depthTwinMesh(this._vdepthShader, true, 'vdepth');
    if (this._markShader !== null) this._makeMarkHost(labelName);
    // E-448 (opaquePass.js): the opaque pass: its host (the pose step and its mesh), its rows (each one's statics and painter
    // slot, nearest first: OPAQUE_ROW_FLOATS) and their count, their version and each ring slot's GPU copy's (-1: none), the
    // pose texture this frame's poses are copied into and its rows, the frames' texels the rows are chosen by
    // (setFrameTexels) and their version, what the rows were built from (the statics' version, the rows, the texels'), and
    // whether the caller lets it draw this frame (setOpaqueAllowed). The batch's own mesh takes _depthState (the depth
    // tested, not written) on the frames the opaque pass draws, _blendState on the others.
    this.opaqueOn = false;
    this.opaqueHost = null;
    this.opaqueMesh = null;
    this._opShader = null;
    this._opBuffers = null;
    this._opGeometries = null;
    this._opRows = new Float32Array(0);
    this._opRowsU32 = new Uint32Array(0);
    this._opCount = 0;
    this._opVersion = 0;
    this._opRingVersion = [-1, -1];
    this._opTextures = null;
    this._opPoseSource = null;
    this._opPoseRows = 0;
    // E-448: a keyed batch's frames drawn by queue row: their opaque rows (OPAQUE_KEYED_ROW_FLOATS: the row, the key, the
    // draw slot), a buffer of them and a geometry a ring slot, their program, and what the opaque mesh drew last
    // (OPAQUE_KIND_*: which program and rows it holds, and whether the poses are copied). E-569: on WebGPU, its keyed
    // frames drawn by their pose stream, whose rows are the draw slots alone (OPAQUE_SLOT_FLOATS).
    this._opKeyedRows = new Float32Array(0);
    this._opKeyedBuffers = null;
    this._opKeyedGeometries = null;
    this._opRowShader = null;
    // E-576 (opaquePass.js opaqueInnerWgsl; E-577 on WebGL, opaqueInnerGlsl): the inner draw, the opaque pass without a
    // discard over each frame's solid rectangle: its programs (split, keyed; null where the sprite source cannot take
    // it), the frames' rectangles a textureId (setFrameTexels) and WebGPU's storage buffer they go up in, whether some
    // frame has one (the pass draws the inner programs then, and its cover counts only the frames they draw), and the
    // frames' solid texels.
    this._opInnerShader = null;
    this._opInnerRowShader = null;
    this._opRects = new Float32Array(OPAQUE_RECT_FLOATS);
    this._opRectBuffer = null;
    // E-577: on WebGL the rectangles' record texture (OPAQUE_POSE_TEXELS texels a row), its rows and its label.
    this._opRectSource = null;
    this._opRectRows = 0;
    this._opRectLabel = '';
    this._opInner = false;
    this._opSolid = new Float32Array(0);
    this._opKind = OPAQUE_KIND_POSE;
    this._opTexels = new Uint8Array(0);
    // Each frame's solid texels (setFrameTexels; empty: unknown, the pass always drawn), the rows' cover (world px: their
    // frames' solid texels at their scale), the view's zoom and the target's pixels (setOpaqueView), by which each frame
    // decides whether the pass pays (opaquePass.js opaquePassPays).
    this._opArea = new Float32Array(0);
    this._opCover = new Float64Array(1);
    this._opZoom = 1;
    this._opScreen = 0;
    // N-472: the fragments a covered pixel still shades with the pass, the GPU's (setOpaqueKept).
    this._opKept = OPAQUE_FRAGMENTS_KEPT;
    this._opTexelsVersion = 1;
    this._opBuiltTexels = 0;
    this._opBuiltStatics = -1;
    this._opBuiltRows = -1;
    this._opAllowed = true;
    // The frames left to skip the rows' build after a frame where the pass did not pay, and the view and the frames' texels
    // that frame had (_skipOpaqueBuild).
    this._opSkipFrames = 0;
    this._opSkipZoom = NaN;
    this._opSkipScreen = NaN;
    this._opSkipTexels = -1;
    // E-479: the by-row pass's cover, worked out one frame in OPAQUE_RECHECK_FRAMES: the frames left, and the rows and the
    // frames' texels it was worked out for.
    this._opCoverFrames = 0;
    this._opCoverRows = -1;
    this._opCoverTexels = -1;
    this._blendState = state;
    this._depthState = state;
    if (this._opWanted && this._colorVertex !== '' && this._colorFragment !== '') this._makeOpaquePass(labelName, opaquePass);
    else if (this._opWanted && this._colorWgsl !== '') this._makeOpaquePassGpu(labelName);
    this._show(false);
    this.mesh.cullable = false; // bounds ignore instance attrs; don't frustum-cull the batch
    this._uploadCtx = {
      o: null,
      indices: null,
      useIndices: false,
      useScreen: false,
      cameraX: 0,
      cameraY: 0,
      screenScale: 1,
      cameraRot: 0,
      camC: 1,
      camS: 0,
      focusX: 0,
      focusY: 0,
      halfW: 0,
      halfH: 0,
      typeArr: null,
      includeType: -1,
      exclude0: -1,
      exclude1: -1,
      hasInclude: false,
      hasExclude: false,
      filterTypes: false,
      depthDenom: 1,
      scanCount: 0,
      particleCount: 0,
    };
  }

  /**
   * The ring's two vertex buffers over one array (`label` and `label`-ring): the instances' rows, their statics, the
   * indexed slots, the G-buffer words (DX-GBUF) or the keyed frames' shadow terms (E-191); `usage` theirs (E-569: storage
   * too for the streams WebGPU's opaque pass reads).
   */
  _ringBuffers(data, label, usage = this._vertexUsage) {
    return [
      new Buffer({ data, usage, label }),
      new Buffer({ data, usage, label: label + '-ring' }),
    ];
  }

  /**
   * DX-GBUF: `geometry` with ring slot `ring`'s G-buffer words (aInstGbuf) when the batch carries them. Pixi files a
   * geometry's buffers as its attributes name them, so the words' stream is one more buffer; a WebGPU program that does
   * not read it still declares it (gbufAttributeWgsl), and a WebGL one leaves it unbound.
   */
  _withGbuf(geometry, ring) {
    if (this._gbufBuffers === null) return geometry;
    geometry.addAttribute('aInstGbuf', {
      buffer: this._gbufBuffers[ring],
      format: 'float32x3',
      stride: GPU_GBUF_FLOATS * 4,
      offset: 0,
      instance: true,
    });
    return geometry;
  }

  /**
   * DX-GBUF: this frame's G-buffer words for the `count` instances the last upload drew, into the gbuf buffer of the ring
   * slot it drew from. `src` holds them in draw order (the GPU queue's gbuf region, or gbufData that the caller wrote);
   * null: none this frame, each instance is lit as it always was (its words zero). E-455: a keyed frame whose pack found
   * every slot's words as the frame before's (drawn keyed with them too, and committed here whole) leaves the CPU copy
   * as it is; a ring slot's buffer goes up only when it holds an older copy, or fewer instances of it.
   * @param {Float32Array|null} src
   * @param {number} count
   */
  commitGbuf(src, count) {
    if (this._gbufBuffers === null) return;
    const n = Math.min(count | 0, this.capacity);
    if (n <= 0) return;
    const floats = n * GPU_GBUF_FLOATS;
    if (src === this._gbufData) {
      this._gbufZeros = 0;
      this._gbufMarked = 0;
      this._gbufGen++;
    } else if (src !== null && src.length >= floats) {
      const same = src === this._sharedGbuf && this.gbufPacked && !this._keyedPack.gbufChanged
        && this._gbufPackedSerial === this._drawSerial - 1 && this._gbufCount === n;
      if (!same) {
        this.copyIn(this._gbufData, src, floats);
        this._gbufZeros = 0;
        this._gbufMarked = 0;
        this._gbufGen++;
      }
    } else if (this._gbufZeros < n) {
      this._gbufData.fill(0, 0, floats);
      this._gbufZeros = n;
      this._gbufMarked = 0;
      this._gbufGen++;
    }
    this._gbufPackedSerial = src === this._sharedGbuf && this.gbufPacked ? this._drawSerial : -1;
    this._gbufCount = n;
    const ring = this._lastRing;
    if (this._ringGbufGen[ring] !== this._gbufGen || this._ringGbufCount[ring] < n) {
      this._gbufBuffers[ring].update(floats * 4);
      this._ringGbufGen[ring] = this._gbufGen;
      this._ringGbufCount[ring] = n;
    }
  }

  /**
   * E-455 step 3: a frame whose keyed pack put the words in the slots' statics (gbufInStatics): the `count` instances
   * carry GBUF_STATICS_MARK, which the indexed programs read as "the statics row's word" (spriteIndexed.js
   * gbufWordFromStaticsGlsl), band 0 and no foot. The CPU copy is marked once and each ring slot's buffer goes up once,
   * not every frame.
   * @param {number} count
   */
  commitGbufFromStatics(count) {
    if (this._gbufBuffers === null) return;
    const n = Math.min(count | 0, this.capacity);
    if (n <= 0) return;
    if (this._gbufMarked < n) {
      const d = this._gbufData;
      for (let k = this._gbufMarked; k < n; k++) {
        d[k * GPU_GBUF_FLOATS] = GBUF_STATICS_MARK;
        d[k * GPU_GBUF_FLOATS + 1] = 0;
        d[k * GPU_GBUF_FLOATS + 2] = GBUF_FOOT_NONE;
      }
      this._gbufMarked = n;
      this._gbufZeros = 0;
      this._gbufGen++;
    }
    this._gbufPackedSerial = -1;
    this._gbufCount = n;
    const ring = this._lastRing;
    if (this._ringGbufGen[ring] !== this._gbufGen || this._ringGbufCount[ring] < n) {
      this._gbufBuffers[ring].update(n * GPU_GBUF_FLOATS * 4);
      this._ringGbufGen[ring] = this._gbufGen;
      this._ringGbufCount[ring] = n;
    }
  }

  /** DX-GBUF: the words' CPU copy, for a caller that writes them itself (gbufWord.js writeGbufWords), then commitGbuf. */
  get gbufData() {
    // E-455 step 3: a caller that takes the copy writes it: the statics' marks it held are no longer known to be there.
    this._gbufMarked = 0;
    return this._gbufData;
  }

  /**
   * E-387: the columns a keyed frame's pack writes the instances' G-buffer words from, the words gbufWord.js
   * writeGbufWords writes from the queue's key column: SpriteRenderer.gbufFlags (its length is the entity count),
   * ShadowCaster.selfShadow and, where the painter orders by zIndex, SpriteRenderer.zIndex (null: none). Handed before
   * the upload: one drawn keyed with them sets gbufPacked, and commitGbuf(packedGbuf, count) takes its words; any other
   * frame leaves them to the caller.
   * @param {Uint8Array|null} flags
   * @param {Uint8Array|null} selfShadow
   * @param {Int16Array|null} zIndex
   */
  setGbufColumns(flags, selfShadow, zIndex) {
    const k = this._keyedPack;
    k.gbufFlags = flags || NO_GBUF_U8;
    k.gbufSelf = selfShadow || NO_GBUF_U8;
    k.gbufZ = zIndex || NO_GBUF_I16;
  }

  /** E-387: the words the last upload's keyed pack wrote, in draw order (read them while gbufPacked says so). */
  get packedGbuf() {
    return this._sharedGbuf;
  }

  _geometryFor(buf, staticBuf) {
    if (this.split) {
      // E-82b: the pose stream (16-byte stride) and the static stream (44).
      const ds = this._floats * 4;
      const ss = POSE_STATIC_FLOATS * 4;
      const geometry = new Geometry({
        attributes: {
          aQuad: { buffer: this._quad, format: 'float32x2' },
          aInstXY: { buffer: buf, format: 'float32x2', stride: ds, offset: 0, instance: true },
          aInstRotCS: { buffer: buf, format: 'float32x2', stride: ds, offset: 8, instance: true },
          aInstScale: { buffer: staticBuf, format: 'float32x2', stride: ss, offset: 0, instance: true },
          aInstAnchor: { buffer: staticBuf, format: 'float32x2', stride: ss, offset: 8, instance: true },
          aInstDepth: { buffer: staticBuf, format: 'float32', stride: ss, offset: 16, instance: true },
          aInstTintBits: { buffer: staticBuf, format: 'float32', stride: ss, offset: 20, instance: true },
          aInstTexId: { buffer: staticBuf, format: 'float32', stride: ss, offset: 24, instance: true },
          aInstTileInv: { buffer: staticBuf, format: 'float32x2', stride: ss, offset: 28, instance: true },
          aInstTileOff: { buffer: staticBuf, format: 'float32x2', stride: ss, offset: 36, instance: true },
        },
        indexBuffer: this._index,
      });
      geometry.instanceCount = 0;
      return geometry;
    }
    const stride = this._strideBytes;
    const attributes = {
      aQuad: { buffer: this._quad, format: 'float32x2' },
      aInstXY: { buffer: buf, format: 'float32x2', stride, offset: 0, instance: true },
      aInstScale: { buffer: buf, format: 'float32x2', stride, offset: 8, instance: true },
      aInstAnchor: { buffer: buf, format: 'float32x2', stride, offset: 16, instance: true },
      aInstRotCS: { buffer: buf, format: 'float32x2', stride, offset: 24, instance: true },
      aInstDepth: { buffer: buf, format: 'float32', stride, offset: 32, instance: true },
      aInstTintBits: { buffer: buf, format: 'float32', stride, offset: 36, instance: true },
      aInstTexId: { buffer: buf, format: 'float32', stride, offset: 40, instance: true },
      aInstTileInv: { buffer: buf, format: 'float32x2', stride, offset: 44, instance: true },
      aInstTileOff: { buffer: buf, format: 'float32x2', stride, offset: 52, instance: true },
    };
    if (this.shadowCast) {
      attributes.aInstShadow = { buffer: buf, format: 'float32x3', stride, offset: 60, instance: true };
      attributes.aInstLight = { buffer: buf, format: 'float32x4', stride, offset: 72, instance: true };
    }
    const geometry = new Geometry({ attributes, indexBuffer: this._index });
    geometry.instanceCount = 0;
    return geometry;
  }

  _indexedGeometryFor(buf, slotBuf) {
    const ds = this._floats * 4;
    const geometry = new Geometry({
      attributes: {
        aQuad: { buffer: this._quad, format: 'float32x2' },
        aInstXY: { buffer: buf, format: 'float32x2', stride: ds, offset: 0, instance: true },
        aInstRotCS: { buffer: buf, format: 'float32x2', stride: ds, offset: 8, instance: true },
        aInstSlot: { buffer: slotBuf, format: 'float32', stride: GPU_INDEXED_SLOT_FLOATS * 4, offset: 0, instance: true },
      },
      indexBuffer: this._index,
    });
    geometry.instanceCount = 0;
    return geometry;
  }

  /**
   * E-201: a by-row keyed frame's geometry: each instance's queue row (aInstRow: DX-GPUANIM phase 6, a u32, row | layer
   * << 24) and slot (aInstSlot).
   */
  _rowGeometryFor(buf, slotBuf) {
    const geometry = new Geometry({
      attributes: {
        aQuad: { buffer: this._quad, format: 'float32x2' },
        aInstRow: { buffer: buf, format: 'uint32', stride: 4, offset: 0, instance: true },
        aInstSlot: { buffer: slotBuf, format: 'float32', stride: GPU_INDEXED_SLOT_FLOATS * 4, offset: 0, instance: true },
      },
      indexBuffer: this._index,
    });
    geometry.instanceCount = 0;
    return geometry;
  }

  /**
   * E-201: the pose texture (made here) and the keyed program that reads it by queue row (WebGL); E-567, on WebGPU the
   * pose buffer and the indexed program's by-row twin (_makeIndexedGpuShader).
   */
  _makeRowShader(name) {
    if (this._useWebGpu) return this._makeIndexedGpuShader(name, true);
    // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep the texture.
    if (this._poseSource === null) {
      this._poseSource = this._statics.make(this._poseRowsU32, POSE_TEX_TEXELS, this._poseTexRows * 4, `${name}-poses`);
    }
    const shaders = this._engineShaders;
    const rowSource = spriteIndexedVertex(shaders.spriteVert, { poseBlock: this._poseBlock });
    const rowBase = this._opaqueVertex(rowSource);
    // E-448: with the opaque pass, at the painter's depth (its own draw slot), which the pass's twin writes.
    this._colorRowVertex = this._opWanted && rowBase ? rowBase : '';
    const rowVertex = this._colorRowVertex !== '' ? opaqueRowVertex(rowBase, false) : rowBase;
    const color = pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders);
    const glProgram = glProgramFrom(GlProgram, rowVertex, this._opaqueFragment(color), `${name}-rows`);
    const r = this.shader.resources;
    const resources = {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uniforms: r.uniforms,
      uStatics: this._staticsSource,
      ...this._animRes,
      uPoses: this._poseSource,
    };
    if (this._pixelDepth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    const shader = new Shader({ glProgram, resources });
    if (this._pixelDepth) {
      const edgeRowVertex = this._depthFaces || this._pixelDepth.plainEdge === true ? this._depthVertex(rowSource, 'edge') : rowVertex;
      this._edgeRowShader = new Shader({
        glProgram: glProgramFrom(GlProgram, edgeRowVertex, this._depthFragment(color, true), `${name}-rows-edge`),
        resources: this._edgeResources(shader, this._staticsSource),
      });
      this._vdepthRowShader = this._vdepthTwin(rowSource, color, shader, this._staticsSource, `${name}-rows-vdepth`);
    }
    this._markRowShader = this._markTwinGl(shader, rowVertex, color, this._staticsSource, `${name}-rows-mark`, rowSource);
    return shader;
  }

  /**
   * N-299: a WebGL colour program's mark twin: its vertex shader, the mark's fragment (lightEdges.js entityMarkGlsl), over
   * its resources (`statics`: the statics, and the poses of a by-row one); null without the stencil mark. N-482: with the
   * floor mark, its vertex shader before the depth (`base`) with the floor mark's cull (the rows lit as the floor, their
   * depth written by the vertex: pixelDepth.js FLOOR_MARK_BIAS) and the floor mark's fragment (the opaque pass's cut).
   */
  _markTwinGl(shader, vertex, color, statics, name, base = null) {
    if (this.floorMarkOn && this._pixelDepth !== null) {
      if (!base || !color) return null;
      return new Shader({
        glProgram: glProgramFrom(GlProgram, pixelDepthVertex(base, { gbuf: this.gbuf, faces: this._depthFaces, cull: 'floorMark' }),
          pixelDepthFragment(color, { floorMark: true }), name),
        resources: this._edgeResources(shader, statics),
      });
    }
    if (!this.stencilMarkOn || !vertex || !color) return null;
    return new Shader({ glProgram: glProgramFrom(GlProgram, vertex, entityMarkGlsl(color), name), resources: this._edgeResources(shader, statics) });
  }

  /**
   * DX-DEPTH: a colour program's vertex shader, with the floor depth's terms when pixel depth is on. DX-FACEDEPTH: with
   * faces, `cull` picks the instances of one of the opaque pass's two programs (pixelDepth.js cullGlsl).
   */
  _depthVertex(source, cull = 'none') {
    if (this._pixelDepth && source) {
      // E-378: 'edge' is the edge pass's (every instance, as 'none', less the plain full-alpha ones a nearest atlas lets
      // it leave out).
      const edge = cull === 'edge';
      return pixelDepthVertex(source, {
        gbuf: this.gbuf,
        faces: this._depthFaces,
        cull: this._depthFaces && !edge ? cull : 'none',
        plainEdge: edge && this._pixelDepth.plainEdge === true,
      });
    }
    // DX-GBUF: a batch with words has every geometry carry them; the program takes them, read or not (gbufAttributeGlsl).
    return this.gbuf && source ? gbufAttributeGlsl(source) : source;
  }

  /** DX-DEPTH: a colour program's fragment shader, writing the floor depth when pixel depth is on. */
  _depthFragment(source, edge = false) {
    return this._pixelDepth && source ? pixelDepthFragment(source, { edge, gbuf: this.gbuf, faces: this._depthFaces }) : source;
  }

  /**
   * E-500: whether the opaque pass is the batch's own program alone, the vertex-depth one (pixel depth with faces, and no
   * frame with heights: the program for the frames with heights would send every instance away).
   */
  _vertexDepthOnly() {
    return this._pixelDepth !== null && this._depthFaces && !this._heightFrames;
  }

  /**
   * The batch's own colour program's vertex shader (WebGL; `source` before the depth): with faces, the frames with heights'
   * (cull 'flat', its vertex-depth twin drawing the others), or E-500's vertex-depth one where no frame has heights.
   */
  _opaqueVertex(source) {
    return this._depthVertex(source, this._vertexDepthOnly() ? 'heights' : 'flat');
  }

  /** _opaqueVertex's fragment shader: the depth written per pixel, or E-500's vertex-depth one (the twin's). */
  _opaqueFragment(color) {
    return this._vertexDepthOnly() && color ? pixelDepthFragment(color, { gbuf: this.gbuf, vertexDepth: true }) : this._depthFragment(color);
  }

  /**
   * DX-FACEDEPTH (E-378, WebGL): the opaque pass's vertex-depth twin of a colour program (its vertex shader before the
   * depth's `base`, its colour fragment), the instances without heights, over the colour program's resources; null
   * without faces, and (E-500) where no frame has heights: the colour program is that one then.
   */
  _vdepthTwin(base, color, shader, statics, name) {
    if (!this._depthFaces || this._vertexDepthOnly() || !base || !color) return null;
    return new Shader({
      glProgram: glProgramFrom(
        GlProgram,
        this._depthVertex(base, 'heights'),
        pixelDepthFragment(color, { gbuf: this.gbuf, vertexDepth: true }),
        name,
      ),
      resources: this._edgeResources(shader, statics),
    });
  }

  /**
   * DX-FACEDEPTH: the depth programs read faces (a decoration carries a normal: the caller's "faces in use" signal), or no
   * longer do. The colour programs, their edge and vertex-depth twins are made again; the meshes take them. Only with
   * pixel depth. Returns whether anything changed.
   * @param {boolean} on
   */
  setDepthFaces(on) {
    const want = on === true;
    if (this._pixelDepth === null || want === this._depthFaces) return false;
    this._depthFaces = want;
    this._rebuildDepthPrograms();
    return true;
  }

  /**
   * E-500: whether some frame of the atlas has heights (its maps table's MAPS_HEIGHTS: mapsTable.js packMapsTable). With
   * faces the opaque pass is two programs over every instance, each sending the other's kind away (the frames with heights
   * write their pixels' depth, the others their vertices'); with no such frame the first would draw nothing, so the
   * batch's own program is the vertex-depth one and the twin goes (pixelDepthMeshes' `before` stays hidden). The programs
   * are made again when that changes with faces on. Returns whether they were (the caller places a twin made now:
   * pixiWorker._placeDepthMeshes).
   * @param {boolean} present
   */
  setHeightFrames(present) {
    const want = present !== false;
    if (want === this._heightFrames) return false;
    this._heightFrames = want;
    if (this._pixelDepth === null || !this._depthFaces) return false;
    this._rebuildDepthPrograms();
    return true;
  }

  /**
   * DX-FACEDEPTH: pixel depth turned on after the batch was made (faces in an oblique scene without a map sheet): the
   * colour programs write the floor depth, the opaque pass of E-448 goes, the batch's mesh tests and writes depth, and the
   * edge mesh is made (the caller puts it, and vdepthMesh, in the scene: InstancedSpriteBatch.pixelDepthMeshes).
   * @param {import('../vendor/pixi.min.js').TextureSource} maps the twin page, or an empty one
   * @param {boolean} [faces] read faces too (setDepthFaces)
   * @returns {boolean} whether it turned on now
   */
  enablePixelDepth(maps, faces = false) {
    if (this._pixelDepth !== null || !maps) return false;
    this._pixelDepth = { maps };
    this.pixelDepthOn = true;
    this._depthFaces = faces === true;
    this.dropOpaquePass();
    this._opWanted = false;
    this.opaqueOn = false;
    this._blendState.depthTest = true;
    this._blendState.depthMask = true;
    this._rebuildDepthPrograms();
    return true;
  }

  /** DX-FACEDEPTH: the colour programs (plain, indexed, by row) made again as the depth now asks, the meshes on them. */
  _rebuildDepthPrograms() {
    // N-274, N-266: the G-buffer's and the unshaded passes are made again on their next use, with the depth or without.
    this._aux[AUX_GBUF] = { meshes: [], state: null, shader: null, indexed: null, row: null };
    this._aux[AUX_GBUF_VDEPTH] = { meshes: [], state: null, shader: null, indexed: null, row: null };
    this._aux[AUX_GBUF_WHOLE] = { meshes: [], state: null, shader: null, indexed: null, row: null };
    this._gbufHosts.length = 0;
    this._aux[AUX_UNSHADED] = { meshes: [], state: null, shader: null, indexed: null, row: null };
    this._aux[AUX_UNSHADED_EDGE] = { meshes: [], state: null, shader: null, indexed: null, row: null };
    const r = this.shader.resources;
    const wasRow = this._rowShader !== null && this.mesh.shader === this._rowShader;
    const wasIndexed = this._indexedShader !== null && this.mesh.shader === this._indexedShader;
    this._edgeShader = null;
    this._vdepthShader = null;
    this.shader = this._makeSpriteShader(r.uTexture, r.uTexLut, this._label);
    if (this.indexed) this._indexedShader = this._makeIndexedShader(this._label);
    if (this.posesByRow) this._rowShader = this._makeRowShader(this._label);
    this.mesh.shader = wasRow ? this._rowShader : wasIndexed ? this._indexedShader : this.shader;
    if (this.edgeMesh === null && this._edgeShader !== null) this.edgeMesh = this._depthTwinMesh(this._edgeShader, false, 'edge');
    if (this.vdepthMesh === null && this._vdepthShader !== null) this.vdepthMesh = this._depthTwinMesh(this._vdepthShader, true, 'vdepth');
    this._pointDepthTwins();
    // N-482: the floor mark on its new twin (its programs follow the faces and the frames with heights too).
    if (this.markMesh !== null) this._pointMarkTwin();
  }

  /**
   * DX-DEPTH: a mesh over the batch's geometry for one of its depth twins: the edge pass (blended as the batch, depth
   * tested, not written) or, `writes`, the opaque pass's vertex-depth one (depth tested and written).
   */
  _depthTwinMesh(shader, writes, what) {
    const state = new State();
    state.blend = true;
    state.blendMode = this.mesh.state.blendMode;
    state.depthTest = true;
    state.depthMask = writes;
    state.culling = false;
    const mesh = new Mesh({ geometry: this.geometry, shader, state, label: `${this._label}-${what}` });
    mesh.blendMode = state.blendMode;
    mesh.cullable = false;
    mesh.visible = this.mesh.visible;
    return mesh;
  }

  /** DX-FACEDEPTH: the edge and vertex-depth meshes on the twins of the batch's mesh's program and on its geometry. */
  _pointDepthTwins() {
    const geometry = this.mesh.geometry;
    const edge = this.edgeMesh;
    if (edge !== null) {
      const edgeShader = this.edgeShaderFor(this.mesh.shader);
      if (edgeShader !== null && edge.shader !== edgeShader) edge.shader = edgeShader;
      if (edge.geometry !== geometry) edge.geometry = geometry;
    }
    const vdepth = this.vdepthMesh;
    if (vdepth !== null) {
      const vdepthShader = this.vdepthShaderFor(this.mesh.shader);
      if (vdepthShader === null) {
        vdepth.visible = false;
      } else {
        if (vdepth.shader !== vdepthShader) vdepth.shader = vdepthShader;
        if (vdepth.geometry !== geometry) vdepth.geometry = geometry;
      }
    }
  }

  /**
   * DX-FACEDEPTH: the meshes pixel depth adds to the batch's own, in the order they draw: the vertex-depth opaque one before
   * it (null without faces), the edge pass after it.
   * @returns {{ before: Mesh|null, after: Mesh|null }}
   */
  pixelDepthMeshes() {
    return { before: this.vdepthMesh, after: this.edgeMesh };
  }

  /**
   * DX-DEPTH: this frame's floor depth terms (pixelDepth.js pixelDepthTerms): the camera's foreshortening and the view's
   * floor span.
   */
  setPixelDepthTerms(floorScaleY, heightScaleY, viewTopY, viewHeight) {
    if (this._pixelDepth === null) return;
    pixelDepthTerms(this._depthTerms, floorScaleY, heightScaleY, viewTopY, viewHeight);
    const group = this.shader && this.shader.resources && this.shader.resources.uniforms;
    if (group && typeof group.update === 'function') group.update();
    // N-274: the G-buffer's depth reads the view's terms from uFaceSpace.
    const faceSpace = this._faceSpace;
    if (faceSpace[2] !== this._depthTerms[2] || faceSpace[3] !== this._depthTerms[3]) {
      faceSpace[2] = this._depthTerms[2];
      faceSpace[3] = this._depthTerms[3];
      const groups = this._faceGroups;
      for (let i = 0; i < groups.length; i++) groups[i].update();
    }
  }

  /**
   * N-274: whether the G-buffer's one pass (gbufMesh) tests and writes pixel depth, as the colour pass does: its render
   * target needs a depth attachment then.
   * @returns {boolean}
   */
  get gbufDepthOn() {
    return this._pixelDepth !== null;
  }

  /**
   * E-201: the queue's pose columns for its first `rows` rows into the pose texture: each column copied whole into its
   * block, then the texture rows those rows reach, block by block. E-567: on WebGPU those rows of each block into the
   * pose buffer (the helper's writeBlocks: four ranges of one buffer, which Pixi's Buffer.update cannot send).
   */
  _uploadPoseRows(q, rows) {
    this._posesFrame = this.keyedFrame >>> 0;
    const n = rows < this._poseBlock ? rows : this._poseBlock;
    if (n <= 0) return;
    const blocks = this._poseRowBlocks;
    this.copyIn(blocks[0], q.x, n);
    this.copyIn(blocks[1], q.y, n);
    this.copyIn(blocks[2], q.rotC, n);
    this.copyIn(blocks[3], q.rotS, n);
    if (this._useWebGpu) {
      this._statics.writeBlocks(this._poseSource, this._poseRows, this._poseBlock, n);
      return;
    }
    const texRows = Math.ceil(n / POSE_ROW_FLOATS);
    const tr = this._poseTexRows;
    for (let b = 0; b < 4; b++) {
      this._statics.upload(this._poseSource, this._poseRowsU32, POSE_TEX_TEXELS, tr * 4, b * tr, texRows);
    }
  }

  _makeSpriteShader(atlas, lut, name) {
    const uniforms = {
      uTileWorld: { value: this._tileWorld, type: 'vec4<f32>' },
    };
    if (this._pixelDepth) uniforms.uDepth = { value: this._depthTerms, type: 'vec4<f32>' };
    // E-448: the painter's depth step of a by-row keyed frame (opaquePass.js opaqueRowVertex), 1 / denom; E-569: of a keyed
    // frame drawn by its pose stream on WebGPU (opaqueKeyedDepthWgsl).
    if (this._opWanted && (this.posesByRow || (this._useWebGpu && this.keyed))) {
      uniforms.uOpDepth = { value: 1 / (this.capacity + 1), type: 'f32' };
    }
    const resources = {
      uTexture: atlas,
      uSampler: atlas.style,
      uTexLut: lut,
      uniforms,
    };
    if (this._pixelDepth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    let fragEntry = 'mainFragAdd';
    if (this._premultiplyAlpha) {
      fragEntry = 'mainFrag';
    }
    const shaders = this._engineShaders;
    const spriteSource = shaders?.sprite;
    const vertSource = shaders?.spriteVert;
    if (this._useWebGpu) {
      // DX-DEPTH: the sprite WGSL writing the floor depth, uDepth after the group's other entries (as `uniforms` lists
      // them), the twin page as binding 5.
      const depth = this._pixelDepth !== null && !!spriteSource;
      // DX-GBUF: the words' stream is in every geometry of a batch with words, so its programs declare it.
      const source = this.gbuf && spriteSource ? gbufAttributeWgsl(spriteSource) : spriteSource;
      const faces = this._depthFaces;
      // E-378: the edge program's module of its own when its vertex culls (a nearest atlas) or runs over every instance.
      const plainEdge = this._pixelDepth?.plainEdge === true;
      const depthOf = (cull, edge = false) => pixelDepthWgsl(source, { gbuf: this.gbuf, faces, cull, plainEdge: edge && plainEdge });
      // E-500: with faces, the frames with heights' program, or the vertex-depth one where no frame has heights.
      const vertexDepthOnly = this._vertexDepthOnly();
      const program = depth ? depthOf(!faces ? 'none' : vertexDepthOnly ? 'heights' : 'flat') : source;
      const gpuProgram = instancedSpriteGpuProgram(GpuProgram, program, fragEntry, name, { maps: depth });
      const shader = new Shader({ gpuProgram, resources });
      // E-569: the source the opaque pass's program is made from (_makeOpaquePassGpu).
      if (this._opWanted && !depth && source) this._colorWgsl = source;
      if (depth) {
        // DX-DEPTH (F5 v2): the edge pass's entry (pixelDepthWgsl's <entry>Edge) over the same group; with faces, over every
        // instance (the opaque program keeps the frames with heights).
        this._edgeShader = new Shader({
          gpuProgram: instancedSpriteGpuProgram(GpuProgram, faces || plainEdge ? depthOf('none', true) : program, `${fragEntry}Edge`, `${name}-edge`, { maps: true }),
          resources: this._edgeResources(shader, null),
        });
        // DX-FACEDEPTH (E-378): the opaque pass's vertex-depth twin (E-500: none where the colour program is that one).
        this._vdepthShader = faces && !vertexDepthOnly
          ? new Shader({
              gpuProgram: instancedSpriteGpuProgram(GpuProgram, depthOf('heights'), fragEntry, `${name}-vdepth`, { maps: true }),
              resources: this._edgeResources(shader, null),
            })
          : null;
      }
      // N-299: the mark's twin, the mark's entry over the same module (lightEdges.js entityMarkWgsl).
      if (this.stencilMarkOn && !depth && source) {
        this._markShader = new Shader({
          gpuProgram: instancedSpriteGpuProgram(GpuProgram, entityMarkWgsl(source), ENTITY_MARK_ENTRY, `${name}-mark`),
          resources: this._edgeResources(shader, null),
        });
      }
      // N-482: the floor mark, its entry over a module of its own (the floor mark's cull: pixelDepth.js FLOOR_MARK_BIAS).
      if (this.floorMarkOn && depth) {
        this._markShader = new Shader({
          gpuProgram: instancedSpriteGpuProgram(GpuProgram, depthOf('floorMark'), `${fragEntry}FloorMark`, `${name}-mark`, { maps: true }),
          resources: this._edgeResources(shader, null),
        });
      }
      return shader;
    }
    let vert = vertSource;
    if (this.shadowCast && vert) {
      vert = vert
        .replace('in vec2 aInstTileOff;\n', 'in vec2 aInstTileOff;\nin vec3 aInstShadow;\n')
        .replace(
          'gl_Position = vec4(clip.xy, aInstDepth, 1.0);',
          'gl_Position = vec4(clip.xy, aInstDepth, 1.0);\n  if (aInstShadow.x < -1000.0) gl_Position.x += aInstShadow.y + aInstShadow.z;'
        );
    }
    const color = pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders);
    let frag = color;
    const depth = !!(this._pixelDepth && vert && frag);
    // DX-GBUF: without pixel depth the colour program reads no words, yet the batch's geometry carries them.
    if (!depth && this.gbuf && vert) vert = gbufAttributeGlsl(vert);
    const baseVert = vert;
    if (depth) {
      vert = this._opaqueVertex(baseVert);
      frag = this._opaqueFragment(frag);
    }
    this._colorVertex = vert || '';
    this._colorFragment = frag || '';
    const glProgram = glProgramFrom(GlProgram, vert, frag, name);
    const shader = new Shader({ glProgram, resources });
    if (depth) {
      // DX-DEPTH (F5 v2): the edge pass's twin, the same vertex shader (with faces, over every instance).
      const edgeVert = this._depthFaces || this._pixelDepth.plainEdge === true ? this._depthVertex(baseVert, 'edge') : vert;
      this._edgeShader = new Shader({
        glProgram: glProgramFrom(GlProgram, edgeVert, this._depthFragment(color, true), `${name}-edge`),
        resources: this._edgeResources(shader, null),
      });
      this._vdepthShader = this._vdepthTwin(baseVert, color, shader, null, `${name}-vdepth`);
    }
    // N-299's mark, or (pixel depth) N-482's floor mark.
    this._markShader = this._markTwinGl(shader, vert, color, null, `${name}-mark`, baseVert);
    return shader;
  }

  /**
   * DX-DEPTH (F5 v2): an edge program's resources, its colour twin's (the atlas, the LUT, the uniform group, the twin page;
   * `statics`: the statics, and the poses of a by-row one).
   */
  _edgeResources(shader, statics) {
    const r = shader.resources;
    const out = { uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uniforms: r.uniforms };
    if (this._pixelDepth) {
      out.uMaps = this._pixelDepth.maps;
      out.uMapsLut = this._mapsTable;
    }
    if (statics !== null) {
      out.uStatics = statics;
      Object.assign(out, this._animRes);
      if (r.uPoses) out.uPoses = r.uPoses;
    }
    return out;
  }

  /**
   * E-162: where the statics go, and the indexed program (spriteIndexed.js: the plain sprite vertex shader reading
   * them by row) over the split program's resources and uniform group. WebGL: a texture made at its full height;
   * WebGPU: a read-only storage buffer over the same copy.
   */
  _makeIndexedShader(name) {
    if (this._useWebGpu) return this._makeIndexedGpuShader(name);
    const width = STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW;
    // DX-ONEPATH step 2: a follower's texture is its owner's.
    const height = this._keyOwner !== null ? this._keyOwner._staticsHeight
      : staticsTextureHeight(this._rowStatics.length / GPU_INDEXED_STATIC_FLOATS);
    const max = this._statics.maxSize | 0;
    if (width > max || height > max) {
      throw new Error(
        `WeedJS: renderer.indexedSprites needs a ${width} x ${height} texture for ${this.capacity} sprites, and this GPU ` +
          `allows ${max} texels a side: turn the option off or lower renderer.maxVisibleRenderables.`
      );
    }
    this._staticsHeight = height;
    // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep the texture and what it holds.
    if (this._staticsSource === null) this._staticsSource = this._statics.make(this._rowStaticsU32, width, height, `${name}-statics`);
    const shaders = this._engineShaders;
    const indexedBase = shaders?.spriteVert ? spriteIndexedVertex(shaders.spriteVert) : null;
    const indexedVertex = this._opaqueVertex(indexedBase);
    const color = pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders);
    const glProgram = glProgramFrom(GlProgram, indexedVertex, this._opaqueFragment(color), `${name}-indexed`);
    const r = this.shader.resources;
    const resources = {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uniforms: r.uniforms,
      uStatics: this._staticsSource,
      ...this._animRes,
    };
    if (this._pixelDepth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    const shader = new Shader({ glProgram, resources });
    if (this._pixelDepth && indexedVertex) {
      this._edgeIndexedShader = new Shader({
        glProgram: glProgramFrom(GlProgram, this._depthVertex(indexedBase, 'edge'), this._depthFragment(color, true), `${name}-indexed-edge`),
        resources: this._edgeResources(shader, this._staticsSource),
      });
      this._vdepthIndexedShader = this._vdepthTwin(indexedBase, color, shader, this._staticsSource, `${name}-indexed-vdepth`);
    }
    this._markIndexedShader = this._markTwinGl(shader, indexedVertex, color, this._staticsSource, `${name}-indexed-mark`, indexedBase);
    return shader;
  }

  /**
   * The indexed program on WebGPU (spriteIndexedWgsl) and its depth twins; E-567: with `rows`, the same programs drawing a
   * keyed frame by queue row (spriteRowsWgsl over each one's source), the pose buffer they read (made here once) and the
   * by-row twins.
   */
  _makeIndexedGpuShader(name, rows = false) {
    if (rows && this._poseSource === null) {
      // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep it. Written by the statics helper alone
      // (_uploadPoseRows): Pixi's GC must not make it again from this copy (it holds the last poses, but nothing asks).
      this._poseSource = new Buffer({ data: this._poseRows, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-poses` });
      this._poseSource.autoGarbageCollect = false;
    }
    const byRow = rows ? (source) => spriteRowsWgsl(source, this._poseBlock) : (source) => source;
    const kind = rows ? 'rows' : 'indexed';
    const bytes = this._rowStatics.byteLength;
    const max = this._statics.maxStorageBytes || 0;
    if (bytes > max) {
      throw new Error(
        `WeedJS: renderer.indexedSprites needs a storage buffer of ${bytes} bytes for ${this.capacity} sprites, and this ` +
          `GPU binds ${max}: turn the option off or lower renderer.maxVisibleRenderables.`
      );
    }
    // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep the buffer and what it holds.
    if (this._staticsSource === null) {
      this._staticsSource = new Buffer({
        data: this._rowStatics,
        usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
        label: `${name}-statics`,
      });
      // E-187: a keyed batch's statics live on the GPU alone (its scatter's compute pass writes them; this copy stays at
      // zeros): Pixi must never make the buffer again from it, as its resource GC would after a minute undrawn.
      if (this.keyed) this._staticsSource.autoGarbageCollect = false;
    }
    const shaders = this._engineShaders;
    // DX-DEPTH: over the split program's group.
    const depth = this._pixelDepth !== null && !!shaders?.sprite;
    const plainSource = shaders?.sprite && this.gbuf ? gbufAttributeWgsl(shaders.sprite) : shaders?.sprite;
    const indexedSource = plainSource ? spriteIndexedWgsl(plainSource) : null;
    const faces = this._depthFaces;
    // E-378: the edge program's module of its own when its vertex culls (a nearest atlas) or runs over every instance.
    const plainEdge = this._pixelDepth?.plainEdge === true;
    const depthOf = (cull, edge = false) =>
      pixelDepthWgsl(indexedSource, { gbuf: this.gbuf, faces, cull, plainEdge: edge && plainEdge });
    // E-500: as the plain program's (_makeSpriteShader).
    const vertexDepthOnly = this._vertexDepthOnly();
    // E-569: a keyed batch with the opaque pass draws its keyed frames at the painter's depth of each draw slot, which the
    // pass's program (_makeOpaquePassGpu, from the same source) writes.
    const opaqueKeyed = this._opWanted && this.keyed && !depth && !!indexedSource;
    if (opaqueKeyed && !rows) this._colorIndexedWgsl = indexedSource;
    const program = depth ? depthOf(!faces ? 'none' : vertexDepthOnly ? 'heights' : 'flat')
      : opaqueKeyed ? opaqueKeyedDepthWgsl(indexedSource, false) : indexedSource;
    const entry = this._premultiplyAlpha ? 'mainFrag' : 'mainFragAdd';
    const gpuProgram = instancedSpriteIndexedGpuProgram(GpuProgram, program && byRow(program), entry, `${name}-${kind}`,
      { maps: depth, poses: rows });
    const r = this.shader.resources;
    const resources = {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uniforms: r.uniforms,
      uStatics: this._staticsSource,
      ...this._animRes,
    };
    if (rows) resources.uPoses = this._poseSource;
    if (depth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    const shader = new Shader({ gpuProgram, resources });
    if (depth) {
      const edge = new Shader({
        gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(faces || plainEdge ? depthOf('none', true) : program),
          `${entry}Edge`, `${name}-${kind}-edge`, { maps: true, poses: rows }),
        resources: this._edgeResources(shader, this._staticsSource),
      });
      const vdepth = faces && !vertexDepthOnly
        ? new Shader({
            gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(depthOf('heights')), entry, `${name}-${kind}-vdepth`,
              { maps: true, poses: rows }),
            resources: this._edgeResources(shader, this._staticsSource),
          })
        : null;
      // N-482: the floor mark (as the plain program's).
      const mark = this.floorMarkOn
        ? new Shader({
            gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(depthOf('floorMark')),
              `${entry}FloorMark`, `${name}-${kind}-mark`, { maps: true, poses: rows }),
            resources: this._edgeResources(shader, this._staticsSource),
          })
        : null;
      if (rows) {
        this._edgeRowShader = edge;
        this._vdepthRowShader = vdepth;
        this._markRowShader = mark;
      } else {
        this._edgeIndexedShader = edge;
        this._vdepthIndexedShader = vdepth;
        this._markIndexedShader = mark;
      }
    } else if (this.stencilMarkOn && program) {
      // N-299: the mark's twin over the same module (lightEdges.js entityMarkWgsl).
      const mark = new Shader({
        gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(entityMarkWgsl(program)), ENTITY_MARK_ENTRY,
          `${name}-${kind}-mark`, { poses: rows }),
        resources: this._edgeResources(shader, this._staticsSource),
      });
      if (rows) this._markRowShader = mark;
      else this._markIndexedShader = mark;
    }
    return shader;
  }

  /**
   * E-448: the opaque pass (opaquePass.js): its rows and a buffer of them a ring slot, each with a geometry (the statics as
   * the batch's own geometry reads them, the painter slot), the pose texture the pose buffer is copied into, its program
   * (opaqueVertex and opaqueFragment over the colour program's sources) over the colour program's resources and uniform
   * group, unblended with the depth tested and written, the step that copies the poses before it, and the depth-testing
   * twin of the batch's own state.
   */
  _makeOpaquePass(name, textures) {
    const cap = this.capacity;
    const poseWords = this._floats;
    this._makeOpaqueRows(name);
    this._opTextures = textures;
    this._opPoseRows = opaquePoseTextureRows(cap, poseWords);
    this._opPoseSource = textures.make(new Uint32Array(OPAQUE_POSE_TEXELS * 4 * this._opPoseRows), OPAQUE_POSE_TEXELS,
      this._opPoseRows, `${name}-opaque-poses`);
    const r = this.shader.resources;
    this._opShader = new Shader({
      glProgram: glProgramFrom(GlProgram, opaqueVertex(this._colorVertex), opaqueFragment(this._colorFragment),
        `${name}-opaque`),
      resources: { uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uniforms: r.uniforms, uOpPoses: this._opPoseSource },
    });
    if (this._rowShader !== null && this._colorRowVertex !== '') {
      // A by-row keyed frame's: its rows read their pose from the queue's columns (uPoses) and their statics by key
      // (uStatics), as the batch's by-row program does, at the draw slot each carries.
      this._makeOpaqueKeyedRows(name, OPAQUE_KEYED_ROW_FLOATS, '-opaque-rows');
      const rr = this._rowShader.resources;
      this._opRowShader = new Shader({
        glProgram: glProgramFrom(GlProgram, opaqueRowVertex(this._colorRowVertex, true), opaqueFragment(this._colorFragment),
          `${name}-opaque-rows`),
        resources: {
          uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...this._animRes, uPoses: rr.uPoses,
        },
      });
    }
    this._makeOpaqueInnerGl(name, textures);
    this._makeOpaqueMeshes(name, true);
  }

  /**
   * E-577: the inner draw on WebGL (opaquePass.js opaqueInnerGlsl): the split and by-row programs over the opaque ones'
   * vertex shaders and the batch's blending fragment shader, their resources and the frames' rectangles' record texture
   * (setFrameTexels fills it); none on the pixel grid, or with more rows than its depth step leaves room for.
   */
  _makeOpaqueInnerGl(name, textures) {
    const color = this._colorFragment;
    const split = this.capacity <= OPAQUE_INNER_GL_MAX_ROWS ? opaqueInnerGlsl(opaqueVertex(this._colorVertex), color) : null;
    if (split === null) return;
    const r = this.shader.resources;
    this._opRectLabel = `${name}-opaque-rects`;
    this._opRectRows = 1;
    this._opRectSource = textures.make(new Uint32Array(OPAQUE_POSE_TEXELS * 4), OPAQUE_POSE_TEXELS, 1, this._opRectLabel);
    this._opInnerShader = new Shader({
      glProgram: glProgramFrom(GlProgram, split, color, `${name}-opaque-inner`),
      resources: {
        uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uniforms: r.uniforms, uOpPoses: this._opPoseSource,
        uOpRects: this._opRectSource,
      },
    });
    const rows = this._opRowShader !== null ? opaqueInnerGlsl(opaqueRowVertex(this._colorRowVertex, true), color) : null;
    if (rows !== null) {
      const rr = this._rowShader.resources;
      this._opInnerRowShader = new Shader({
        glProgram: glProgramFrom(GlProgram, rows, color, `${name}-opaque-rows-inner`),
        resources: {
          uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...this._animRes, uPoses: rr.uPoses,
          uOpRects: this._opRectSource,
        },
      });
    }
  }

  /**
   * E-577: the frames' rectangles into WebGL's record texture, OPAQUE_POSE_TEXELS a row (a texel each: the floats' bits),
   * a new texture where they need more rows than it has.
   * @param {Float32Array} rects
   */
  _uploadOpaqueRectsGl(rects) {
    const width = OPAQUE_POSE_TEXELS;
    const rows = Math.max(1, Math.ceil(rects.length / (OPAQUE_RECT_FLOATS * width)));
    const bits = new Uint32Array(rows * width * 4);
    bits.set(new Uint32Array(rects.buffer, rects.byteOffset, rects.length));
    const textures = this._opTextures;
    if (rows !== this._opRectRows || typeof textures.upload !== 'function') {
      this._opRectRows = rows;
      this._opRectSource = textures.make(bits, width, rows, this._opRectLabel);
      this._opInnerShader.resources.uOpRects = this._opRectSource;
      if (this._opInnerRowShader !== null) this._opInnerRowShader.resources.uOpRects = this._opRectSource;
    } else {
      textures.upload(this._opRectSource, bits, width, rows, 0, rows);
    }
  }

  /**
   * E-569: the opaque pass on WebGPU: the split frames' rows as on WebGL, read by a WGSL program (opaqueVertexWgsl and
   * opaqueFragmentWgsl over the colour program's source) that takes each row's pose from the batch's own pose stream bound
   * as storage (nothing copied); and with keyed frames (drawn by their pose stream) rows of a draw slot each and their
   * program (opaqueSlotsVertexWgsl over the indexed one's source), which reads the slot's key and pose from the slot and
   * pose streams and its statics by that key, as the batch's indexed program does. Each frame binds the streams of the
   * ring slot it drew from (_bindOpaqueStreams).
   */
  _makeOpaquePassGpu(name) {
    this._makeOpaqueRows(name);
    const r = this.shader.resources;
    const splitSource = opaqueVertexWgsl(this._colorWgsl);
    this._opShader = new Shader({
      gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(splitSource), `${name}-opaque`),
      resources: { uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uniforms: r.uniforms, uOpPoses: this._buffers[0] },
    });
    // E-576: the inner draw's programs over the same sources, the frames' solid rectangles beside (setFrameTexels fills them).
    const innerSplit = opaqueInnerWgsl(splitSource, { depthPast: this._opDepthPast });
    if (innerSplit !== null) {
      this._opRectBuffer = new Buffer({ data: this._opRects, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-opaque-rects` });
      this._opInnerShader = new Shader({
        gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, innerSplit, `${name}-opaque-inner`, { inner: true }),
        resources: {
          uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uniforms: r.uniforms, uOpPoses: this._buffers[0],
          uOpRects: this._opRectBuffer,
        },
      });
    }
    if (this.keyed && this._indexedShader !== null && this._colorIndexedWgsl !== '') {
      this._makeOpaqueKeyedRows(name, OPAQUE_SLOT_FLOATS, '-opaque-slots');
      const ir = this._indexedShader.resources;
      // E-567: a batch that draws its keyed frames by queue row reads each slot's row from its pose stream, the pose at that
      // row from the queue's pose columns (its by-row program's uPoses).
      const rows = this.posesByRow;
      const vertex = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(this._colorIndexedWgsl, true), { poseBlock: rows ? this._poseBlock : 0 });
      const resources = {
        uTexture: ir.uTexture, uSampler: ir.uSampler, uTexLut: ir.uTexLut, uniforms: ir.uniforms, uStatics: ir.uStatics, ...this._animRes,
        uOpPoses: this._buffers[0], uOpSlots: this._slotBuffers[0],
      };
      if (rows) resources.uPoses = this._poseSource;
      const label = `${name}-opaque-${rows ? 'rows' : 'slots'}`;
      this._opRowShader = new Shader({
        gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(vertex), label, { keyed: true, poses: rows }),
        resources,
      });
      const inner = this._opRectBuffer !== null ? opaqueInnerWgsl(vertex, { depthPast: this._opDepthPast }) : null;
      if (inner !== null) {
        this._opInnerRowShader = new Shader({
          gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, inner, `${label}-inner`, { keyed: true, poses: rows, inner: true }),
          resources: { ...resources, uOpRects: this._opRectBuffer },
        });
      }
    }
    this._makeOpaqueMeshes(name, false);
  }

  /** E-448: the split frames' opaque rows (OPAQUE_ROW_FLOATS a row), a buffer of them a ring slot, each with a geometry. */
  _makeOpaqueRows(name) {
    this._opRows = new Float32Array(this.capacity * OPAQUE_ROW_FLOATS);
    this._opRowsU32 = new Uint32Array(this._opRows.buffer);
    const buffer = (label) => new Buffer({ data: this._opRows, usage: this._vertexUsage, label });
    this._opBuffers = [buffer(`${name}-opaque`), buffer(`${name}-opaque-ring`)];
    const stride = OPAQUE_ROW_FLOATS * 4;
    this._opGeometries = this._opBuffers.map((buf) => {
      const geometry = new Geometry({
        attributes: {
          aQuad: { buffer: this._quad, format: 'float32x2' },
          aInstScale: { buffer: buf, format: 'float32x2', stride, offset: 0, instance: true },
          aInstAnchor: { buffer: buf, format: 'float32x2', stride, offset: 8, instance: true },
          aInstDepth: { buffer: buf, format: 'float32', stride, offset: 16, instance: true },
          aInstTintBits: { buffer: buf, format: 'float32', stride, offset: 20, instance: true },
          aInstTexId: { buffer: buf, format: 'float32', stride, offset: 24, instance: true },
          aInstTileInv: { buffer: buf, format: 'float32x2', stride, offset: 28, instance: true },
          aInstTileOff: { buffer: buf, format: 'float32x2', stride, offset: 36, instance: true },
          aInstSlot: { buffer: buf, format: 'float32', stride, offset: POSE_STATIC_FLOATS * 4, instance: true },
        },
        indexBuffer: this._index,
      });
      geometry.instanceCount = 0;
      return geometry;
    });
  }

  /**
   * E-448: the keyed frames' opaque rows, `floats` a row (by queue row on WebGL: the row, the key, the draw slot; E-569, by
   * pose stream on WebGPU: the draw slot), a buffer of them a ring slot (`label` after the batch's name), each with a
   * geometry of the attributes its program reads.
   */
  _makeOpaqueKeyedRows(name, floats, label) {
    this._opKeyedRows = new Float32Array(this.capacity * floats);
    const keyedBuffer = (suffix) => new Buffer({ data: this._opKeyedRows, usage: this._vertexUsage, label: `${name}${label}${suffix}` });
    this._opKeyedBuffers = [keyedBuffer(''), keyedBuffer('-ring')];
    const ks = floats * 4;
    this._opKeyedGeometries = this._opKeyedBuffers.map((buf) => {
      const attributes = floats === OPAQUE_KEYED_ROW_FLOATS
        ? {
            aQuad: { buffer: this._quad, format: 'float32x2' },
            // DX-GPUANIM phase 6: the row word as the by-row stream holds it (gpuPack.c opaque_keyed_rows copies it).
            aInstRow: { buffer: buf, format: 'uint32', stride: ks, offset: 0, instance: true },
            aInstSlot: { buffer: buf, format: 'float32', stride: ks, offset: 4, instance: true },
            aInstPainter: { buffer: buf, format: 'float32', stride: ks, offset: 8, instance: true },
          }
        : {
            aQuad: { buffer: this._quad, format: 'float32x2' },
            aInstPainter: { buffer: buf, format: 'float32', stride: ks, offset: 0, instance: true },
          };
      const geometry = new Geometry({ attributes, indexBuffer: this._index });
      geometry.instanceCount = 0;
      return geometry;
    });
  }

  /**
   * E-448: the opaque mesh (unblended, the depth tested and written) in its host, after the step that copies the poses
   * (`poseStep`, WebGL: _copyOpaquePoses), and the depth-testing twin of the batch's own state.
   */
  _makeOpaqueMeshes(name, poseStep) {
    const opaque = new State();
    opaque.blend = false;
    opaque.depthTest = true;
    opaque.depthMask = true;
    opaque.culling = false;
    this.opaqueMesh = new Mesh({ geometry: this._opGeometries[0], shader: this._opShader, state: opaque, label: `${name}-opaque` });
    this.opaqueMesh.cullable = false;
    this.opaqueHost = new Container();
    this.opaqueHost.label = `${name}-opaque-pass`;
    // E-448: the opaque pass's step before its mesh, where the mesh's draw is: this frame's poses into the pass's pose
    // texture (_copyOpaquePoses), on the GPU.
    if (poseStep) this.opaqueHost.addChild(new RenderStep('weed-opaque-poses', (renderer) => this._copyOpaquePoses(renderer)));
    this.opaqueHost.addChild(this.opaqueMesh);
    this.opaqueHost.visible = false;
    const tested = new State();
    tested.blend = true;
    tested.blendMode = this._blendState.blendMode;
    tested.depthTest = true;
    tested.depthMask = false;
    tested.culling = false;
    this._depthState = tested;
    this.opaqueOn = true;
  }

  /**
   * E-448: what each textureId's frame's texels hold (textureLutTexels of the LUT this batch draws with), which the opaque
   * pass reads to choose its rows; an empty table (or none) keeps every row out. With `solid` (textureLutSolid), each
   * frame's solid texels, by which a frame's rows say whether the pass pays (setOpaqueView). E-576: with `rects`
   * (textureLutSolidRects), each frame's largest solid rectangle: where some frame has one, the pass draws its inner
   * programs over them (opaquePass.js opaqueInnerWgsl, E-577 on WebGL opaqueInnerGlsl), and the cover counts the solid
   * texels of the frames it draws (a rectangle past its insets), as the pass's cost was measured by them (opaquePassPays);
   * counted by the rectangles' areas, a third smaller in bunnyMark's frame, keyedPackStressScene (20 000 at scale 1) refused
   * the pass and drew 3.30 ms a frame on the GTX 1650 instead of 1.89 with it.
   * @param {Uint8Array|null} texels
   * @param {Float32Array|null} [solid]
   * @param {{ rects: Float32Array, area: Float32Array }|null} [rects]
   */
  setFrameTexels(texels, solid = null, rects = null) {
    this._opTexels = texels instanceof Uint8Array ? texels : new Uint8Array(0);
    this._opSolid = solid instanceof Float32Array ? solid : new Float32Array(0);
    // E-576: with the inner draw's programs and some frame's solid rectangle, the pass draws them, over the rectangles.
    const area = rects !== null && rects.area instanceof Float32Array ? rects.area : null;
    this._opInner = this._opInnerShader !== null && area !== null && rects.rects instanceof Float32Array && area.some((a) => a > 0);
    this._opArea = this._opSolid;
    if (this._opInner) {
      this._opRects = rects.rects;
      if (this._opRectBuffer !== null) this._opRectBuffer.data = this._opRects;
      else this._uploadOpaqueRectsGl(this._opRects);
      if (this._opSolid.length > 0) {
        const solid = this._opSolid;
        const cover = new Float32Array(solid.length);
        for (let i = 0; i < cover.length; i++) cover[i] = i < area.length && area[i] > 0 ? solid[i] : 0;
        this._opArea = cover;
      }
    }
    this._opTexelsVersion++;
  }

  /**
   * E-448: the view the next frames are drawn at: the world's px to the target's (the camera's zoom times the resolution)
   * and the target's pixels. The opaque pass draws a frame when its rows cover enough of it (opaquePass.js
   * opaquePassPays); without a view (0 pixels), whenever its rows' frames average OPAQUE_ROW_PIXELS.
   * @param {number} zoom
   * @param {number} pixels
   */
  setOpaqueView(zoom, pixels) {
    this._opZoom = zoom > 0 ? +zoom : 1;
    this._opScreen = pixels > 0 ? +pixels : 0;
  }

  /**
   * N-472: the fragments a pixel the pass covers still shades on this GPU (opaquePass.js opaqueFragmentsKept), by which
   * the pass says whether it pays.
   * @param {number} kept
   */
  setOpaqueKept(kept) {
    this._opKept = kept > 0 ? +kept : OPAQUE_FRAGMENTS_KEPT;
  }

  /** E-448: whether the opaque pass over `rows` rows whose cover _opCover holds pays at the view (always, areas unknown). */
  _opaquePays(rows) {
    if (this._opArea.length === 0) return true;
    const z = this._opZoom;
    return opaquePassPays(this._opCover[0] * z * z, this._opScreen, rows, this._opKept);
  }

  /**
   * E-448: whether the opaque pass may draw from the next upload on (the caller's: a frame whose target has no depth
   * buffer, or whose painter draws other things between the batch's instances, must not).
   * @param {boolean} on
   */
  setOpaqueAllowed(on) {
    this._opAllowed = !!on;
  }

  /**
   * DBG-2: the entities layer's blend (layer.blendMode) on the batch's mesh and its edge pass; the depth twins made later
   * take it from the blend state. The opaque pass drops itself while it is not 'normal' (_commitOpaque).
   * @param {string} mode
   */
  setLayerBlend(mode) {
    this.mesh.blendMode = mode;
    this._blendState.blendMode = mode;
    if (this.edgeMesh !== null) this.edgeMesh.blendMode = mode;
    // N-467: the vertex-depth twin (the flat face instances' opaque draw) took its blend once, when made.
    if (this.vdepthMesh !== null) this.vdepthMesh.blendMode = mode;
  }

  /** E-448: this frame draws no opaque pass (the batch's own mesh blends every instance, untested, as without it). */
  dropOpaquePass() {
    if (this.opaqueHost === null) return;
    this.opaqueHost.visible = false;
    if (this.mesh.state !== this._blendState) this.mesh.state = this._blendState;
  }

  /**
   * Whether this frame leaves the opaque pass's rows unbuilt (and the pass undrawn). While the pass does not pay at this
   * view its rows, every drawn one's, are not built every frame: the cover moves slowly, so it is worked out again every
   * OPAQUE_RECHECK_FRAMES frames, or at once when the zoom, the target or the frames' texels change. Built every frame they
   * cost Pixi 1.29 -> 1.71 ms a frame in Predator (by queue row) and 0.52 -> 1.21 in boids (the split's statics move every
   * frame there).
   * @returns {boolean}
   */
  _skipOpaqueBuild() {
    if (this._opSkipFrames <= 0 || this._opSkipZoom !== this._opZoom || this._opSkipScreen !== this._opScreen
      || this._opSkipTexels !== this._opTexelsVersion) return false;
    this._opSkipFrames--;
    this.dropOpaquePass();
    return true;
  }

  /** The opaque pass does not pay (or has no rows): not drawn, nor its rows built, for OPAQUE_RECHECK_FRAMES frames. */
  _refuseOpaquePass() {
    this._opSkipFrames = OPAQUE_RECHECK_FRAMES;
    this._opSkipZoom = this._opZoom;
    this._opSkipScreen = this._opScreen;
    this._opSkipTexels = this._opTexelsVersion;
    this.dropOpaquePass();
  }

  /**
   * E-448: the opaque pass over the `n` instances the upload just drew from ring slot _lastRing: its rows rebuilt from
   * the statics when they moved since they were built (_staticVersion), the rows did or the frames' texels did, and
   * uploaded into that ring slot's buffer when it holds older ones; the batch's own mesh testing the depth while the pass
   * draws. Its poses go into the pass's texture at render time (_copyOpaquePoses); E-569: on WebGPU its program reads
   * that ring slot's pose stream itself.
   * @param {number} n
   */
  _commitOpaque(n) {
    if (n <= 0 || !this._opAllowed || this.mesh.blendMode !== 'normal') {
      this.dropOpaquePass();
      return;
    }
    if (this._opBuiltStatics !== this._staticVersion || this._opBuiltRows !== n || this._opBuiltTexels !== this._opTexelsVersion) {
      if (this._skipOpaqueBuild()) return;
      this._opCount = buildOpaqueRows(this.staticData, this.staticDataU32, POSE_STATIC_FLOATS, n, this._opTexels, this._opArea,
        this._opRows, this._opRowsU32, this._opCover);
      this._opBuiltStatics = this._staticVersion;
      this._opBuiltRows = n;
      this._opBuiltTexels = this._opTexelsVersion;
      this._opVersion++;
    }
    const m = this._opCount;
    if (m <= 0 || !this._opaquePays(m)) {
      this._refuseOpaquePass();
      return;
    }
    this._opSkipFrames = 0;
    const ring = this._lastRing;
    if (this._opRingVersion[ring] !== this._opVersion) {
      this._opBuffers[ring].update(m * OPAQUE_ROW_FLOATS * 4);
      this._opRingVersion[ring] = this._opVersion;
    }
    const geometry = this._opGeometries[ring];
    geometry.instanceCount = m;
    const shader = this._opInner ? this._opInnerShader : this._opShader;
    if (this._useWebGpu) this._bindOpaqueStreams(shader, ring);
    this._showOpaque(OPAQUE_KIND_POSE, shader, geometry);
  }

  /**
   * E-448: the opaque pass over a by-row keyed frame's `n` draw slots, just packed (_sharedPose: each one's queue row,
   * _sharedSlots: its key; `q`: the queue, whose alpha and texture columns choose the rows), built by the kernel (E-479)
   * and uploaded every frame (the painter's order moves), at the painter's depth step of `ctx`. E-569: on WebGPU, over a
   * keyed frame drawn by its pose stream (the rows the draw slots alone, the queue rows read through the pack's index
   * list), whose program reads that ring slot's slot and pose streams. DX-GPUANIM phase 6: on WebGPU a by-row frame's
   * slots name their queue rows in the row stream (`byRow`), whose slots are instances (a piece root's are left out).
   * DX-ONEPATH step 1(c): `rows`, `slots` and `indexByte` the frame's (pre-render's keyed frames carry their own).
   * @param {number} n
   * @param {object} q
   * @param {object} ctx
   * @param {boolean} [byRow]
   * @param {Float32Array} [rows]
   * @param {Float32Array} [slots]
   * @param {number} [indexByte]
   */
  _commitOpaqueRows(n, q, ctx, byRow = false, rows = this._sharedPose, slots = this._sharedSlots, indexByte = this._keyedPack.indexByte) {
    if (n <= 0 || !this._opAllowed || this.mesh.blendMode !== 'normal' || this._opRowShader === null) {
      this.dropOpaquePass();
      return;
    }
    if (this._skipOpaqueBuild()) return;
    // The cover moves slowly: worked out again after a while, or when the rows drawn change by more than an eighth.
    const recheck = this._opCoverFrames <= 0 || this._opCoverTexels !== this._opTexelsVersion
      || Math.abs(n - this._opCoverRows) * 8 > this._opCoverRows;
    const gpu = this._useWebGpu;
    const m = gpu
      ? opaqueKeyedSlotsWasm(this._gpuPack, q, indexByte, n, this._opTexels, this._opArea, OPAQUE_FRAME_MASK,
        this._sharedTables, this._sharedOpaque, recheck ? this._opCover : null, byRow ? rows : null)
      : opaqueKeyedRowsWasm(this._gpuPack, q, rows, slots, n, this._opTexels, this._opArea,
        OPAQUE_FRAME_MASK, this._sharedTables, this._sharedOpaque, recheck ? this._opCover : null);
    if (recheck) {
      this._opCoverFrames = OPAQUE_RECHECK_FRAMES;
      this._opCoverRows = n;
      this._opCoverTexels = this._opTexelsVersion;
    } else {
      this._opCoverFrames--;
    }
    if (m <= 0 || !this._opaquePays(m)) {
      this._refuseOpaquePass();
      return;
    }
    this._opSkipFrames = 0;
    const floats = gpu ? OPAQUE_SLOT_FLOATS : OPAQUE_KEYED_ROW_FLOATS;
    this.copyIn(this._opKeyedRows, this._sharedOpaque, m * floats);
    const group = this.shader.resources.uniforms;
    const step = 1 / (ctx.depthDenom > 0 ? ctx.depthDenom : this.capacity + 1);
    if (group.uniforms.uOpDepth !== step) {
      group.uniforms.uOpDepth = step;
      group.update();
    }
    const ring = this._lastRing;
    this._opKeyedBuffers[ring].update(m * floats * 4);
    const geometry = this._opKeyedGeometries[ring];
    geometry.instanceCount = m;
    const shader = this._opInner && this._opInnerRowShader !== null ? this._opInnerRowShader : this._opRowShader;
    if (gpu) this._bindOpaqueStreams(shader, ring);
    this._showOpaque(OPAQUE_KIND_KEYED_ROWS, shader, geometry);
  }

  /**
   * E-569 (WebGPU): the streams the opaque program `shader` reads as storage, ring slot `ring`'s, which this frame drew
   * from: the pose stream, and the slot stream of the keyed frames' program.
   */
  _bindOpaqueStreams(shader, ring) {
    const resources = shader.resources;
    resources.uOpPoses = this._buffers[ring];
    if (shader === this._opRowShader || shader === this._opInnerRowShader) resources.uOpSlots = this._slotBuffers[ring];
  }

  /** E-448: the opaque mesh draws `geometry` with `shader` (a frame of `kind`), and the batch's own mesh tests the depth. */
  _showOpaque(kind, shader, geometry) {
    this._opKind = kind;
    const mesh = this.opaqueMesh;
    if (mesh.shader !== shader) mesh.shader = shader;
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    this.opaqueHost.visible = true;
    if (this.mesh.state !== this._depthState) this.mesh.state = this._depthState;
  }

  /**
   * E-448 (OpaquePoseStep, at render time): this frame's pose buffer (ring slot _lastRing, uploaded now if Pixi has not
   * yet) into the opaque pass's pose texture, the texture rows its rows reach, on the GPU.
   * @param {object} renderer
   */
  _copyOpaquePoses(renderer) {
    if (this.opaqueHost === null || !this.opaqueHost.visible || this._opKind !== OPAQUE_KIND_POSE) return;
    const rows = opaquePoseTextureRows(this._opBuiltRows, this._floats);
    this._opTextures.fromBuffer(renderer, this._opPoseSource, this._buffers[this._lastRing], OPAQUE_POSE_TEXELS,
      rows < this._opPoseRows ? rows : this._opPoseRows);
  }

  _show(on) {
    this.mesh.visible = on;
    if (this.edgeMesh !== null) this.edgeMesh.visible = on;
    if (this.markMesh !== null) this.markMesh.visible = on;
    if (this.vdepthMesh !== null) this.vdepthMesh.visible = on && this.vdepthShaderFor(this.mesh.shader) !== null;
    if (!on) this.dropOpaquePass();
  }

  /** The batch draws nothing this frame (its mesh and, with pixel depth, its edge pass hidden). */
  hide() {
    this._show(false);
  }

  /**
   * DX-DEPTH (F5 v2): the edge pass's twin of one of this batch's colour programs (the plain, the indexed or the by-row
   * one), or null without pixel depth.
   * @param {Shader} shader
   */
  edgeShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._edgeRowShader;
    if (shader === this._indexedShader && this._indexedShader !== null) return this._edgeIndexedShader;
    return this._edgeShader;
  }

  /** N-299: the mark's twin of one of this batch's colour programs, or null without the stencil mark. */
  markShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._markRowShader;
    if (shader === this._indexedShader && this._indexedShader !== null) return this._markIndexedShader;
    return this._markShader;
  }

  /**
   * N-299 (lightEdges.js): the mark's mesh over the batch's geometry, unblended, without depth, between the steps that set
   * the stencil mark (always, replace with 1) with the colour off and then turn the stencil off and the colour back on.
   * The caller puts the host after the batch's mesh: the mark draws every instance once, wherever the colour draws were
   * (the painter's chunks among them), and changes no pixel.
   */
  _makeMarkHost(name) {
    const state = new State();
    state.blend = false;
    // N-482: the floor mark tests the depth (its pixels a hair nearer than their own: pixelDepth.js FLOOR_MARK_BIAS).
    state.depthTest = this.floorMarkOn;
    state.depthMask = false;
    state.culling = false;
    this.markMesh = new Mesh({ geometry: this.geometry, shader: this._markShader, state, label: `${name}-mark` });
    this.markMesh.cullable = false;
    this.markHost = new Container();
    this.markHost.label = `${name}-mark`;
    this.markHost.addChild(stencilStep('weed-entity-mark', STENCIL_MARK, 1, 0));
    this.markHost.addChild(this.markMesh);
    this.markHost.addChild(stencilStep('weed-entity-mark', STENCIL_OFF, 0, 15));
  }

  /** N-299: the mark's mesh on the twin of the batch's mesh's program and on its geometry. */
  _pointMarkTwin() {
    const mark = this.markMesh;
    const shader = this.markShaderFor(this.mesh.shader);
    if (shader !== null && mark.shader !== shader) mark.shader = shader;
    if (mark.geometry !== this.mesh.geometry) mark.geometry = this.mesh.geometry;
  }

  /** DX-FACEDEPTH: the vertex-depth twin of one of this batch's colour programs, or null without faces. */
  vdepthShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._vdepthRowShader;
    if (shader === this._indexedShader && this._indexedShader !== null) return this._vdepthIndexedShader;
    return this._vdepthShader;
  }

  setAtlasSource(source) {
    if (!source) return;
    this.shader.resources.uTexture = source;
    this.shader.resources.uSampler = source.style;
    const sh = this.shadowShader;
    if (sh) {
      sh.resources.uTexture = source;
      sh.resources.uSampler = source.style;
    }
    const ix = this._indexedShader;
    if (ix) {
      ix.resources.uTexture = source;
      ix.resources.uSampler = source.style;
    }
    if (this._rowShader !== null) {
      this._rowShader.resources.uTexture = source;
      this._rowShader.resources.uSampler = source.style;
    }
    for (const edge of [this._edgeShader, this._edgeIndexedShader, this._edgeRowShader, this._opShader, this._opRowShader,
      this._vdepthShader, this._vdepthIndexedShader, this._vdepthRowShader, this._markShader, this._markIndexedShader,
      this._markRowShader]) {
      if (edge !== null) {
        edge.resources.uTexture = source;
        edge.resources.uSampler = source.style;
      }
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) {
      aux[i].resources.uTexture = source;
      aux[i].resources.uSampler = source.style;
    }
  }

  setLutSource(source) {
    if (!source) return;
    this.shader.resources.uTexLut = source;
    if (this.shadowShader) this.shadowShader.resources.uTexLut = source;
    if (this._indexedShader) this._indexedShader.resources.uTexLut = source;
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) aux[i].resources.uTexLut = source;
    if (this._rowShader !== null) this._rowShader.resources.uTexLut = source;
    for (const edge of [this._edgeShader, this._edgeIndexedShader, this._edgeRowShader, this._opShader, this._opRowShader,
      this._vdepthShader, this._vdepthIndexedShader, this._vdepthRowShader, this._markShader, this._markIndexedShader,
      this._markRowShader]) {
      if (edge !== null) edge.resources.uTexLut = source;
    }
  }

  /**
   * E-496: the maps table (mapsTable.js) for every program of the batch that reads the twin page: the colour programs and
   * their edge twins with pixel depth, the passes for the light.
   * @param {import('../vendor/pixi.min.js').TextureSource} source
   */
  setMapsTable(source) {
    if (!source || source === this._mapsTable) return;
    this._mapsTable = source;
    const list = [this.shader, this._indexedShader, this._rowShader, this._edgeShader, this._edgeIndexedShader, this._edgeRowShader,
      this._vdepthShader, this._vdepthIndexedShader, this._vdepthRowShader, this._markShader, this._markIndexedShader,
      this._markRowShader];
    for (let i = 0; i < list.length; i++) {
      const sh = list[i];
      if (sh && sh.resources.uMapsLut !== undefined) sh.resources.uMapsLut = source;
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) aux[i].resources.uMapsLut = source;
  }

  /** Match `_beginUpload` tileWorld when committing pre-packed rows. */
  setTargetSpace(useScreen, cameraX, cameraY, screenScale) {
    const tw = this._tileWorld;
    if (!tw) return;
    if (useScreen) {
      tw[0] = cameraX || 0;
      tw[1] = cameraY || 0;
      const s = screenScale || 1;
      tw[2] = s > 0 ? 1 / s : 1;
      tw[3] = 1;
    } else {
      tw[0] = 0;
      tw[1] = 0;
      tw[2] = 1;
      tw[3] = 0;
    }
  }

  /**
   * Call-level setup of upload(). Mutates this._uploadCtx.
   * @returns {object|null}
   */
  _beginUpload(q, opts) {
    // N-303 CR-18: the call's setup is makePackContext's (gpuQueueLayout.js; pre-render's packs use it too), on this
    // batch's own context. The batch adds the empty mesh and the tile world.
    const ctx = makePackContext(q, opts || EMPTY_UPLOAD_OPTS, this.capacity, this._uploadCtx);
    if (ctx === null) {
      this.geometry.instanceCount = 0;
      this._show(false);
      return null;
    }
    const tw = this._tileWorld;
    if (tw) {
      if (ctx.useScreen) {
        tw[0] = ctx.cameraX;
        tw[1] = ctx.cameraY;
        tw[2] = ctx.screenScale > 0 ? 1 / ctx.screenScale : 1;
        tw[3] = 1;
      } else {
        tw[0] = 0;
        tw[1] = 0;
        tw[2] = 1;
        tw[3] = 0;
      }
    }
    return ctx;
  }

  /** `indexed`: true for an indexed or keyed frame, 'rows' for a keyed frame drawn by queue row (E-201). */
  _finishUpload(out, stride, indexed = false) {
    this._drawSerial++;
    if (out <= 0) {
      this.geometry.instanceCount = 0;
      this._show(false);
      return 0;
    }
    this._show(true);
    const ring = this._ring;
    this._ring = ring ^ 1;
    this._lastRing = ring;
    const byRow = indexed === 'rows';
    const geometry = byRow ? this._rowGeometries[ring] : indexed ? this._indexedGeometries[ring] : this._geometries[ring];
    if (!byRow) {
      this._buffers[ring].update(out * stride);
      // DX-ONEPATH: this ring slot and this.data hold another kind of frame's rows, and the shared rows may too; and the
      // frames known to hold the GPU's keyed state are none.
      this._ringRowsVersion[ring] = -1;
      this._keyStreamValid = false;
      this._sameMask = 0;
    } else if (this._ringRowsVersion[ring] !== this._rowsVersion) {
      // DX-ONEPATH: a by-row keyed frame's row stream goes up when this ring slot's copy is older than this.data's.
      this._buffers[ring].update(out * stride);
      this._ringRowsVersion[ring] = this._rowsVersion;
    }
    if (indexed) {
      // E-162: the slot stream goes up when this ring slot's copy is older than the CPU one; the statics are the
      // texture's.
      if (this._ringSlotsVersion[ring] !== this._slotsVersion) {
        this._slotBuffers[ring].update(out * GPU_INDEXED_SLOT_FLOATS * 4);
        this._ringSlotsVersion[ring] = this._slotsVersion;
      }
    } else {
      // E-82: a ring slot's static copy goes up only when it is older than the CPU one.
      const statics = this._staticBuffers;
      if (statics && this._slotStaticVersion[ring] !== this._staticVersion) {
        statics[ring].update(out * POSE_STATIC_FLOATS * 4);
        this._slotStaticVersion[ring] = this._staticVersion;
      }
    }
    if (this.indexed) {
      // E-162: the program that reads this frame's layout.
      const shader = byRow ? this._rowShader : indexed ? this._indexedShader : this.shader;
      if (this.mesh.shader !== shader) this.mesh.shader = shader;
    }
    geometry.instanceCount = out;
    this.geometry = geometry;
    this.buffer = this._buffers[ring];
    this.mesh.geometry = geometry;
    if (this.edgeMesh !== null || this.vdepthMesh !== null) this._pointDepthTwins();
    if (this.markMesh !== null) this._pointMarkTwin();
    return out;
  }

  /** Upload `count` instances already written into `this.data`. */
  commitInstances(count) {
    return this._finishUpload(count | 0, this._strideBytes);
  }

  /**
   * Upload SoA views into instance buffer.
   * @param {object} q - typed array views + count
   * @param {object} [opts]
   * @param {number} [opts.space=0] - BATCH_SPACE.WORLD | SCREEN
   * @param {number} [opts.zoom=1]
   * @param {number} [opts.cameraX=0]
   * @param {number} [opts.cameraY=0]
   * @param {number} [opts.resolution=1] - RT scale (shadows/custom shader layers)
   * @param {number} [opts.depthMode=0] - painter draw order (BATCH_DEPTH.INDEX)
   * @param {number} [opts.worldHeight=1]
   * @param {Float32Array|null} [opts.texLut] - unused (LUT is a vertex texture); kept for callers
   * @param {number} [opts.texLutCount=0]
   * @param {Array|null} [opts.textures]
   * @param {Uint8Array|null} [opts.type] - render queue type (filter)
   * @param {number} [opts.includeType=-1] - only pack this type (e.g. 3 = light glow)
   * @param {number} [opts.excludeType0=-1]
   * @param {number} [opts.excludeType1=-1]
   * @param {Uint16Array|null} [opts.indices] - compact source indices (skips type filter)
   * @param {number} [opts.indexCount]
   */
  upload(q, opts) {
    this.gbufPacked = false;
    this.gbufInStatics = false;
    this.pieceFrameRows = 0;
    if (this.split) return this._uploadSplit(q, opts);
    const ctx = this._beginUpload(q, opts);
    if (!ctx) return 0;
    // W9d, close-out group B: gpuPack.wasm packs every call into the batch's rows of the render-queue memory, then
    // they are copied into its own (E-123); the JS packer it replaced is tests/reference/gpuPackJs.mjs.
    const out = this._gpuPack !== null
      ? packInstancedRowsWasm(this._gpuPack, q, ctx, this._sharedRows, this._floats, this.capacity, this.shadowCast)
      : -1;
    if (out < 0) return this._packRefused(this._strideBytes);
    if (out > 0) this.copyIn(this.data, this._sharedRows, out * this._floats);
    return this._finishUpload(out, this._strideBytes);
  }

  /**
   * Does staticData already hold this upload's statics (E-82)? True when the queue's staticGen is
   * known and unchanged, the rows are packed densely in the same number, under the same type filter
   * and, in screen space, at the same scale. Otherwise the key is set to this upload's, for the
   * full pack that follows.
   */
  _staticsCurrent(q, ctx) {
    const genView = q.staticGen;
    const gen = genView && genView.length ? genView[0] : 0;
    const rows = ctx.scanCount | 0;
    const scale = ctx.useScreen ? ctx.screenScale : 0;
    const filter = ctx.filterTypes
      ? ((ctx.hasInclude ? ctx.includeType + 1 : 0) | ((ctx.exclude0 + 1) << 8) | ((ctx.exclude1 + 1) << 16))
      : 0;
    if (gen !== 0 && !ctx.useIndices && gen === this._stGen && rows === this._stRows
      && scale === this._stScale && filter === this._stFilter) {
      return true;
    }
    this._stGen = gen;
    this._stRows = rows;
    this._stScale = scale;
    this._stFilter = filter;
    this._staticVersion++;
    return false;
  }

  /**
   * E-82b. A split batch's upload: the pose stream, and the statics when _staticsCurrent says the GPU's are
   * not this upload's. Through gpuPack.wasm (W9d); the values are a plain batch's. A split batch is a world-space
   * one with no pixel snap (a nearest atlas keeps 15-float rows) and no type filter, which the kernel takes. A keyed
   * batch draws every frame keyed (_uploadKeyed), or keeps the frame before: never split.
   */
  _uploadSplit(q, opts) {
    const ctx = this._beginUpload(q, opts);
    if (!ctx) return 0;
    if (this._keyOwner !== null) return this._uploadKeyedShared(q, ctx);
    if (this.keyed) return this._uploadKeyed(q, ctx);
    const current = this._staticsCurrent(q, ctx);
    const out = this._gpuPack !== null
      ? packSplitRowsWasm(this._gpuPack, q, ctx, this._sharedPose, current ? null : this._sharedStatic, this.capacity)
      : -1;
    if (out < 0) return this._packRefused(SPLIT_POSE_FLOATS * 4);
    if (out > 0) {
      this.copyIn(this.data, this._sharedPose, out * SPLIT_POSE_FLOATS);
      if (!current) this.copyIn(this.staticData, this._sharedStatic, out * POSE_STATIC_FLOATS);
    }
    const drawn = this._finishUpload(out, SPLIT_POSE_FLOATS * 4);
    if (this.opaqueOn) this._commitOpaque(drawn);
    return drawn;
  }

  /**
   * E-177. A keyed batch's frame: the poses and the slot pairs (each row's key and depth) in draw order, and the statics
   * of the sprites the emit marked changed and of the rows without a key, scattered into the texture by key (the statics
   * helper's scatter): 24 bytes a sprite and 64 an update, against 60 a sprite for a split frame. E-492: only the ones
   * the texture does not hold already (the pack compares each with the held words: a mark the texture took the frame
   * before, a keyless slot that holds the same row), a row whose texture word alone differs as a texture update. E-312: the marks say
   * what changed after the queue frame pre-render read from the header's DRAWN (the header's SINCE for this buffer), so
   * the texture is right after this frame whenever that is not past the last frame this batch drew keyed: a queue frame
   * it skipped, or one it kept, loses nothing. A frame stays keyed however many updates it sends (DX-ONEPATH: the dense
   * statics rewrite answers many changes). E-312 step 2: pre-render leaves an unmarked row's statics unwritten while
   * this batch draws keyed. DX-GPUANIM phase 6: a frame whose piece roots pre-render left to the GPU (the header's ROOTS
   * for its buffer) draws keyed by queue row, its roots expanded.
   * DX-ONEPATH step 2: a frame this batch cannot draw keyed (its marks count from past what the statics hold, roots in a
   * frame not by queue row, a pack the kernel declines) keeps the frame before on screen and asks for a frame with every
   * row marked (_keyedHold): never a split frame or roots expanded on the CPU.
   * @returns {number} the instances drawn (a frame kept: the frame before's)
   */
  _uploadKeyed(q, ctx) {
    const H = this._keyHeader;
    const buf = this.keyedBuffer & 1;
    // E-201: by queue row when the batch draws so and the queue has its pose columns here.
    const byRow = this.posesByRow && !!q.x && !!q.y && !!q.rotC && !!q.rotS;
    const roots = this.posesByRow ? Atomics.load(H, PIXI_KEYED_HEADER.ROOTS0 + buf) : 0;
    const frame = this.keyedFrame >>> 0;
    // E-312: the frame this buffer's marks count from, against the frame the texture holds.
    const since = Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + buf) >>> 0;
    const held = this._keyedHold(H, since, since > this._keyDrawn || (roots !== 0 && !byRow));
    if (held >= 0) return held;
    // DX-ONEPATH: a frame pre-render says holds what the frame two before it held, when that one holds what the GPU holds
    // now, is kept whole: no pack, no pose diff, nothing up (never the all-marked frame asked for: it must move DRAWN).
    if (byRow && roots === 0 && this._sameMask !== 0 && !ctx.useIndices && (ctx.scanCount | 0) === this._keyStreamScan
      && !this._askedAllMarked && this._keyStreamValid && this._keyStreamCount > 0) {
      const same = Atomics.load(H, PIXI_KEYED_HEADER.SAME0 + buf) >>> 0;
      if (same !== 0 && same === frame - 2 && this._holdsFrame(same)) return this._keepSameFrame(H, frame, q, ctx);
    }
    const k = this._keyedPack;
    // DX-ONEPATH: past the records the last dense frame would have needed its statics go dense anyway, so the pack lists no
    // more (none kept back where the statics' CPU copy reads every update, or where the statics never go dense).
    k.recordLimit = this._denseStatics && !(this._staticsMirror.length > 0 && this._columnTexCount !== 0)
      ? this._staticsRecordHint : 4294967295;
    // E-455 step 3: the words in the slots' statics where the pack can (no bands): its programs read them there.
    k.gbufStatics = this.gbuf;
    k.pieces = roots !== 0;
    const out = byRow
      ? packKeyedRowsByRowWasm(this._gpuPack, q, ctx, this._sharedPose, this._sharedSlots, k, this.capacity)
      : packKeyedRowsWasm(this._gpuPack, q, ctx, this._sharedPose, this._sharedSlots, k, this.capacity);
    if (out < 0) return this._keyedDeclined(H, q, ctx);
    // DX-GPUANIM phase 6 step 6: the rows of a frame whose roots went as their layers (instanceStarts maps them).
    this.pieceFrameRows = k.pieces ? ctx.scanCount | 0 : 0;
    if (k.piecesDropped && !this._piecesDroppedWarned) {
      this._piecesDroppedWarned = true;
      console.warn(`[WeedJS] Piece characters' layers passed the ${this.capacity} instances a frame holds: some were not `
        + 'drawn. Raise renderer.maxVisibleRenderables.');
    }
    // E-387: the words too, when it had their columns; E-455 step 3: or in the slots' statics.
    this.gbufPacked = k.gbufWritten;
    this.gbufInStatics = k.gbufInStatics === true;
    this._keyGbufPacked = this.gbufPacked;
    this._keyGbufInStatics = this.gbufInStatics;
    // The texture holds this queue frame now (its updates scattered below); pre-render marks from it on.
    this._keyedDrawnNow(H, frame);
    const n = k.updates;
    const nt = k.texUpdates;
    if (n > 0 || nt > 0 || k.over > 0) this._commitKeyedStatics(n, nt);
    else this._staticsRecordHint = 4294967295;
    // DX-ONEPATH: a by-row frame whose rows and slots are the last by-row frame's, as many: this.data, the slot copy and
    // the ring slots that took them hold them already (a still scene: nothing goes up).
    const kept = byRow && this._keyStreamValid && !k.streamChanged && out === this._keyStreamCount;
    let posesHeld = true;
    if (out > 0) {
      if (kept) {
        this.keyedCounts.streamKept++;
      } else {
        this.copyIn(this.data, this._sharedPose, byRow ? out : out * SPLIT_POSE_FLOATS);
        this.copyIn(this._slotData, this._sharedSlots, out * GPU_INDEXED_SLOT_FLOATS);
        this._slotsVersion++;
        this._rowsVersion++;
      }
      // N-202: a list's rows reach past its length (Pixi's entity list leaves out the glow rows, which sit before the
      // decorations' and bullets'), so the poses of every queue row go up, not of as many rows as the list holds.
      if (byRow) posesHeld = this._commitPoseRows(q, ctx.useIndices ? q.count | 0 : ctx.scanCount | 0, !kept);
    }
    // DX-ONEPATH: the frames known to hold what the GPU holds: this one's pack changed nothing the GPU holds (the stream,
    // the poses, the statics, the G-buffer words), so the ones before it still do; else this one alone.
    const unchanged = kept && posesHeld && n === 0 && nt === 0 && k.over === 0 && roots === 0
      && !(this.gbufPacked && k.gbufChanged);
    this._noteHeldFrame(frame, byRow && unchanged);
    if (!byRow || roots !== 0) this._sameMask = 0;
    this._keyStreamValid = byRow;
    this._keyStreamCount = out;
    this._keyStreamScan = ctx.scanCount | 0;
    const drawn = byRow ? this._finishUpload(out, 4, 'rows') : this._finishUpload(out, SPLIT_POSE_FLOATS * 4, true);
    // E-448: a frame drawn by queue row takes the opaque pass; a keyed frame drawn by its pose stream does on WebGPU
    // (E-569) in a batch that draws none by row (E-567: the pass's keyed program reads one layout), not on WebGL.
    if (this.opaqueOn && (byRow || (this._useWebGpu && !this.posesByRow))) this._commitOpaqueRows(drawn, q, ctx, byRow);
    else this.dropOpaquePass();
    return drawn;
  }

  /**
   * DX-ONEPATH step 2: a follower's frame (keyShare): its rows packed keyed against its owner's statics, by queue row
   * where both draw so (else by their pose stream). The marks are the owner's queue frame's (one pre-render frame feeds
   * every queue, and the caller hands this batch the owner's `keyedFrame` and `keyedBuffer`), so the owner's DRAWN covers
   * them: the owner stores it, this batch only reads SINCE. Its sends go through the owner's commit (_commitKeyedStatics:
   * the same held words, scattered or dense into the same texture, its CPU copy too), a key's statics the same bytes from
   * whichever queue holds it. Its poses go up whole (the layers' queues are small), or with keyShare.poses they are the
   * owner's: the same queue's, which the owner's frame took (_posesFrame) or this one has it take. A frame the owner kept
   * from before (pieceFrameRows -1) keeps this one's too. DX-ONEPATH step 2: never a split frame. A frame whose marks
   * count from past what the statics hold, or one the owner waits through for its all-marked frame (_keyedHold), keeps
   * this batch's frame before; a decline (options a follower never has now, or a region outside the memory: an engine
   * bug, said once) keeps it too and asks through the owner (_keyedMiss), so the marks it could not send come again.
   * @returns {number} the instances drawn (a frame kept: the frame before's)
   */
  _uploadKeyedShared(q, ctx) {
    const owner = this._keyOwner;
    const k = this._keyedPack;
    if (ctx.useScreen || ctx.filterTypes || !q.key) return this._keyShareDeclined(q, ctx);
    const since = Atomics.load(this._keyHeader, PIXI_KEYED_HEADER.SINCE0 + (this.keyedBuffer & 1)) >>> 0;
    if (since > owner._keyDrawn || owner._askWait > 0 || (owner._askedAllMarked && since !== 0)) {
      return this.geometry.instanceCount | 0;
    }
    const byRow = this.posesByRow && !!q.x && !!q.y && !!q.rotC && !!q.rotS;
    // The owner kept its frame before: so does this one, whose rows (the same queue's, with keyShare.poses) it would
    // draw at poses the owner's frame does not hold.
    if (this._keyPosesShared && owner.pieceFrameRows === -1) return this.geometry.instanceCount | 0;
    const scan = ctx.scanCount | 0;
    // The glows' keyless rows at the end of the owner's slot range: the owner's list holds the queue's other rows, so a
    // frame's two sets of slots never meet.
    if (this._keyTail) k.keyBase = owner._keyedPack.keyBase + owner.capacity - (scan < this.capacity ? scan : this.capacity);
    k.gbufStatics = k.gbufFlags.length > 0;
    // DX-ONEPATH step 2: a layer's piece roots, one row each, expanded into their layers as the entity batch's are, in a
    // buffer whose layers' pieces columns pre-render wrote (LAYER_ROOTS). The glows (tail) hold none.
    k.pieces = byRow && !this._keyTail
      && Atomics.load(this._keyHeader, PIXI_KEYED_HEADER.LAYER_ROOTS0 + (this.keyedBuffer & 1)) !== 0;
    k.recordLimit = 4294967295;
    const sendAll = this._keySendAll;
    const out = byRow
      ? (sendAll ? packKeyedAllByRowWasm : packKeyedRowsByRowWasm)(this._gpuPack, q, ctx, this._sharedPose, this._sharedSlots, k,
        this.capacity)
      : (sendAll ? packKeyedAllWasm : packKeyedRowsWasm)(this._gpuPack, q, ctx, this._sharedPose, this._sharedSlots, k,
        this.capacity);
    if (out < 0) return this._keyShareDeclined(q, ctx);
    if (k.pieces && k.piecesDropped && !this._piecesDroppedWarned) {
      this._piecesDroppedWarned = true;
      console.warn(`[WeedJS] ${this._label}: piece characters' layers passed the ${this.capacity} instances a frame holds: `
        + 'some were not drawn. Raise the layer\'s maxItems.');
    }
    const n = k.updates;
    const nt = k.texUpdates;
    if (n > 0 || nt > 0 || k.over > 0) owner._commitKeyedStatics(n, nt, k, sendAll);
    if (out > 0) {
      this.copyIn(this.data, this._sharedPose, byRow ? out : out * SPLIT_POSE_FLOATS);
      this.copyIn(this._slotData, this._sharedSlots, out * GPU_INDEXED_SLOT_FLOATS);
      this._slotsVersion++;
      this._rowsVersion++;
      if (byRow) {
        // N-202: every queue row's pose a list can reach.
        const rows = ctx.useIndices ? q.count | 0 : scan;
        const frame = this.keyedFrame >>> 0;
        if (!this._keyPosesShared) {
          this._uploadPoseRows(q, rows);
        } else if (owner._posesFrame !== frame) {
          owner._commitPoseRows(q, rows);
          owner._posesFrame = frame;
        }
      }
    }
    return byRow ? this._finishUpload(out, 4, 'rows') : this._finishUpload(out, SPLIT_POSE_FLOATS * 4, true);
  }

  /**
   * DX-ONEPATH step 2: a follower's frame the keyed pack declined (_uploadKeyedShared): an engine bug, said once. The
   * frame before stays and the owner asks for an all-marked frame (_keyedMiss, its one mechanism and back-off), so the
   * rows this frame marked go up again.
   * @returns {number} the frame before's instances
   */
  _keyShareDeclined(q, ctx) {
    if (!this._keyShareMissWarned) {
      this._keyShareMissWarned = true;
      console.error(`[WeedJS] ${this._label}: the keyed pack declined its ${ctx.scanCount | 0} rows (queue ${q.count | 0}, `
        + `${ctx.useScreen || ctx.filterTypes ? 'screen space or a type filter' : 'world space'}, key column `
        + `${q.key ? 'there' : 'missing'}): the frame before stays and every row is asked for again. This is an engine `
        + 'bug: report it.');
    }
    const owner = this._keyOwner;
    owner._sameMask = 0;
    owner._keyedMiss(owner._keyHeader);
    return this.geometry.instanceCount | 0;
  }

  /**
   * DX-ONEPATH step 1(c): a keyed frame pre-render packed (preRender.packGpuSprites 'preRender', gpuPackClient
   * packKeyedAllWasm), from its GPU queue buffer `src` (createGpuQueueViews'): `count` instances' queue rows (`byRow`) or
   * poses at spritePose and their slots at spriteSlots, `updates` updates and `texUpdates` texture updates at
   * spriteIxUpdates and spriteIxTexUpdates (every row marked since the keyed header's SINCE for this buffer, and every row
   * without a key). Uploaded as it is: the stream and the slots, the statics scattered (pre-render keeps no copy of them
   * for a dense rewrite), every queue row's pose (_uploadPoseRows). No pack, no pose diff, no SAME frames. The marks
   * count from the frame this batch last drew keyed, so a queue frame it skipped, or a value changed and changed back
   * across frames in flight, ends with the statics the queue's. A frame it cannot take (its marks count from past the
   * frame its statics hold: its first frames; another form than its own) keeps the frame before on screen
   * (pieceFrameRows -1) and asks for a frame with every row marked, as Pixi's own pack does (_keyedHold). `q` is the queue
   * (its poses, alphas and textures), `depthDenom` the painter's depth step's (the opaque pass's).
   * @returns {number} the instances drawn
   */
  commitKeyed(q, src, count, updates, texUpdates, byRow, depthDenom) {
    this.gbufPacked = false;
    this.gbufInStatics = false;
    this.pieceFrameRows = 0;
    if (!this.keyed) {
      this.pieceFrameRows = -1;
      return this.geometry.instanceCount | 0;
    }
    const H = this._keyHeader;
    const buf = this.keyedBuffer & 1;
    const frame = this.keyedFrame >>> 0;
    const since = Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + buf) >>> 0;
    const held = this._keyedHold(H, since, byRow !== this.posesByRow || since > this._keyDrawn);
    if (held >= 0) return held;
    const n = count < this.capacity ? count : this.capacity;
    if (n > 0) {
      this.copyIn(this.data, src.spritePose, byRow ? n : n * SPLIT_POSE_FLOATS);
      this.copyIn(this._slotData, src.spriteSlots, n * GPU_INDEXED_SLOT_FLOATS);
      this._slotsVersion++;
      this._rowsVersion++;
    }
    if (updates > 0) this.copyIn(this._keyUpdates, src.spriteIxUpdates, updates * GPU_KEYED_ROW_WORDS);
    if (texUpdates > 0) this.copyIn(this._keyTexUpdates, src.spriteIxTexUpdates, texUpdates * GPU_KEYED_TEX_WORDS);
    // E-549: the statics' CPU copy where a texture can cast columns (_commitKeyedStatics' rule).
    if (this._staticsMirror.length > 0 && this._columnTexCount !== 0) this._mirrorKeyedStatics(updates, texUpdates);
    if (updates > 0 || texUpdates > 0) {
      this._statics.scatter(
        this._staticsSource, this._keyUpdates, updates, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight,
        this._keyTexUpdates, texUpdates,
      );
      this.keyedCounts.staticsScattered++;
    }
    // The statics hold this queue frame now; pre-render marks from it on.
    this._keyedDrawnNow(H, frame);
    // N-202: every queue row's pose (a list's rows reach past its length).
    if (byRow && n > 0) this._uploadPoseRows(q, q.count | 0);
    this._sameMask = 0;
    this._keyStreamValid = false;
    const drawn = byRow ? this._finishUpload(n, 4, 'rows') : this._finishUpload(n, SPLIT_POSE_FLOATS * 4, true);
    // E-448: the opaque pass over a frame drawn by queue row, its rows and slots this buffer's.
    if (this.opaqueOn && byRow) {
      const ctx = this._uploadCtx;
      ctx.depthDenom = depthDenom;
      this._commitOpaqueRows(drawn, q, ctx, true, src.spritePose, src.spriteSlots, 0);
    } else {
      this.dropOpaquePass();
    }
    return drawn;
  }

  /**
   * DX-ONEPATH: whether queue frame `f` is one of those known to hold what the GPU holds now (_noteHeldFrame).
   * @param {number} f
   */
  _holdsFrame(f) {
    const back = this._sameLast - f;
    return back >= 0 && back < 32 && ((this._sameMask >>> back) & 1) === 1;
  }

  /**
   * DX-ONEPATH: queue frame `f` holds what the GPU holds now: with `stillHeld`, so do the ones known before it (the frame
   * changed nothing the GPU holds); else it alone.
   */
  _noteHeldFrame(f, stillHeld) {
    const step = f - this._sameLast;
    this._sameMask = stillHeld && step > 0 && step < 32 && this._sameMask !== 0 ? ((this._sameMask << step) | 1) >>> 0 : 1;
    this._sameLast = f;
  }

  /**
   * DX-ONEPATH: frame `frame`, which pre-render says holds what queue frame `frame - 2` held, one the GPU's state is known
   * to hold (_holdsFrame): the pack and the pose diff would find nothing to send, so neither runs, and the frame draws
   * the instances, poses and statics the GPU holds (the ring slots take the stream once each, as for any still frame).
   * The header's bookkeeping is a keyed frame's: DRAWN moves on.
   */
  _keepSameFrame(H, frame, q, ctx) {
    const k = this._keyedPack;
    if (frame > this._keyDrawn) {
      this._keyDrawn = frame;
      Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, frame);
    }
    this.pieceFrameRows = 0;
    // The G-buffer words the pack wrote last, unchanged (commitGbuf then copies nothing).
    this.gbufPacked = this._keyGbufPacked;
    this.gbufInStatics = this._keyGbufInStatics;
    k.gbufChanged = false;
    k.updates = 0;
    k.texUpdates = 0;
    k.over = 0;
    // DX-ONEPATH step 2: the GPU's poses are this frame's (the same as the frame two before's).
    this._posesFrame = frame >>> 0;
    this._noteHeldFrame(frame, true);
    this.keyedCounts.framesKept++;
    const drawn = this._finishUpload(this._keyStreamCount, 4, 'rows');
    if (this.opaqueOn) this._commitOpaqueRows(drawn, q, ctx, true);
    else this.dropOpaquePass();
    return drawn;
  }

  /**
   * DX-ONEPATH: a keyed frame's `n` updates and `nt` texture updates (the pack's, in the render-queue memory; the keys
   * they span in the pack's keyMin and keyMax; k.over more it sent into the held words alone, past the records it may
   * list) into the statics. Scattered (a draw or a dispatch of a record each) unless they are many for the texture rows
   * they span (KEYED_SCATTER_COST), or some were not listed: then those rows go up whole from the held words, which hold
   * the statics as they will be (their texture words put back first where they went stale, keyedHeldMergeWasm), in one
   * upload: texSubImage2D on WebGL (whole texture rows), writeBuffer on WebGPU (the keys sent). The statics' CPU copy
   * (E-395) takes the updates either way (the pack lists them all where it reads them). A dense frame sets the next one's
   * records' limit: what its span needed (_staticsRecordHint).
   * DX-ONEPATH step 2: `k`, a follower's pack results (its sends are in the same regions, the keys in the same held
   * words), which leave this batch's own limit as it is; `sendAll`, sends from a pack that keeps no held words
   * (keyShare.sendAll), which go up scattered.
   */
  _commitKeyedStatics(n, nt, k = this._keyedPack, sendAll = false) {
    const own = k === this._keyedPack;
    let dense = false;
    if (own) this._staticsRecordHint = 4294967295;
    if (this._denseStatics && !sendAll && k.keyMin <= k.keyMax) {
      // The texture rows the sent keys span (a WebGL upload's), and on WebGPU the keys themselves.
      const r0 = k.keyMin & ~(STATICS_TEX_ROW - 1);
      const r1 = Math.min((k.keyMax | (STATICS_TEX_ROW - 1)) + 1, k.heldKeys);
      const k0 = this._useWebGpu ? k.keyMin : r0;
      const k1 = this._useWebGpu ? k.keyMax + 1 : r1;
      dense = k1 > k0 && (k.over > 0 || (n + nt) * KEYED_SCATTER_COST >= k1 - k0);
      if (dense) {
        keyedHeldMergeWasm(this._gpuPack, k, r0, r1);
        const words = GPU_INDEXED_STATIC_FLOATS;
        this.copyInAt(this._rowStatics, k0 * words, this._heldWords, k0 * words, (k1 - k0) * words);
        if (this._useWebGpu) {
          this._statics.writeRange(this._staticsSource, this._rowStatics, k0 * words * 4, (k1 - k0) * words * 4);
        } else {
          this._statics.upload(this._staticsSource, this._rowStaticsU32, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW,
            this._staticsHeight, k0 / STATICS_TEX_ROW, (k1 - k0) / STATICS_TEX_ROW);
        }
        // The next frame's records stop where this span would go dense, no lower than KEYED_RECORDS_FLOOR: a small dense
        // frame leaves the next one free to scatter what it may.
        if (own) this._staticsRecordHint = Math.max(Math.ceil((k1 - k0) / KEYED_SCATTER_COST), KEYED_RECORDS_FLOOR);
        this.keyedCounts.staticsDense++;
      }
    }
    // E-549: nothing reads the CPU copy in an atlas without a texture that casts columns (_mirrorKeyedStatics).
    const mirror = this._staticsMirror.length > 0 && this._columnTexCount !== 0;
    if (dense && !mirror) return;
    if (n > 0) this.copyIn(this._keyUpdates, this._sharedUpdates, n * GPU_KEYED_ROW_WORDS);
    if (nt > 0) this.copyIn(this._keyTexUpdates, this._sharedTexUpdates, nt * GPU_KEYED_TEX_WORDS);
    if (mirror) this._mirrorKeyedStatics(n, nt);
    if (dense) return;
    this._statics.scatter(
      this._staticsSource, this._keyUpdates, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight,
      this._keyTexUpdates, nt,
    );
    this.keyedCounts.staticsScattered++;
  }

  /**
   * DX-ONEPATH: a by-row keyed frame's poses: the queue's pose columns for its first `rows` rows against what the pose
   * texture or buffer holds (keyedPoseDiffWasm: the quads of four rows that changed, taken into the held poses and listed
   * as records). None: nothing goes up (a still frame). Few for what a dense upload would send (KEYED_SCATTER_COST: on
   * WebGL the texture rows they span, a texture row POSE_TEX_TEXELS quads of each block; on WebGPU the quads themselves):
   * the records scattered (the helper's scatterPoses). Else that span of each block from the held poses, one upload a
   * block. A frame whose stream changed (`shifted`) after a diff that found most quads changed (a pan: the queue's rows
   * hold other sprites) takes the poses as they are, no compare (keyedPoseTakeWasm), and sends them densely. Without the
   * pose regions, every row's pose goes up (_uploadPoseRows). Returns whether the GPU's poses were already these.
   */
  _commitPoseRows(q, rows, shifted = false) {
    // DX-ONEPATH step 2: the queue frame whose poses the GPU holds after this (a follower that reads them checks it).
    this._posesFrame = this.keyedFrame >>> 0;
    const kp = this._keyPoses;
    if (!kp.on) {
      this._uploadPoseRows(q, rows);
      return false;
    }
    const n = rows < this._poseBlock ? rows : this._poseBlock;
    if (n <= 0) return true;
    const quads = (n + 3) >>> 2;
    const gl = !this._useWebGpu;
    if (shifted && this._posesShifted) {
      if (!keyedPoseTakeWasm(this._gpuPack, q, n, kp)) {
        kp.on = false;
        this._uploadPoseRows(q, rows);
        return false;
      }
      this.keyedCounts.posesTaken++;
    } else {
      // Past this many changed quads a dense upload costs less wherever they are (it spans at most every quad's texture
      // rows): the records stop there.
      const most = gl ? Math.ceil(quads / POSE_TEX_TEXELS) * POSE_TEX_TEXELS : quads;
      if (!keyedPoseDiffWasm(this._gpuPack, q, n, kp, Math.ceil(most / KEYED_SCATTER_COST))) {
        // Never after a pack that read the same columns; the held poses then go unused, and every row's pose goes up.
        kp.on = false;
        this._uploadPoseRows(q, rows);
        return false;
      }
      this._posesShifted = kp.changed * 2 >= quads;
    }
    const changed = kp.changed;
    if (changed === 0) {
      this.keyedCounts.posesKept++;
      return true;
    }
    // The texture rows of each block the changed quads span (a texture row holds POSE_TEX_TEXELS quads of a block).
    const y0 = Math.floor(kp.quadMin / POSE_TEX_TEXELS);
    const texRows = Math.floor(kp.quadMax / POSE_TEX_TEXELS) - y0 + 1;
    const span = gl ? texRows * POSE_TEX_TEXELS : kp.quadMax - kp.quadMin + 1;
    if (changed === kp.written && changed * KEYED_SCATTER_COST < span) {
      this.copyIn(this._poseRecords, this._sharedPoseRecords, kp.written * GPU_KEYED_POSE_RECORD_WORDS);
      this._statics.scatterPoses(this._poseSource, this._poseRecords, kp.written, this._poseBlock);
      this.keyedCounts.posesScattered++;
      return false;
    }
    const from = gl ? y0 * POSE_ROW_FLOATS : kp.quadMin * 4;
    const floats = gl ? texRows * POSE_ROW_FLOATS : span * 4;
    const block = this._poseBlock;
    for (let b = 0; b < 4; b++) this.copyInAt(this._poseRows, b * block + from, this._heldPoses, b * block + from, floats);
    if (gl) {
      const tr = this._poseTexRows;
      for (let b = 0; b < 4; b++) {
        this._statics.upload(this._poseSource, this._poseRowsU32, POSE_TEX_TEXELS, tr * 4, b * tr + y0, texRows);
      }
    } else {
      for (let b = 0; b < 4; b++) this._statics.writeRange(this._poseSource, this._poseRows, (b * block + from) * 4, floats * 4);
    }
    this.keyedCounts.posesDense++;
    return false;
  }

  /**
   * DX-ONEPATH step 2: whether this keyed frame is drawn (-1) or the frame before stays on screen (its instances
   * returned), before anything of it is read. `miss`: the batch cannot draw it keyed (its caller's reasons). A miss keeps
   * the frame before and asks pre-render for a frame with every row marked: the keyed header's DRAWN 0, which has its
   * next emit mark every keyed row as for a batch made anew. Until a frame whose marks count from 0 (SINCE 0) comes,
   * every other is kept too: the frames in flight carry marks from the DRAWN before, and drawing one would move DRAWN
   * past the request. The frame asked for is drawn as any other (the held words still say what the GPU holds); one
   * that misses too waits KEYED_ASK_WAIT_MIN frames (doubling to KEYED_ASK_WAIT_MAX), kept, before the batch asks again,
   * DRAWN put back meanwhile so pre-render's frames go on marking from the last frame drawn.
   * @param {Uint32Array} H the keyed header
   * @param {number} since this frame's buffer's SINCE
   * @param {boolean} miss
   * @returns {number}
   */
  _keyedHold(H, since, miss) {
    if (this._askWait > 0) {
      if (--this._askWait === 0) this._askAllMarked(H);
      return this._keepKeyedFrame();
    }
    if (this._askedAllMarked && since !== 0) return this._keepKeyedFrame();
    if (miss) return this._keyedMiss(H);
    return -1;
  }

  /** DX-ONEPATH step 2: a keyed frame this batch cannot draw keyed: kept, and an all-marked frame asked for (_keyedHold). */
  _keyedMiss(H) {
    if (this._askedAllMarked) {
      // The frame asked for missed too: ask again only after a wait.
      this._askedAllMarked = false;
      this._askWait = this._askBackoff;
      const next = this._askBackoff * 2;
      this._askBackoff = next < KEYED_ASK_WAIT_MAX ? next : KEYED_ASK_WAIT_MAX;
      Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, this._keyDrawn);
    } else {
      this._askAllMarked(H);
    }
    return this._keepKeyedFrame();
  }

  /** DX-ONEPATH step 2: asks pre-render for a frame with every row marked (the keyed header's DRAWN 0). */
  _askAllMarked(H) {
    this._askedAllMarked = true;
    this.keyedCounts.allMarkedAsks++;
    Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, 0);
  }

  /**
   * DX-ONEPATH step 2: the gpuPack kernel declined this keyed frame (gpuPackClient keyedPack's -1: a column or region
   * outside the memory, an index list past its scratch, held words short of the keys): none of these happens to a scene
   * loaded right (its regions are laid out for its queue's rows), so it is said once with the frame's counts, and the
   * frame is a miss (kept, an all-marked frame asked for, the asks spaced out while it lasts).
   */
  _keyedDeclined(H, q, ctx) {
    if (!this._keyDeclineWarned) {
      this._keyDeclineWarned = true;
      const k = this._keyedPack;
      console.warn(`[WeedJS] The keyed sprite pack declined a frame of ${ctx.scanCount | 0} rows (queue ${q.count | 0} rows, `
        + `${ctx.useIndices ? 'an index list' : 'no index list'}, capacity ${this.capacity}, held keys ${k.heldKeys} for `
        + `${k.keyBase} keys and a slot a row, marks for ${k.markRows} rows, key column ${q.key ? 'there' : 'missing'}, `
        + `${ctx.useScreen || ctx.filterTypes ? 'screen space or a type filter' : 'world space'}): the frame before stays `
        + 'on screen until a frame packs.');
    }
    return this._keyedMiss(H);
  }

  /**
   * DX-ONEPATH step 2: a keyed frame drawn: the statics hold queue frame `frame`, so DRAWN moves on to it (pre-render
   * marks from it on), and an all-marked frame asked for has come.
   */
  _keyedDrawnNow(H, frame) {
    const answered = this._askedAllMarked;
    this._askedAllMarked = false;
    this._askBackoff = KEYED_ASK_WAIT_MIN;
    if (frame > this._keyDrawn) {
      this._keyDrawn = frame;
      Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, frame);
    } else if (answered) {
      Atomics.store(H, PIXI_KEYED_HEADER.DRAWN, this._keyDrawn);
    }
  }

  /**
   * DX-GPUANIM phase 6 step 6: each of this frame's packed rows' first instance, into `out` (rows + 1 entries, the last
   * the instances drawn), for a frame whose roots went as their layers (pieceFrameRows > 0): such a frame draws a row as
   * 0 to 255 instances, in the rows' order, each instance's word its queue row | layer << 24 (the by-row stream, here in
   * `data`), so a place in the painter's order over the rows (upperBoundByKey over `order`) is, as an instance index, its
   * row's first instance. A root the frame had no room for has none. `order` maps packed row k to its queue row (null:
   * row k).
   * @param {Uint32Array|null} order
   * @param {number} rows
   * @param {Uint32Array} out
   * @returns {Uint32Array} `out`, or a longer one when it was short
   */
  instanceStarts(order, rows, out) {
    const n = rows | 0;
    const starts = out.length > n ? out : new Uint32Array(Math.max(n + 1, out.length * 2));
    const words = this.dataU32;
    const total = this.mesh.geometry.instanceCount | 0;
    let i = 0;
    for (let k = 0; k < n; k++) {
      starts[k] = i;
      const row = order !== null ? order[k] : k;
      while (i < total && (words[i] & 0xffffff) === row) i++;
    }
    starts[n] = total;
    return starts;
  }

  /**
   * DX-GPUANIM phase 6: tells pre-render (the keyed header's PIECES) how many piece clips the clip table holds while this
   * batch can expand piece roots on the GPU (it draws keyed frames by queue row), 0 while it cannot: pre-render sends a
   * root as one row only while that is its own count. `clips` 0: the caller cannot (no table, or a reason of its own).
   * DX-ONEPATH step 2: the caller tells it as it fills the table (at load, before the first frame), not per frame.
   * @param {number} clips
   */
  setPieceClips(clips) {
    const n = this.posesByRow ? clips >>> 0 : 0;
    if (n === this._pieceClips) return;
    this._pieceClips = n;
    Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.PIECES, n);
  }

  /**
   * E-191 step 2, DX-ONEPATH step 2: the caller draws keyed caster rows, which read this batch's statics by key (the
   * shadow maps, at load): the keyed header's LIVE word says so, once, and pre-render writes the sun's and the lamps'
   * rows as keyed rows from its first frame on. Pixi uploads a queue frame's statics before it draws that frame's casters,
   * so the rows read their own frame's statics; a frame this batch keeps from before (_keepKeyedFrame) casts from the
   * statics it holds, and the word stays (the casters are still registered: their rows stay keyed, and so do the piece
   * roots that cast through them).
   * @returns {boolean} whether it registered (a keyed batch)
   */
  registerKeyedCasters() {
    if (!this.keyed) return false;
    this.keyedCasters = true;
    Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.LIVE, 1);
    return true;
  }

  /**
   * DX-GPUANIM phase 6, DX-ONEPATH step 2: a keyed frame not drawn (_keyedHold): nothing is uploaded and the frame before
   * stays on screen (its geometry, streams, poses, statics and G-buffer words; the clock moves on), a frame late rather
   * than split or without its characters. Returns the instances drawn, the frame before's.
   */
  _keepKeyedFrame() {
    // DX-ONEPATH: the GPU's keyed state is no longer known to be any queue frame's.
    this._sameMask = 0;
    // Its instances are the frame before's, not this frame's rows': no row of this frame maps to them.
    this.pieceFrameRows = -1;
    this.gbufPacked = this._keyGbufPacked;
    this.gbufInStatics = this._keyGbufInStatics;
    this.keyedCounts.framesHeld++;
    return this.geometry.instanceCount | 0;
  }

  /**
   * DX-FACES: this batch's instances for the face map, over this frame's geometry: the same rows, in the same order, drawn
   * again with a program that writes what each pixel is. Made on first use.
   * @param {number} heightScaleY
   * @param {number} groundScaleY
   * @param {import('pixi.js').TextureSource} maps the atlas's twin page (DX-MAPS), or an empty one
   * @returns {Mesh|null}
   */
  faceMesh(heightScaleY, groundScaleY, maps) {
    return this._auxMesh(AUX_FACE, heightScaleY, groundScaleY, maps);
  }

  /**
   * DX-GBUF (plan §6.4, MRT): this batch's instances for the face map and the entity ids map in one
   * pass, two colour targets (faceMap.js faceGbufFragment; the caller's render target holds both). Needs the batch's words.
   * E-378: `targetPixels`, the target's texels, decide where the pass's two programs pay (_gbufSplitPays); 0: as last.
   * @returns {Container|Mesh|null}
   */
  gbufMesh(heightScaleY, groundScaleY, maps, targetPixels = 0) {
    if (!this.gbuf) return null;
    if (this._gbufSplit() === GBUF_SPLIT_PIXEL && !this._gbufSplitPays(targetPixels)) {
      return this._auxMesh(AUX_GBUF_WHOLE, heightScaleY, groundScaleY, maps);
    }
    const mesh = this._auxMesh(AUX_GBUF, heightScaleY, groundScaleY, maps);
    // E-378: with pixel depth, two programs (_gbufSplit): the vertex-depth one first, in a host with this one.
    if (mesh === null || this._gbufSplit() !== GBUF_SPLIT_PIXEL) return mesh;
    const hosts = this._gbufHosts;
    for (let i = 0; i < hosts.length; i++) {
      if (hosts[i].mesh === mesh) return hosts[i].host;
    }
    const vdepth = this._auxMesh(AUX_GBUF_VDEPTH, heightScaleY, groundScaleY, maps);
    if (vdepth === null) return mesh;
    const host = new Container();
    host.addChild(vdepth);
    host.addChild(mesh);
    hosts.push({ mesh, host });
    return host;
  }

  /**
   * E-378: how the G-buffer's one pass draws with pixel depth (pixelDepth.js GBUF_SPLIT_*): none without it; with faces and
   * no frame with heights, one program whose depth is every instance's vertices' (GBUF_SPLIT_VERTEX); else two, the
   * vertex-depth one (AUX_GBUF_VDEPTH) and the per-pixel one (AUX_GBUF: GBUF_SPLIT_PIXEL).
   * @returns {number}
   */
  _gbufSplit() {
    if (this._pixelDepth === null) return GBUF_SPLIT_NONE;
    return this._depthFaces && !this._heightFrames ? GBUF_SPLIT_VERTEX : GBUF_SPLIT_PIXEL;
  }

  /**
   * E-378: whether this frame's G-buffer pays for its two programs: its target's texels an instance of this frame
   * (GBUF_SPLIT_ON_PIXELS, off again under GBUF_SPLIT_OFF_PIXELS). Where the target is unknown (0) or nothing is drawn,
   * the last answer.
   * @param {number} targetPixels
   * @returns {boolean}
   */
  _gbufSplitPays(targetPixels) {
    const n = this.mesh.geometry.instanceCount | 0;
    if (!(targetPixels > 0) || n <= 0) return this._gbufSplitOn;
    const per = targetPixels / n;
    if (this._gbufSplitOn ? per < GBUF_SPLIT_OFF_PIXELS : per >= GBUF_SPLIT_ON_PIXELS) this._gbufSplitOn = !this._gbufSplitOn;
    return this._gbufSplitOn;
  }

  /**
   * DX-UNSHADED (was DX-EMISSIVE v2, plan §6.9, F10): this batch's instances for the unshaded target (faceMap.js
   * faceUnshadedFragment), the canvas's size: an unshaded pixel's colour, any other black with its alpha, normal blending.
   * Needs words.
   * @returns {Mesh|null}
   */
  unshadedMesh(heightScaleY, groundScaleY, maps) {
    return this.gbuf ? this._auxMesh(AUX_UNSHADED, heightScaleY, groundScaleY, maps) : null;
  }

  /**
   * E-457: the unshaded pass over this frame's geometry, a host of the unshaded mask (the quads of the instances that can be
   * unshaded, marked in the stencil: faceUnshadedMaskFragment) and the unshaded mesh drawn where they are (every instance,
   * as before), the stencil set between them (UnshadedStencilStep). Elsewhere no instance adds anything to its colour, so
   * the target holds what the unshaded mesh alone drew, for the fill of the unshaded quads: the rest were 0.81 ms of fill
   * in Predator ?light3d=1. DX-UNSHADED: an unshaded sheet's instances are marked too (the maps table's mark), so the mask
   * holds whatever is unshaded. The unshaded mesh alone where the mask cannot be made. Needs words.
   * @returns {Container|Mesh|null}
   */
  unshadedPass(heightScaleY, groundScaleY, maps) {
    const mesh = this.unshadedMesh(heightScaleY, groundScaleY, maps);
    if (mesh === null) return null;
    const passes = this._unshadedPasses;
    for (let i = 0; i < passes.length; i++) {
      if (passes[i].mesh === mesh) return passes[i].host;
    }
    const mask = this._auxMesh(AUX_UNSHADED_MASK, heightScaleY, groundScaleY, maps);
    if (mask === null) return mesh;
    // N-266: with pixel depth, the edge pass after the opaque one (the stencil step makes the target's depth).
    const edge = this._pixelDepth !== null ? this._auxMesh(AUX_UNSHADED_EDGE, heightScaleY, groundScaleY, maps) : null;
    const host = new Container();
    host.addChild(unshadedStencilStep(STENCIL_MASK_ADD, 0, 0));
    host.addChild(mask);
    host.addChild(unshadedStencilStep(STENCIL_MASK_ACTIVE, 1, 15));
    host.addChild(mesh);
    if (edge !== null) host.addChild(edge);
    host.addChild(unshadedStencilStep(STENCIL_OFF, 0, 15));
    passes.push({ mesh, host });
    return host;
  }

  /**
   * DX-GBUF: one of the batch's passes over its own instances for the light (AUX_FACE, AUX_GBUF, ...), over this frame's
   * geometry: one mesh a geometry the batch draws from, none swapped (the ring swaps the geometry every frame, and Mesh's
   * setter makes garbage), the program that reads that geometry's layout (plain, indexed, by row). The programs are made on
   * the kind's first use, their uniforms the face map's group (uTileWorld, uFaceSpace).
   * @returns {Mesh|null}
   */
  _auxMesh(kind, heightScaleY, groundScaleY, maps) {
    const aux = this._aux[kind];
    const geometry = this.mesh.geometry;
    const meshes = aux.meshes;
    for (let i = 0; i < meshes.length; i++) {
      if (meshes[i].geometry === geometry) return meshes[i];
    }
    if (aux.state === null && !this._makeAux(kind, aux, heightScaleY, groundScaleY, maps)) return null;
    const shader = this.mesh.shader === this._rowShader && this._rowShader !== null
      ? aux.row
      : this.mesh.shader === this._indexedShader && this._indexedShader !== null ? aux.indexed : aux.shader;
    if (shader === null) return null;
    const mesh = new Mesh({ geometry, shader, state: aux.state, label: `${this._label}-${AUX_NAMES[kind]}` });
    mesh.cullable = false;
    meshes.push(mesh);
    return mesh;
  }

  /** DX-GBUF: a pass kind's programs (plain, indexed, by row) and state, the first time it draws. */
  _makeAux(kind, aux, heightScaleY, groundScaleY, maps) {
    const shaders = this._engineShaders;
    if (!(this._useWebGpu ? shaders?.sprite : shaders?.faceFrag && shaders?.spriteVert)) return false;
    const face = this._aux[AUX_FACE];
    let uniforms;
    if (kind !== AUX_FACE && face.shader !== null) {
      // Pixi made the face map's group from its object: every kind shares it.
      uniforms = face.shader.resources.uniforms;
    } else {
      this._faceSpace[0] = heightScaleY;
      this._faceSpace[1] = groundScaleY;
      uniforms = {
        uTileWorld: { value: this._tileWorld, type: 'vec4<f32>' },
        uFaceSpace: { value: this._faceSpace, type: 'vec4<f32>' },
      };
    }
    const r = this.shader.resources;
    const resources = { uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uMaps: maps, uMapsLut: this._mapsTable, uniforms };
    const name = `${this._label}-${AUX_NAMES[kind]}`;
    // DX-GBUF: with words, each entity's sprite as its normals and surface say (faceMap.frag.glsl's GBUF block); every kind
    // past the face map reads them.
    const gbuf = { gbuf: kind === AUX_FACE ? this.gbuf : true, unshaded: this.unshadedOn, unshadedMask: kind === AUX_UNSHADED_MASK };
    const entry = AUX_ENTRIES[kind];
    // N-274: the G-buffer's one pass takes the colour pass's depth (pixelDepth.js gbufDepthVertex, gbufDepthFragment,
    // gbufDepthWgsl), so it keeps the surface the canvas shows at each texel; N-266: so does the unshaded pass, so a lit
    // sprite in front of an unshaded one covers it there as on the canvas, whichever the painter drew last.
    const depth = (kind === AUX_GBUF || kind === AUX_GBUF_VDEPTH || kind === AUX_GBUF_WHOLE || kind === AUX_UNSHADED
      || kind === AUX_UNSHADED_EDGE) && this._pixelDepth !== null;
    // E-378: the G-buffer's program of its kind (_gbufSplit): the vertex-depth one writes no depth of its own.
    const split = kind === AUX_GBUF_VDEPTH ? GBUF_SPLIT_VERTEX : kind === AUX_GBUF && depth ? this._gbufSplit() : GBUF_SPLIT_NONE;
    // N-266: the colour pass's formula, stepped without faces.
    const depthOpts = { faces: this._depthFaces, split };
    const depthWgsl = (source) => (depth ? gbufDepthWgsl(source, depthOpts) : source);
    // E-457: the unshaded mask's vertex shader leaves out the instances that cannot be unshaded.
    const vertexOf = (source) => (kind === AUX_UNSHADED_MASK
      ? unshadedMaskVertex(faceMapVertex(source, gbuf))
      : depth ? gbufDepthVertex(faceMapVertex(source, gbuf), depthOpts) : faceMapVertex(source, gbuf));
    const frag = this._useWebGpu ? null : depth && split !== GBUF_SPLIT_VERTEX
      ? gbufDepthFragment(this._auxFragment(kind, true), depthOpts)
      : this._auxFragment(kind, false);
    if (this._useWebGpu) {
      const source = depthWgsl(faceMapWgsl(shaders.sprite, gbuf));
      aux.shader = new Shader({ gpuProgram: instancedSpriteGpuProgram(GpuProgram, source, entry, name, { maps: true }), resources });
    } else {
      const vertex = vertexOf(shaders.spriteVert);
      aux.shader = new Shader({ glProgram: glProgramFrom(GlProgram, vertex, frag, name), resources });
    }
    // The shared group, for the kinds made after this one.
    if (kind === AUX_FACE) resources.uniforms = aux.shader.resources.uniforms;
    const group = aux.shader.resources.uniforms;
    if (group && typeof group.update === 'function' && !this._faceGroups.includes(group)) this._faceGroups.push(group);
    if (this._indexedShader !== null) {
      const indexedResources = { ...resources, uStatics: this._indexedShader.resources.uStatics, ...this._animRes };
      const indexedName = `${name}-indexed`;
      aux.indexed = new Shader(
        this._useWebGpu
          ? {
              gpuProgram: instancedSpriteIndexedGpuProgram(
                GpuProgram,
                depthWgsl(spriteIndexedWgsl(faceMapWgsl(shaders.sprite, gbuf))),
                entry,
                indexedName,
                { maps: true },
              ),
              resources: indexedResources,
            }
          : {
              glProgram: glProgramFrom(GlProgram, spriteIndexedVertex(vertexOf(shaders.spriteVert)), frag, indexedName),
              resources: indexedResources,
            },
      );
    }
    if (this._rowShader !== null) {
      // E-201: over a by-row keyed frame; E-567: on WebGPU the indexed program's WGSL drawn by queue row.
      const rowResources = { ...resources, uStatics: this._staticsSource, ...this._animRes, uPoses: this._poseSource };
      aux.row = new Shader(
        this._useWebGpu
          ? {
              gpuProgram: instancedSpriteIndexedGpuProgram(
                GpuProgram,
                spriteRowsWgsl(depthWgsl(spriteIndexedWgsl(faceMapWgsl(shaders.sprite, gbuf))), this._poseBlock),
                entry,
                `${name}-rows`,
                { maps: true, poses: true },
              ),
              resources: rowResources,
            }
          : {
              glProgram: glProgramFrom(
                GlProgram,
                spriteIndexedVertex(vertexOf(shaders.spriteVert), { poseBlock: this._poseBlock }),
                frag,
                `${name}-rows`,
              ),
              resources: rowResources,
            },
      );
    }
    const state = new State();
    // The G-buffer's targets hold codes: written as they are. The unshaded target is a colour, blended as the sprites are
    // (PMA).
    state.blendMode = kind === AUX_UNSHADED || kind === AUX_UNSHADED_EDGE ? 'normal' : 'none';
    // N-274, N-266: the G-buffer's and the unshaded passes test and write the depth (less) in their target's depth attachment.
    state.depthTest = depth;
    state.depthMask = depth && kind !== AUX_UNSHADED_EDGE;
    state.culling = false;
    aux.state = state;
    return true;
  }

  /** DX-GBUF: a pass kind's fragment shader on WebGL (`depth`: N-266's unshaded pass with pixel depth). */
  _auxFragment(kind, depth) {
    const shaders = this._engineShaders;
    const unshaded = this.unshadedOn;
    if (kind === AUX_GBUF || kind === AUX_GBUF_VDEPTH || kind === AUX_GBUF_WHOLE) return faceGbufFragment(shaders.faceFrag, { unshaded });
    if (kind === AUX_UNSHADED) return faceUnshadedFragment({ depth });
    if (kind === AUX_UNSHADED_EDGE) return faceUnshadedFragment({ depth: true, edge: true });
    if (kind === AUX_UNSHADED_MASK) return faceUnshadedMaskFragment();
    return faceFragmentGlsl(shaders.faceFrag, { gbuf: this.gbuf, unshaded });
  }

  /** DX-GBUF: every program of the batch's passes for the light, for the atlas and LUT setters. */
  _auxShaders() {
    const out = this._auxShaderList;
    out.length = 0;
    for (let k = 0; k < this._aux.length; k++) {
      const aux = this._aux[k];
      if (aux.shader !== null) out.push(aux.shader);
      if (aux.indexed !== null) out.push(aux.indexed);
      if (aux.row !== null) out.push(aux.row);
    }
    return out;
  }

  /**
   * E-191 step 2: `count` keyed caster rows of `floats` floats (GPU_KEYED_CASTER_FLOATS, or GPU_KEYED_STAMP_FLOATS with
   * the light) from `src` into this batch's next ring slot, and their geometry (the maps' keyed programs' attributes over
   * them), or null for none or more than the batch holds. The batch's own mesh and geometry stay as they were.
   * DX-GPUANIM phase 6 step 7: `pieces` (the header's GPU_FLAG_PIECE_CASTERS) when piece roots' rows are among them.
   * @returns {Geometry|null}
   */
  commitKeyedCasterRows(src, count, floats, tiles = null, pieces = false) {
    if (pieces) return this._commitPieceCasterRows(src, count, floats, tiles);
    const f = floats | 0;
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0 || !src || keep * f > this.data.length) return null;
    this.copyIn(this.data, src, keep * f);
    this.keyedCasterRowsData = this.data;
    // E-395: the lamps' map's stamp rows carry their lamp's tile + 1 in the light's z, which its programs read as the tile.
    if (tiles !== null) {
      const data = this.data;
      for (let k = 0, at = GPU_KEYED_CASTER_FLOATS + 2; k < keep; k++, at += f) data[at] = tiles[k] + 1;
    }
    const ring = this._ring;
    this._ring = ring ^ 1;
    this._buffers[ring].update(keep * f * 4);
    const geometry = this.keyedCasterGeometry(f > GPU_KEYED_CASTER_FLOATS, ring);
    geometry.instanceCount = keep;
    return geometry;
  }

  /**
   * DX-GPUANIM phase 6 step 7: commitKeyedCasterRows for rows among which are piece roots the GPU expands (gpuPack.c
   * casters_keyed_scan): a root's row (frame float PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP · L) goes as L rows, layer j's
   * frame float PIECE_CAST_LAYER0 + j, every other row as it is, so the shadow programs cast each layer (spriteIndexed.js
   * PIECE_CAST_GLSL). This batch's capacity counts the rows pre-render sent (characters, as maxSun and a lamp's casters
   * do); the layers go into rows of their own, which grow as they ask, with geometries of their own.
   * @returns {Geometry|null}
   */
  _commitPieceCasterRows(src, count, floats, tiles) {
    const f = floats | 0;
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0 || !src || keep * f > src.length) return null;
    const rootMin = PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP - 0.5;
    let rows = 0;
    for (let k = 0, at = 3; k < keep; k++, at += f) {
      const code = src[at];
      rows += code >= rootMin ? ((code - PIECE_CAST_LAYER0) / PIECE_CAST_ROOT_STEP) | 0 : 1;
    }
    if (rows <= 0) return null;
    this._ensurePieceCasterRows(rows * f);
    const data = this._pieceCasterData;
    const tileAt = GPU_KEYED_CASTER_FLOATS + 2;
    let w = 0;
    for (let k = 0; k < keep; k++) {
      const at = k * f;
      const code = src[at + 3];
      const layers = code >= rootMin ? ((code - PIECE_CAST_LAYER0) / PIECE_CAST_ROOT_STEP) | 0 : 0;
      if (layers === 0) {
        for (let i = 0; i < f; i++) data[w + i] = src[at + i];
        // E-395: a stamp row's light z, its lamp's tile + 1.
        if (tiles !== null) data[w + tileAt] = tiles[k] + 1;
        w += f;
        continue;
      }
      for (let j = 0; j < layers; j++) {
        for (let i = 0; i < f; i++) data[w + i] = src[at + i];
        data[w + 3] = PIECE_CAST_LAYER0 + j;
        if (tiles !== null) data[w + tileAt] = tiles[k] + 1;
        w += f;
      }
    }
    this.keyedCasterRowsData = data;
    const ring = this._pieceCasterRing;
    this._pieceCasterRing = ring ^ 1;
    this._pieceCasterBuffers[ring].update(w * 4);
    const geometry = this._pieceCasterGeometries[ring][f > GPU_KEYED_CASTER_FLOATS ? 1 : 0];
    geometry.instanceCount = rows;
    return geometry;
  }

  /** DX-GPUANIM phase 6 step 7: room for `floats` floats of expanded caster rows, the ring and its geometries made once. */
  _ensurePieceCasterRows(floats) {
    if (this._pieceCasterData.length >= floats) return;
    // Grown by half again at least, whole stamp rows: a frame or two of growth, not one a frame.
    const want = Math.max(floats, Math.ceil(this._pieceCasterData.length * 1.5), 64 * GPU_KEYED_STAMP_FLOATS);
    this._pieceCasterData = new Float32Array(Math.ceil(want / GPU_KEYED_STAMP_FLOATS) * GPU_KEYED_STAMP_FLOATS);
    if (this._pieceCasterBuffers.length === 0) {
      const label = `${this._label}-piece-casters`;
      this._pieceCasterBuffers = this._ringBuffers(this._pieceCasterData, label);
      this._pieceCasterGeometries = this._pieceCasterBuffers.map((buf) => [
        this._keyedCasterGeometryFor(buf, GPU_KEYED_CASTER_FLOATS, false),
        this._keyedCasterGeometryFor(buf, GPU_KEYED_STAMP_FLOATS, true),
      ]);
      return;
    }
    // A larger array: Pixi makes each buffer's GPU copy again, and the geometries over them stay.
    for (let r = 0; r < this._pieceCasterBuffers.length; r++) this._pieceCasterBuffers[r].data = this._pieceCasterData;
  }

  /**
   * E-395: whether the batch keeps a CPU copy of each keyed slot's texture and scale (staticsMirror), for the renders'
   * columns over keyed caster rows: a keyed batch does, from its first frame (N-417), on either backend (E-562).
   * @returns {boolean}
   */
  enableStaticsMirror() {
    return this.keyed && this._staticsMirror.length > 0;
  }

  /** E-395: the keyed slots' texture and scale (textureId, scaleX, scaleY a slot), or null without the copy. */
  get staticsMirror() {
    return this._staticsMirror.length > 0 ? this._staticsMirror : null;
  }

  /**
   * E-549: the textures that can cast columns from a keyed row (keyedColumnTextures), after the atlas's table is built:
   * the copy then keeps only the slots that hold one or held one (a slot's texture, scale and all), none in an atlas
   * without one. Set as the atlas loads, which may come after the first keyed frames. E-492: each slot's flag is then
   * taken from the texture its copy holds (every update before went in): the keyed pack sends a slot's statics again
   * only when they change, so no update that the frames before would have repeated comes to flag it, and the slot's next
   * change, to a frame that casts none, would be left out of the copy.
   * @param {Uint8Array} flags a flag a textureId
   * @param {number} count how many are set
   */
  setColumnTextures(flags, count) {
    this._columnTex = flags;
    this._columnTexCount = count | 0;
    const M = this._staticsMirror;
    const S = this._columnSlot;
    const n = S.length < M.length / 3 ? S.length : (M.length / 3) | 0;
    const ids = flags.length;
    for (let s = 0; s < n; s++) {
      const t = M[s * 3] | 0;
      S[s] = t >= 0 && t < ids ? flags[t] : 0;
    }
  }

  /** E-549: how many textures can cast columns from a keyed row (-1 before setColumnTextures). */
  get columnTextureCount() {
    return this._columnTexCount;
  }

  /** E-395: this frame's keyed updates into the statics' CPU copy: an update's scale (words 0, 1) and texture (word 6). */
  _mirrorKeyedStatics(n, nt) {
    // E-549: nothing reads the copy in an atlas without a texture that casts columns.
    const count = this._columnTexCount;
    if (count === 0) return;
    const M = this._staticsMirror;
    const U = this._keyUpdates;
    const UF = this._keyUpdatesF;
    const max = (M.length / 3) | 0;
    const C = this._columnTex;
    const ids = C.length;
    const S = this._columnSlot;
    // Before the atlas's table: every update.
    const all = count < 0 || S.length < max;
    for (let k = 0; k < n; k++) {
      const at = k * GPU_KEYED_ROW_WORDS;
      const s = U[at + GPU_KEYED_KEY_WORD];
      if (s >= max) continue;
      // DX-GPUANIM phase 4: an animation record: the keyed caster rows carry its frame (gpuPack.c casters_keyed_scan), so
      // the copy keeps its scale and no texture (-1), and the slot stays a candidate for columns. DX-GPUANIM phase 6: a
      // piece root's record (word 4's ANIM_PIECE) is none: its frames are its layers', which no caster row carries.
      if ((U[at + 6] & ANIM_RECORD) !== 0) {
        if (!all) S[s] = (U[at + 4] & ANIM_PIECE) !== 0 ? 0 : 1;
        M[s * 3] = -1;
        M[s * 3 + 1] = UF[at];
        M[s * 3 + 2] = UF[at + 1];
        continue;
      }
      const tex = UF[at + 6];
      if (!all) {
        const t = tex | 0;
        const c = t >= 0 && t < ids ? C[t] : 0;
        if (c === 0 && S[s] === 0) continue;
        S[s] = c;
      }
      M[s * 3] = tex;
      M[s * 3 + 1] = UF[at];
      M[s * 3 + 2] = UF[at + 1];
    }
    const T = this._keyTexUpdates;
    const TF = this._keyTexUpdatesF;
    for (let k = 0; k < nt; k++) {
      const s = T[k * GPU_KEYED_TEX_WORDS];
      if (s >= max) continue;
      if ((T[k * GPU_KEYED_TEX_WORDS + 2] & ANIM_RECORD) !== 0) {
        if (!all) S[s] = (T[k * GPU_KEYED_TEX_WORDS + 1] & ANIM_PIECE) !== 0 ? 0 : 1;
        M[s * 3] = -1;
        continue;
      }
      const tex = TF[k * GPU_KEYED_TEX_WORDS + 2];
      if (!all) {
        const t = tex | 0;
        const c = t >= 0 && t < ids ? C[t] : 0;
        if (c === 0 && S[s] === 0) continue;
        S[s] = c;
      }
      M[s * 3] = tex;
    }
  }

  /**
   * E-395: a shader of `program` (a shadow map's, composed over spriteIndexedVertex's keyed caster rows) with `resources`
   * and this batch's statics texture, which those rows read by key. Null where the keyed frames are off.
   * @param {object} program a Shader's program options ({ glProgram } or { gpuProgram })
   * @param {object} resources the map's own resources (atlas, sampler, LUT, uniform group, ...)
   * @returns {Shader|null}
   */
  makeKeyedRowsShader(program, resources) {
    if (!this.keyed || !program) return null;
    const shader = new Shader({ ...program, resources: { ...resources, uStatics: this._staticsSource, ...this._animRes } });
    this._keyedRowsShaders.push(shader);
    return shader;
  }

  /**
   * DX-GPUANIM phase 4: a new clip table (animClipTable.js: it grew) for every program of the batch that reads the statics,
   * and the shadow maps' keyed rows shaders it made.
   * @param {object} source
   */
  setAnimClips(source) {
    if (!source || source === this._animClips) return;
    this._animClips = source;
    this._animRes = this._animClock ? { uAnimClips: source, animClock: this._animClock } : { uAnimClips: source };
    const list = [this.shader, this._indexedShader, this._rowShader, this._edgeShader, this._edgeIndexedShader, this._edgeRowShader,
      this._vdepthShader, this._vdepthIndexedShader, this._vdepthRowShader, this._markShader, this._markIndexedShader,
      this._markRowShader, this._opRowShader, ...this._keyedRowsShaders];
    for (let i = 0; i < list.length; i++) {
      const sh = list[i];
      if (sh && sh.resources.uAnimClips !== undefined) sh.resources.uAnimClips = source;
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) {
      if (aux[i].resources.uAnimClips !== undefined) aux[i].resources.uAnimClips = source;
    }
  }

  /** E-191 step 2: a ring slot's geometry for keyed caster rows (the stamps' with `light`), made on first use. */
  keyedCasterGeometry(light, ring = 0) {
    if (this._keyedCasterGeometries === null) {
      this._keyedCasterGeometries = this._buffers.map((buf) => [
        this._keyedCasterGeometryFor(buf, GPU_KEYED_CASTER_FLOATS, false),
        this._keyedCasterGeometryFor(buf, GPU_KEYED_STAMP_FLOATS, true),
      ]);
    }
    return this._keyedCasterGeometries[ring & 1][light ? 1 : 0];
  }

  /** E-191 step 2: a ring slot's keyed caster rows of `floats` floats: x and y, the key's slot pair, the shadow terms. */
  /**
   * SST-7 step 3: what the batch's mesh draws with, a frame's kind each (plain, indexed, by row): its program and a geometry
   * of that layout (both ring slots share it), for building the render pipelines ahead.
   * @returns {{ shader: Shader, geometry: Geometry }[]}
   */
  drawVariants() {
    const out = [{ shader: this.shader, geometry: this._geometries[0] }];
    if (this._indexedShader !== null) out.push({ shader: this._indexedShader, geometry: this._indexedGeometries[0] });
    if (this._rowShader !== null) out.push({ shader: this._rowShader, geometry: this._rowGeometries[0] });
    return out;
  }

  /**
   * E-569: what the frames with the opaque pass draw besides: the opaque mesh in each of its programs (split, keyed) under
   * its own state, and the batch's own variants (drawVariants) under the state that tests the depth; none without the
   * pass. For building the render pipelines ahead; a state that blends takes the mesh's blend mode first (the caller's).
   * @returns {{ shader: Shader, geometry: Geometry, state: State }[]}
   */
  opaqueVariants() {
    if (!this.opaqueOn || this.opaqueMesh === null) return [];
    const opaque = this.opaqueMesh.state;
    const out = [{ shader: this._opShader, geometry: this._opGeometries[0], state: opaque }];
    if (this._opRowShader !== null) out.push({ shader: this._opRowShader, geometry: this._opKeyedGeometries[0], state: opaque });
    // E-576: the inner draw's, which the pass draws instead where frames have solid rectangles.
    if (this._opInnerShader !== null) out.push({ shader: this._opInnerShader, geometry: this._opGeometries[0], state: opaque });
    if (this._opInnerRowShader !== null) {
      out.push({ shader: this._opInnerRowShader, geometry: this._opKeyedGeometries[0], state: opaque });
    }
    const own = this.drawVariants();
    for (let i = 0; i < own.length; i++) out.push({ shader: own[i].shader, geometry: own[i].geometry, state: this._depthState });
    return out;
  }

  _keyedCasterGeometryFor(buf, floats, light) {
    const ds = floats * 4;
    const attributes = {
      aQuad: { buffer: this._quad, format: 'float32x2' },
      aInstXY: { buffer: buf, format: 'float32x2', stride: ds, offset: 0, instance: true },
      aInstSlot: { buffer: buf, format: 'float32', stride: ds, offset: 8, instance: true },
      // DX-SHADOW3D (plan §17.2): the frame the light sees, ±(textureId + 1), 0 the sprite's own (pre-render writes it).
      aInstFrame: { buffer: buf, format: 'float32', stride: ds, offset: 12, instance: true },
      aInstShadow: { buffer: buf, format: 'float32x3', stride: ds, offset: 16, instance: true },
    };
    if (light) attributes.aInstLight = { buffer: buf, format: 'float32x4', stride: ds, offset: GPU_KEYED_CASTER_FLOATS * 4, instance: true };
    const geometry = new Geometry({ attributes, indexBuffer: this._index });
    geometry.instanceCount = 0;
    return geometry;
  }

  /**
   * A call gpuPack.wasm cannot pack (the batch has no rows in the render-queue memory, or the queue's columns are
   * elsewhere): drawn empty, the reason said once.
   */
  _packRefused(stride) {
    if (!this._packRefusedWarned) {
      this._packRefusedWarned = true;
      console.error(`[INSTANCED SPRITES] ${this._label}: gpuPack.wasm cannot pack this upload (its rows or the queue's `
        + 'columns are outside the render-queue memory): it is drawn empty');
    }
    return this._finishUpload(0, stride);
  }

  /**
   * E-82b: commit `count` rows another worker packed in the two streams (pre-render's GPU queue with
   * GPU_FLAG_SPLIT). `gen` is their statics' generation (0: unknown); the statics are copied only when it
   * or the row count differs from what this batch holds.
   */
  commitSplit(pose, stat, count, gen) {
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0) return this._finishUpload(0, SPLIT_POSE_FLOATS * 4);
    const g = gen >>> 0;
    if (g === 0 || g !== this._stGen || keep !== this._stRows || this._stScale !== 0 || this._stFilter !== 0) {
      this._stGen = g;
      this._stRows = keep;
      this._stScale = 0;
      this._stFilter = 0;
      this._staticVersion++;
      this.copyIn(this.staticData, stat, keep * POSE_STATIC_FLOATS);
    }
    this.copyIn(this.data, pose, keep * SPLIT_POSE_FLOATS);
    const drawn = this._finishUpload(keep, SPLIT_POSE_FLOATS * 4);
    if (this.opaqueOn) this._commitOpaque(drawn);
    return drawn;
  }

  /**
   * E-162: commit `count` slots of an indexed frame another worker packed (pre-render's GPU queue with
   * GPU_FLAG_INDEXED): the poses and the slot pairs in draw order, and `rows` queue rows' statics in row order, `gen`
   * their generation (0: unknown). The statics go up, the texture rows they fill, only when the generation or the
   * rows moved; the slot pairs only when their own generation `slotsGen` (the painter's order) or the slots moved.
   * A frame whose order moved uploads 24 bytes a sprite, one whose order holds 16. E-514: `ix` (null: none), the frame's
   * lists of the statics rows that changed and their bases (gpuQueueLayout GPU_HDR_IXUP): when the statics here are one
   * base, only those rows go up (_scatterIndexedStatics).
   */
  commitIndexed(pose, slots, rowStatics, count, rows, gen, slotsGen, ix = null) {
    const n = count | 0;
    const keep = n > this.capacity ? this.capacity : n;
    if (keep <= 0) return this._finishUpload(0, SPLIT_POSE_FLOATS * 4);
    const cap = (this._rowStatics.length / GPU_INDEXED_STATIC_FLOATS) | 0;
    const r = rows > cap ? cap : rows | 0;
    const g = gen >>> 0;
    if (g === 0 || g !== this._ixGen || r !== this._ixRows) {
      if (r === (rows | 0) && this._scatterIndexedStatics(ix, g)) {
        this._ixScattered++;
      } else {
        this._ixWhole++;
        this.copyIn(this._rowStatics, rowStatics, r * GPU_INDEXED_STATIC_FLOATS);
        if (this._useWebGpu) {
          this._staticsSource.update(r * GPU_INDEXED_STATIC_FLOATS * 4);
        } else {
          const width = STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW;
          this._statics.upload(this._staticsSource, this._rowStaticsU32, width, this._staticsHeight, 0, staticsTextureHeight(r));
        }
      }
      this._ixGen = g;
      this._ixRows = r;
    }
    const sg = slotsGen >>> 0;
    if (sg === 0 || sg !== this._ixSlotsGen || keep !== this._ixSlots) {
      this._ixSlotsGen = sg;
      this._ixSlots = keep;
      this._slotsVersion++;
      this.copyIn(this._slotData, slots, keep * GPU_INDEXED_SLOT_FLOATS);
    }
    this.copyIn(this.data, pose, keep * SPLIT_POSE_FLOATS);
    // E-448: an indexed frame draws no opaque pass.
    this.dropOpaquePass();
    return this._finishUpload(keep, SPLIT_POSE_FLOATS * 4, true);
  }

  /**
   * E-514: an indexed frame's statics (generation `gen`) as the rows that changed, when the statics here are one of the
   * bases pre-render listed them against (ix.genA / ix.rowsA, ix.genB / ix.rowsB): the lists copied out of the shared
   * memory, applied to the CPU copy (a later upload of every row starts from it) and scattered into the texture (WebGL)
   * or the storage buffer (WebGPU) by the keyed batches' scatter. False, nothing done, without lists, a base or a scatter:
   * the caller then sends every row.
   */
  _scatterIndexedStatics(ix, gen) {
    if (ix === null || gen === 0 || this._ixGen === 0 || this._ixUpdateRows === 0) return false;
    const n = ix.count | 0;
    const nt = ix.texCount | 0;
    if (n < 0 || n > this._ixUpdateRows || nt < 0 || nt > this._ixUpdateRows) return false;
    const held = this._ixGen;
    const heldRows = this._ixRows;
    const onA = (ix.genA >>> 0) === held && (ix.rowsA | 0) === heldRows;
    const onB = (ix.genB >>> 0) === held && (ix.rowsB | 0) === heldRows;
    if (!onA && !onB) return false;
    const U = this._ixUpdates;
    const T = this._ixTexUpdates;
    if (n > 0) this.copyIn(U, ix.updates, n * GPU_KEYED_ROW_WORDS);
    if (nt > 0) this.copyIn(T, ix.texUpdates, nt * GPU_KEYED_TEX_WORDS);
    const S = this._rowStaticsU32;
    for (let k = 0; k < n; k++) {
      const at = k * GPU_KEYED_ROW_WORDS;
      const to = U[at + GPU_KEYED_KEY_WORD] * GPU_INDEXED_STATIC_FLOATS;
      for (let w = 0; w < GPU_INDEXED_STATIC_FLOATS; w++) S[to + w] = U[at + w];
    }
    // DX-GPUANIM phase 4: a texture update carries words 4 and 6.
    for (let k = 0; k < nt; k++) {
      const at = k * GPU_KEYED_TEX_WORDS;
      const to = T[at] * GPU_INDEXED_STATIC_FLOATS;
      S[to + 4] = T[at + 1];
      S[to + GPU_INDEXED_TEX_WORD] = T[at + 2];
    }
    if (n > 0 || nt > 0) {
      this._statics.scatter(this._staticsSource, U, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight, T, nt);
    }
    return true;
  }

  /**
   * dst[0..floats) = src[0..floats). W30: by memory.copy when dst is in this batch's arena and src in the shared
   * memory the arena copies from; else TypedArray.set.
   */
  copyIn(dst, src, floats) {
    if (this._copy !== null && dst.buffer === this._arenaBuffer && src.buffer === this._copySource) {
      this._copy(dst.byteOffset, src.byteOffset, floats * 4);
    } else {
      dst.set(src.subarray(0, floats));
    }
  }

  /** copyIn at float offsets: dst[at..at + floats) = src[from..from + floats). */
  copyInAt(dst, at, src, from, floats) {
    if (this._copy !== null && dst.buffer === this._arenaBuffer && src.buffer === this._copySource) {
      this._copy(dst.byteOffset + at * 4, src.byteOffset + from * 4, floats * 4);
    } else {
      dst.set(src.subarray(from, from + floats), at);
    }
  }

}
