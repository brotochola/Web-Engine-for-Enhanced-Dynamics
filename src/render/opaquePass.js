/**
 * E-448: early depth for the sprites whose frames are binary. The painter blends its sprites back to front, so a covered
 * pixel is shaded and blended once for every sprite over it (bunnyMark: 87 % of its GPU time was fill). A batch with the
 * opaque pass draws, before its own mesh:
 *
 * 1. the opaque pass: the instances that can be solid (OPAQUE_FRAME_MASK clear in their frame's texels, an opaque tint,
 *    InstancedSpriteBatch's own eligibility), nearest first, with the depth test (less) and depth writes, no blending.
 *    Their depth is the painter's own (gpuPack.c: 1 - (k + 1) / denom), so a sprite behind a solid pixel already drawn
 *    is rejected before its fragment shader runs. A pixel is drawn only where its alpha times the tint's is exactly 1
 *    (opaqueFragment): there blending would have replaced what was under it, so drawing it unblended, alone, is the same
 *    picture. Linear sampling gives a binary frame's edge pixels fractional alpha (R-1197); they are left to:
 * 2. the batch's own mesh, every instance in painter order and blended as before, the depth tested and not written: a
 *    pixel behind a solid one drawn in the opaque pass is rejected early, a solid pixel the opaque pass drew fails the
 *    test against its own depth (equal is not less), and every other pixel blends over what is there, as it did.
 *
 * Instanced attributes are read in one order only and WebGL 2 has no base instance, so the opaque pass has rows of its
 * own: each one's statics and its painter slot (OPAQUE_ROW_FLOATS, written when the statics move), and its pose read in
 * the vertex shader at that slot from a texture (opaqueVertex) that the batch's own pose buffer is copied into on the GPU
 * every frame (a pixel unpack from the buffer: no byte goes up twice, where a second pose stream doubled the GPU
 * process's work in bunnyMark, R-1195's scene).
 *
 * Each row's depth must stay apart from its neighbours' in the depth buffer (24 bits over window depth 0.5 to 1, where
 * the painter's depths land): OPAQUE_MAX_ROWS rows at most.
 */

import { FRAME_GLOW, FRAME_HALF, FRAME_SOFT, FRAME_UNSCANNED } from './frameBase.js';
import { GPU_INTEGRATED, GPU_TILED, GPU_VENDOR_AMD, GPU_VENDOR_INTEL } from './gpuClass.js';
import { GPU_STATIC_FLOATS } from './gpuQueueLayout.js';
import { replaceOnce } from './shaderEdit.js';
import { POSES_BINDING } from './spriteIndexed.js';

/** The frame texels (frameBase.js FRAME_*) that keep a frame out of the opaque pass: any alpha but 0 and 255, glow, unknown. */
export const OPAQUE_FRAME_MASK = FRAME_SOFT | FRAME_HALF | FRAME_GLOW | FRAME_UNSCANNED;

/** The most rows a batch with the opaque pass draws: 2^22 painter steps, two depth-buffer steps (2^-24) apart. */
export const OPAQUE_MAX_ROWS = 1 << 22;

/** An opaque row: the statics (instancedSpriteBatch.js POSE_STATIC_FLOATS, its order), then the painter slot as a float. */
export const OPAQUE_ROW_FLOATS = GPU_STATIC_FLOATS + 1;

/** The pose texture's width (RGBA32UI texels, four pose words each) and its words a row's log2. */
export const OPAQUE_POSE_TEXELS = 1024;
const POSE_ROW_SHIFT = 12;

/** The statics' words the opaque pass reads (POSE_STATIC_FLOATS order): the scale, the tint, the texture. */
const STATIC_SCALE_X = 0;
const STATIC_SCALE_Y = 1;
const STATIC_TINT = 5;
const STATIC_TEXTURE = 6;

/**
 * When the pass pays. With it, a pixel under the rows still shades about 2.4 fragments (about 0.7 transparent texels in
 * front of its first solid one, in each pass, and that solid one); without, one a row over it. It costs a second vertex
 * pass over its rows, about 9 ns a row against about 80 ps a blended fragment it spares (bunnyMark, GTX 1650: 2.3 ms for
 * the opaque pass of 250 000 rows, 20 ms of fill without it): it pays where it spares OPAQUE_ROW_PIXELS fragments a row
 * (about 110 at break-even). The cover counts the frames' solid texels (alpha 255) at their scale and the zoom. Predator
 * zoomed out to 0.216 (43 px a person, 0.77 screens of 38 000) does not pay; at zoom 1 (930 px, 4.7 screens of 10 600:
 * 1.14 -> 0.86 ms) it does, as bunnyMarkStress (570 px, 5.5 screens of 20 000) and bunnyMark (1 280 px at its zoom of
 * 1.5, 154 screens of 250 000).
 */
export const OPAQUE_FRAGMENTS_KEPT = 2.4;
export const OPAQUE_ROW_PIXELS = 160;

/**
 * N-472: OPAQUE_FRAGMENTS_KEPT on AMD's integrated GPUs. The Radeon (Vega, Ryzen 7 4800H) pays more for each screen
 * pixel the pass covers: keyedPackStressScene's 20 000 bunnies at scale 1 (5.5 screens) drew 4.25 ms a frame with the
 * pass and 3.43-3.49 without, on both APIs, where the GTX 1650 drew 1.92 against 3.50; at scale 1.5 (12.4 screens) the
 * pass paid there too (4.00-4.25 against 6.41-6.62), at 2 and 3 more. Break-even about 7.4 screens: (15.3M px - 160 x
 * 20 000) / the screen's 2.07M px, 5.9 fragments kept a pixel. bunnyMark (62 and 154 screens) keeps it.
 */
export const OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED = 6;

/**
 * N-472: the fragments a covered pixel still shades with the pass, on a GPU of this class and maker (gpuClass.js), for
 * opaquePassPays.
 * @param {string} gpuClass
 * @param {string} vendor
 * @returns {number}
 */
export function opaqueFragmentsKept(gpuClass, vendor) {
  return gpuClass === GPU_INTEGRATED && vendor === GPU_VENDOR_AMD ? OPAQUE_FRAGMENTS_KEPT_AMD_INTEGRATED : OPAQUE_FRAGMENTS_KEPT;
}

/**
 * Whether the opaque pass spares more fragments than its rows cost: `cover` the screen pixels its `rows` cover solidly
 * (their frames' solid texels at their scale and the view's zoom, overlaps counted), `screen` the target's pixels.
 * @param {number} cover
 * @param {number} screen
 * @param {number} rows
 * @param {number} [kept] the fragments a covered pixel still shades (opaqueFragmentsKept: the GPU's)
 * @returns {boolean}
 */
export function opaquePassPays(cover, screen, rows, kept = OPAQUE_FRAGMENTS_KEPT) {
  return cover - kept * Math.min(cover, screen) >= OPAQUE_ROW_PIXELS * rows;
}

/**
 * E-502: whether the opaque pass may draw on a GPU of this class and maker (gpuClass.js gpuClassOf, gpuVendorOf).
 * opaquePassPays's costs are the GTX 1650's, and integrated GPUs split by maker:
 * - Intel's draw slower with the pass even where that gate says it pays: the HD 620 drew bunnyMark (100 000) 53 % and
 *   bunnyMarkStress 78 % more frames without it, Predator level (R-1277). The cost is the pass's drawing, not its pose
 *   copy. Only Gen9 was measured; the other Intel generations follow it.
 * - AMD's gain from it like a discrete GPU: the Ryzen 4800H's Radeon (Vega) drew bunnyMark 100 000 at 43.6 fps with the
 *   pass and 32.0 without (-27 %, 4/4).
 * A tile-based GPU (Apple, Mali, Adreno, PowerVR) removes hidden surfaces on chip by itself, and its makers warn that a
 * draw with discard and depth writes (the pass's) defeats that: off there, not measured. Every other GPU keeps it.
 * @param {string} gpuClass
 * @param {string} vendor
 * @returns {boolean}
 */
export function opaquePassSuits(gpuClass, vendor) {
  if (gpuClass === GPU_TILED) return false;
  return gpuClass !== GPU_INTEGRATED || vendor !== GPU_VENDOR_INTEL;
}

/**
 * Whether the opaque pass may draw, from the setting debug.opaquePass (true always, false never, anything else the GPU
 * decides: opaquePassSuits) and the GPU's class and maker.
 * @param {boolean|string|undefined} setting
 * @param {string} gpuClass
 * @param {string} vendor
 * @returns {boolean}
 */
export function opaquePassOn(setting, gpuClass, vendor) {
  if (setting === true) return true;
  if (setting === false) return false;
  return opaquePassSuits(gpuClass, vendor);
}

/**
 * The pose texture's rows for `rows` pose rows of `poseWords` words (the batch's pose stream, copied whole).
 * @param {number} rows
 * @param {number} poseWords
 * @returns {number}
 */
export function opaquePoseTextureRows(rows, poseWords) {
  return Math.max(1, Math.ceil((Math.max(0, rows | 0) * poseWords) / (4 * OPAQUE_POSE_TEXELS)));
}

/**
 * The opaque pass's fragment shader from the batch's blending one (instancedSprite.frag.glsl): the same colour, and
 * a pixel whose alpha is not exactly 1 discarded.
 * @param {string} source
 * @returns {string}
 */
export function opaqueFragment(source) {
  const mark = 'float a = vColor.a < 0.0 ? 0.0 : t.a * ia;\n';
  const at = source.indexOf(mark);
  if (at < 0 || source.indexOf(mark, at + 1) >= 0) throw new Error('WeedJS: the opaque pass needs the sprite blend fragment shader');
  return `${source.slice(0, at + mark.length)}  if (a < 1.0) discard;\n${source.slice(at + mark.length)}`;
}

/** The shader the opaque pass's edits expect (replaceOnce's error names it). */
const OPAQUE_VERT = 'the opaque pass\'s sprite vertex shader';

/**
 * The opaque pass's vertex shader from a split batch's (instancedSprite.vert.glsl): the pose attributes become globals read
 * first from uOpPoses, the batch's pose stream (x, y and the turn a row) in an RGBA32UI texture (a float's bits a channel,
 * OPAQUE_POSE_TEXELS texels a row), at the row's painter slot aInstSlot. The rest of the shader is the batch's own, so the
 * statics, the position and the colour are its own.
 * @param {string} source
 * @returns {string}
 */
export function opaqueVertex(source) {
  let out = replaceOnce(source, 'in vec2 aInstXY;\n', 'vec2 aInstXY;\n', OPAQUE_VERT);
  out = replaceOnce(out, 'in vec2 aInstRotCS;\n', 'vec2 aInstRotCS;\n', OPAQUE_VERT);
  const fetch = (t) => `texelFetch(uOpPoses, ivec2((${t}) & ${OPAQUE_POSE_TEXELS - 1}, (${t}) >> ${POSE_ROW_SHIFT - 2}), 0)`;
  const head = '// E-448: this row\'s painter slot, whose pose uOpPoses holds (the batch\'s pose stream, copied on the GPU).\n' +
    'in float aInstSlot;\nuniform highp usampler2D uOpPoses;\n\n';
  const body = `  int weedOpSlot = int(aInstSlot + 0.5);\n  uvec4 weedOpA = ${fetch('weedOpSlot')};\n` +
    '  aInstXY = uintBitsToFloat(weedOpA.xy);\n  aInstRotCS = uintBitsToFloat(weedOpA.zw);\n';
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the opaque pass needs one "void main() {" in the sprite vertex shader');
  return out.slice(0, at) + head + main + body + out.slice(at + main.length);
}

/**
 * A keyed frame drawn by queue row (spriteIndexed.js spriteIndexedVertex with `poseBlock`) at the painter's depth, which
 * that program leaves at 0 (nothing tested it): `painter` false, the batch's own program, its draw slot gl_InstanceID;
 * true, the opaque pass's, the slot its row carries (aInstPainter). Both 1 - (k + 1) * uOpDepth (uOpDepth = 1 / denom,
 * the split pack's terms) by the same expression, so a row tests equal against the depth its own solid pixels wrote.
 * @param {string} source
 * @param {boolean} painter
 * @returns {string}
 */
export function opaqueRowVertex(source, painter) {
  let out = replaceOnce(source, '  aInstDepth = 0.0;\n',
    `  aInstDepth = 1.0 - (${painter ? 'aInstPainter' : 'float(gl_InstanceID)'} + 1.0) * uOpDepth;\n`, OPAQUE_VERT);
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the opaque pass needs one "void main() {" in the sprite vertex shader');
  const head = `// E-448: the painter's depth step (1 / denom)${painter ? ', and this row\'s draw slot in the painter\'s order' : ''}.\n` +
    `uniform float uOpDepth;\n${painter ? 'in float aInstPainter;\n' : ''}`;
  out = out.slice(0, at) + head + out.slice(at);
  return out;
}

/** An opaque row of a keyed frame drawn by queue row: the queue row, the statics key, the draw slot (floats). */
export const OPAQUE_KEYED_ROW_FLOATS = 3;

/**
 * E-569: an opaque row of a keyed frame drawn by its pose stream (WebGPU, gpuPack.c opaque_keyed_slots): the draw slot (a
 * float), whose key and pose the vertex shader reads from the batch's slot and pose streams.
 */
export const OPAQUE_SLOT_FLOATS = 1;

/** The sprite WGSL the opaque pass's edits expect (replaceOnce's error names it). */
const OPAQUE_WGSL = 'the opaque pass\'s sprite WGSL';

/**
 * E-569: opaqueFragment on WebGPU: the sprite WGSL's blending entry (instancedSprite.wgsl mainFrag), the same colour, and a
 * pixel whose alpha is not exactly 1 discarded.
 * @param {string} source
 * @returns {string}
 */
export function opaqueFragmentWgsl(source) {
  const mark = '  let a = select(t.a * ia, 0.0, in.vColor.a < 0.0);\n';
  return replaceOnce(source, mark, `${mark}  if (a < 1.0) { discard; }\n`, OPAQUE_WGSL);
}

/** The sprite WGSL's vertex entry's body, where the edits below put what the rest of the shader reads. */
function wgslVertexHead(source) {
  const body = ') -> VertexOut {\n';
  const vert = source.indexOf('fn mainVert(');
  const at = vert < 0 ? -1 : source.indexOf(body, vert);
  if (at < 0) throw new Error(`WeedJS: ${OPAQUE_WGSL} needs "fn mainVert(…) -> VertexOut {"`);
  return at + body.length;
}

/**
 * E-569: opaqueVertex on WebGPU, from a split batch's sprite WGSL (instancedSprite.wgsl): the pose inputs become lets read
 * first from uOpPoses, the batch's own pose stream (x, y and the turn a row) bound as storage, at the row's painter slot
 * aInstSlot (a location past the sprite's). The rest is the batch's own program, so the statics, the position, the depth
 * and the colour are its own.
 * @param {string} source
 * @returns {string}
 */
export function opaqueVertexWgsl(source) {
  let out = replaceOnce(source, '  @location(1) aInstXY: vec2<f32>,\n', '', OPAQUE_WGSL);
  out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '', OPAQUE_WGSL);
  out = replaceOnce(out, '  @location(9) aInstTileOff: vec2<f32>,\n',
    '  @location(9) aInstTileOff: vec2<f32>,\n  @location(10) aInstSlot: f32,\n', OPAQUE_WGSL);
  const uniforms = '@group(2) @binding(3) var<uniform> uniforms: TileUniforms;\n';
  out = replaceOnce(out, uniforms, `${uniforms}// E-569: the batch's pose stream, read at each row's painter slot.\n` +
    '@group(2) @binding(4) var<storage, read> uOpPoses: array<vec4<f32>>;\n', OPAQUE_WGSL);
  const head = wgslVertexHead(out);
  return `${out.slice(0, head)}  let weedOpPose = uOpPoses[u32(aInstSlot + 0.5)];\n  let aInstXY = weedOpPose.xy;\n` +
    `  let aInstRotCS = weedOpPose.zw;\n${out.slice(head)}`;
}

/**
 * E-569: opaqueRowVertex on WebGPU, for a keyed frame drawn by its pose stream (spriteIndexedWgsl's program, which leaves
 * the depth at 0): `painter` false, the batch's own program, its draw slot its instance; true, the opaque pass's, the slot
 * its row carries (aInstPainter, which opaqueSlotsVertexWgsl reads). Both 1 - (k + 1) * uOpDepth (a field of the batch's
 * uniforms, 1 / denom) by the same expression, so a row tests equal against the depth its own solid pixels wrote.
 * @param {string} source
 * @param {boolean} painter
 * @returns {string}
 */
export function opaqueKeyedDepthWgsl(source, painter) {
  let out = replaceOnce(source, '  uTileWorld: vec4<f32>,\n', '  uTileWorld: vec4<f32>,\n  uOpDepth: f32,\n', OPAQUE_WGSL);
  out = replaceOnce(out, '  let aInstDepth = 0.0;\n',
    `  let aInstDepth = 1.0 - (${painter ? 'aInstPainter' : 'f32(weedInstance)'} + 1.0) * uniforms.uOpDepth;\n`, OPAQUE_WGSL);
  if (!painter) {
    out = replaceOnce(out, '  @location(0) aQuad: vec2<f32>,\n',
      '  @location(0) aQuad: vec2<f32>,\n  @builtin(instance_index) weedInstance: u32,\n', OPAQUE_WGSL);
  }
  return out;
}

/**
 * E-569: the opaque pass's vertex shader for a keyed frame drawn by its pose stream, from its indexed program
 * (opaqueKeyedDepthWgsl's painter form): its one input is the row's draw slot (aInstPainter), and the slot's key and pose
 * are read first at that slot from the batch's slot and pose streams bound as storage (uOpSlots, uOpPoses), before the
 * program reads the statics by the key as the batch's own does. E-567: with `poseBlock` (a keyed frame drawn by queue row,
 * spriteIndexed.js spriteRowsWgsl), the pose stream holds each slot's row word (a u32), and the pose is read at its row
 * from the queue's pose columns (uPoses: four blocks of `poseBlock` floats) as the batch's by-row program reads it.
 * @param {string} source
 * @param {{ poseBlock?: number }} [opts]
 * @returns {string}
 */
export function opaqueSlotsVertexWgsl(source, { poseBlock = 0 } = {}) {
  const block = poseBlock | 0;
  let out = replaceOnce(source, '  @location(1) aInstXY: vec2<f32>,\n', '', OPAQUE_WGSL);
  out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '', OPAQUE_WGSL);
  out = replaceOnce(out, '  @location(2) aInstSlot: f32,\n', '', OPAQUE_WGSL);
  out = replaceOnce(out, '  @location(0) aQuad: vec2<f32>,\n', '  @location(0) aQuad: vec2<f32>,\n  @location(1) aInstPainter: f32,\n',
    OPAQUE_WGSL);
  const statics = '@group(2) @binding(4) var<storage, read> uStatics: array<vec4<u32>>;\n';
  out = replaceOnce(out, statics, `${statics}// E-569: the batch's pose and slot streams, read at each row's draw slot.\n` +
    `@group(2) @binding(5) var<storage, read> uOpPoses: ${block > 0 ? 'array<u32>' : 'array<vec4<f32>>'};\n` +
    '@group(2) @binding(6) var<storage, read> uOpSlots: array<f32>;\n' +
    (block > 0
      ? `// E-567: the queue's pose columns (x, y, rotC, rotS), four blocks of ${block} floats.\n` +
        `@group(2) @binding(${POSES_BINDING}) var<storage, read> uPoses: array<f32>;\n`
      : ''), OPAQUE_WGSL);
  const row = '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n';
  // DX-GPUANIM phase 6: a by-row slot's word is row | layer << 24 (spriteIndexed.js ROW_LAYER_SHIFT); the pass draws no
  // piece layer (gpuPack.c leaves a root's instances out), so the row alone.
  const pose = block > 0
    ? '  let weedPr = uOpPoses[weedOpSlot] & 0xffffffu;\n' +
      `  let aInstXY = vec2<f32>(uPoses[weedPr], uPoses[weedPr + ${block}u]);\n` +
      `  let aInstRotCS = vec2<f32>(uPoses[weedPr + ${2 * block}u], uPoses[weedPr + ${3 * block}u]);\n`
    : '  let weedOpPose = uOpPoses[weedOpSlot];\n  let aInstXY = weedOpPose.xy;\n  let aInstRotCS = weedOpPose.zw;\n';
  return replaceOnce(out, row, `  let weedOpSlot = u32(aInstPainter + 0.5);\n  let aInstSlot = uOpSlots[weedOpSlot];\n${pose}${row}`,
    OPAQUE_WGSL);
}

/**
 * E-576: the group-2 binding of the frames' solid rectangles (uOpRects) in the inner draw's programs: past every binding
 * the opaque programs have (the keyed one's pose columns at POSES_BINDING).
 */
export const OPAQUE_RECTS_BINDING = 8;

/** E-576: the floats of a textureId's solid rectangle: x, y, width and height in its frame's 0..1 (frameBase.js frameSolidRect). */
export const OPAQUE_RECT_FLOATS = 4;

/** E-576: the inner draw's depth past its row's on WebGPU's 24-bit or float depth: 2^-23 (opaqueInnerWgsl). */
export const OPAQUE_INNER_DEPTH_PAST = 2 ** -23;

/**
 * E-578: the most rows a WebGPU batch draws over a depth16unorm canvas (opaqueCanvasDepth16): their painter depths
 * 1 - (k + 1) / denom two 16-bit steps apart (denom at most 2^15), so each rounds to its own step.
 */
export const OPAQUE_DEPTH16_MAX_ROWS = (1 << 15) - 1;

/** E-578: the inner draw's depth past its row's on depth16unorm: a step and a half, past the row's own step after rounding. */
export const OPAQUE_INNER_DEPTH16_PAST = 1.5 / 65535;

/**
 * E-578: whether WebGPU's canvas takes a depth16unorm depth (no stencil) instead of Pixi's depth24plus-stencil8, which
 * Dawn makes a 32-bit float on D3D, where NVIDIA's depth-tested draws are slower (the GTX 1650 in E-576's page, bunnyMark's
 * blended draw: 3.37 ms over D32F, 2.48 over D24S8 by Dawn's toggle, 2.48 over depth16unorm): an entities batch whose rows
 * fit (OPAQUE_DEPTH16_MAX_ROWS), without pixel depth (its 23 bits) and without lighting (the light's edges and the
 * stencil marks use the canvas's stencil).
 * @param {{ webgpu: boolean, rows: number, lighting: boolean, pixelDepth: boolean }} opts
 * @returns {boolean}
 */
export function opaqueCanvasDepth16({ webgpu, rows, lighting, pixelDepth }) {
  return webgpu === true && rows > 0 && rows <= OPAQUE_DEPTH16_MAX_ROWS && !lighting && !pixelDepth;
}

/** E-576: how many levels under level 0 a row's texture read must stay to draw in the inner draw (the GPU's LOD is approximate). */
const INNER_LOD_MARGIN = 0.5;

/** The atlas read of the sprite WGSL's fragment entries with the bias mipmapBias.js gives it (none: a bias of 0). */
const BIAS_READ = /textureSampleBias\(uTexture, uSampler, [^;]*?, (-?\d+(?:\.\d+)?)\)/;

/** The group-2 uniform binding every sprite WGSL has, after which the inner draw declares its rectangles. */
const TILE_UNIFORMS = '@group(2) @binding(3) var<uniform> uniforms: TileUniforms;\n';

/**
 * E-576: the inner draw, WebGPU's opaque pass. On Dawn a draw that writes depth and may discard gets no early depth
 * rejection on the GTX 1650 (Dawn's depth formats are floats there: depth24plus is D32_FLOAT; WebGL's D24S8 keeps it) nor
 * on the Radeon (either API): every fragment of the opaque program ran, hidden or not. This program has no discard: each
 * row's quad shrunk to its frame's largest solid rectangle (uOpRects, frameBase.js frameSolidRect) inset half an atlas
 * texel and a 64th, where a bilinear read at level 0 takes solid texels only, so every pixel it covers is one the opaque
 * program would have drawn (alpha 1). It writes the row's painter depth plus 2^-23: half the closest rows' spacing
 * (OPAQUE_MAX_ROWS rows over 0..1), a step or more of a 24-bit or float depth buffer from both rows. The batch's own mesh,
 * testing the depth (less) without writing it, then draws the row's own fragment there again in painter order: its alpha
 * is 1, so it replaces the colour with the one the blend gives (the inner draw's colour never stays), the rows behind are
 * rejected and the rows in front blend over it: every pixel ends as the painter's.
 * A row draws nothing (its corners on one point) unless its rectangle is wider and taller than the insets, it is untiled,
 * its colour opaque (not an additive frame's), and its read stays INNER_LOD_MARGIN levels under level 0 (or the texture has
 * one level): its texels a pixel, from the corner's derivatives (the frame's texels across the quad, the quad's pixels
 * through the mvp and the target's size), at most 2^(-bias - margin), the bias the fragment's read takes (mipmapBias.js).
 * The source is an opaque program's (opaqueVertexWgsl, opaqueSlotsVertexWgsl) without opaqueFragmentWgsl: its mainFrag
 * gives the blend's colour. Null for a sprite source on the pixel grid (pixelSnap.js: its corners move with the grid, so a
 * shrunk quad's pixels would not read what the whole quad's do): that batch keeps the opaque program.
 * E-578: `depthPast`, the depth past the row's (OPAQUE_INNER_DEPTH_PAST; OPAQUE_INNER_DEPTH16_PAST on a depth16unorm
 * canvas). Any step past the row's own keeps the picture (a row behind that the blend lets through is wiped by the row's
 * own replacing colour); a small one keeps the rows behind rejected.
 * @param {string} source
 * @param {{ depthPast?: number }} [opts]
 * @returns {string|null}
 */
export function opaqueInnerWgsl(source, { depthPast = OPAQUE_INNER_DEPTH_PAST } = {}) {
  if (source.includes('fn weedSnapXY(')) return null;
  const read = BIAS_READ.exec(source);
  const bias = read ? Number(read[1]) : 0;
  const limit = (4 ** (-bias - INNER_LOD_MARGIN)).toFixed(6);
  let out = replaceOnce(source, TILE_UNIFORMS, `${TILE_UNIFORMS}// E-576: each textureId's solid rectangle in its frame's 0..1 ` +
    `(opaqueInnerWgsl).\n@group(2) @binding(${OPAQUE_RECTS_BINDING}) var<storage, read> uOpRects: array<vec4<f32>>;\n`, OPAQUE_WGSL);
  out = replaceOnce(out, '  let content = aInstTrim.xy + aQuad * aInstTrim.zw;\n',
    '  // E-576: the corner on the frame\'s solid rectangle, half an atlas texel and a 64th inside it (opaqueInnerWgsl).\n' +
    '  var weedRect = vec4<f32>(0.0);\n' +
    '  if (tid >= 0 && u32(tid) < arrayLength(&uOpRects)) { weedRect = uOpRects[u32(tid)]; }\n' +
    '  let weedTexels = abs(aInstUV.zw - aInstUV.xy) * vec2<f32>(textureDimensions(uTexture));\n' +
    '  let weedInset = 0.515625 / max(weedTexels, vec2<f32>(1.0));\n' +
    '  let weedSize = weedRect.zw - 2.0 * weedInset;\n' +
    '  let weedQ = weedRect.xy + weedInset + aQuad * max(weedSize, vec2<f32>(0.0));\n' +
    '  let content = aInstTrim.xy + weedQ * aInstTrim.zw;\n', OPAQUE_WGSL);
  out = replaceOnce(out, '  out.vLocal = aQuad;\n', '  out.vLocal = weedQ;\n', OPAQUE_WGSL);
  const vert = out.indexOf('fn mainVert(');
  const end = '\n  return out;\n}\n';
  const at = vert < 0 ? -1 : out.indexOf(end, vert);
  if (at < 0) throw new Error(`WeedJS: ${OPAQUE_WGSL} needs mainVert to end in "return out;"`);
  const guard =
    '\n  // E-576: drawn only where its pixels read solid texels at level 0 alone (opaqueInnerWgsl): the texels a pixel from\n' +
    '  // the corner\'s derivatives, d(texel)/d(px) = T * inverse(J), T the frame\'s texels across the quad, J its pixels.\n' +
    '  let weedAx = select(vec2<f32>(c, s), vec2<f32>(1.0, ky), isShear) * (aInstTrim.z * aInstScale.x);\n' +
    '  let weedAy = select(vec2<f32>(-s, c), vec2<f32>(s, 1.0), isShear) * (aInstTrim.w * aInstScale.y);\n' +
    '  let weedHalf = 0.5 * globalUniforms.uResolution;\n' +
    '  let weedJx = (mvp * vec3<f32>(weedAx, 0.0)).xy * weedHalf;\n' +
    '  let weedJy = (mvp * vec3<f32>(weedAy, 0.0)).xy * weedHalf;\n' +
    '  let weedDet = weedJx.x * weedJy.y - weedJx.y * weedJy.x;\n' +
    '  let weedDx = vec2<f32>(weedTexels.x * weedJy.y, weedTexels.y * weedJx.y);\n' +
    '  let weedDy = vec2<f32>(weedTexels.x * weedJy.x, weedTexels.y * weedJx.x);\n' +
    '  let weedLevel0 = textureNumLevels(uTexture) <= 1u\n' +
    `    || max(dot(weedDx, weedDx), dot(weedDy, weedDy)) <= ${limit} * weedDet * weedDet;\n` +
    '  let weedInner = weedSize.x > 0.0 && weedSize.y > 0.0 && all(aInstTileInv == vec2<f32>(0.0)) && out.vColor.a >= 1.0\n' +
    '    && weedLevel0;\n' +
    `  out.position.z = out.position.z + ${Number(depthPast).toExponential(8)};\n` +
    '  if (!weedInner) { out.position = vec4<f32>(0.0, 0.0, -1.0, 1.0); }';
  return out.slice(0, at) + guard + out.slice(at);
}

/**
 * E-577: the most rows a WebGL batch draws its inner draw over. WebGL's painter depths land on window depth 0.5 to 1
 * (OPAQUE_MAX_ROWS rows two 24-bit steps apart), so the inner draw's depth past its row's (2^-22 in clip space, two steps)
 * needs rows four steps apart: half as many.
 */
export const OPAQUE_INNER_GL_MAX_ROWS = OPAQUE_MAX_ROWS >> 1;

/** The GLSL atlas read of the sprite fragment shader with the bias mipmapBias.js gives it (none: a bias of 0). */
const BIAS_READ_GLSL = /texture\(uTexture, weedUv\(\), (-?\d+(?:\.\d+)?)\)/;

/** The shader the inner draw's GLSL edits expect (replaceOnce's error names it). */
const OPAQUE_GLSL = 'the opaque pass\'s sprite vertex shader (GLSL)';

/**
 * E-577: opaqueInnerWgsl on WebGL, over an opaque program's vertex shader (opaqueVertex, opaqueRowVertex with `painter`),
 * its fragment shader the batch's blending one (no discard). On the Radeon (Vega) the opaque program's discard cost WebGL
 * what it cost Dawn: bunnyMark 250 000 drew 35 of its 48 ms a frame there, 11 without the discard. The same corner on the
 * frame's solid rectangle (uOpRects: an RGBA32UI texture of OPAQUE_POSE_TEXELS texels a row, a textureId's rectangle a
 * texel, the floats' bits), the same insets, the same guard (the GLSL has no level count, so the read stays under level 0
 * whether the atlas has levels or not), and the depth past the row's 2^-22 in clip space: two steps of WebGL's 24-bit
 * depth, half the closest rows' spacing under OPAQUE_INNER_GL_MAX_ROWS rows. The fragment's atlas read also binds uTexture
 * here (the vertex shader reads its size). The bias comes from `fragment`, the fragment shader the program draws with
 * (its read is there, not in the vertex shader). Null on the pixel grid (pixelSnap.js).
 * @param {string} source
 * @param {string} fragment
 * @returns {string|null}
 */
export function opaqueInnerGlsl(source, fragment) {
  if (source.includes('weedSnapXY(')) return null;
  const read = BIAS_READ_GLSL.exec(fragment);
  const bias = read ? Number(read[1]) : 0;
  const limit = (4 ** (-bias - INNER_LOD_MARGIN)).toFixed(6);
  const main = 'void main() {\n';
  const at = source.indexOf(main);
  if (at < 0 || source.indexOf(main, at + 1) >= 0) throw new Error(`WeedJS: ${OPAQUE_GLSL} needs one "void main() {"`);
  const head = '// E-577: each textureId\'s solid rectangle in its frame\'s 0..1 (opaqueInnerGlsl), the atlas (its size), the target.\n' +
    'uniform highp usampler2D uOpRects;\nuniform sampler2D uTexture;\nuniform vec2 uResolution;\n';
  let out = source.slice(0, at) + head + source.slice(at);
  out = replaceOnce(out, '  vec2 content = aInstTrim.xy + aQuad * aInstTrim.zw;\n',
    '  // E-577: the corner on the frame\'s solid rectangle, half an atlas texel and a 64th inside it (opaqueInnerGlsl).\n' +
    '  vec4 weedRect = vec4(0.0);\n' +
    '  ivec2 weedRects = textureSize(uOpRects, 0);\n' +
    '  if (tid >= 0 && tid < weedRects.x * weedRects.y) {\n' +
    '    weedRect = uintBitsToFloat(texelFetch(uOpRects, ivec2(tid % weedRects.x, tid / weedRects.x), 0));\n' +
    '  }\n' +
    '  vec2 weedTexels = abs(aInstUV.zw - aInstUV.xy) * vec2(textureSize(uTexture, 0));\n' +
    '  vec2 weedInset = 0.515625 / max(weedTexels, vec2(1.0));\n' +
    '  vec2 weedSize = weedRect.zw - 2.0 * weedInset;\n' +
    '  vec2 weedQ = weedRect.xy + weedInset + aQuad * max(weedSize, vec2(0.0));\n' +
    '  vec2 content = aInstTrim.xy + weedQ * aInstTrim.zw;\n', OPAQUE_GLSL);
  out = replaceOnce(out, '  vLocal = aQuad;\n', '  vLocal = weedQ;\n', OPAQUE_GLSL);
  const end = out.lastIndexOf('\n}');
  if (end < out.indexOf(main)) throw new Error(`WeedJS: ${OPAQUE_GLSL} needs main to end the shader`);
  const guard =
    '\n  // E-577: drawn only where its pixels read solid texels at level 0 alone (opaqueInnerGlsl, opaqueInnerWgsl).\n' +
    '  vec2 weedAx = (isShear ? vec2(1.0, ky) : vec2(c, s)) * (aInstTrim.z * aInstScale.x);\n' +
    '  vec2 weedAy = (isShear ? vec2(s, 1.0) : vec2(-s, c)) * (aInstTrim.w * aInstScale.y);\n' +
    '  vec2 weedHalf = 0.5 * uResolution;\n' +
    '  vec2 weedJx = (mvp * vec3(weedAx, 0.0)).xy * weedHalf;\n' +
    '  vec2 weedJy = (mvp * vec3(weedAy, 0.0)).xy * weedHalf;\n' +
    '  float weedDet = weedJx.x * weedJy.y - weedJx.y * weedJy.x;\n' +
    '  vec2 weedDx = vec2(weedTexels.x * weedJy.y, weedTexels.y * weedJx.y);\n' +
    '  vec2 weedDy = vec2(weedTexels.x * weedJy.x, weedTexels.y * weedJx.x);\n' +
    `  bool weedLevel0 = max(dot(weedDx, weedDx), dot(weedDy, weedDy)) <= ${limit} * weedDet * weedDet;\n` +
    '  bool weedInner = weedSize.x > 0.0 && weedSize.y > 0.0 && aInstTileInv == vec2(0.0) && vColor.a >= 1.0 && weedLevel0;\n' +
    '  gl_Position.z += 2.3841858e-7;\n' +
    '  if (!weedInner) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);';
  return out.slice(0, end) + guard + out.slice(end);
}

/**
 * The opaque rows of `n` painter slots' statics (`statics`, `floats` a slot, its u32 view `staticsU32`): the slots whose
 * tint is opaque and whose frame (texels[texture]) has none of OPAQUE_FRAME_MASK, nearest first (the last painter slot
 * first), `floats` + 1 words a row: the slot's statics, copied as words (a tint's bits can be a NaN pattern, an opaque
 * white tint is one, which a copy through a float may change), then the slot as a float (`outF32` and `outU32` view the
 * same rows). Returns how many, and their cover in cover[0]: each one's frame's solid texels (`area`, by texture) times
 * its statics' scale's, in world px.
 * @param {Float32Array} statics
 * @param {Uint32Array} staticsU32
 * @param {number} floats
 * @param {number} n
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {Float32Array} outF32
 * @param {Uint32Array} outU32
 * @param {Float64Array} cover
 * @returns {number}
 */
export function buildOpaqueRows(statics, staticsU32, floats, n, texels, area, outF32, outU32, cover) {
  const frames = texels.length;
  const areas = area.length;
  const row = floats + 1;
  let sum = 0;
  let m = 0;
  for (let o = n - 1; o >= 0; o--) {
    const at = o * floats;
    if (staticsU32[at + STATIC_TINT] >>> 24 !== 255) continue;
    const tex = statics[at + STATIC_TEXTURE] | 0;
    if (tex < 0 || tex >= frames || (texels[tex] & OPAQUE_FRAME_MASK) !== 0) continue;
    const to = m * row;
    for (let f = 0; f < floats; f++) outU32[to + f] = staticsU32[at + f];
    outF32[to + floats] = o;
    if (tex < areas) sum += Math.abs(area[tex] * statics[at + STATIC_SCALE_X] * statics[at + STATIC_SCALE_Y]);
    m++;
  }
  cover[0] = sum;
  return m;
}
