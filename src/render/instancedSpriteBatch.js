/**
 * InstancedSpriteBatch: one instanced Pixi v8 Mesh (Geometry + Shader) of atlas sprites, on WebGL 2 or WebGPU.
 * Two kinds:
 *
 * - A split batch (`split: true`, needs `statics`) draws a render queue's keyed frames, by queue row. Every batch the
 *   engine makes is one: the entities' (pixiWorker's entitiesBatch) and the batches that draw against its statics
 *   (`keyShare`): the additive glows (entitiesGlowBatch) and each custom layer's. Each frame (upload) gpuPack.wasm
 *   packs the queue inside the render-queue memory into a row stream (each instance's queue row) and a slot stream
 *   (its key and depth), copied into the batch's arena. The poses (x, y, rotC, rotS) are the queue's own columns,
 *   uploaded apart to a texture (WebGL) or a storage buffer (WebGPU). Each key's statics (scale, anchor, depth, tint,
 *   texture, tiling) stay on the GPU and go up only when pre-render marked them changed and the GPU does not hold them
 *   already, as scattered records or one dense rewrite, whichever costs less (KEYED_SCATTER_COST). A frame pre-render
 *   says changed nothing is kept whole; a frame the batch cannot draw keeps the one before on screen and asks
 *   pre-render for a frame with every row marked (KEYED_ASK_WAIT_MIN, KEYED_ASK_WAIT_MAX). Animation frames are picked
 *   on the GPU from the clip table and its clock; Adobe Animate and `.lpc` characters' piece roots are expanded on the
 *   GPU (setPieceClips); the world's decorations are merged in draw order, read from their GPU copy (setDecorations).
 *   Only a split batch has pixel depth and its twin meshes, the G-buffer words, the opaque pass (opaqueHost: frames
 *   with binary alpha drawn first, nearest first, writing depth), the stencil and floor marks (markHost), the passes
 *   for the light over its own instances (face map, G-buffer, unshaded colour: the AUX_* passes), the casters' records
 *   for the shadow passes (registerKeyedCasters, takeCasterWays) and the repeat programs for sprites that tile their
 *   texture.
 * - A plain batch (the default) draws rows its caller writes into `data`, INSTANCED_SPRITE_FLOATS a sprite, and commits
 *   (commitInstances). It packs nothing: upload() throws.
 *
 * Each stream has two vertex buffers, swapped every upload; a keyed frame's streams go up only when the CPU copy is
 * newer than the buffer's.
 *
 * Frames: each textureId's size, UVs, trim, atlas page and base are a row of the texture LUT (TEX_LUT_FLOATS each,
 * and flag texels: soft-or-glow, additive) that the vertex shaders read with texelFetch (uTexLut); they unpack the
 * tint too.
 *
 * Alpha: the atlas is premultiplied on upload (Pixi ImageSource's default). With `premultiplyAlpha` (the default) the
 * fragment scales rgb by the instance's alpha, so soft particles and smoke fade, and does not multiply by tex.a again
 * (tex.rgb has it already; doing so darkens trails); blend 'normal' is ONE, ONE_MINUS_SRC_ALPHA. A negative instance
 * alpha draws that sprite additive (alpha written 0). With `premultiplyAlpha: false` every sprite takes the additive
 * fragment (the glows, blend 'add').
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
  UniformGroup,
} from '../vendor/pixi.min.js';
import { rgba32FloatSource } from './dataTexture.js';

import {
  instancedSpriteGpuProgram,
  instancedSpriteIndexedGpuProgram,
  instancedSpriteOpaqueGpuProgram,
} from './webgpu/instancedSpriteWgsl.js';
import { glProgramFrom } from './webgl/glProgram.js';
import { pickInstancedSpriteFragmentGlsl } from './webgl/instancedSpriteGlsl.js';
import {
  GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS, GPU_INDEXED_STATIC_FLOATS,
  GPU_INDEXED_TEX_WORD, GPU_POSE_FLOATS, GPU_STATIC_FLOATS, POSE_BLOCKS, gpuIndexedStaticRows, gpuIndexedUpdateRows, makePackContext,
} from './gpuQueueLayout.js';
import { STENCIL_MARK, STENCIL_MASK_ACTIVE, STENCIL_MASK_ADD, STENCIL_OFF, stencilStep } from './renderStep.js';
import { ENTITY_MARK_ENTRY, entityMarkGlsl, entityMarkWgsl } from './lightEdges.js';
import {
  opaqueKeyedRowsWasm, opaqueKeyedSlotsWasm,
  GPU_KEYED_EXTRA_POSES_WORD, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD, GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS,
  GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS, keyedExtraWords, keyedHeldMergeWasm, keyedPoseDiffWasm, keyedPoseTakeWasm, poseBlockWasm,
  poseZAnyWasm,
  packKeyedAllByRowWasm, packKeyedRowsByRowWasm, resetKeyedHeld,
} from './gpuPackClient.js';
import {
  faceFragmentGlsl, faceGbufFragment, faceMapVertex, faceMapWgsl, faceUnshadedFragment,
  faceUnshadedMaskFragment, gbufAttributeGlsl, gbufAttributeWgsl, unshadedMaskVertex,
} from './faceMap.js';
import { FRAME_UNSCANNED, TEX_LUT_FLAG_BITS, TEX_LUT_FLAGS_PER_ROW, TEX_LUT_SOFT_OR_GLOW, foreignArtFloor, lutBaseFloats } from './frameBase.js';
import { FRAME_FLAGS } from '../core/atlas/atlasTables.js';
import { cameraFloorScaleY } from '../util/cameraView.js';
import {
  OPAQUE_FRAGMENTS_KEPT, OPAQUE_FRAME_MASK, OPAQUE_INNER_DEPTH_PAST, OPAQUE_INNER_GL_MAX_ROWS, OPAQUE_KEYED_ROW_FLOATS,
  OPAQUE_MAX_ROWS, OPAQUE_RECT_TEXELS, OPAQUE_RECT_FLOATS, OPAQUE_SLOT_FLOATS, opaqueFragment, opaqueFragmentWgsl,
  opaqueInnerGlsl, opaqueInnerWgsl, opaqueKeyedDepthWgsl, opaquePassPays, opaqueRowVertex, opaqueSlotsVertexWgsl,
} from './opaquePass.js';
import {
  GBUF_SPLIT_NONE, GBUF_SPLIT_PIXEL, GBUF_SPLIT_VERTEX, gbufDepthFragment, gbufDepthVertex, gbufDepthWgsl, pixelDepthFragment,
  pixelDepthTerms, pixelDepthVertex, pixelDepthWgsl,
} from './pixelDepth.js';
import {
  FLAT_POSE_LIFT, GBUF_STATICS_MARK, POSE_ROW_FLOATS, POSE_TEX_TEXELS, STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW, poseBlockFloats,
  spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl, staticsTextureHeight,
} from './spriteIndexed.js';
import { ANIM_PIECE, ANIM_RECORD } from './animRecord.js';
import { GBUF_FOOT_NONE } from './gbufWord.js';
import { PlaceMark } from './placeMark.js';
import { PIXI_KEYED_FORM, PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../util/wasmMemoryMap.js';
import { CASTER_WAYS_TEX_ROW, CasterWayTable } from './casterWays.js';
import { whiteAtlasSource } from './atlasPages.js';
import { decorationPlaces, placeOpaqueRows, writeMergedGbuf, writeMergedStream } from './decorationStreamMerge.js';

/** Compact instance floats: xy, scale, anchor, rotCS, depth, packedARGB, texId, tileInv, tileOff.
 *  tileInv sign: + WORLD (1/period), - LOCAL (worldVis/period), 0 stretch. tileOff is UV 0..1.
 *  A split batch draws keyed frames instead (below). */
export const INSTANCED_SPRITE_FLOATS = 15;
// E-82b, E-177, E-201, DX-ONEPATH step 3: a split batch draws keyed frames alone, by queue row: a row stream (each
// instance's queue row; the poses are the queue's own columns, sent apart) and a slot stream, the statics by key in a
// texture or a storage buffer. Its rows of the render-queue memory: SPLIT_POSE_FLOATS a sprite for the row stream and
// the opaque rows past it, then POSE_STATIC_FLOATS a sprite where the keyed pack writes the slots, the G-buffer words and
// the frames' tables.
export const POSE_STATIC_FLOATS = GPU_STATIC_FLOATS;
export const SPLIT_POSE_FLOATS = GPU_POSE_FLOATS;

export const BATCH_SPACE = Object.freeze({ WORLD: 0, SCREEN: 1 });
export const BATCH_DEPTH = Object.freeze({ INDEX: 0 });

/**
 * W30: the floats of the private arena (sharedCopy.createPrivateArena) Pixi's worker gives a split batch of `maxItems`
 * rows, every copy the constructor takes there counted: its instance stream (SPLIT_POSE_FLOATS a row); an indexed frame's
 * slot stream and statics rows; a keyed one's slot stream, pose texture data (E-201), statics staged for a dense rewrite
 * (DX-ONEPATH), pose records' copy, updates with their texture (E-189) and tint (N-521) words, and its opaque pass's rows
 * (E-676: OPAQUE_KEYED_ROW_FLOATS a row on WebGL, fewer on WebGPU). E-685: a copy the arena has no room for is a plain
 * array, and the opaque rows are compared only in the arena: without the tint words they went up whole at every recheck.
 * @param {number} maxItems
 * @param {object|null} keyed the batch's `keyed` option
 * @param {boolean} indexed
 * @returns {number}
 */
export function batchArenaFloats(maxItems, keyed, indexed) {
  if (keyed !== null) {
    return maxItems * (SPLIT_POSE_FLOATS + GPU_INDEXED_SLOT_FLOATS + OPAQUE_KEYED_ROW_FLOATS)
      + poseBlockFloats(maxItems) * POSE_BLOCKS
      + Math.max(gpuIndexedStaticRows(maxItems), keyed.keyRows | 0) * GPU_INDEXED_STATIC_FLOATS
      + (keyed.poseRecordCap | 0) * GPU_KEYED_POSE_RECORD_WORDS
      + Math.max(maxItems, keyed.updateRows | 0) * (GPU_KEYED_ROW_WORDS + GPU_KEYED_TEX_WORDS + GPU_KEYED_TINT_WORDS);
  }
  return maxItems * SPLIT_POSE_FLOATS
    + (indexed ? maxItems * GPU_INDEXED_SLOT_FLOATS + gpuIndexedStaticRows(maxItems) * GPU_INDEXED_STATIC_FLOATS : 0);
}

/**
 * DX-FACES, DX-GBUF: the batch's passes over its own instances for the light (InstancedSpriteBatch._auxMesh): the face
 * map, the entity ids map, both in one pass (MRT), the unshaded colour (DX-UNSHADED). Their names and fragment entries
 * (WGSL).
 */
const AUX_FACE = 0;
const AUX_GBUF = 1;
export const AUX_UNSHADED = 2;
/** E-457: the unshaded mask, the quads of the instances that can be unshaded in the stencil, where the unshaded pass draws. */
const AUX_UNSHADED_MASK = 3;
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
/** E-684: the whole quads of a moving pose block compared with the held ones to tell whether it still moves. */
const POSE_SAMPLE_QUADS = 64;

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
const NO_GBUF_U32 = new Uint32Array(0);
/** E-203: a merge without owners or keys, and a stream without sort keys. */
const DECO_NO_OWNER = new Uint32Array(0);
const DECO_NO_KEYS = new Float32Array(0);

/**
 * Per-textureId LUT: origW, origH, u0, v0, u1, v1, trimX, trimY, trimW, trimH, and the frame's base (frameBase.js
 * lutBaseFloats: where it stands, read by the shadow passes only).
 */
export const TEX_LUT_FLOATS = 12;
/** RGBA32F texels per textureId in the LUT (12 floats). */
export const TEX_LUT_RGBA_WIDTH = 3;
/**
 * DX-ONEPATH step 5: the packed table keeps a frame's page of the atlas (its layer, atlasPages.js) over its trim x:
 * trimX + page * TEX_LUT_PAGE_STRIDE (a trim x is a whole px under 65 536, a page under 256 keeps it exact in a float).
 * The vertex shaders take it out (floor(t1.z / 65536.0), the literal theirs) before they use the trim.
 */
export const TEX_LUT_PAGE_STRIDE = 65536;
/**
 * N-111. The LUT's most rows: WebGL 2's promised MAX_TEXTURE_SIZE, so the texture uploads on every GPU (SwiftShader's
 * limit is 8 192, a phone's often 4 096). Past it each row holds several textureIds; the shaders find how many from
 * textureSize(uTexLut).x (their lutPerRow).
 */
export const TEX_LUT_MAX_ROWS = 2048;
/**
 * B3: the rows the table grows to before a row holds more than TEX_LUT_FLAGS_PER_ROW frames (frameBase.js: the frames
 * a flags texel has a bit for): WebGPU's default maxTextureDimension2D and SwiftShader's MAX_TEXTURE_SIZE. Past 196 608
 * frames (TEX_LUT_MAX_ROWS rows of 96) the rows hold 96 until there are this many; DX-ONEPATH step 5: past 786 432 a row
 * holds whole groups of 96 frames, each group with its two flags texels (TEX_LUT_GROUP_TEXELS), so every frame keeps
 * its flags.
 */
export const TEX_LUT_TALL_ROWS = 8192;
/**
 * DX-ONEPATH step 5: a group's texels in a row of more than TEX_LUT_FLAGS_PER_ROW frames: its frames' and its two flags
 * texels (soft-or-glow, additive). A table wider than this has perRow = width * 96 / 290; a narrower one, width / 3
 * (one or two flags texels after the frames): the shaders' lutPerRow.
 */
export const TEX_LUT_GROUP_TEXELS = TEX_LUT_FLAGS_PER_ROW * TEX_LUT_RGBA_WIDTH + 2;

/**
 * N-111. The LUT texture for `count` textureIds: `perRow` of them a row (1 until count passes `maxRows`; B3: at the
 * default `maxRows`, 96 a row from there up to TEX_LUT_TALL_ROWS rows), `width` texels
 * (TEX_LUT_RGBA_WIDTH each, then H-EDGE's flags texel: frameBase.js TEX_LUT_SOFT_OR_GLOW, and N-418's additive one where a
 * frame is: lutFlagTexels) and `height` rows. textureId t is at texel (TEX_LUT_RGBA_WIDTH * (t % perRow), t / perRow), its
 * row's flags at (TEX_LUT_RGBA_WIDTH * perRow, t / perRow), its additive flags one texel on. DX-ONEPATH step 5: past
 * TEX_LUT_FLAGS_PER_ROW frames a row, perRow is whole groups of them and each group g has both flags texels, at
 * TEX_LUT_RGBA_WIDTH * perRow + 2g and one on (the shaders' lutPerRow reads perRow back from the width).
 * @param {number} count
 * @param {number} [maxRows]
 * @param {number} [flags] the flags texels a row (1, or 2 with the additive one)
 * @returns {{ perRow: number, width: number, height: number }}
 */
export function textureLutLayout(count, maxRows = TEX_LUT_MAX_ROWS, flags = 1) {
  const n = Math.max(1, count | 0);
  let rows = maxRows;
  let perRow = Math.ceil(n / rows);
  if (perRow > TEX_LUT_FLAGS_PER_ROW && maxRows === TEX_LUT_MAX_ROWS) {
    rows = TEX_LUT_TALL_ROWS;
    perRow = Math.max(TEX_LUT_FLAGS_PER_ROW, Math.ceil(n / rows));
  }
  let flagTexels = flags;
  if (perRow > TEX_LUT_FLAGS_PER_ROW) {
    const groups = Math.ceil(perRow / TEX_LUT_FLAGS_PER_ROW);
    perRow = groups * TEX_LUT_FLAGS_PER_ROW;
    flagTexels = 2 * groups;
  }
  const width = perRow * TEX_LUT_RGBA_WIDTH + flagTexels;
  if (width > rows) {
    // The most a row holds: whole groups of TEX_LUT_FLAGS_PER_ROW frames, or as many single frames as fit before one flags texel.
    const most = Math.max(Math.floor(rows / TEX_LUT_GROUP_TEXELS) * TEX_LUT_FLAGS_PER_ROW, Math.min(TEX_LUT_FLAGS_PER_ROW, Math.floor((rows - 1) / TEX_LUT_RGBA_WIDTH)));
    throw new Error(`WeedJS: the atlas has ${n} frames; its texture table holds at most ${most * rows} (${rows} x ${rows} texels)`);
  }
  return { perRow, width, height: Math.ceil(n / perRow) };
}

/** The floats of one textureId that draws `w` x `h` px whole, from a picture of its own. */
function writeWhiteSlot(lut, w, h) {
  lut.set([w, h, 0, 0, 1, 1, 0, 0, w, h]);
}

/**
 * The floats of the textureId that shows `frame`, at `at`: its size before its trim, its rectangle in the atlas (0..1), where
 * the packed picture lies in it, and where it stands.
 * @param {import('../core/atlas/atlasTables.js').AtlasTables} atlas
 * @param {{ config: object, sceneFloor: number }} scene
 */
function writeLutSlot(lut, at, atlas, frame, { config, sceneFloor }) {
  const { rect, source, size } = atlas;
  const r = frame * 4;
  const x = rect[r] / size.w;
  const y = rect[r + 1] / size.h;
  const w = rect[r + 2];
  const h = rect[r + 3];
  lut[at] = source[r + 2];
  lut[at + 1] = source[r + 3];
  lut[at + 2] = x;
  lut[at + 3] = y;
  lut[at + 4] = x + w / size.w;
  lut[at + 5] = y + h / size.h;
  lut[at + 6] = source[r];
  lut[at + 7] = source[r + 1];
  lut[at + 8] = w;
  lut[at + 9] = h;
  // DX-SHADOW3D: where the frame stands, else [0, 0]. A render drawn for another camera than the scene's: the floor its
  // card's shadow is worked out on.
  const base = atlas.standingBase(frame);
  if (base === null) return;
  lutBaseFloats(base, lut, at + 10, foreignArtFloor(base.artFloor, config, sceneFloor));
  // A render's footprint row (its footprints' texture), + 1, in its base's spare float, negative for a render that casts its
  // card for the sun (frameBase.js lutBaseFloats), the art floor's code kept in the fraction.
  const footprintRow = atlas.footprintRowOf(frame);
  if (footprintRow >= 0 && lut[at + 10] < 0) {
    const kept = lut[at + 11];
    const fraction = kept === -0.5 ? 0 : Math.abs(kept);
    lut[at + 11] = (kept < 0 ? -1 : 1) * (footprintRow + 1 + fraction);
  }
}

/**
 * E-576: a frame's largest solid rectangle (texels from its corner, core/atlas/frameScan.js solidRect) into `out` at `at` in the
 * frame's 0..1, and its area past the inner draw's half-texel insets (opaquePass.js opaqueInnerWgsl), in texels; 0 (and
 * `out` left at 0) without one, or with one that does not fit the frame as the atlas packed it.
 * @returns {number}
 */
function writeSolidRect({ rect, solidRect }, frame, out, at) {
  const r = frame * 4;
  const fw = rect[r + 2];
  const fh = rect[r + 3];
  const x = solidRect[r];
  const y = solidRect[r + 1];
  const w = solidRect[r + 2];
  const h = solidRect[r + 3];
  if (!(w > 0 && h > 0 && x + w <= fw && y + h <= fh)) return 0;
  out[at] = x / fw;
  out[at + 1] = y / fh;
  out[at + 2] = w / fw;
  out[at + 3] = h / fh;
  return (w - 1) * (h - 1);
}

/**
 * H-EDGE: a CPU LUT's frames' texels (frameBase.js FRAME_*), a byte a slot, for the LUTs buildTextureLut made: kept beside
 * the LUT, so it stays TEX_LUT_FLOATS a textureId for every reader (sunShadowMap.js compactKeyedColumnRows bounds its ids by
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

/**
 * The CPU LUT of an atlas's textures: TEX_LUT_FLOATS a textureId, one slot at least; H-EDGE's texels beside it
 * (textureLutTexels).
 * @param {import('../core/atlas/atlasTables.js').AtlasTables | null} atlas null: one white slot
 * @param {object} [config] the scene's (its camera's floor: foreignArtFloor)
 */
export function buildTextureLut(atlas, config = {}) {
  const count = atlas === null ? 0 : atlas.textureCount;
  const n = Math.max(1, count);
  const lut = new Float32Array(n * TEX_LUT_FLOATS);
  const texels = new Uint8Array(n).fill(FRAME_UNSCANNED);
  const solid = new Float32Array(n);
  const rects = new Float32Array(n * OPAQUE_RECT_FLOATS);
  const area = new Float32Array(n);
  const scene = { config, sceneFloor: cameraFloorScaleY(config) };
  for (let t = 0; t < count; t++) {
    const frame = atlas.textureFrame[t];
    writeLutSlot(lut, t * TEX_LUT_FLOATS, atlas, frame, scene);
    if (!atlas.has(frame, FRAME_FLAGS.SCANNED)) continue;
    // What the frame's texels hold (frameBase.js FRAME_*), and how many are solid (E-448).
    texels[t] = atlas.texels[frame];
    solid[t] = atlas.solidTexels[frame];
    area[t] = writeSolidRect(atlas, frame, rects, t * OPAQUE_RECT_FLOATS);
  }
  if (count === 0) writeWhiteSlot(lut, 1, 1);
  LUT_TEXELS.set(lut, texels);
  LUT_SOLID.set(lut, solid);
  LUT_RECTS.set(lut, { rects, area });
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
 * DX-ONEPATH step 5: `pages`, each textureId's page of the atlas, kept over its trim x (TEX_LUT_PAGE_STRIDE).
 * @param {Uint8Array|null} [additive] a flag a textureId: the frames whose colour is added
 * @param {Uint8Array|null} [pages] a page a textureId (none: every frame on page 0)
 */
export function packTextureLutRgba(lut, count, maxRows = TEX_LUT_MAX_ROWS, additive = null, pages = null) {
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
    // Its group's flags texels (the only group of a row of TEX_LUT_FLAGS_PER_ROW frames or fewer) and its bit in them.
    const group = (slot / TEX_LUT_FLAGS_PER_ROW) | 0;
    const bit = slot - group * TEX_LUT_FLAGS_PER_ROW;
    const flagsAt = (row * width + perRow * TEX_LUT_RGBA_WIDTH + 2 * group) * 4 + ((bit / TEX_LUT_FLAG_BITS) | 0);
    if (texels === null || i >= texels.length || (texels[i] & TEX_LUT_SOFT_OR_GLOW) !== 0) {
      out[flagsAt] += 2 ** (bit % TEX_LUT_FLAG_BITS);
    }
    if (additive !== null && i < additive.length && additive[i] === 1) {
      out[flagsAt + 4] += 2 ** (bit % TEX_LUT_FLAG_BITS);
    }
    if (i < srcN) {
      const s = i * TEX_LUT_FLOATS;
      out[dst] = lut[s];
      out[dst + 1] = lut[s + 1];
      out[dst + 2] = lut[s + 2];
      out[dst + 3] = lut[s + 3];
      out[dst + 4] = lut[s + 4];
      out[dst + 5] = lut[s + 5];
      out[dst + 6] = pages !== null && i < pages.length ? lut[s + 6] + pages[i] * TEX_LUT_PAGE_STRIDE : lut[s + 6];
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
  return (_dummyLut[key] = rgba32FloatSource(packTextureLutRgba(null, 1), textureLutLayout(1).width, 1, useWebGpu));
}

/**
 * DX-ONEPATH step 3: what a keyed batch needs to draw its frames by queue row, its only form: the by-row kernel, the
 * shaders, and the helper that sends the pose columns (`make` and `upload` on WebGL; on WebGPU `writeBlocks` and a
 * storage binding that holds the four pose blocks). A batch without them is an engine bug: it throws.
 */
function keyedByRowNeeds(label, gpuPack, statics, shaders, useWebGpu, poseBlock) {
  const lack = !gpuPack.spritesKeyedRows ? 'gpuPack.wasm\'s by-row keyed pack'
    : useWebGpu
      ? !shaders?.sprite ? 'the sprite WGSL'
        : typeof statics.writeBlocks !== 'function' ? 'the statics helper\'s writeBlocks'
          : !(statics.maxStorageBytes >= poseBlock * 16) ? `a storage binding of ${poseBlock * 16} bytes for the poses` : ''
      : !shaders?.spriteVert ? 'the sprite vertex shader'
        : typeof statics.make !== 'function' || typeof statics.upload !== 'function' ? 'the statics helper\'s make and upload' : '';
  if (lack !== '') {
    throw new Error(`WeedJS: ${label || 'instanced-sprites'}: keyed frames are drawn by queue row, which needs ${lack}`);
  }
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
   * @param {boolean} [opts.split=false] - E-82b, DX-ONEPATH step 3: a batch of keyed frames (its own, with `keyed`, or its
   *   owner's, with `keyShare`), drawn by the programs that read the statics; needs `statics`. Pixel depth, the marks,
   *   the G-buffer words, the opaque pass and the passes for the light are a split batch's alone. Else a plain batch: its
   *   rows (INSTANCED_SPRITE_FLOATS) with the plain program, written into
   *   `data` and committed (commitInstances): it packs no frame
   * @param {object|null} [opts.statics] - E-162, a split batch: what it keeps the keyed frames' statics in. WebGL: Pixi's
   *   RGBA32UI texture helper (`maxSize`, `make`, `upload`: pixiWorker._gpuRecordTexture); WebGPU: `{ maxStorageBytes }`,
   *   the device's storage binding size. E-201, DX-ONEPATH step 3: a split batch draws its frames by queue row, each
   *   instance carrying its queue row and the programs fetching its pose from the queue's own pose columns, which go up
   *   through the same helper (`make` and `upload` into a texture on WebGL; E-567, on WebGPU `writeBlocks` into a storage
   *   buffer within `maxStorageBytes`). DX-ONEPATH: a keyed batch's changed poses go through `scatterPoses(source,
   *   records, count, block)`, and the texture rows of the poses and the statics a keyed batch rewrites densely through
   *   `upload` (WebGL) or `writeRange(source, data, byteOffset, bytes)` (WebGPU)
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
   *   (renderQueueMemory.js pixiKeyPoses, pixiKeyPoseRecords), without which every row's pose goes up every frame.
   * @param {object|null} [opts.opaquePass] - E-448 (opaquePass.js): the instances whose frames are binary drawn first,
   *   nearest first, unblended, writing depth (opaqueHost, which the caller puts right before the batch's own mesh), and
   *   the batch's own mesh testing it: on WebGL the record texture helper its rectangles' texture is made with
   *   (pixiWorker._gpuRecordTexture: `make`, `upload`), on WebGPU (E-569) `{ maxStorageBytes, depthPast }`, the device's
   *   storage binding size, which the row and slot streams it reads as storage must fit, and (E-578) the inner draw's depth
   *   past its row's for the canvas's depth format (opaqueInnerWgsl; OPAQUE_INNER_DEPTH_PAST without it); null: none. Only a split batch with
   *   normal premultiplied blending, without pixel depth or G-buffer words, takes it (opaqueOn), on its keyed frames (drawn
   *   by queue row); its target needs a depth buffer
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
   *   words, the rows lit as the floor (a decoration or LiquidFun particle with no face and no maps) mark the stencil as the floor's
   *   where they are the pixel on the canvas, in the same draw of their own (markHost, depth tested), so the light's edges
   *   light them as the floor; a premultiplied batch with pixel depth from the start only (floorMarkOn)
   * @param {object|null} [opts.keyShare] - DX-ONEPATH step 2: a keyed batch that draws another queue's rows (a custom
   *   layer's, the additive glows') against `owner`'s statics, a keyed batch made before it: the same table and texture
   *   (bound as its atlas is), the same held words and pack scratch (Pixi packs one batch at a time), the owner's keyed
   *   header (its DRAWN and SINCE: one pre-render frame feeds every queue). Its rows' keys are the entities' (one key, one
   *   statics row, whichever queue holds it this frame); its keyless rows take `keyBase` plus their draw slot, a range of
   *   the table of their own, or with `tail` the end of the owner's slot range (the glows: the entities' queue rows that
   *   the owner's list leaves out). `poses`: it reads the owner's pose texture (the same queue's rows) and uploads none of
   *   its own. `sendAll`: the owner's frames are pre-render's (packGpuSprites 'preRender'), whose pack
   *   keeps no held words, so this one sends every marked and keyless row too. `gbufFlags`, `gbufSelf`: the columns the
   *   owner's statics take each slot's G-buffer word from (null: none), so a key's statics are the same bytes from every
   *   batch. Needs `split`, `statics` (the owner's helper), `gpuPack` and `data` in the render-queue memory; no options of
   *   the owner's alone (pixel depth, G-buffer words, the opaque pass)
   * @param {number} [opts.heightScaleY=0] - DX-WORLD3D 1b: the camera's heightScaleY (cameraHeightScaleY), by which a
   *   by-row batch draws each row raised: its lift, z times this, the pose texture's or buffer's fifth block
   * @param {import('./repeatPrograms.js').RepeatPrograms|null} [opts.repeatPrograms=null] - N-563: the programs a split
   *   batch draws a frame with when a sprite in it repeats its texture (null: an atlas without mip levels, or rows that
   *   never repeat one)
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
    data = null,
    gpuPack = null,
    split = false,
    arena = null,
    statics = null,
    keyed = null,
    pixelDepth = null,
    gbuf = false,
    opaquePass = null,
    mapsTable = null,
    animClips = null,
    animClock = null,
    decorationCopy = null,
    depthFaces = false,
    heightFrames = true,
    stencilMark = false,
    floorMark = false,
    keyShare = null,
    heightScaleY = 0,
    repeatPrograms = null,
  }) {
    this.capacity = Math.max(1, capacity | 0);
    // DX-ONEPATH step 3: a split batch draws keyed frames alone, with the programs that read the statics (no frame in two
    // streams without keys), so it needs the statics helper.
    this.split = !!split;
    if (this.split && statics === null) {
      throw new Error(`WeedJS: ${label || 'instanced-sprites'}: a split sprite batch draws keyed frames, which need the statics helper (statics)`);
    }
    // Pixel depth (DX-DEPTH), the marks, the G-buffer words, the opaque pass and the passes for the light are a split
    // batch's: its keyed programs carry them.
    const depthMaps = this.split && !!(pixelDepth && pixelDepth.maps);
    // N-299: whether the batch marks the stencil (the option, for a premultiplied batch without pixel depth).
    this.stencilMarkOn = stencilMark === true && this.split && premultiplyAlpha !== false && !depthMaps;
    // N-482: whether its rows lit as the floor mark the stencil (the option, for a premultiplied batch with pixel depth and
    // the words). The mark's programs, mesh and host are N-299's (markHost), the depth tested.
    this.floorMarkOn = floorMark === true && premultiplyAlpha !== false && depthMaps && gbuf === true && !this.stencilMarkOn;
    this._vertexUsage = BufferUsage.VERTEX | BufferUsage.COPY_DST;
    // DX-GBUF (plan §6.4): each instance's G-buffer words (gbufWord.js), GPU_GBUF_FLOATS a sprite in a stream of their own
    // that every geometry the batch draws carries (aInstGbuf), uploaded after each frame's rows (commitGbuf). The G-buffer
    // pass reads them. Off, the batch's geometries and programs are as they always were.
    this.gbuf = !!gbuf && this.split;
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
    // E-162: a split batch's frames are indexed: the poses, a slot stream (each instance's statics row) and the statics by
    // key, in a texture (WebGL) or a storage buffer (WebGPU).
    this.indexed = this.split;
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
    this._strideBytes = this._floats * 4;
    // W30: in a private memory (sharedCopy.createPrivateArena) when Pixi passes one, so the copies out of the
    // render-queue memory run as memory.copy (copyIn); else arrays of the batch's own.
    const dataFloats = this.capacity * this._floats;
    this.data = (arena && arena.f32(dataFloats)) || new Float32Array(dataFloats);
    // Its bits, over the same words: in the arena, from the array's own place in it, not from the arena's start.
    this.dataU32 = new Uint32Array(this.data.buffer, this.data.byteOffset, this.data.length);
    // W9d, E-177: a split batch's keyed pack runs through gpuPack.wasm (`gpuPack`, gpuPackClient.bindGpuPack) into its
    // region of the render-queue memory (`data`, INSTANCED_SPRITE_FLOATS a row): the row stream first (SPLIT_POSE_FLOATS
    // a sprite), then the slots and what follows them (POSE_STATIC_FLOATS a sprite). They are copied into `this.data`
    // before the upload: uploading from the shared rows themselves made every other worker slower in Predator (E-123:
    // physics +9.5 %, spatial +6.3 %, 4/4). DX-ONEPATH step 3: a plain batch packs nothing (it commits rows:
    // commitInstances), so it takes neither.
    const shared = this.split && data instanceof Float32Array && data.length >= this.capacity * INSTANCED_SPRITE_FLOATS ? data : null;
    this._gpuPack = shared && gpuPack ? gpuPack : null;
    this._sharedPose = shared ? shared.subarray(0, this.capacity * SPLIT_POSE_FLOATS) : new Float32Array(0);
    this._sharedStatic = shared
      ? new Float32Array(shared.buffer, shared.byteOffset + this.capacity * SPLIT_POSE_FLOATS * 4, this.capacity * POSE_STATIC_FLOATS)
      : new Float32Array(0);
    // W30: the arena's copy, the shared buffer it copies from and the arena's own (null: TypedArray.set).
    this._copy = arena ? arena.copy : null;
    this._copySource = arena ? arena.source : null;
    this._arenaBuffer = arena ? arena.buffer : null;
    // E-676: the arena's compare of one of its ranges with a shared one (null: none, every copy made).
    this._differs = arena ? arena.differs : null;
    // E-162: the slot stream's CPU copy and the statics rows' (whole texture rows).
    const slotFloats = this.indexed ? this.capacity * GPU_INDEXED_SLOT_FLOATS : 0;
    // E-177: a keyed batch's statics texture holds a row for every key: the scene's entities, then a slot per row.
    this.keyed = this.indexed && keyed !== null && (keyed.keyRows | 0) > 0 && this._gpuPack !== null
      && typeof statics.scatter === 'function' && keyed.headerByte >= 0;
    // E-201, DX-ONEPATH step 3: a split batch draws by queue row: each instance carries its queue row, and the keyed
    // programs fetch its pose from uPoses, the queue's own pose columns (x, y, rotC, rotS: four blocks of _poseBlock
    // floats; their bits in an RGBA32UI texture through the statics helper on WebGL; E-567, on WebGPU a storage buffer the
    // helper writes block by block). The pose stream gathered in the painter's order it replaced (16 bytes a drawn row
    // read at random) kept WebGPU's keyed pack at 2.2 ms a call in Predator light3d against WebGL's 1.6.
    if (this.keyed) keyedByRowNeeds(label, this._gpuPack, statics, shaders, useWebGpu, poseBlockFloats(this.capacity));
    this._poseBlock = this.split ? poseBlockFloats(this.capacity) : 0;
    this._poseTexRows = this._poseBlock / POSE_ROW_FLOATS;
    // DX-WORLD3D 1b: a row's lift is its z times this, as an f32 (the pose diff multiplies two f32s; Math.fround of their
    // double product is the same word: 48 bits of product round once). N-532: under a flat camera FLAT_POSE_LIFT.
    this._poseLift = Math.fround(Number(heightScaleY) || FLAT_POSE_LIFT);
    // DX-ONEPATH step 2: a follower that reads its owner's pose texture or buffer (keyShare.poses: the same queue, the same
    // block), and so keeps none of its own.
    this._keyPosesShared = keyOwner !== null && keyShare.poses === true && keyOwner._poseBlock === this._poseBlock;
    // E-448: whether the batch takes the opaque pass (opaqueOn once made, over its keyed frames): a split batch with normal
    // premultiplied blending, without pixel depth or G-buffer words, given the pass's helper. On WebGL that is the record
    // texture helper its rectangles' texture is made with; on WebGPU (E-569) the device's storage binding size, which its
    // pose and slot streams (read as storage there) must fit.
    this._opWanted = opaquePass !== null && this.split && !!premultiplyAlpha && (blendMode || 'normal') === 'normal'
      && !(pixelDepth && pixelDepth.maps) && !this.gbuf && this.capacity <= OPAQUE_MAX_ROWS
      && (useWebGpu
        ? opaquePass.maxStorageBytes >= this.data.byteLength && opaquePass.maxStorageBytes >= slotFloats * 4
        : typeof opaquePass?.make === 'function');
    // E-578: on WebGPU, the inner draw's depth past its row's (opaquePass.js opaqueInnerWgsl), the helper's for its canvas's
    // depth format (OPAQUE_INNER_DEPTH16_PAST over depth16unorm).
    this._opDepthPast = useWebGpu && opaquePass !== null && opaquePass.depthPast > 0 ? +opaquePass.depthPast : OPAQUE_INNER_DEPTH_PAST;
    // E-569: the streams WebGPU's opaque pass reads as storage (the row stream; a keyed frame's slots) are made so.
    const storageUsage = this._vertexUsage | BufferUsage.STORAGE;
    this._poseUsage = this._opWanted && useWebGpu ? storageUsage : this._vertexUsage;
    this._slotUsage = this._opWanted && useWebGpu && this.keyed ? storageUsage : this._vertexUsage;
    // In the arena when Pixi passes one (copyIn then runs as memory.copy), a fixed view per block. None for a follower
    // that reads its owner's.
    const poseFloats = this._keyPosesShared ? 0 : this._poseBlock * POSE_BLOCKS;
    this._poseRows = (poseFloats > 0 && arena && arena.f32(poseFloats)) || new Float32Array(poseFloats);
    this._poseRowsU32 = new Uint32Array(this._poseRows.buffer, this._poseRows.byteOffset, poseFloats);
    this._poseRowBlocks = Array.from({ length: POSE_BLOCKS }, (_, b) => this._poseRows.subarray(b * this._poseBlock, (b + 1) * this._poseBlock));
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
    // E-177: the keyed pack's regions (gpuPackClient.packKeyedRowsByRowWasm's `keyed`), the slot pairs it writes into the
    // shared rows past the row stream (_sharedStatic), its updates and their copy, and the resync header.
    const k = this.keyed ? keyed : null;
    const buf = this._sharedStatic.buffer;
    // E-387: a keyed batch's G-buffer words, which its keyed pack writes into the render-queue memory after the slot
    // stream (the shared rows past the row stream hold POSE_STATIC_FLOATS a row; a keyed frame's slots take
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
      // N-521: the tint updates' byte (0: none, a row whose tint alone changed goes up whole) and the last pack's count.
      tintUpdatesByte: k && k.tintUpdatesByte > 0 ? k.tintUpdatesByte | 0 : 0,
      tintUpdates: 0,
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
      // N-505: the owners of the keyed rows past the entities (gpuPack.c gbuf_owner_word). DX-GPUDECO: no queue row is a
      // decoration's any more (every decoration is drawn from its copy, its words merged with it), so none.
      gbufOwner: NO_GBUF_U32,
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
    // E-203: the same words as u32, and the texture words kept apart (words 6 and 4 a key; empty: in the held words),
    // which a world decoration's statics written by the renderer go into (writeDecorationStatics).
    this._heldU32 = new Uint32Array(this._heldWords.buffer, this._heldWords.byteOffset, this._heldWords.length);
    this._heldTexU32 = heldWords > 0 && this._keyedPack.heldTexByte > 0
      ? new Uint32Array(buf, this._keyedPack.heldTexByte, this._keyedPack.heldKeys * 2)
      : new Uint32Array(0);
    this._denseStatics = heldWords > 0 && this._keyedPack.extraByte > 0
      && (useWebGpu ? typeof statics.writeRange === 'function' : typeof statics.upload === 'function');
    // DX-ONEPATH: a by-row batch's poses sent as they change (_commitPoseRows): the poses its pose texture or buffer holds,
    // POSE_BLOCKS blocks as the GPU has them (the render-queue memory's pixiKeyPoses, zeros as the GPU's start), the pose diff's
    // records there and their copy here, and its results. Off (every row's pose up every frame, _uploadPoseRows) without
    // the regions or a helper that scatters them (and, on WebGPU, writes a range).
    const poseRegions = k !== null && (k.posesByte | 0) > 0 && (k.posesBlock | 0) === this._poseBlock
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
      // DX-WORLD3D 1b: the factor of the lift block (z times it).
      lift: this._poseLift,
      changed: 0,
      quadMin: 4294967295,
      quadMax: 0,
      written: 0,
      // E-684: the blocks the last diff or take changed (a bit a block).
      blocks: 0,
    };
    // DX-ONEPATH: the last pose diff found most quads changed (a pan's rows shift): a frame whose stream changed then takes
    // the queue's poses as they are (keyed_pose_take) instead of comparing them.
    this._posesShifted = false;
    // E-684: the pose blocks (a bit each: x 1, y 2, rotC 4, rotS 8) that moved in most quads the frame before, so
    // the frame's poses go a block at a time, each taken as it is while it still moves (0: the four compared at once).
    this._posesMoving = 0;
    // N-536: the rows below which the held lifts (and the GPU's) may not be zeros; 0: all zeros (as they start), so a frame
    // whose rows have no z compares and sends four pose blocks, not five.
    this._liftEnd = 0;
    // DX-ONEPATH: the records a frame of statics may list, from the last frame that went dense (4294967295: none).
    this._staticsRecordHint = 4294967295;
    this._heldPoses = poseRegions ? new Float32Array(buf, k.posesByte, this._poseBlock * POSE_BLOCKS) : new Float32Array(0);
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
    // E-203: the world's decorations this frame draws from their copy on the GPU (decorationGpuDraw.js: its gather, null:
    // none), their first statics key (the entity count) and whether the stream is in the painter's order; merged into
    // each keyed frame's stream (_mergeDecorations). The stream's row words as u32.
    this._decoDraw = null;
    this._decoKeyBase = 0;
    this._decoSorted = false;
    this._decoOwner = DECO_NO_OWNER;
    this._decoGbuf = {
      words: new Float32Array(0), out: new Float32Array(0), owner: new Uint32Array(0), entities: 0, zIndex: NO_GBUF_I16,
      key: new Uint32Array(0),
    };
    this._sharedPoseU32 = new Uint32Array(this._sharedPose.buffer, this._sharedPose.byteOffset, this._sharedPose.length);
    this._decoSrcRows = new Uint32Array(0);
    // E-203: the merged stream is written into this.data and the slot copy (decorationStreamMerge.js), the pack's own rows
    // left as it wrote them. Each pack row's place among the decorations (how many go before it) for the frame this.data
    // holds, the pack rows of that frame (this frame's opaque pass reads the pack's rows), and what that merge took:
    // the gather's version, the marks' version (its G-buffer words), the decorations and whether this.data holds it.
    this._decoPlaces = new Int32Array(this.capacity);
    this._packRows = 0;
    this._mergedRows = -1;
    this._mergedDecorations = -1;
    this._mergedVersion = -1;
    this._mergedMarks = -1;
    this._dataMerged = false;
    /** E-203: the last merge found this.data holding its stream already (it wrote nothing). */
    this._mergeKept = false;
    /** DX-GPUDECO: the decorations the last frame drawn put in its stream (a frame kept keeps its count). */
    this.decorationsDrawn = 0;
    // E-203: the merge wrote this frame's G-buffer words into gbufData (commitGbuf takes them there), and whether they are
    // the ones it held already.
    this._gbufMerged = false;
    this._gbufMergeHeld = false;
    /** E-203: gbufData holds the words of the last merge (no other frame's written over them). */
    this._gbufDataMerged = false;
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
      // E-684: frames whose poses went up a block at a time (some blocks moving).
      posesBlocks: 0,
      // DX-ONEPATH step 2: frames that kept the frame before on screen (a miss, a declined pack, a frame in flight while an
      // all-marked frame is asked for, a wait between asks), and the all-marked frames asked for.
      framesHeld: 0, allMarkedAsks: 0,
    };
    this._sharedSlots = k ? this._sharedStatic.subarray(0, this.capacity * GPU_INDEXED_SLOT_FLOATS) : new Float32Array(0);
    // E-479: a keyed frame's opaque rows, which the kernel writes past the row stream in the pose region (a frame writes
    // one float a slot of it), and room for the frames' tables past the slots and the G-buffer words (E-567: on WebGPU
    // too, whose rows are a draw slot each).
    const opaqueAt = gbufAt + this.capacity * GPU_GBUF_FLOATS;
    this._sharedOpaque = this.keyed
      ? this._sharedPose.subarray(this.capacity, this.capacity * (1 + OPAQUE_KEYED_ROW_FLOATS))
      : new Float32Array(0);
    this._sharedTables = this.keyed ? this._sharedStatic.subarray(opaqueAt) : new Float32Array(0);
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
    // N-521: the tint updates, likewise.
    const tintWords = this._keyedPack.tintUpdatesByte > 0 ? updateRows * GPU_KEYED_TINT_WORDS : 0;
    this._sharedTintUpdates = tintWords > 0 ? new Uint32Array(buf, this._keyedPack.tintUpdatesByte, tintWords) : new Uint32Array(0);
    const tintCopy = (tintWords > 0 && arena && arena.f32(tintWords)) || new Float32Array(tintWords);
    this._keyTintUpdates = new Uint32Array(tintCopy.buffer, tintCopy.byteOffset, tintWords);
    this._keyHeader = k ? new Uint32Array(buf, k.headerByte, PIXI_KEYED_HEADER_WORDS) : new Uint32Array(PIXI_KEYED_HEADER_WORDS);
    // The queue frame and buffer of the next upload (the caller's), and the last queue frame the texture took keyed (0:
    // none; E-312: pre-render marks every change after the one the header's DRAWN says, which this batch stores).
    this.keyedFrame = 0;
    this.keyedBuffer = 0;
    this._keyDrawn = 0;
    // DX-ONEPATH step 1(c): a batch made says its statics are new (DRAWN 0: pre-render marks every row) and that it is there
    // (FORM: by queue row, its one form since step 3). A follower's header is its owner's, which it only reads.
    if (this.keyed && keyOwner === null) {
      Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.DRAWN, 0);
      Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.FORM, PIXI_KEYED_FORM.ROWS);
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
    // at load in the header's LIVE word (registerKeyedCasters).
    this.keyedCasters = false;
    // DX-ONEPATH item 4: the keyed casters' own ways by key (casterWays.js), which the shadow maps' keyed programs read
    // (makeKeyedRowsShader), made when the casters register: the CPU copy and its texture (WebGL) or storage buffer.
    this.casterWays = null;
    this._casterWaysSource = null;
    // DX-FACES, DX-GBUF: the batch's passes over its own instances for the light (AUX_FACE: the face map; AUX_GBUF: it and the
    // entity ids map in one pass, MRT; AUX_UNSHADED: the unshaded colour; AUX_UNSHADED_MASK: where it is,
    // E-457): each kind's program (by queue row), its state and a mesh per geometry this batch draws (_auxMesh).
    this._aux = AUX_NAMES.map(() => ({ meshes: [], state: null, row: null }));
    this._auxShaderList = [];
    this._repeatPrograms = repeatPrograms;
    // N-563: whether the last frame drawn held a sprite that repeats its texture (_pointPrograms).
    this._repeatsDrawn = false;
    this._repeatShaders = [];
    // N-563: the G-buffer's programs a frame draws (_gbufShaders), for their twins' first draw.
    this._gbufShaderList = [];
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
    // DX-FLOORNORMALS: a floor layer brings maps, so what the G-buffer lights as the floor writes FACE_COVER_CODE (faceMap.js)
    // and the floor's relief does not show through it. Set by the caller before a light pass is first drawn.
    this.floorCoverOn = false;
    // DX-GPUANIM phase 6 step 6: this frame's packed rows when it drew piece roots as their layers, 0 for a frame of a
    // row an instance, -1 for one that kept the frame before's instances.
    this.pieceFrameRows = 0;
    // The slot pairs' CPU copy's version, and each ring slot's GPU copy's (-1: none).
    this._slotsVersion = 0;
    this._ringSlotsVersion = [-1, -1];
    this._quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    this._index = [0, 1, 2, 0, 2, 3];
    const labelName = label || 'instanced-sprites';
    this._label = labelName;
    // _packRefused said its reason.
    this._packRefusedWarned = false;
    this._buffers = this._ringBuffers(this.data, labelName, this._poseUsage);
    this._slotBuffers = this.indexed ? this._ringBuffers(this._slotData, labelName + '-slots', this._slotUsage) : null;
    // DX-GBUF: a gbuf buffer a ring slot, each geometry over that slot's.
    this._gbufBuffers = this.gbuf ? this._ringBuffers(this._gbufData, labelName + '-gbuf') : null;
    // A plain batch's geometries, its rows for the plain program; a split batch draws with the keyed ones below.
    this._geometries = this.split ? [] : this._buffers.map((buf) => this._geometryFor(buf));
    // E-201: a keyed frame's geometries: the queue row from the pose buffer's first floats, the slot stream: the keyed
    // programs' attributes and no other (a program bound to a geometry with attributes it lacks makes Pixi warn, per pair).
    this._rowGeometries = this.split
      ? this._buffers.map((buf, r) => this._withGbuf(this._rowGeometryFor(buf, this._slotBuffers[r]), r))
      : null;
    this._ring = 0;
    this.buffer = this._buffers[0];
    this.geometry = !this.split ? this._geometries[0] : this._rowGeometries[0];

    this._useWebGpu = useWebGpu;
    this._engineShaders = shaders;
    this._premultiplyAlpha = premultiplyAlpha;
    // DX-DEPTH (F5, pixelDepth.js): { maps }: the colour programs write each pixel's floor depth (gl_FragDepth on WebGL,
    // frag_depth on WebGPU), tested. On WebGPU every target this batch draws into needs a depth attachment.
    this._pixelDepth = depthMaps ? pixelDepth : null;
    this.pixelDepthOn = this._pixelDepth !== null;
    // E-496: the maps table every reader of the twin page binds (uMapsLut); an empty texture reads as no maps.
    this._mapsTable = mapsTable || Texture.EMPTY.source;
    // DX-GPUANIM phase 4: the clip table (animClipTable.js) every program that reads the statics binds (uAnimClips): the
    // GPU picks a keyed sprite's frame from its animation record with it. The keyed rows' shaders made for the shadow maps
    // (makeKeyedRowsShader), which setAnimClips re-points with the batch's own.
    this._animClips = animClips;
    this._animClock = animClock;
    // The resources the statics' readers add: the table, and on WebGL the clock's uniform group.
    // E-203: the decorations' copy (decorationCopy.js) the by-row programs read a decoration row from (uDecoCopy), the
    // scene's (the Pixi worker's, made before its batches: its header at least).
    this._decoCopy = decorationCopy;
    this._animRes = {};
    this._setStaticsRes();
    this._keyedRowsShaders = [];
    // DX-FACEDEPTH: whether the depth programs read faces (setDepthFaces): a face's plane depth from its vertices, the
    // depth continuous, and the opaque pass in two programs (E-378): the frames with heights write gl_FragDepth, the
    // vertex-depth twin and its mesh (vdepthMesh, right before the batch's own) the others.
    this._depthFaces = depthFaces === true && this._pixelDepth !== null;
    // E-500: whether some frame has heights (setHeightFrames). With faces and none, every instance is the vertex-depth
    // program's: the batch's own program is that one, over every instance, and there is no twin (one walk, not two).
    this._heightFrames = heightFrames !== false;
    this._vdepthRowShader = null;
    this.vdepthMesh = null;
    this._depthTerms = new Float32Array([1, 1, 0, 0]);
    // The light's passes' uFaceSpace: heightScaleY, floorScaleY, and N-274's G-buffer depth's view terms (the third and
    // fourth of _depthTerms), one array for every pass's group.
    this._faceSpace = new Float32Array([1, 1, 0, 0]);
    this._faceGroups = [];

    this._tileWorld = new Float32Array(4);
    this._tileWorld[2] = 1;
    const atlas = atlasSource || whiteAtlasSource();
    const lut = lutSource || dummyLutSource(useWebGpu);
    // DX-DEPTH (F5 v2): the edge pass's program (the soft and unshaded pixels, depth tested, not written), a twin of the
    // keyed colour program made with it; and its mesh, right after the batch's own (edgeMesh).
    this._edgeRowShader = null;
    this.edgeMesh = null;
    // N-299 (lightEdges.js): with the stencil mark, the keyed colour program's mark twin (its vertex shader, the solid
    // texels kept, nothing written: _markTwinGl), and its mesh between two stencil steps (markHost).
    this._markRowShader = null;
    this.markMesh = null;
    this.markHost = null;
    /** Where the sprites stand, in the depth, for the GPU particles among them (placeMark.js); made when asked (makePlaceMark). */
    this.placeMark = null;
    // E-448: the keyed program's fragment and vertex sources on WebGL, the vertex before its depth (_makeRowShader), which
    // the opaque pass's programs are made from (whether the batch takes it: _opWanted, above).
    this._colorFragment = '';
    this._colorRowVertex = '';
    // E-569: on WebGPU, the keyed program's WGSL before the depth and the by-row form (_makeRowGpuShader).
    this._colorWgsl = '';
    // The resources every program of the batch starts from (_makeResources): the atlas, the LUT, the uniform group.
    this._resources = this._makeResources(atlas, lut);
    // A plain batch's program (its rows); null for a split batch, whose frames the keyed programs below draw.
    this.shader = this.split ? null : this._makeSpriteShader(labelName);
    // E-162: the statics helper (the texture or storage buffer the keyed programs read the statics from: _makeStatics).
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
    if (this.indexed) this._makeStatics(labelName);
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
    this._rowShader = this.split ? this._makeRowShader(labelName) : null;

    const state = new State();
    state.blend = true;
    state.blendMode = blendMode || 'normal';
    state.depthTest = !!depthTest || this._pixelDepth !== null;
    state.depthMask = depthMask !== false || this._pixelDepth !== null;
    state.culling = false;

    // A split batch's mesh is on the program and geometry of its keyed frames.
    this.mesh = new Mesh({
      geometry: this.geometry,
      shader: !this.split ? this.shader : this._rowShader,
      state,
      label: labelName,
    });
    this.mesh.blendMode = state.blendMode;
    const edgeShader = this.edgeShaderFor(this.mesh.shader);
    if (edgeShader !== null) {
      // DX-DEPTH (F5 v2): the edge pass, its pixels blended as the batch's, depth tested and not written.
      const edgeState = new State();
      edgeState.blend = true;
      edgeState.blendMode = state.blendMode;
      edgeState.depthTest = true;
      edgeState.depthMask = false;
      edgeState.culling = false;
      this.edgeMesh = new Mesh({ geometry: this.geometry, shader: edgeShader, state: edgeState, label: `${labelName}-edge` });
      this.edgeMesh.blendMode = state.blendMode;
      this.edgeMesh.cullable = false;
    }
    // DX-FACEDEPTH: with faces from the start, the opaque pass's vertex-depth mesh (setDepthFaces makes it later).
    const vdepthShader = this.vdepthShaderFor(this.mesh.shader);
    if (vdepthShader !== null) this.vdepthMesh = this._depthTwinMesh(vdepthShader, true, 'vdepth');
    if (this.markShaderFor(this.mesh.shader) !== null) this._makeMarkHost(labelName);
    // E-448 (opaquePass.js): the opaque pass over a keyed batch's frames: its host and mesh, the record texture helper
    // (WebGL), the frames' texels the rows are chosen by (setFrameTexels) and their version, and whether the caller lets
    // it draw this frame (setOpaqueAllowed). The batch's own mesh takes _depthState (the depth tested, not written) on
    // the frames the opaque pass draws, _blendState on the others.
    this.opaqueOn = false;
    this.opaqueHost = null;
    this.opaqueMesh = null;
    this._opTextures = null;
    // Its rows: on WebGL a by-row frame's (OPAQUE_KEYED_ROW_FLOATS: the row, the key, the draw slot); E-569, on WebGPU a
    // keyed frame's, the draw slots alone (OPAQUE_SLOT_FLOATS); a buffer of them and a geometry a ring slot, and their
    // program.
    this._opKeyedRows = new Float32Array(0);
    this._opKeyedBuffers = null;
    // E-676: the version of the rows in that copy (it moves when they change) and the one each ring slot's buffer took
    // with the rows it took (-1: none yet): a still frame whose rows the slot holds sends nothing.
    this._opRowsVersion = 0;
    this._opRingVersion = new Int32Array([-1, -1]);
    this._opRingRows = new Int32Array(2);
    // E-676: the batch's own packs so far, and what the kernel last built the rows from: the pack (they are taken again
    // only by the next pack), its draw slots (-1: rows not to be taken again: a merged frame's, a refused pass's,
    // pre-render's), the frames' texels' version, and the rows it returned.
    this._opPacks = 0;
    this._opBuiltPack = -1;
    this._opBuiltSlots = -1;
    this._opBuiltTexels = -1;
    this._opBuiltRows = 0;
    this._opKeyedGeometries = null;
    this._opRowShader = null;
    // E-576 (opaquePass.js opaqueInnerWgsl; E-577 on WebGL, opaqueInnerGlsl): the inner draw, the opaque pass without a
    // discard over each frame's solid rectangle: its program (null where the sprite source cannot take it), the frames'
    // rectangles a textureId (setFrameTexels) and WebGPU's storage buffer they go up in, whether some frame has one (the
    // pass draws the inner program then, and its cover counts only the frames it draws), and the frames' solid texels.
    this._opInnerRowShader = null;
    this._opRects = new Float32Array(OPAQUE_RECT_FLOATS);
    this._opRectBuffer = null;
    // E-577: on WebGL the rectangles' record texture (OPAQUE_RECT_TEXELS texels a row), its rows and its label.
    this._opRectSource = null;
    this._opRectRows = 0;
    this._opRectLabel = '';
    this._opInner = false;
    this._opSolid = new Float32Array(0);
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
    // E-448: the opaque pass where the batch draws keyed frames, with the program its own are made from (E-569 on WebGPU).
    if (this._opWanted && this.keyed && this._rowShader !== null) {
      if (!this._useWebGpu && this._colorRowVertex !== '' && this._colorFragment !== '') this._makeOpaquePass(labelName, opaquePass, arena);
      else if (this._useWebGpu && this._colorWgsl !== '') this._makeOpaquePassGpu(labelName, arena);
    }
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
    // E-203: a frame merged with decorations has its words in gbufData already (the pack's hold its rows' alone).
    if (this._gbufMerged && src !== null) src = this._gbufData;
    if (src === this._gbufData) {
      if (this._gbufMerged && this._gbufMergeHeld && this._gbufCount === n) {
        // As the frame before's: the CPU copy and the ring slots that took it hold them.
      } else {
        this._gbufZeros = 0;
        this._gbufMarked = 0;
        this._gbufGen++;
      }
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
    if (src !== this._gbufData) this._gbufDataMerged = false;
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
    this._gbufDataMerged = false;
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
    this._gbufDataMerged = false;
    return this._gbufData;
  }

  /**
   * E-387: the columns a keyed frame's pack writes the instances' G-buffer words from, the words gbufWord.js
   * writeGbufWords writes from the queue's key column: SpriteRenderer.gbufFlags (its length is the entity count),
   * ShadowCaster.selfShadow and, where the painter orders by zIndex, SpriteRenderer.zIndex (null: none). Handed before
   * the upload: one drawn keyed with them sets gbufPacked, and commitGbuf(packedGbuf, count) takes its words; any other
   * frame leaves them to the caller. A decoration's words are written where it is merged (_mergeDecorations).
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

  /** A plain batch's geometry over ring buffer `buf`: its rows, the plain program's attributes (a caster batch's shadow terms). */
  _geometryFor(buf) {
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
    const geometry = new Geometry({ attributes, indexBuffer: this._index });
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
   * pose buffer and its program (_makeRowGpuShader).
   */
  _makeRowShader(name) {
    if (this._useWebGpu) return this._makeRowGpuShader(name);
    // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep the texture.
    if (this._poseSource === null) {
      this._poseSource = this._statics.make(this._poseRowsU32, POSE_TEX_TEXELS, this._poseTexRows * POSE_BLOCKS, `${name}-poses`);
    }
    const shaders = this._engineShaders;
    const rowSource = spriteIndexedVertex(shaders.spriteVert, { poseBlock: this._poseBlock });
    const rowBase = this._opaqueVertex(rowSource);
    // E-448: with the opaque pass, at the painter's depth (its own draw slot), which the pass's twin writes.
    this._colorRowVertex = this._opWanted && rowBase ? rowBase : '';
    const rowVertex = this._colorRowVertex !== '' ? opaqueRowVertex(rowBase, false) : rowBase;
    const color = pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders);
    const fragment = this._opaqueFragment(color);
    this._colorFragment = fragment || '';
    const glProgram = glProgramFrom(GlProgram, rowVertex, fragment, `${name}-rows`);
    const r = this._resources;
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
   * edge mesh is made (the caller puts it, and vdepthMesh, in the scene: InstancedSpriteBatch.pixelDepthMeshes). A split
   * batch's only.
   * @param {import('../vendor/pixi.min.js').TextureSource} maps the twin page, or an empty one
   * @param {boolean} [faces] read faces too (setDepthFaces)
   * @returns {boolean} whether it turned on now
   */
  enablePixelDepth(maps, faces = false) {
    if (this._pixelDepth !== null || !maps || !this.split) return false;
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

  /**
   * DX-FACEDEPTH: the keyed colour program made again as the depth now asks, over a new uniform group (_makeResources:
   * pixel depth's terms), the meshes on it. A split batch's alone: only it takes pixel depth.
   */
  _rebuildDepthPrograms() {
    // N-274, N-266: the G-buffer's and the unshaded passes are made again on their next use, with the depth or without.
    this._aux[AUX_GBUF] = { meshes: [], state: null, row: null };
    this._aux[AUX_GBUF_VDEPTH] = { meshes: [], state: null, row: null };
    this._aux[AUX_GBUF_WHOLE] = { meshes: [], state: null, row: null };
    this._gbufHosts.length = 0;
    this._aux[AUX_UNSHADED] = { meshes: [], state: null, row: null };
    this._aux[AUX_UNSHADED_EDGE] = { meshes: [], state: null, row: null };
    const r = this._resources;
    this._resources = this._makeResources(r.uTexture, r.uTexLut);
    this._rowShader = this._makeRowShader(this._label);
    this.mesh.shader = this._rowShader;
    const edgeShader = this.edgeShaderFor(this.mesh.shader);
    if (this.edgeMesh === null && edgeShader !== null) this.edgeMesh = this._depthTwinMesh(edgeShader, false, 'edge');
    const vdepthShader = this.vdepthShaderFor(this.mesh.shader);
    if (this.vdepthMesh === null && vdepthShader !== null) this.vdepthMesh = this._depthTwinMesh(vdepthShader, true, 'vdepth');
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
    this._resources.uniforms.update();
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
   * block, DX-WORLD3D 1b each row's lift (z times _poseLift, as keyed_pose_diff writes it) into the fifth, then the
   * texture rows those rows reach, block by block. E-567: on WebGPU those rows of each block into the pose buffer (the
   * helper's writeBlocks: POSE_BLOCKS ranges of one buffer, which Pixi's Buffer.update cannot send).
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
    const lifts = blocks[4];
    const z = q.z;
    const k = this._poseLift;
    for (let i = 0; i < n; i++) lifts[i] = Math.fround(z[i] * k);
    if (this._useWebGpu) {
      this._statics.writeBlocks(this._poseSource, this._poseRows, this._poseBlock, n);
      return;
    }
    const texRows = Math.ceil(n / POSE_ROW_FLOATS);
    const tr = this._poseTexRows;
    for (let b = 0; b < POSE_BLOCKS; b++) {
      this._statics.upload(this._poseSource, this._poseRowsU32, POSE_TEX_TEXELS, tr * POSE_BLOCKS, b * tr, texRows);
    }
  }

  /**
   * The resources every program of the batch starts from: the atlas, its sampler, the LUT, the uniform group (uTileWorld;
   * with pixel depth uDepth, DX-DEPTH; with the opaque pass over keyed frames uOpDepth, E-448) and, with pixel depth, the
   * twin page and the maps table. One uniform group (made here, as Pixi would make it from the object) that every program
   * binds, so a term set once reaches them all. Each program takes a copy of the object: the setters change both.
   */
  _makeResources(atlas, lut) {
    const uniforms = {
      uTileWorld: { value: this._tileWorld, type: 'vec4<f32>' },
    };
    if (this._pixelDepth) uniforms.uDepth = { value: this._depthTerms, type: 'vec4<f32>' };
    // E-448: the painter's depth step of a keyed frame (opaquePass.js opaqueRowVertex; E-569 on WebGPU,
    // opaqueKeyedDepthWgsl), 1 / denom.
    if (this._opWanted && this.keyed) {
      uniforms.uOpDepth = { value: 1 / (this.capacity + 1), type: 'f32' };
    }
    const resources = { uTexture: atlas, uSampler: atlas.style, uTexLut: lut, uniforms: new UniformGroup(uniforms) };
    if (this._pixelDepth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    return resources;
  }

  /**
   * A plain batch's program: its rows (INSTANCED_SPRITE_FLOATS; a caster batch's with their shadow terms, its sprites
   * moved off screen where the sun's pass draws them), over the batch's resources.
   */
  _makeSpriteShader(name) {
    const resources = { ...this._resources };
    const shaders = this._engineShaders;
    if (this._useWebGpu) {
      const fragEntry = this._premultiplyAlpha ? 'mainFrag' : 'mainFragAdd';
      return new Shader({ gpuProgram: instancedSpriteGpuProgram(GpuProgram, shaders?.sprite, fragEntry, name), resources });
    }
    const glProgram = glProgramFrom(GlProgram, shaders?.spriteVert, pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders), name);
    return new Shader({ glProgram, resources });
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
   * E-162: where the statics go, made once (the programs made again, setDepthFaces, keep it and what it holds). WebGL: a
   * texture made at its full height; WebGPU: a read-only storage buffer over the same copy. DX-ONEPATH step 2: a
   * follower's are its owner's.
   */
  _makeStatics(name) {
    if (this._useWebGpu) {
      const bytes = this._rowStatics.byteLength;
      const max = this._statics.maxStorageBytes || 0;
      if (bytes > max) {
        throw new Error(
          `WeedJS: keyed sprite frames need a storage buffer of ${bytes} bytes for ${this.capacity} sprites, and this ` +
            `GPU binds ${max}: lower renderer.maxVisibleRenderables.`
        );
      }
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
      return;
    }
    const width = STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW;
    const height = this._keyOwner !== null ? this._keyOwner._staticsHeight
      : staticsTextureHeight(this._rowStatics.length / GPU_INDEXED_STATIC_FLOATS);
    const max = this._statics.maxSize | 0;
    if (width > max || height > max) {
      throw new Error(
        `WeedJS: keyed sprite frames need a ${width} x ${height} texture for ${this.capacity} sprites, and this GPU ` +
          `allows ${max} texels a side: lower renderer.maxVisibleRenderables.`
      );
    }
    this._staticsHeight = height;
    if (this._staticsSource === null) this._staticsSource = this._statics.make(this._rowStaticsU32, width, height, `${name}-statics`);
  }

  /**
   * The keyed program on WebGPU (spriteIndexedWgsl, drawing by queue row: spriteRowsWgsl) and its depth twins, and
   * (E-567) the pose buffer they read, made here once.
   */
  /**
   * The resources every program that reads the statics adds (_animRes): DX-GPUANIM's clip table (and on WebGL its clock's
   * uniform group), E-203's decorations' copy.
   */
  _setStaticsRes() {
    const res = {};
    if (this._animClips) {
      res.uAnimClips = this._animClips;
      if (this._animClock) res.animClock = this._animClock;
    }
    if (this._decoCopy) res.uDecoCopy = this._decoCopy;
    this._animRes = res;
  }

  /**
   * E-203: the scene's decorations' copy (its GPU source, made again after a lost device) into every program that binds
   * one.
   * @param {object} source
   */
  setDecorationCopy(source) {
    if (!source || source === this._decoCopy) return;
    this._decoCopy = source;
    this._setStaticsRes();
    const list = [this.shader, this._rowShader, ...this._passShaders(), ...this._keyedRowsShaders, ...this._auxShaders()];
    for (let i = 0; i < list.length; i++) {
      const sh = list[i];
      if (sh && sh.resources.uDecoCopy !== undefined) sh.resources.uDecoCopy = source;
    }
  }

  _makeRowGpuShader(name) {
    if (this._poseSource === null) {
      // DX-FACEDEPTH: made once; the programs made again (setDepthFaces) keep it. Written by the statics helper alone
      // (_uploadPoseRows): Pixi's GC must not make it again from this copy (it holds the last poses, but nothing asks).
      this._poseSource = new Buffer({ data: this._poseRows, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-poses` });
      this._poseSource.autoGarbageCollect = false;
    }
    const byRow = (source) => spriteRowsWgsl(source, this._poseBlock);
    const kind = 'rows';
    const shaders = this._engineShaders;
    // DX-DEPTH: over the batch's uniform group (_makeResources).
    const depth = this._pixelDepth !== null && !!shaders?.sprite;
    const plainSource = shaders?.sprite && this.gbuf ? gbufAttributeWgsl(shaders.sprite) : shaders?.sprite;
    const indexedSource = plainSource ? spriteIndexedWgsl(plainSource) : null;
    const faces = this._depthFaces;
    // E-378: the edge program's module of its own when its vertex culls (a nearest atlas) or runs over every instance.
    const plainEdge = this._pixelDepth?.plainEdge === true;
    const depthOf = (cull, edge = false) =>
      pixelDepthWgsl(indexedSource, { gbuf: this.gbuf, faces, cull, plainEdge: edge && plainEdge });
    // E-500: with faces, the frames with heights' program, or the vertex-depth one where no frame has heights.
    const vertexDepthOnly = this._vertexDepthOnly();
    // E-569: a keyed batch with the opaque pass draws its keyed frames at the painter's depth of each draw slot, which the
    // pass's program (_makeOpaquePassGpu, from the same source) writes.
    const opaqueKeyed = this._opWanted && this.keyed && !depth && !!indexedSource;
    if (opaqueKeyed) this._colorWgsl = indexedSource;
    const program = depth ? depthOf(!faces ? 'none' : vertexDepthOnly ? 'heights' : 'flat')
      : opaqueKeyed ? opaqueKeyedDepthWgsl(indexedSource, false) : indexedSource;
    const entry = this._premultiplyAlpha ? 'mainFrag' : 'mainFragAdd';
    const gpuProgram = instancedSpriteIndexedGpuProgram(GpuProgram, program && byRow(program), entry, `${name}-${kind}`,
      { maps: depth, poses: true });
    const r = this._resources;
    const resources = {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uniforms: r.uniforms,
      uStatics: this._staticsSource,
      ...this._animRes,
      uPoses: this._poseSource,
    };
    if (depth) {
      resources.uMaps = this._pixelDepth.maps;
      resources.uMapsLut = this._mapsTable;
    }
    const shader = new Shader({ gpuProgram, resources });
    if (depth) {
      const edge = new Shader({
        gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(faces || plainEdge ? depthOf('none', true) : program),
          `${entry}Edge`, `${name}-${kind}-edge`, { maps: true, poses: true }),
        resources: this._edgeResources(shader, this._staticsSource),
      });
      const vdepth = faces && !vertexDepthOnly
        ? new Shader({
            gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(depthOf('heights')), entry, `${name}-${kind}-vdepth`,
              { maps: true, poses: true }),
            resources: this._edgeResources(shader, this._staticsSource),
          })
        : null;
      // N-482: the floor mark, its entry over a module of its own (the floor mark's cull: pixelDepth.js FLOOR_MARK_BIAS).
      const mark = this.floorMarkOn
        ? new Shader({
            gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(depthOf('floorMark')),
              `${entry}FloorMark`, `${name}-${kind}-mark`, { maps: true, poses: true }),
            resources: this._edgeResources(shader, this._staticsSource),
          })
        : null;
      this._edgeRowShader = edge;
      this._vdepthRowShader = vdepth;
      this._markRowShader = mark;
    } else if (this.stencilMarkOn && program) {
      // N-299: the mark's twin over the same module (lightEdges.js entityMarkWgsl).
      this._markRowShader = new Shader({
        gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, byRow(entityMarkWgsl(program)), ENTITY_MARK_ENTRY,
          `${name}-${kind}-mark`, { poses: true }),
        resources: this._edgeResources(shader, this._staticsSource),
      });
    }
    return shader;
  }

  /**
   * E-448: the opaque pass on WebGL (opaquePass.js), over a by-row keyed frame: its rows (the row, the key, the draw slot)
   * and a buffer of them a ring slot, each with a geometry, and its program, which reads each row's pose from the queue's
   * columns (uPoses) and its statics by key (uStatics) as the batch's by-row program does, at the draw slot each carries
   * (opaqueRowVertex and opaqueFragment over the by-row and colour programs' sources), unblended with the depth tested
   * and written; and the depth-testing twin of the batch's own state.
   */
  _makeOpaquePass(name, textures, arena) {
    this._opTextures = textures;
    this._makeOpaqueKeyedRows(name, OPAQUE_KEYED_ROW_FLOATS, '-opaque-rows', arena);
    const rr = this._rowShader.resources;
    this._opRowShader = new Shader({
      glProgram: glProgramFrom(GlProgram, opaqueRowVertex(this._colorRowVertex, true), opaqueFragment(this._colorFragment),
        `${name}-opaque-rows`),
      resources: {
        uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...this._animRes, uPoses: rr.uPoses,
      },
    });
    this._makeOpaqueInnerGl(name, textures);
    this._makeOpaqueMeshes(name);
  }

  /**
   * E-577: the inner draw on WebGL (opaquePass.js opaqueInnerGlsl): the by-row program over the opaque one's vertex shader
   * and the batch's blending fragment shader, its resources and the frames' rectangles' record texture (setFrameTexels
   * fills it); none on the pixel grid, or with more rows than its depth step leaves room for.
   */
  _makeOpaqueInnerGl(name, textures) {
    const color = this._colorFragment;
    const rows = this.capacity <= OPAQUE_INNER_GL_MAX_ROWS
      ? opaqueInnerGlsl(opaqueRowVertex(this._colorRowVertex, true), color)
      : null;
    if (rows === null) return;
    this._opRectLabel = `${name}-opaque-rects`;
    this._opRectRows = 1;
    this._opRectSource = textures.make(new Uint32Array(OPAQUE_RECT_TEXELS * 4), OPAQUE_RECT_TEXELS, 1, this._opRectLabel);
    const rr = this._rowShader.resources;
    this._opInnerRowShader = new Shader({
      glProgram: glProgramFrom(GlProgram, rows, color, `${name}-opaque-rows-inner`),
      resources: {
        uTexture: rr.uTexture, uSampler: rr.uSampler, uTexLut: rr.uTexLut, uniforms: rr.uniforms, uStatics: rr.uStatics, ...this._animRes, uPoses: rr.uPoses,
        uOpRects: this._opRectSource,
      },
    });
  }

  /**
   * E-577: the frames' rectangles into WebGL's record texture, OPAQUE_RECT_TEXELS a row (a texel each: the floats' bits),
   * a new texture where they need more rows than it has.
   * @param {Float32Array} rects
   */
  _uploadOpaqueRectsGl(rects) {
    const width = OPAQUE_RECT_TEXELS;
    const rows = Math.max(1, Math.ceil(rects.length / (OPAQUE_RECT_FLOATS * width)));
    const bits = new Uint32Array(rows * width * 4);
    bits.set(new Uint32Array(rects.buffer, rects.byteOffset, rects.length));
    const textures = this._opTextures;
    if (rows !== this._opRectRows || typeof textures.upload !== 'function') {
      this._opRectRows = rows;
      this._opRectSource = textures.make(bits, width, rows, this._opRectLabel);
      this._opInnerRowShader.resources.uOpRects = this._opRectSource;
    } else {
      textures.upload(this._opRectSource, bits, width, rows, 0, rows);
    }
  }

  /**
   * E-569: the opaque pass on WebGPU, over a keyed frame: rows of a draw slot each and their program (opaqueSlotsVertexWgsl
   * over the keyed one's source), which reads the slot's key and queue row from the slot and row streams (bound as
   * storage: nothing copied), the pose at that row from the queue's pose columns (E-567: the keyed program's uPoses) and
   * its statics by that key. Each frame binds the streams of the ring slot it drew from (_bindOpaqueStreams).
   */
  _makeOpaquePassGpu(name, arena) {
    this._makeOpaqueKeyedRows(name, OPAQUE_SLOT_FLOATS, '-opaque-slots', arena);
    const ir = this._rowShader.resources;
    const vertex = opaqueSlotsVertexWgsl(opaqueKeyedDepthWgsl(this._colorWgsl, true), { poseBlock: this._poseBlock });
    const resources = {
      uTexture: ir.uTexture, uSampler: ir.uSampler, uTexLut: ir.uTexLut, uniforms: ir.uniforms, uStatics: ir.uStatics, ...this._animRes,
      uOpPoses: this._buffers[0], uOpSlots: this._slotBuffers[0], uPoses: this._poseSource,
    };
    const label = `${name}-opaque-rows`;
    this._opRowShader = new Shader({
      gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, opaqueFragmentWgsl(vertex), label),
      resources,
    });
    // E-576: the inner draw's program over the same source, the frames' solid rectangles beside (setFrameTexels fills them).
    const inner = opaqueInnerWgsl(vertex, { depthPast: this._opDepthPast });
    if (inner !== null) {
      this._opRectBuffer = new Buffer({ data: this._opRects, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: `${name}-opaque-rects` });
      this._opInnerRowShader = new Shader({
        gpuProgram: instancedSpriteOpaqueGpuProgram(GpuProgram, inner, `${label}-inner`, { inner: true }),
        resources: { ...resources, uOpRects: this._opRectBuffer },
      });
    }
    this._makeOpaqueMeshes(name);
  }

  /**
   * E-448: the keyed frames' opaque rows, `floats` a row (on WebGL the row, the key, the draw slot; E-569, on WebGPU the
   * draw slot), a buffer of them a ring slot (`label` after the batch's name), each with a geometry of the attributes its
   * program reads. In the batch's arena where it has room (E-676: the copy out of the kernel's rows is a memory.copy, and
   * a frame whose rows it holds already is told by a compare).
   */
  _makeOpaqueKeyedRows(name, floats, label, arena) {
    const rowFloats = this.capacity * floats;
    this._opKeyedRows = (arena && arena.f32(rowFloats)) || new Float32Array(rowFloats);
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

  /** E-448: the opaque mesh (unblended, the depth tested and written) in its host, and the depth-testing twin of the batch's own state. */
  _makeOpaqueMeshes(name) {
    const opaque = new State();
    opaque.blend = false;
    opaque.depthTest = true;
    opaque.depthMask = true;
    opaque.culling = false;
    this.opaqueMesh = new Mesh({ geometry: this._opKeyedGeometries[0], shader: this._opRowShader, state: opaque, label: `${name}-opaque` });
    this.opaqueMesh.cullable = false;
    this.opaqueHost = new Container();
    this.opaqueHost.label = `${name}-opaque-pass`;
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
    this._opInner = this._opInnerRowShader !== null && area !== null && rects.rects instanceof Float32Array && area.some((a) => a > 0);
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
   * take it from the blend state. The opaque pass drops itself while it is not 'normal' (_commitOpaqueRows).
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
   * E-448: the opaque pass over a keyed frame's `n` draw slots, just packed (_sharedPose: each one's queue row,
   * _sharedSlots: its key; `q`: the queue, whose alpha and texture columns choose the rows), built by the kernel (E-479)
   * and uploaded every frame (the painter's order moves), at the painter's depth step of `ctx`. E-569: on WebGPU the rows
   * are the draw slots alone, whose program reads that ring slot's slot and row streams; DX-GPUANIM phase 6: the slots
   * name their queue rows in the row stream, whose slots are instances (a piece root's are left out). DX-ONEPATH step
   * 1(c): `rows` and `slots` the frame's (pre-render's keyed frames carry their own). E-676: `kept`, the caller's word
   * that the frame's stream and the statics of its rows are the last frame's (its pack sent nothing): then, at the same
   * frames' texels and with no cover to work out, the kernel's rows are the ones it built last, and it does not run.
   * @param {number} n
   * @param {object} q
   * @param {object} ctx
   * @param {Float32Array} [rows]
   * @param {Float32Array} [slots]
   * @param {boolean} [kept]
   */
  _commitOpaqueRows(n, q, ctx, rows = this._sharedPose, slots = this._sharedSlots, kept = false) {
    if (n <= 0 || !this._opAllowed || this.mesh.blendMode !== 'normal' || this._opRowShader === null) {
      this.dropOpaquePass();
      return;
    }
    if (this._skipOpaqueBuild()) return;
    // The cover moves slowly: worked out again after a while, or when the rows drawn change by more than an eighth.
    const recheck = this._opCoverFrames <= 0 || this._opCoverTexels !== this._opTexelsVersion
      || Math.abs(n - this._opCoverRows) * 8 > this._opCoverRows;
    const gpu = this._useWebGpu;
    if (kept && !recheck && n === this._opBuiltSlots && this._opBuiltPack === this._opPacks - 1
      && this._opBuiltTexels === this._opTexelsVersion && !this._dataMerged && rows === this._sharedPose) {
      this._opBuiltPack = this._opPacks;
      this._opCoverFrames--;
      const built = this._opBuiltRows;
      this._showOpaqueRows(built, gpu ? OPAQUE_SLOT_FLOATS : OPAQUE_KEYED_ROW_FLOATS, ctx, gpu, this._opaquePays(built));
      return;
    }
    const m = gpu
      ? opaqueKeyedSlotsWasm(this._gpuPack, q, rows, n, this._opTexels, this._opArea, OPAQUE_FRAME_MASK,
        this._sharedTables, this._sharedOpaque, recheck ? this._opCover : null)
      : opaqueKeyedRowsWasm(this._gpuPack, q, rows, slots, n, this._opTexels, this._opArea,
        OPAQUE_FRAME_MASK, this._sharedTables, this._sharedOpaque, recheck ? this._opCover : null);
    if (recheck) {
      this._opCoverFrames = OPAQUE_RECHECK_FRAMES;
      this._opCoverRows = n;
      this._opCoverTexels = this._opTexelsVersion;
    } else {
      this._opCoverFrames--;
    }
    const floats = gpu ? OPAQUE_SLOT_FLOATS : OPAQUE_KEYED_ROW_FLOATS;
    const pays = m > 0 && this._opaquePays(m);
    if (pays) {
      // E-203: the kernel numbered the pack's rows; the merged stream has decorations among them (placed in the copy).
      if (this._dataMerged) {
        this.copyIn(this._opKeyedRows, this._sharedOpaque, m * floats);
        placeOpaqueRows(this._opKeyedRows, m, floats, floats - 1, this._decoPlaces);
        this._opRowsVersion++;
      } else {
        this._takeOpaqueRows(m * floats);
      }
    }
    // Rows the copy holds as the kernel built them from the pack's stream (not a merged frame's, nor a refused pass's,
    // which it did not take, nor pre-render's frame's, from its own stream).
    this._opBuiltSlots = pays && !this._dataMerged && rows === this._sharedPose ? n : -1;
    this._opBuiltPack = this._opPacks;
    this._opBuiltTexels = this._opTexelsVersion;
    this._opBuiltRows = m;
    this._showOpaqueRows(m, floats, ctx, gpu, pays);
  }

  /**
   * E-448: the opaque pass over `m` rows (`floats` each) its copy holds: refused where it does not pay (`pays`); else
   * drawn at the painter's depth step of `ctx`, from the ring slot this frame draws, which takes them first if it does not
   * hold them.
   */
  _showOpaqueRows(m, floats, ctx, gpu, pays) {
    if (!pays) {
      this._refuseOpaquePass();
      return;
    }
    this._opSkipFrames = 0;
    const group = this._resources.uniforms;
    const step = 1 / (ctx.depthDenom > 0 ? ctx.depthDenom : this.capacity + 1);
    if (group.uniforms.uOpDepth !== step) {
      group.uniforms.uOpDepth = step;
      group.update();
    }
    // E-676: the ring slot drawn from sends its rows only when it does not hold them (a still camera's frames).
    const ring = this._lastRing;
    if (this._opRingVersion[ring] !== this._opRowsVersion || this._opRingRows[ring] < m) {
      this._opKeyedBuffers[ring].update(m * floats * 4);
      this._opRingVersion[ring] = this._opRowsVersion;
      this._opRingRows[ring] = m;
    }
    const geometry = this._opKeyedGeometries[ring];
    geometry.instanceCount = m;
    const shader = this._opInner ? this._opInnerRowShader : this._opRowShader;
    if (gpu) this._bindOpaqueStreams(shader, ring);
    this._showOpaque(shader, geometry);
  }

  /**
   * E-676: the kernel's opaque rows (`floats` of them) into their copy: in the arena, only from the first 16 bytes that
   * differ from the copy's (none: nothing copied, the version kept); else all of them. The version moves when the copy does.
   * @param {number} floats
   */
  _takeOpaqueRows(floats) {
    const dst = this._opKeyedRows;
    const src = this._sharedOpaque;
    if (this._differs === null || dst.buffer !== this._arenaBuffer || src.buffer !== this._copySource) {
      this.copyIn(dst, src, floats);
      this._opRowsVersion++;
      return;
    }
    const bytes = floats * 4;
    const at = this._differs(dst.byteOffset, src.byteOffset, bytes);
    if (at >= bytes) return;
    this._copy(dst.byteOffset + at, src.byteOffset + at, bytes - at);
    this._opRowsVersion++;
  }

  /**
   * E-569 (WebGPU): the streams the opaque program `shader` reads as storage, ring slot `ring`'s, which this frame drew
   * from: the pose and slot streams.
   */
  _bindOpaqueStreams(shader, ring) {
    const resources = shader.resources;
    resources.uOpPoses = this._buffers[ring];
    resources.uOpSlots = this._slotBuffers[ring];
  }

  /** E-448: the opaque mesh draws `geometry` with `shader`, and the batch's own mesh tests the depth. */
  _showOpaque(shader, geometry) {
    const mesh = this.opaqueMesh;
    if (mesh.shader !== shader) mesh.shader = shader;
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    this.opaqueHost.visible = true;
    if (this.mesh.state !== this._depthState) this.mesh.state = this._depthState;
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
   * DX-DEPTH (F5 v2): the edge pass's twin of this batch's keyed colour program, or null without pixel depth (and for a
   * plain batch's program).
   * @param {Shader} shader
   */
  edgeShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._edgeRowShader;
    return null;
  }

  /** N-299: the mark's twin of this batch's keyed colour program, or null without the stencil mark. */
  markShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._markRowShader;
    return null;
  }

  /**
   * N-299 (lightEdges.js): the mark's mesh over the batch's geometry, unblended, without depth, between the steps that set
   * the stencil mark (always, replace with 1) with the colour off and then turn the stencil off and the colour back on.
   * The caller puts the host after the batch's mesh: the mark draws every instance once, wherever the colour draws were,
   * and changes no pixel.
   */
  _makeMarkHost(name) {
    const state = new State();
    state.blend = false;
    // N-482: the floor mark tests the depth (its pixels a hair nearer than their own: pixelDepth.js FLOOR_MARK_BIAS).
    state.depthTest = this.floorMarkOn;
    state.depthMask = false;
    state.culling = false;
    this.markMesh = new Mesh({ geometry: this.geometry, shader: this.markShaderFor(this.mesh.shader), state, label: `${name}-mark` });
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

  /**
   * The batch's place mark (placeMark.js), made the first time: `host` to put after the batch's meshes, shown a frame at a
   * time by the caller. A split batch's without pixel depth (with it the sprites write their floor depth themselves).
   * @returns {PlaceMark}
   */
  makePlaceMark() {
    if (this.placeMark !== null) return this.placeMark;
    if (this._rowShader === null || this._pixelDepth !== null) {
      throw new Error(`WeedJS: ${this._label}: a place mark is a split batch's, without pixel depth`);
    }
    const shaders = this._engineShaders;
    this.placeMark = new PlaceMark({
      label: this._label,
      webgpu: this._useWebGpu,
      shaders,
      fragment: this._useWebGpu ? '' : pickInstancedSpriteFragmentGlsl(this._premultiplyAlpha, shaders),
      fragmentEntry: this._premultiplyAlpha ? 'mainFrag' : 'mainFragAdd',
      blendMode: this.mesh.blendMode,
      poseBlock: this._poseBlock,
      gbuf: this.gbuf,
      tileWorld: this._tileWorld,
      resources: this._edgeResources(this._rowShader, this._staticsSource),
      geometry: this.mesh.geometry,
    });
    return this.placeMark;
  }

  /** DX-FACEDEPTH: the vertex-depth twin of this batch's keyed colour program, or null without faces. */
  vdepthShaderFor(shader) {
    if (shader === this._rowShader && this._rowShader !== null) return this._vdepthRowShader;
    return null;
  }

  /** The programs that draw the batch's rows beside the colour ones: the edge twins, the opaque pass's two and the marks. */
  _passShaders() {
    return [this._edgeRowShader, this._opRowShader, this._opInnerRowShader, this._vdepthRowShader, this._markRowShader,
      this.placeMark !== null ? this.placeMark.shader : null, this.placeMark !== null ? this.placeMark.haloShader : null]
      .filter((shader) => shader !== null);
  }

  setAtlasSource(source) {
    if (!source) return;
    this._resources.uTexture = source;
    this._resources.uSampler = source.style;
    if (this.shader !== null) {
      this.shader.resources.uTexture = source;
      this.shader.resources.uSampler = source.style;
    }
    if (this._rowShader !== null) {
      this._rowShader.resources.uTexture = source;
      this._rowShader.resources.uSampler = source.style;
    }
    for (const pass of this._passShaders()) {
      pass.resources.uTexture = source;
      pass.resources.uSampler = source.style;
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) {
      aux[i].resources.uTexture = source;
      aux[i].resources.uSampler = source.style;
    }
  }

  setLutSource(source) {
    if (!source) return;
    this._resources.uTexLut = source;
    if (this.shader !== null) this.shader.resources.uTexLut = source;
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) aux[i].resources.uTexLut = source;
    if (this._rowShader !== null) this._rowShader.resources.uTexLut = source;
    for (const pass of this._passShaders()) pass.resources.uTexLut = source;
  }

  /**
   * E-496: the maps table (mapsTable.js) for every program of the batch that reads the twin page: the colour programs and
   * their edge twins with pixel depth, the passes for the light.
   * @param {import('../vendor/pixi.min.js').TextureSource} source
   */
  setMapsTable(source) {
    if (!source || source === this._mapsTable) return;
    this._mapsTable = source;
    if (this._resources.uMapsLut !== undefined) this._resources.uMapsLut = source;
    const list = [this.shader, this._rowShader, this._edgeRowShader, this._vdepthRowShader, this._markRowShader];
    for (let i = 0; i < list.length; i++) {
      const sh = list[i];
      if (sh && sh.resources.uMapsLut !== undefined) sh.resources.uMapsLut = source;
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) aux[i].resources.uMapsLut = source;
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
    // The tile world is the world's: no upload is in screen space (DX-ONEPATH: the layers' screen-space upload for render
    // targets went, and every caller passes BATCH_SPACE.WORLD).
    const tw = this._tileWorld;
    if (tw) {
      tw[0] = 0;
      tw[1] = 0;
      tw[2] = 1;
      tw[3] = 0;
    }
    return ctx;
  }

  /**
   * `byRow`: true for a keyed frame (drawn by queue row: E-201), false for a plain batch's rows (commitInstances). A split
   * batch draws only the first.
   */
  _finishUpload(out, stride, byRow = false) {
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
    const geometry = byRow ? this._rowGeometries[ring] : this._geometries[ring];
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
    if (byRow) {
      // E-162: the slot stream goes up when this ring slot's copy is older than the CPU one; the statics are the
      // texture's.
      if (this._ringSlotsVersion[ring] !== this._slotsVersion) {
        this._slotBuffers[ring].update(out * GPU_INDEXED_SLOT_FLOATS * 4);
        this._ringSlotsVersion[ring] = this._slotsVersion;
      }
    }
    geometry.instanceCount = out;
    this.geometry = geometry;
    this.buffer = this._buffers[ring];
    this.mesh.geometry = geometry;
    if (this.edgeMesh !== null || this.vdepthMesh !== null) this._pointDepthTwins();
    if (this.markMesh !== null) this._pointMarkTwin();
    return out;
  }

  /** Upload `count` instances already written into `this.data` (a plain batch's rows: a split batch draws keyed frames). */
  commitInstances(count) {
    if (this.split) throw new Error(`WeedJS: ${this._label}: a split batch draws keyed frames, not rows (commitInstances)`);
    return this._finishUpload(count | 0, this._strideBytes);
  }

  /**
   * A split batch's frame from the queue's SoA views: a keyed frame (_uploadKeyed), or one against its keyed owner's
   * statics (keyShare: _uploadKeyedShared), or the frame before kept. DX-ONEPATH step 3: a split batch with neither draws
   * nothing (no frame in two streams without keys), the reason said once; a plain batch packs nothing (its rows are
   * committed: commitInstances), and an upload to one throws.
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
    this._gbufMerged = false;
    this._gbufMergeHeld = false;
    if (!this.split) throw new Error(`WeedJS: ${this._label}: a plain batch commits rows (commitInstances), it packs no frame (upload)`);
    const ctx = this._beginUpload(q, opts);
    if (!ctx) {
      // E-203: no queue row, decorations in view: a frame of them alone (DX-GPUDECO: a custom layer's too).
      if (this.keyed && this._decoDraw !== null && this._decoDraw.count > 0) {
        return this._keyOwner === null ? this._uploadDecorationsAlone(q) : this._uploadSharedDecorationsAlone(q);
      }
      this.decorationsDrawn = 0;
      // N-500: an empty frame still moves the owner's DRAWN, which its followers' marks count from.
      this.keyedEmptyFrame();
      return 0;
    }
    if (this._keyOwner !== null) return this._uploadKeyedShared(q, ctx);
    if (this.keyed) return this._uploadKeyed(q, ctx);
    return this._packRefused(SPLIT_POSE_FLOATS * 4, 'a split batch draws keyed frames, and this one has no keyed regions '
      + 'nor a keyed owner (keyShare)');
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
   * for its buffer) draws its roots expanded.
   * DX-ONEPATH step 2: a frame this batch cannot draw keyed (its marks count from past what the statics hold, a pack the
   * kernel declines, DX-ONEPATH step 3: a queue without its pose columns here) keeps the frame before on screen and asks
   * for a frame with every row marked (_keyedHold): never a split frame or roots expanded on the CPU.
   * @returns {number} the instances drawn (a frame kept: the frame before's)
   */
  _uploadKeyed(q, ctx) {
    const H = this._keyHeader;
    const buf = this.keyedBuffer & 1;
    const roots = Atomics.load(H, PIXI_KEYED_HEADER.ROOTS0 + buf);
    const frame = this.keyedFrame >>> 0;
    // E-312: the frame this buffer's marks count from, against the frame the texture holds.
    const since = Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + buf) >>> 0;
    const held = this._keyedHold(H, since, since > this._keyDrawn);
    if (held >= 0) return held;
    if (!q.x || !q.y || !q.rotC || !q.rotS) return this._keyedDeclined(H, q, ctx);
    // DX-ONEPATH: a frame pre-render says holds what the frame two before it held, when that one holds what the GPU holds
    // now, is kept whole: no pack, no pose diff, nothing up (never the all-marked frame asked for: it must move DRAWN).
    if (roots === 0 && this._sameMask !== 0 && !ctx.useIndices && (ctx.scanCount | 0) === this._keyStreamScan
      && !this._askedAllMarked && this._keyStreamValid && this._keyStreamCount > 0 && this._decorationsHeld()) {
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
    const packed = packKeyedRowsByRowWasm(this._gpuPack, q, ctx, this._sharedPose, this._sharedSlots, k, this.capacity);
    if (packed < 0) return this._keyedDeclined(H, q, ctx);
    this._opPacks++;
    // E-203: the world's decorations merged with the pack's rows into this.data, in the painter's order; the pack's own
    // rows stay as it wrote them, so its compare with the frame before holds.
    const decorations = this._decoDraw !== null && this._decoDraw.count > 0;
    const words = k.gbufWritten && k.gbufInStatics !== true ? this._sharedGbuf : null;
    const out = decorations
      ? this._mergeDecorations(q, this._sharedPoseU32, this._sharedSlots, packed, this.capacity, words,
        !k.streamChanged && !(words !== null && k.gbufChanged))
      : packed;
    if (!decorations) {
      this._packRows = packed;
      this.decorationsDrawn = 0;
    }
    // DX-GPUANIM phase 6 step 6: the rows of a frame whose roots went as their layers.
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
    if (n > 0 || nt > 0 || k.tintUpdates > 0 || k.over > 0) this._commitKeyedStatics(n, nt);
    else this._staticsRecordHint = 4294967295;
    // DX-ONEPATH: a frame whose rows and slots are the last frame's, as many: this.data, the slot copy and the ring slots
    // that took them hold them already (a still scene: nothing goes up).
    // E-203: a merged frame wrote this.data itself, unless it held the stream already.
    const kept = decorations
      ? this._mergeKept
      : this._keyStreamValid && !this._dataMerged && out === this._keyStreamCount && !k.streamChanged;
    if (!decorations) this._dataMerged = false;
    let posesHeld = true;
    if (out > 0) {
      if (kept) {
        this.keyedCounts.streamKept++;
      } else if (!decorations) {
        this.copyIn(this.data, this._sharedPose, out);
        this.copyIn(this._slotData, this._sharedSlots, out * GPU_INDEXED_SLOT_FLOATS);
        this._slotsVersion++;
        this._rowsVersion++;
      }
      // N-202: a list's rows reach past its length (Pixi's entity list leaves out the glow rows, which sit before the
      // decorations' and bullets'), so the poses of every queue row go up, not of as many rows as the list holds.
      posesHeld = this._commitPoseRows(q, ctx.useIndices ? q.count | 0 : ctx.scanCount | 0, !kept);
    }
    // DX-ONEPATH: the frames known to hold what the GPU holds: this one's pack changed nothing the GPU holds (the stream,
    // the poses, the statics, the G-buffer words), so the ones before it still do; else this one alone.
    const unchanged = kept && posesHeld && n === 0 && nt === 0 && k.tintUpdates === 0 && k.over === 0 && roots === 0
      && !(this.gbufPacked && k.gbufChanged);
    this._noteHeldFrame(frame, unchanged);
    if (roots !== 0) this._sameMask = 0;
    this._keyStreamValid = true;
    this._keyStreamCount = out;
    this._keyStreamScan = ctx.scanCount | 0;
    this._pointPrograms(q);
    const drawn = this._finishUpload(out, 4, true);
    // E-448: the opaque pass over the frame (E-569 on WebGPU).
    // E-676: a frame whose stream is the last one's and whose pack sent no statics leaves the opaque rows as they are.
    if (this.opaqueOn && drawn > 0) {
      this._commitOpaqueRows(this._packRows, q, ctx, this._sharedPose, this._sharedSlots,
        kept && !decorations && roots === 0 && n === 0 && nt === 0 && k.tintUpdates === 0 && k.over === 0);
    } else {
      this.dropOpaquePass();
    }
    return drawn;
  }

  /**
   * DX-ONEPATH step 2: a follower's frame (keyShare): its rows packed keyed against its owner's statics, by queue row.
   * The marks are the owner's queue frame's (one pre-render frame feeds
   * every queue, and the caller hands this batch the owner's `keyedFrame` and `keyedBuffer`), so the owner's DRAWN covers
   * them: the owner stores it, this batch only reads SINCE. Its sends go through the owner's commit (_commitKeyedStatics:
   * the same held words, scattered or dense into the same texture, its CPU copy too), a key's statics the same bytes from
   * whichever queue holds it. Its poses go up whole (the layers' queues are small), or with keyShare.poses they are the
   * owner's: the same queue's, which the owner's frame took (_posesFrame) or this one has it take. A frame the owner kept
   * from before (pieceFrameRows -1) keeps this one's too. DX-ONEPATH step 2: never a split frame. A frame whose marks
   * count from past what the statics hold, or one the owner waits through for its all-marked frame (_keyedHold), keeps
   * this batch's frame before; a decline (options a follower never has now, a queue without its pose columns, or a region
   * outside the memory: an engine bug, said once) keeps it too and asks through the owner (_keyedMiss), so the marks it
   * could not send come again.
   * @returns {number} the instances drawn (a frame kept: the frame before's)
   */
  _uploadKeyedShared(q, ctx) {
    const owner = this._keyOwner;
    const k = this._keyedPack;
    if (ctx.useScreen || ctx.filterTypes || !q.key || !q.x || !q.y || !q.rotC || !q.rotS) return this._keyShareDeclined(q, ctx);
    const since = Atomics.load(this._keyHeader, PIXI_KEYED_HEADER.SINCE0 + (this.keyedBuffer & 1)) >>> 0;
    if (since > owner._keyDrawn || owner._askWait > 0 || (owner._askedAllMarked && since !== 0)) {
      return this.geometry.instanceCount | 0;
    }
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
    k.pieces = !this._keyTail && Atomics.load(this._keyHeader, PIXI_KEYED_HEADER.LAYER_ROOTS0 + (this.keyedBuffer & 1)) !== 0;
    k.recordLimit = 4294967295;
    const sendAll = this._keySendAll;
    const out = (sendAll ? packKeyedAllByRowWasm : packKeyedRowsByRowWasm)(this._gpuPack, q, ctx, this._sharedPose,
      this._sharedSlots, k, this.capacity);
    if (out < 0) return this._keyShareDeclined(q, ctx);
    if (k.pieces && k.piecesDropped && !this._piecesDroppedWarned) {
      this._piecesDroppedWarned = true;
      console.warn(`[WeedJS] ${this._label}: piece characters' layers passed the ${this.capacity} instances a frame holds: `
        + 'some were not drawn. Raise the layer\'s maxItems.');
    }
    const n = k.updates;
    const nt = k.texUpdates;
    if (n > 0 || nt > 0 || k.tintUpdates > 0 || k.over > 0) owner._commitKeyedStatics(n, nt, k, sendAll);
    // DX-GPUDECO: the layer's decorations (setDecorations) merged with its rows into this.data, in the painter's order;
    // their G-buffer words ride in the shared statics, as the rows' do.
    let total = out;
    if (this._decoDraw !== null && this._decoDraw.count > 0) {
      total = this._mergeDecorations(q, this._sharedPoseU32, this._sharedSlots, out, this.capacity, null, false);
    } else {
      this._dataMerged = false;
      this.decorationsDrawn = 0;
      if (out > 0) {
        this.copyIn(this.data, this._sharedPose, out);
        this.copyIn(this._slotData, this._sharedSlots, out * GPU_INDEXED_SLOT_FLOATS);
        this._slotsVersion++;
        this._rowsVersion++;
      }
    }
    if (out > 0) {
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
    this._pointPrograms(q);
    return this._finishUpload(total, 4, true);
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
   * packKeyedAllByRowWasm), from its GPU queue buffer `src` (createGpuQueueViews'): `count` instances' queue rows at
   * spritePose and their slots at spriteSlots, `updates` updates and `texUpdates` texture updates at
   * spriteIxUpdates and spriteIxTexUpdates (every row marked since the keyed header's SINCE for this buffer, and every row
   * without a key). Uploaded as it is: the stream and the slots, the statics scattered (pre-render keeps no copy of them
   * for a dense rewrite), every queue row's pose (_uploadPoseRows). No pack, no pose diff, no SAME frames. The marks
   * count from the frame this batch last drew keyed, so a queue frame it skipped, or a value changed and changed back
   * across frames in flight, ends with the statics the queue's. A frame it cannot take (its marks count from past the
   * frame its statics hold: its first frames) keeps the frame before on screen (pieceFrameRows -1) and asks for a frame
   * with every row marked, as Pixi's own pack does (_keyedHold). `q` is the queue (its poses, alphas and textures),
   * `depthDenom` the painter's depth step's (the opaque pass's).
   * @returns {number} the instances drawn
   */
  commitKeyed(q, src, count, updates, texUpdates, depthDenom) {
    this.gbufPacked = false;
    this.gbufInStatics = false;
    this.pieceFrameRows = 0;
    this._gbufMerged = false;
    this._gbufMergeHeld = false;
    if (!this.keyed) {
      this.pieceFrameRows = -1;
      return this.geometry.instanceCount | 0;
    }
    const H = this._keyHeader;
    const buf = this.keyedBuffer & 1;
    const frame = this.keyedFrame >>> 0;
    const since = Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + buf) >>> 0;
    const held = this._keyedHold(H, since, since > this._keyDrawn);
    if (held >= 0) return held;
    let n = count < this.capacity ? count : this.capacity;
    this._packRows = n;
    // E-203: the world's decorations merged with the stream pre-render packed (left as it is in its buffers) into
    // this.data.
    if (this._decoDraw !== null && this._decoDraw.count > 0) {
      const pose = src.spritePose;
      if (this._decoSrcRows.buffer !== pose.buffer || this._decoSrcRows.byteOffset !== pose.byteOffset) {
        this._decoSrcRows = new Uint32Array(pose.buffer, pose.byteOffset, Math.min(pose.length, src.spriteSlots.length));
      }
      const words = this.gbuf && src.spriteGbuf instanceof Float32Array && src.spriteGbuf.length >= n * GPU_GBUF_FLOATS
        ? src.spriteGbuf : null;
      n = this._mergeDecorations(q, this._decoSrcRows, src.spriteSlots, n, this.capacity, words, false);
    } else {
      this._dataMerged = false;
      this.decorationsDrawn = 0;
      if (n > 0) {
        this.copyIn(this.data, src.spritePose, n);
        this.copyIn(this._slotData, src.spriteSlots, n * GPU_INDEXED_SLOT_FLOATS);
        this._slotsVersion++;
        this._rowsVersion++;
      }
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
    if (n > 0) this._uploadPoseRows(q, q.count | 0);
    this._sameMask = 0;
    this._keyStreamValid = false;
    this._pointPrograms(q);
    const drawn = this._finishUpload(n, 4, true);
    // E-448: the opaque pass over the frame, its rows and slots this buffer's.
    if (this.opaqueOn && drawn > 0) {
      const ctx = this._uploadCtx;
      ctx.depthDenom = depthDenom;
      this._commitOpaqueRows(this._packRows, q, ctx, src.spritePose, src.spriteSlots);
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
    // The G-buffer words the pack wrote last, unchanged (commitGbuf then copies nothing); E-203: the merge's, in gbufData.
    this.gbufPacked = this._keyGbufPacked;
    this.gbufInStatics = this._keyGbufInStatics;
    this._gbufMerged = this._dataMerged && this._keyGbufPacked && !this._keyGbufInStatics;
    this._gbufMergeHeld = this._gbufMerged && this._gbufDataMerged;
    k.gbufChanged = false;
    k.updates = 0;
    k.texUpdates = 0;
    k.tintUpdates = 0;
    k.over = 0;
    // DX-ONEPATH step 2: the GPU's poses are this frame's (the same as the frame two before's).
    this._posesFrame = frame >>> 0;
    this._noteHeldFrame(frame, true);
    this.keyedCounts.framesKept++;
    this._pointPrograms(q);
    const drawn = this._finishUpload(this._keyStreamCount, 4, true);
    if (this.opaqueOn && drawn > 0) this._commitOpaqueRows(this._packRows, q, ctx);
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
  /**
   * E-203: the decorations this frame draws on this batch's layer (decorationGpuDraw.js DecorationLayerDraw, its gather:
   * world-owned and attached alike, in key order; null: none), their first statics key and whether the stream is in the
   * painter's order (a y-sorted layer's). The next keyed frame merges them (DX-GPUDECO: a custom layer's too).
   * @param {object|null} draw
   * @param {number} keyBase
   * @param {boolean} sorted
   * @param {Uint32Array} owner DecorationComponent.owner (their G-buffer words: an owned one's owner's id)
   */
  setDecorations(draw, keyBase, sorted, owner) {
    this._decoDraw = draw;
    this._decoOwner = owner instanceof Uint32Array ? owner : DECO_NO_OWNER;
    this._decoKeyBase = keyBase | 0;
    this._decoSorted = sorted === true;
  }

  /**
   * E-203: the gathered decorations merged with a keyed frame's `n` stream rows (`rows`, `slots`: the pack's or
   * pre-render's, left as they are; with `words`, their G-buffer block) into this.data and the slot copy, at most `cap`
   * instances (decorationStreamMerge.js), and the words into gbufData (commitGbuf takes them there). `packSame`: the
   * rows, slots and words are the ones the frame this.data holds merged them from (the keyed pack's compare). A frame
   * whose rows, gather and places are that frame's writes nothing (_mergeKept). Returns the count.
   */
  _mergeDecorations(q, rows, slots, n, cap, words, packSame) {
    const d = this._decoDraw;
    const room = cap - n;
    const m = d.count < room ? d.count : room > 0 ? room : 0;
    const sorted = this._decoSorted && q.sortKey !== null && q.sortKey !== undefined;
    const places = this._decoPlaces;
    const moved = decorationPlaces(rows, n, q.sortKey || DECO_NO_KEYS, d.gatheredKeys, m, sorted, places);
    const gbuf = words !== null;
    const kept = packSame && !moved && this._dataMerged && this._keyStreamValid && n === this._mergedRows
      && m === this._mergedDecorations && d.version === this._mergedVersion
      && (!gbuf || (this._gbufDataMerged && d.marksVersion === this._mergedMarks));
    if (!kept) {
      writeMergedStream(rows, slots, n, d.gathered, m, places, this._decoKeyBase, this.dataU32, this._slotData);
      if (gbuf) {
        const g = this._decoGbuf;
        g.words = words;
        g.out = this._gbufData;
        g.owner = this._decoOwner;
        g.entities = this._decoKeyBase;
        g.zIndex = this._keyedPack.gbufZ;
        g.key = q.key || DECO_NO_OWNER;
        writeMergedGbuf(n, d.gathered, m, places, this.dataU32, g);
        this._gbufDataMerged = true;
      }
      this._slotsVersion++;
      this._rowsVersion++;
    }
    this._mergeKept = kept;
    this._gbufMerged = gbuf;
    this._gbufMergeHeld = kept && gbuf;
    this._packRows = n;
    this._dataMerged = true;
    this._mergedRows = n;
    this._mergedDecorations = m;
    this._mergedVersion = d.version;
    this._mergedMarks = d.marksVersion;
    this.decorationsDrawn = m;
    return n + m;
  }

  /** E-203: whether the decorations to draw are the ones the stream this.data holds merged (none: none merged). */
  _decorationsHeld() {
    const d = this._decoDraw;
    if (d === null) return true;
    return this._dataMerged ? d.count === this._mergedDecorations && d.version === this._mergedVersion : d.count === 0;
  }

  /**
   * E-203: a keyed frame of the world's decorations alone (the queue has no row): their stream, no statics but theirs
   * (written as their marks come), no queue pose. DRAWN moves on as for an empty frame.
   * @returns {number} the instances drawn
   */
  _uploadDecorationsAlone(q) {
    const n = this._mergeDecorations(q, this._sharedPoseU32, this._sharedSlots, 0, this.capacity, null, true);
    this.keyedEmptyFrame();
    this._noteHeldFrame(this.keyedFrame >>> 0, false);
    this._sameMask = 0;
    this._keyStreamValid = true;
    this._keyStreamCount = n;
    this._keyStreamScan = 0;
    const drawn = this._finishUpload(n, 4, true);
    this.dropOpaquePass();
    return drawn;
  }

  /**
   * DX-GPUDECO: a custom layer's keyed frame of decorations alone (its queue has no row): their stream against the
   * owner's statics (the renderer writes theirs), no pack, no pose.
   * @returns {number} the instances drawn
   */
  _uploadSharedDecorationsAlone(q) {
    const n = this._mergeDecorations(q, this._sharedPoseU32, this._sharedSlots, 0, this.capacity, null, false);
    return this._finishUpload(n, 4, true);
  }

  /**
   * E-203: the statics of the world decorations whose slots were marked (`count` updates of GPU_KEYED_ROW_WORDS in
   * `records`, decorationStatics.js), written by the renderer rather than packed from a queue: the held words take them
   * (this batch's pack and a dense rewrite of the statics read them there), the CPU copy too where one is kept, and they
   * are scattered into the statics as the pack's updates are, as many at a time as the updates' copy holds. Only a batch
   * whose statics are its own (keyed, no keyed owner).
   * @param {Uint32Array} records
   * @param {number} count
   */
  writeDecorationStatics(records, count) {
    if (!this.keyed || this._keyOwner !== null || count <= 0) return;
    const heldKeys = this._heldWords.length / GPU_KEYED_HELD_WORDS;
    if (heldKeys > 0) {
      const held = this._heldU32;
      const tex = this._heldTexU32;
      for (let r = 0; r < count; r++) {
        const at = r * GPU_KEYED_ROW_WORDS;
        const s = records[at + GPU_KEYED_KEY_WORD];
        if (s >= heldKeys) continue;
        for (let w = 0; w < GPU_KEYED_HELD_WORDS; w++) held[s * GPU_KEYED_HELD_WORDS + w] = records[at + w];
        if (tex.length > 0) {
          tex[2 * s] = records[at + GPU_INDEXED_TEX_WORD];
          tex[2 * s + 1] = records[at + 4];
        }
      }
    }
    const chunk = (this._keyUpdates.length / GPU_KEYED_ROW_WORDS) | 0;
    if (chunk === 0) return;
    const mirror = this._staticsMirror.length > 0 && this._columnTexCount !== 0;
    for (let r0 = 0; r0 < count; r0 += chunk) {
      const n = Math.min(chunk, count - r0);
      this._keyUpdates.set(records.subarray(r0 * GPU_KEYED_ROW_WORDS, (r0 + n) * GPU_KEYED_ROW_WORDS));
      if (mirror) this._mirrorKeyedStatics(n, 0);
      this._statics.scatter(
        this._staticsSource, this._keyUpdates, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight,
        this._keyTexUpdates, 0, this._keyTintUpdates, 0,
      );
    }
    this.keyedCounts.staticsScattered++;
  }

  /**
   * DX-GPUDECO: `count` decorations' tint words (GPU_KEYED_TINT_WORDS a pair in `tints`: the key, then the word as
   * decorationStatics.js decorationTintWord makes it), written by the renderer from their tint marks: a word the held
   * words hold already is dropped, the others go into them and are scattered as the pack's tint updates are (N-521),
   * as many at a time as the updates' copy holds. Only a batch whose statics are its own (keyed, no keyed owner).
   * Returns false when it has no tint updates' copy (the caller writes those slots' rows whole).
   * @param {Uint32Array} tints
   * @param {number} count
   * @returns {boolean}
   */
  writeDecorationTints(tints, count) {
    if (!this.keyed || this._keyOwner !== null || count <= 0) return true;
    const out = this._keyTintUpdates;
    const chunk = (out.length / GPU_KEYED_TINT_WORDS) | 0;
    if (chunk === 0) return false;
    const heldKeys = this._heldWords.length / GPU_KEYED_HELD_WORDS;
    const held = this._heldU32;
    let m = 0;
    for (let r = 0; r < count; r++) {
      const s = tints[r * GPU_KEYED_TINT_WORDS];
      const word = tints[r * GPU_KEYED_TINT_WORDS + 1];
      if (s < heldKeys) {
        const at = s * GPU_KEYED_HELD_WORDS + 5;
        if (held[at] === word) continue;
        held[at] = word;
      }
      out[m * GPU_KEYED_TINT_WORDS] = s;
      out[m * GPU_KEYED_TINT_WORDS + 1] = word;
      if (++m === chunk) {
        this._scatterTints(m);
        m = 0;
      }
    }
    if (m > 0) this._scatterTints(m);
    return true;
  }

  /** The first `m` tint updates of the updates' copy into the statics (writeDecorationTints). */
  _scatterTints(m) {
    this._statics.scatter(
      this._staticsSource, this._keyUpdates, 0, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight,
      this._keyTexUpdates, 0, this._keyTintUpdates, m,
    );
    this.keyedCounts.staticsScattered++;
  }

  _commitKeyedStatics(n, nt, k = this._keyedPack, sendAll = false) {
    const own = k === this._keyedPack;
    // N-521: the tint updates (a key and its tint word each), which a pack that keeps no held words never writes. They
    // never send the statics dense: one costs less than the row a dense upload would send for it (8 bytes up and a word
    // written against 48 bytes copied twice), and a frame dense for its other records leaves them (the held words hold
    // them).
    const nw = sendAll ? 0 : k.tintUpdates | 0;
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
    if (nw > 0) this.copyIn(this._keyTintUpdates, this._sharedTintUpdates, nw * GPU_KEYED_TINT_WORDS);
    this._statics.scatter(
      this._staticsSource, this._keyUpdates, n, STATICS_TEX_ROW * STATICS_TEXELS_PER_ROW, this._staticsHeight,
      this._keyTexUpdates, nt, this._keyTintUpdates, nw,
    );
    this.keyedCounts.staticsScattered++;
  }

  /**
   * DX-ONEPATH: a by-row keyed frame's poses: the queue's pose columns for its first `rows` rows against what the pose
   * texture or buffer holds (keyedPoseDiffWasm: the quads of four rows that changed, taken into the held poses and listed
   * as records). None: nothing goes up (a still frame). Few for what a dense upload would send (KEYED_SCATTER_COST: on
   * WebGL the texture rows they span, a texture row POSE_TEX_TEXELS quads of each block; on WebGPU the quads themselves):
   * the records scattered (the helper's scatterPoses). Else that span of each block from the held poses, one upload a
   * block, E-684: of the blocks that changed. A frame whose stream changed (`shifted`) after a diff that found most
   * quads changed (a pan: the queue's rows hold other sprites) takes the poses as they are, no compare (keyedPoseTakeWasm),
   * and sends them densely. E-684: after a frame on the floor that changed most quads, the blocks it changed move,
   * and the next frames go a block at a time (_commitPoseBlocks). Without the pose regions, every row's pose goes up
   * (_uploadPoseRows). Returns whether the GPU's poses were already these.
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
    // N-536: rows that all stand on the floor, onto lifts the GPU holds as zeros: the lift block is neither compared nor
    // sent. Else the lifts as always, and where they may not be zeros now.
    const anyZ = poseZAnyWasm(this._gpuPack, q, n);
    const flat = !anyZ && this._liftEnd === 0;
    if (!flat) this._liftEnd = anyZ ? Math.max(this._liftEnd, n) : n >= this._liftEnd ? 0 : this._liftEnd;
    // E-684: blocks that moved in most quads the frame before (a pan's too: its rows' rotC and rotS may stay, bunnyMark's
    // do): those a sample says still move go a block at a time; none still moves, the four are compared at once (so a few
    // changed quads are scattered).
    if (flat && this._posesMoving !== 0) {
      const still = this._posesStillMoving(q, n);
      if (still !== 0) return this._commitPoseBlocks(q, rows, n, quads, gl, still);
    }
    this._posesMoving = 0;
    const blocks = flat ? POSE_BLOCKS - 1 : POSE_BLOCKS;
    if (shifted && this._posesShifted) {
      if (!keyedPoseTakeWasm(this._gpuPack, q, n, kp, flat)) {
        kp.on = false;
        this._uploadPoseRows(q, rows);
        return false;
      }
      this.keyedCounts.posesTaken++;
    } else {
      // Past this many changed quads a dense upload costs less wherever they are (it spans at most every quad's texture
      // rows): the records stop there.
      const most = gl ? Math.ceil(quads / POSE_TEX_TEXELS) * POSE_TEX_TEXELS : quads;
      if (!keyedPoseDiffWasm(this._gpuPack, q, n, kp, Math.ceil(most / KEYED_SCATTER_COST), flat)) {
        // Never after a pack that read the same columns; the held poses then go unused, and every row's pose goes up.
        kp.on = false;
        this._uploadPoseRows(q, rows);
        return false;
      }
      this._posesShifted = kp.changed * 2 >= quads;
    }
    const changed = kp.changed;
    // E-684: most quads changed on the floor: the blocks that changed move, from the next frame on.
    if (flat && changed * 2 >= quads) this._posesMoving = kp.blocks;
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
    for (let b = 0; b < blocks; b++) {
      if ((kp.blocks & (1 << b)) !== 0) this._sendPoseSpan(b, kp.quadMin, kp.quadMax, gl);
    }
    this.keyedCounts.posesDense++;
    return false;
  }

  /**
   * E-684: a frame on the floor while some pose blocks move (_posesMoving): each of the four alone, one in `still` (a
   * sample of its quads says it still moves: _posesStillMoving) taken as it is (no compare: keyedPoseTakeWasm's for one
   * block), every other compared (keyedPoseDiffWasm's for one block, no records); each that changed sends the
   * texture rows (on WebGPU the quads) its changes span from the held poses. bunnyMark's sprites move and never turn: x and
   * y are taken, rotC and rotS compared and never sent, where the four compared at once (2.3 ms of Pixi's 13.6 at 595 000)
   * sent all four. The blocks that changed most quads move on; none: the next frame compares the four at once again.
   * @returns {boolean} whether the GPU's poses were already these
   */
  _commitPoseBlocks(q, rows, n, quads, gl, still) {
    const kp = this._keyPoses;
    let moving = 0;
    let sent = 0;
    for (let b = 0; b < POSE_BLOCKS - 1; b++) {
      const bit = 1 << b;
      const take = (still & bit) !== 0;
      if (!poseBlockWasm(this._gpuPack, q, b, n, kp, take)) {
        // Never after a pack that read the same columns; as keyedPoseDiffWasm's decline, every row's pose goes up.
        kp.on = false;
        this._posesMoving = 0;
        this._uploadPoseRows(q, rows);
        return false;
      }
      if (kp.changed === 0) continue;
      if (kp.changed * 2 >= quads) moving |= bit;
      this._sendPoseSpan(b, kp.quadMin, kp.quadMax, gl);
      sent++;
    }
    this._posesMoving = moving;
    if (moving === 0) this._posesShifted = false;
    if (sent === 0) {
      this.keyedCounts.posesKept++;
      return true;
    }
    this.keyedCounts.posesBlocks++;
    return false;
  }

  /**
   * E-684: the moving pose blocks (_posesMoving) that still move (_poseBlockMoves), a bit a block.
   * @returns {number}
   */
  _posesStillMoving(q, n) {
    let still = 0;
    for (let b = 0; b < POSE_BLOCKS - 1; b++) {
      if ((this._posesMoving & (1 << b)) !== 0 && this._poseBlockMoves(q, b, n)) still |= 1 << b;
    }
    return still;
  }

  /**
   * E-684: whether pose block `b` still moves: of POSE_SAMPLE_QUADS whole quads spread over the rows [0, n), half
   * or more differ from the held block (what the GPU holds). Values, not bits: only the choice to take or to compare
   * rests on it, never what is sent.
   * @returns {boolean}
   */
  _poseBlockMoves(q, b, n) {
    const whole = n >>> 2;
    if (whole === 0) return false;
    const col = b === 0 ? q.x : b === 1 ? q.y : b === 2 ? q.rotC : q.rotS;
    const held = this._heldPoses;
    const at = b * this._poseBlock;
    const step = whole > POSE_SAMPLE_QUADS ? Math.floor(whole / POSE_SAMPLE_QUADS) : 1;
    let seen = 0;
    let moved = 0;
    for (let g = (this.keyedFrame >>> 0) % step; g < whole; g += step) {
      const r = g << 2;
      const h = at + r;
      seen++;
      if (col[r] !== held[h] || col[r + 1] !== held[h + 1] || col[r + 2] !== held[h + 2] || col[r + 3] !== held[h + 3]) moved++;
    }
    return moved * 2 >= seen;
  }

  /**
   * DX-ONEPATH: pose block `b`'s quads [quadMin, quadMax] from the held poses to the GPU: on WebGL the texture rows they
   * span (a texture row holds POSE_TEX_TEXELS quads of a block), on WebGPU the quads themselves.
   */
  _sendPoseSpan(b, quadMin, quadMax, gl) {
    const block = this._poseBlock;
    const y0 = Math.floor(quadMin / POSE_TEX_TEXELS);
    const texRows = Math.floor(quadMax / POSE_TEX_TEXELS) - y0 + 1;
    const from = gl ? y0 * POSE_ROW_FLOATS : quadMin * 4;
    const floats = gl ? texRows * POSE_ROW_FLOATS : (quadMax - quadMin + 1) * 4;
    this.copyInAt(this._poseRows, b * block + from, this._heldPoses, b * block + from, floats);
    if (gl) {
      const tr = this._poseTexRows;
      this._statics.upload(this._poseSource, this._poseRowsU32, POSE_TEX_TEXELS, tr * POSE_BLOCKS, b * tr + y0, texRows);
    } else {
      this._statics.writeRange(this._poseSource, this._poseRows, (b * block + from) * 4, floats * 4);
    }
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

  /**
   * DX-ONEPATH step 3: pre-render's keyed pack declined this frame (GPU_FLAG_KEYED_DECLINED, no rows): a miss, as when
   * this batch's own pack declines one (_keyedDeclined): the frame before stays, an all-marked frame asked for.
   * @returns {number} the instances drawn (the frame before's)
   */
  keyedFrameDeclined() {
    if (!this.keyed) return this.geometry.instanceCount | 0;
    return this._keyedMiss(this._keyHeader);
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
   * N-500: a queue frame (`keyedFrame`, its buffer `keyedBuffer`) that gives this keyed batch no rows: its entities queue
   * was empty, or its list held none (glow rows only). Nothing of it is sent, so the statics hold that frame as they hold
   * the one before, and DRAWN moves on as for a frame drawn: the custom layers and the glows (its followers) read their
   * marks from it, and with DRAWN left behind every frame marked their changed rows again until an entity drew. A key
   * that changed meanwhile comes marked as it enters a queue (N-238: one missing from the queue frame before counts as
   * changed), so an empty frame with every row marked answers an ask too. A batch whose marks count from past what its
   * statics hold, or that waits for its all-marked frame, leaves DRAWN as it is (a frame with rows answers that,
   * _keyedHold). A follower, or a batch not keyed: nothing.
   * Pixi calls it for a frame pre-render packed no sprite rows of (pre-render pack mode); upload calls it for its own.
   */
  keyedEmptyFrame() {
    if (!this.keyed || this._keyOwner !== null) return;
    const H = this._keyHeader;
    const since = Atomics.load(H, PIXI_KEYED_HEADER.SINCE0 + (this.keyedBuffer & 1)) >>> 0;
    if (this._askWait > 0 || (this._askedAllMarked && since !== 0) || since > this._keyDrawn) return;
    this._keyedDrawnNow(H, this.keyedFrame >>> 0);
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
   * DX-GPUANIM phase 6: tells pre-render (the keyed header's PIECES) how many piece clips the clip table holds while this
   * batch can expand piece roots on the GPU (a keyed batch), 0 while it cannot: pre-render sends a root as one row only
   * while that is its own count. `clips` 0: the caller cannot (no table, or a reason of its own). DX-ONEPATH step 2: the
   * caller tells it as it fills the table (at load, before the first frame), not per frame.
   * @param {number} clips
   */
  setPieceClips(clips) {
    const n = this.keyed ? clips >>> 0 : 0;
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
    this._makeCasterWays();
    Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.LIVE, 1);
    return true;
  }

  /**
   * DX-ONEPATH item 4: the casters' records table (casterWays.js), a key a statics row, every record the default; its
   * keyed header's WAYS_DRAWN 0, so pre-render's next scan lists every record that is not.
   */
  _makeCasterWays() {
    if (this.casterWays !== null || this._statics === null) return;
    const keys = this._staticsHeight > 0 ? this._staticsHeight * STATICS_TEX_ROW
      : (this._rowStatics.length / GPU_INDEXED_STATIC_FLOATS) | 0;
    const table = new CasterWayTable(keys);
    if (this._useWebGpu) {
      this._casterWaysSource = new Buffer({
        data: table.records,
        usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
        label: `${this._label}-caster-ways`,
      });
      // Written by the statics helper alone (takeCasterWays): Pixi's GC must not make it again from the copy.
      this._casterWaysSource.autoGarbageCollect = false;
    } else {
      this._casterWaysSource = this._statics.make(table.records, CASTER_WAYS_TEX_ROW, table.textureRows,
        `${this._label}-caster-ways`);
    }
    this.casterWays = table;
    Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.WAYS_DRAWN, 0);
  }

  /**
   * DX-ONEPATH item 4: a light slot's casters' records (the lighting worker's keyed scan `frame` listed `count` updates
   * in `list`: every record that moved since the WAYS_DRAWN it read) into the table, the texture rows (WebGL) or the
   * keys (WebGPU) they span uploaded, and WAYS_DRAWN moved to that scan. A scan's list taken once.
   * @param {number} frame
   * @param {Uint32Array} list
   * @param {number} count
   */
  takeCasterWays(frame, list, count) {
    const w = this.casterWays;
    if (w === null || !w.take(frame, list, count)) return;
    if (w.keyMin <= w.keyMax) {
      if (this._useWebGpu) {
        const bytes = 4 * 4;
        this._statics.writeRange(this._casterWaysSource, w.records, w.keyMin * bytes, (w.keyMax - w.keyMin + 1) * bytes);
      } else {
        const y0 = (w.keyMin / CASTER_WAYS_TEX_ROW) | 0;
        const y1 = (w.keyMax / CASTER_WAYS_TEX_ROW) | 0;
        this._statics.upload(this._casterWaysSource, w.records, CASTER_WAYS_TEX_ROW, w.textureRows, y0, y1 - y0 + 1);
      }
    }
    Atomics.store(this._keyHeader, PIXI_KEYED_HEADER.WAYS_DRAWN, w.frame);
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
   * setter makes garbage), the program that reads that geometry's layout (indexed, by row). The programs are made on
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
    const shader = aux.row;
    if (shader === null) return null;
    const mesh = new Mesh({ geometry, shader, state: aux.state, label: `${this._label}-${AUX_NAMES[kind]}` });
    mesh.cullable = false;
    meshes.push(mesh);
    return mesh;
  }

  /**
   * DX-GBUF: a pass kind's program (over the keyed frames, by queue row) and state, the first time it draws. A split
   * batch's alone (a plain batch draws no pass for the light).
   */
  _makeAux(kind, aux, heightScaleY, groundScaleY, maps) {
    const shaders = this._engineShaders;
    if (!this.split || this._rowShader === null || !(this._useWebGpu ? shaders?.sprite : shaders?.faceFrag && shaders?.spriteVert)) return false;
    const face = this._aux[AUX_FACE];
    let uniforms;
    if (kind !== AUX_FACE && face.row !== null) {
      // The face map's group: every kind made after it shares it.
      uniforms = face.row.resources.uniforms;
    } else {
      this._faceSpace[0] = heightScaleY;
      this._faceSpace[1] = groundScaleY;
      uniforms = new UniformGroup({
        uTileWorld: { value: this._tileWorld, type: 'vec4<f32>' },
        uFaceSpace: { value: this._faceSpace, type: 'vec4<f32>' },
      });
    }
    if (!this._faceGroups.includes(uniforms)) this._faceGroups.push(uniforms);
    const r = this._resources;
    const resources = { uTexture: r.uTexture, uSampler: r.uSampler, uTexLut: r.uTexLut, uMaps: maps, uMapsLut: this._mapsTable, uniforms };
    const name = `${this._label}-${AUX_NAMES[kind]}`;
    // DX-GBUF: with words, each entity's sprite as its normals and surface say (faceMap.frag.glsl's GBUF block); every kind
    // past the face map reads them.
    const gbuf = {
      gbuf: kind === AUX_FACE ? this.gbuf : true, unshaded: this.unshadedOn, unshadedMask: kind === AUX_UNSHADED_MASK,
      floorCover: this.floorCoverOn,
    };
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
    // E-201: over a keyed frame, by queue row (E-567 on WebGPU).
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
    const floorCover = this.floorCoverOn;
    if (kind === AUX_GBUF || kind === AUX_GBUF_VDEPTH || kind === AUX_GBUF_WHOLE) {
      return faceGbufFragment(shaders.faceFrag, { unshaded, floorCover });
    }
    if (kind === AUX_UNSHADED) return faceUnshadedFragment({ depth });
    if (kind === AUX_UNSHADED_EDGE) return faceUnshadedFragment({ depth: true, edge: true });
    if (kind === AUX_UNSHADED_MASK) return faceUnshadedMaskFragment();
    return faceFragmentGlsl(shaders.faceFrag, { gbuf: this.gbuf, unshaded, floorCover });
  }

  /**
   * N-563: the programs of the keyed frame about to draw: the ones that read a repeated texture without a line at each
   * repeat's edge when a sprite of `q` repeats one, the batch's own when none does. Every program that draws its colour, on
   * the canvas and unshaded, but the opaque pass's inner one, which leaves those sprites out (opaquePass.js); the unshaded
   * mask's; and the face map's and the G-buffer's, whose cover missed a texel at each repeat's edge beside an emptier part of the atlas (the
   * light of the floor behind showed through it).
   */
  _pointPrograms(q) {
    const programs = this._repeatPrograms;
    if (programs === null) return;
    const repeats = q.repeats[0] !== 0;
    if (!repeats && !this._repeatsDrawn) return;
    this._repeatsDrawn = repeats;
    const shaders = this._repeatShaders;
    shaders.length = 0;
    const aux = this._aux;
    shaders.push(this._rowShader, this._edgeRowShader, this._opRowShader, this._vdepthRowShader, this._markRowShader,
      aux[AUX_UNSHADED].row, aux[AUX_UNSHADED_EDGE].row, aux[AUX_UNSHADED_MASK].row, aux[AUX_FACE].row, aux[AUX_GBUF].row,
      aux[AUX_GBUF_VDEPTH].row, aux[AUX_GBUF_WHOLE].row);
    programs.point(shaders, repeats);
  }

  /**
   * N-563: the G-buffer's programs, made at load (pixiWorker _makeFirstUsePrograms), start their twins' links with them.
   */
  prepareGbufTwins() {
    if (this._repeatPrograms === null) return;
    const aux = this._aux;
    const shaders = this._gbufShaderList;
    shaders.length = 0;
    shaders.push(aux[AUX_GBUF].row, aux[AUX_GBUF_VDEPTH].row, aux[AUX_GBUF_WHOLE].row);
    this._repeatPrograms.prepare(shaders);
  }

  /**
   * N-563: before the G-buffer pass draws `pass` (gbufMesh's mesh or host): whether a program of it draws for the first
   * time, its twin put in its place for one draw first (RepeatPrograms.warm; unwarmGbufTwins puts it back). On WebGL
   * ANGLE compiles a program of two targets again at its first draw, on the GPU process's thread, 0.2 to 0.3 s with
   * nothing drawn: with the first program's own, in the scene's first frames, not when a repeated texture first shows.
   * @param {Container|Mesh} pass
   * @returns {boolean}
   */
  warmGbufTwins(pass) {
    const programs = this._repeatPrograms;
    if (programs === null || this._useWebGpu || this.mesh.geometry.instanceCount === 0) return false;
    const shaders = this._gbufShaderList;
    shaders.length = 0;
    if (pass.shader) shaders.push(pass.shader);
    const children = pass.children;
    for (let i = 0; i < children.length; i++) {
      if (children[i].shader) shaders.push(children[i].shader);
    }
    return programs.warm(shaders);
  }

  /** N-563: the G-buffer's programs back after warmGbufTwins's draw. */
  unwarmGbufTwins() {
    this._repeatPrograms?.unwarm();
  }

  /** DX-GBUF: every program of the batch's passes for the light, for the atlas and LUT setters. */
  _auxShaders() {
    const out = this._auxShaderList;
    out.length = 0;
    for (let k = 0; k < this._aux.length; k++) {
      const aux = this._aux[k];
      if (aux.row !== null) out.push(aux.row);
    }
    return out;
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
   * and this batch's statics texture, which those rows read by key (DX-ONEPATH item 4: and its casters' records). Null
   * where the keyed frames are off.
   * @param {object} program a Shader's program options ({ glProgram } or { gpuProgram })
   * @param {object} resources the map's own resources (atlas, sampler, LUT, uniform group, ...)
   * @returns {Shader|null}
   */
  makeKeyedRowsShader(program, resources) {
    if (!this.keyed || !program) return null;
    // DX-ONEPATH item 4: and the casters' records (made here when the casters did not register first).
    this._makeCasterWays();
    const shader = new Shader({
      ...program,
      resources: { ...resources, uStatics: this._staticsSource, ...this._animRes, uCasterWays: this._casterWaysSource },
    });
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
    this._setStaticsRes();
    const list = [this.shader, this._rowShader, ...this._passShaders(), ...this._keyedRowsShaders];
    for (let i = 0; i < list.length; i++) {
      const sh = list[i];
      if (sh && sh.resources.uAnimClips !== undefined) sh.resources.uAnimClips = source;
    }
    const aux = this._auxShaders();
    for (let i = 0; i < aux.length; i++) {
      if (aux[i].resources.uAnimClips !== undefined) aux[i].resources.uAnimClips = source;
    }
  }

  /**
   * SST-7 step 3: what the batch's mesh draws with (a plain batch's rows, or a split batch's keyed frames): its program and
   * a geometry of that layout (both ring slots share it), for building the render pipelines ahead.
   * @returns {{ shader: Shader, geometry: Geometry }[]}
   */
  drawVariants() {
    const out = this.shader !== null ? [{ shader: this.shader, geometry: this._geometries[0] }] : [];
    if (this._rowShader !== null) out.push({ shader: this._rowShader, geometry: this._rowGeometries[0] });
    return out;
  }

  /**
   * E-569: what the frames with the opaque pass draw besides: the opaque mesh in each of its programs (keyed, inner) under
   * its own state, and the batch's own variants (drawVariants) under the state that tests the depth; none without the
   * pass. For building the render pipelines ahead; a state that blends takes the mesh's blend mode first (the caller's).
   * @returns {{ shader: Shader, geometry: Geometry, state: State }[]}
   */
  opaqueVariants() {
    if (!this.opaqueOn || this.opaqueMesh === null) return [];
    const opaque = this.opaqueMesh.state;
    const out = [{ shader: this._opRowShader, geometry: this._opKeyedGeometries[0], state: opaque }];
    // E-576: the inner draw's, which the pass draws instead where frames have solid rectangles.
    if (this._opInnerRowShader !== null) {
      out.push({ shader: this._opInnerRowShader, geometry: this._opKeyedGeometries[0], state: opaque });
    }
    const own = this.drawVariants();
    for (let i = 0; i < own.length; i++) out.push({ shader: own[i].shader, geometry: own[i].geometry, state: this._depthState });
    return out;
  }

  /**
   * A call gpuPack.wasm cannot pack (the batch has no rows in the render-queue memory, or the queue's columns are
   * elsewhere; or `reason`): drawn empty, the reason said once.
   */
  _packRefused(stride, reason) {
    if (!this._packRefusedWarned) {
      this._packRefusedWarned = true;
      console.error(`[INSTANCED SPRITES] ${this._label}: gpuPack.wasm cannot pack this upload (${reason}): it is drawn empty`);
    }
    return this._finishUpload(0, stride);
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
