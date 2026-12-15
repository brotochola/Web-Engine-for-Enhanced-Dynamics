/**
 * DX-SHADOW3D (plan §6.6, F7; option C): a lamp's shadow map in the floor's terms, the sun map's idea with a point light.
 * A point (x, y, z) under a lamp at floor point L and height E lands on the floor along the lamp's ray at
 *   L + ((x, y) - L) · E / (E - z),
 * and every point of one ray lands on the same floor point, the one nearest the lamp highest: a map that keeps the
 * highest caster point landing at each texel (max blending) holds what the lamp sees first, as the sun's does. A point
 * of the world is in the lamp's shadow when the map, where its own ray lands, holds something higher than it.
 *
 * DX-LAMPPANO (plan §17.8): a panorama of the lamp in two halves. Each lamp's tile is 2S x S texels: its left half (the
 * floor) for what is lower than the lamp, as above; its right half (the ceiling) for what is higher, the same map for the
 * world mirrored in the lamp's height (a point at z > E drawn at z' = 2E - z, its ray the mirror of an upward one). There
 * the depth test keeps the point nearest the lamp's height, the lowest, and the texel its real height: a point above the
 * lamp is in its shadow when something lower than it lands where its own mirrored ray does. A landing R from the lamp goes
 * into its half linearly to LAMP_PANO_INNER of the half's radius within the reach, and the rest of the world, out to the
 * horizon, into the ring left (lampPanoUv): no stretch cap, a point at the lamp's height lands at the half's edge. The
 * casters are the lighting worker's stamp rows, already picked for each lamp.
 */

import { CASTER_ID_GLSL, CASTER_ID_WGSL, FIRST_LINE, MAP_TEXEL_WGSL } from './sunShadowMap.js';
import { MAPS_TABLE_GLSL, MAPS_TABLE_WGSL, twinGlsl, twinWgsl } from './twinTexel.js';
import { hasOnce, requireMarks } from './shaderEdit.js';
import { maplessBaseShader } from './frameBase.js';
import { CAST_FOOT_GLSL, CAST_FOOT_WGSL } from './spriteIndexed.js';

/** N-412: a render with no height map, by its base (frameBase.js baseIsMapless): it casts its card for the lamps. */
const MAPLESS = maplessBaseShader('aInstBase');

/** The highest height a tile's 8 bits spanned, as the sun map's (2 px a step); N-211: the volumes' fragment scale. */
export const LAMP_MAP_ZMAX = 512;

/**
 * DX-LAMPPANO: the most a vertex's landing is drawn stretched (w at least its inverse), which also spans the depth that
 * keeps the point nearest the lamp's height: points nearer to it than 1/64 of its height tie.
 */
export const LAMP_MAP_MAX_STRETCH = 64;
/** DX-LAMPPANO: the share of a half tile's radius the lamp's reach takes; the ring left holds the world out to the horizon. */
export const LAMP_PANO_INNER = 0.8;

/**
 * E-374: the clip z that keeps a tile's highest caster point by the depth test, for a vertex drawn with w (a point at
 * height z under a lamp at height E: w = (E - z) / E, at least 1 / LAMP_MAP_MAX_STRETCH; in the ceiling half z is the
 * mirrored height). The rasterizer interpolates 1 / w exactly across a card, so a depth affine in 1 / w is each fragment's
 * own, (S - 1 / w) / (S - 1): 1 on the floor, 0 at the lamp's height. DX-LAMPPANO: within the reach a landing is the
 * projection; in the ring past it the vertices' depths are interpolated (its rows are not one projective map). The
 * fragments then write no depth, which would turn the early depth test off for the whole pass. NDC z is 2 depth - 1 on
 * WebGL and the depth on WebGPU; clip z is that times w.
 * @param {string} w the vertex's w (a GLSL or WGSL expression)
 */
export function lampClipZGlsl(w) {
  const s = LAMP_MAP_MAX_STRETCH;
  return `(${(s + 1).toFixed(1)} * ${w} - 2.0) / ${(s - 1).toFixed(1)}`;
}

/** lampClipZGlsl's WGSL form (WebGPU's NDC z runs 0..1). */
export function lampClipZWgsl(w) {
  const s = LAMP_MAP_MAX_STRETCH;
  return `(${s.toFixed(1)} * ${w} - 1.0) / ${(s - 1).toFixed(1)}`;
}

/**
 * The lamps' tile atlas: `count` tiles of 2 `size` x `size` texels (DX-LAMPPANO: the floor half and the ceiling half),
 * as many a row as fit `maxSide`.
 * @returns {{ perRow: number, width: number, height: number, size: number }}
 */
export function lampTileLayout(count, size, maxSide = 4096) {
  const n = Math.max(1, count | 0);
  const s = Math.max(1, size | 0);
  const perRow = Math.max(1, Math.min(n, Math.floor(maxSide / (2 * s))));
  return { perRow, width: perRow * 2 * s, height: Math.ceil(n / perRow) * s, size: s };
}

/** N-196, lampShadowTile 'auto': the floor px a lamp map texel spans at most at lighting.shadowResolution 1. */
const LAMP_TEXEL_FLOOR_PX = 2;
/** The lamps' map's texels at most with lampShadowTile 'auto' (its tiles together: a 4096 x 2048 atlas). */
export const LAMP_MAP_MAX_TEXELS = 4096 * 2048;

/**
 * E-551: the texels a lamp tile's rect is laid out in steps of: its floor half's corner (x0, y0) and its side are multiples
 * of it, so lampRectCode packs the three into one float exactly (x0 and y0 under 4096: 8 bits each; the side up to 1024: 7).
 */
export const LAMP_RECT_UNIT = 16;

/**
 * E-551: a lamp tile's rect as one integer (exact in a float32: under 2^23): x0 / unit + 256 · y0 / unit + 65536 · side /
 * unit. The light pass reads it from the lamp's tag, -(code + 1) (lightingBasic lampRect), so each tile may sit anywhere in
 * the atlas at its own size.
 * @param {number} x0 the floor half's left edge, texels (a multiple of LAMP_RECT_UNIT, under 4096)
 * @param {number} y0 its top edge
 * @param {number} side a half's side, texels (a multiple of LAMP_RECT_UNIT, 16 to 1024)
 */
export function lampRectCode(x0, y0, side) {
  const u = LAMP_RECT_UNIT;
  return ((x0 / u) | 0) + 256 * ((y0 / u) | 0) + 65536 * ((side / u) | 0);
}

/**
 * E-551: the rects of `n` tiles of `size` laid out as lampTileLayout's grid (`perRow` a row), three floats a tile in `out`:
 * the floor half's corner x0, y0 and the side.
 * @param {Float32Array} out
 * @param {number} n
 * @param {number} perRow
 * @param {number} size
 */
export function lampGridRects(out, n, perRow, size) {
  const per = Math.max(1, perRow | 0);
  for (let t = 0; t < n; t++) {
    out[t * 3] = (t % per) * 2 * size;
    out[t * 3 + 1] = ((t / per) | 0) * size;
    out[t * 3 + 2] = size;
  }
}

/**
 * N-196, E-551, lampShadowTile 'auto': one lamp's half tile's side, the texels at which its reach (its diameter on
 * LAMP_PANO_INNER of the half: DX-LAMPPANO) spans at most LAMP_TEXEL_FLOOR_PX / resolution floor px a texel, in steps of
 * LAMP_RECT_UNIT, from 64 to 1024; `scale` (1, or less when the atlas's budget asks) shrinks it. Each lamp takes its own
 * (E-551): the widest one's for every tile gave Predator's street lamps (shadowRange 400) the 1000 px fire's texels, and the
 * map's fill and clear go with its texels (the HD 620: 4.5 ms by night at 4096 x 1536, 1.0 at a quarter of the texels).
 * A tile that casts nothing (no reach) takes LAMP_RECT_UNIT.
 * @param {number} reach the lamp's shadows' reach (floor px; 0: it casts none)
 * @param {number} resolution lighting.shadowResolution (twice it with pixel-art lighting)
 * @param {number} scale
 */
export function lampTileSide(reach, resolution, scale) {
  if (!(reach > 0)) return LAMP_RECT_UNIT;
  const want = (2 * reach * Math.max(0.05, resolution) * scale) / (LAMP_TEXEL_FLOOR_PX * LAMP_PANO_INNER);
  const side = Math.ceil(want / LAMP_RECT_UNIT) * LAMP_RECT_UNIT;
  if (!(side >= 64)) return 64;
  return side > 1024 ? 1024 : side;
}

/**
 * N-196, lampShadowTile 'auto': the half tile's side every lamp had before E-551, a power of two from 64 to 1024 at which the
 * widest casting lamp's reach spans at most LAMP_TEXEL_FLOOR_PX / resolution floor px a texel, as far as `tiles` such tiles
 * (two halves each) fit LAMP_MAP_MAX_TEXELS and `maxSide`: with E-551 a lamp's own side is at most this one, so no lamp costs
 * more than it did (a wide one, a fire, would ask more texels than the budget gave them).
 * @param {number} maxReach the widest casting lamp's reach (floor px)
 * @param {number} resolution lighting.shadowResolution
 * @param {number} tiles the tiles the map holds
 */
export function autoLampTileSize(maxReach, resolution, tiles, maxSide = 4096) {
  const want = (2 * Math.max(0, maxReach) * Math.max(0.05, resolution)) / (LAMP_TEXEL_FLOOR_PX * LAMP_PANO_INNER);
  let size = 64;
  while (size < 1024 && size < want) size *= 2;
  for (;;) {
    if (size <= 64) return 64;
    const l = lampTileLayout(tiles, size, maxSide);
    if (l.height <= maxSide && l.width * l.height <= LAMP_MAP_MAX_TEXELS) return size;
    size /= 2;
  }
}

/** E-593: the spare a tile's span keeps past the farthest floor in view before it takes a smaller step (lampSpanStep). */
export const LAMP_SPAN_SPARE = 1.15;

/**
 * E-593: the steps a lamp's tile spans less floor than its reach by: it spans reach / 2^(step / 2) (lampSpan) round the
 * lamp, the smallest step's span that holds `need`, the farthest floor point in view. A lamp whose reach ends within the
 * view keeps its whole reach (step 0). A step too deep for `need` is left at once; a deeper one is taken only with
 * LAMP_SPAN_SPARE to spare, so a camera that moves back and forth over an edge does not draw the tile at two sizes in turn.
 * @param {number} reach the lamp's shadows' reach (floor px)
 * @param {number} need floor px from the lamp
 * @param {number} last the lamp's step last frame
 * @returns {number} 0 to 30
 */
export function lampSpanStep(reach, need, last) {
  if (!(reach > need) || !(need > 0)) return 0;
  const most = Math.min(30, Math.floor(2 * Math.log2(reach / need)));
  if (last >= most) return most;
  const spared = Math.min(30, Math.floor(2 * Math.log2(reach / (need * LAMP_SPAN_SPARE))));
  return spared > last ? spared : last;
}

/** E-593: the floor px round the lamp its tile spans at a step (lampSpanStep); the light pass's twin is lampCut. */
export function lampSpan(reach, step) {
  return step === 0 ? reach : reach * Math.pow(2, -0.5 * step);
}

/** E-551: packLampTiles' result: the atlas's width and height the tiles take, texels. */
export const LAMP_PACK_SIZE = new Int32Array(2);

/**
 * E-551: `n` tiles of 2 side x side (their sides in `rects`, three floats a tile: x0, y0, side) laid in shelves, the
 * largest first, each shelf as wide as `maxWidth` allows; writes each tile's x0 and y0 (multiples of LAMP_RECT_UNIT, as
 * the sides are) and the width and height they take in LAMP_PACK_SIZE. `order` is scratch, at least `n` long.
 * @param {Float32Array} rects
 * @param {number} n
 * @param {Int32Array} order
 * @param {number} maxWidth
 */
export function packLampTiles(rects, n, order, maxWidth) {
  for (let t = 0; t < n; t++) order[t] = t;
  // By side, the largest first (ties in tile order): an insertion sort, n is the stamp lights (64 at most).
  for (let i = 1; i < n; i++) {
    const v = order[i];
    const side = rects[v * 3 + 2];
    let j = i - 1;
    while (j >= 0 && rects[order[j] * 3 + 2] < side) {
      order[j + 1] = order[j];
      j--;
    }
    order[j + 1] = v;
  }
  let x = 0;
  let y = 0;
  let shelf = 0;
  let width = 0;
  for (let k = 0; k < n; k++) {
    const t = order[k];
    const side = rects[t * 3 + 2];
    if (x > 0 && x + 2 * side > maxWidth) {
      y += shelf;
      x = 0;
      shelf = 0;
    }
    rects[t * 3] = x;
    rects[t * 3 + 1] = y;
    x += 2 * side;
    if (x > width) width = x;
    if (side > shelf) shelf = side;
  }
  LAMP_PACK_SIZE[0] = width;
  LAMP_PACK_SIZE[1] = y + shelf;
}

/** Cells across (and down) a render's frame when it casts columns towards a lamp: the sun's grid. */
export const LAMP_MAP_COLUMNS = 24;

/**
 * The lamps' tile data texel of tile `t` (RGBA32F, one texel a tile in row 0, uLampTiles): the lamp's floor point (y
 * over groundScaleY), its height and the floor px round it the tile spans (its reach, or less of it: lampSpan); a tile
 * that casts nothing spans 0.
 * @param {Float32Array} out
 * @param {number} t
 */
export function writeLampTile(out, t, x, floorY, elevation, reach) {
  const at = t * 4;
  const casts = elevation > 0 && reach > 0;
  out[at] = x;
  out[at + 1] = floorY;
  out[at + 2] = casts ? elevation : 0;
  out[at + 3] = casts ? reach : 0;
}

/**
 * E-389: tile `t`'s owner, below its lamp in the tiles' texture (row 1 of a texture `width` texels wide): the entity
 * whose own volume casts nothing for the lamp (x; -1 none), read by the lamps' map volumes' one draw for every tile.
 * @param {Float32Array} out
 * @param {number} width the texture's width (its rows' texels)
 * @param {number} t
 * @param {number} entity
 */
export function writeLampTileOwner(out, width, t, entity, x0 = 0, y0 = 0, side = 0) {
  const at = (width + t) * 4;
  out[at] = entity;
  // E-551: the tile's rect in the atlas (its floor half's corner and side, texels), which the map's programs read.
  out[at + 1] = x0;
  out[at + 2] = y0;
  out[at + 3] = side;
}

/** DX-LAMPPANO: lampPanoUv in GLSL (the light pass's lightingBasic.frag.glsl has its twin). */
export const LAMP_PANO_GLSL = `// DX-LAMPPANO: a landing (its offset from the lamp on the floor) into its half tile, 0..1: linearly to ${LAMP_PANO_INNER} of
// the half's radius within the reach, the rest of the world beyond it, the horizon at the half's edge (lampShadowMap.js).
vec2 lampPanoUv(vec2 v, float reach) {
  float r = length(v);
  float q = r / reach;
  float c = q <= 1.0 ? ${LAMP_PANO_INNER.toFixed(2)} * q : ${LAMP_PANO_INNER.toFixed(2)} + ${(1 - LAMP_PANO_INNER).toFixed(2)} * (1.0 - 1.0 / q);
  return vec2(0.5) + (r > 1e-4 ? v * (0.5 * c / r) : vec2(0.0));
}
`;

/** DX-LAMPPANO: lampPanoUv in WGSL. */
export const LAMP_PANO_WGSL = `// DX-LAMPPANO: a landing into its half tile, 0..1 (lampShadowMap.js lampPanoUv).
fn lampPanoUv(v: vec2<f32>, reach: f32) -> vec2<f32> {
  let r = length(v);
  let q = r / reach;
  let c = select(${LAMP_PANO_INNER.toFixed(2)} + ${(1 - LAMP_PANO_INNER).toFixed(2)} * (1.0 - 1.0 / q), ${LAMP_PANO_INNER.toFixed(2)} * q, q <= 1.0);
  var off = vec2<f32>(0.0);
  if (r > 1e-4) { off = v * (0.5 * c / r); }
  return vec2<f32>(0.5) + off;
}
`;

// DX-GBUF: the caster's entity goes on with its height (sunShadowMap.js CASTER_ID_GLSL), kept by the map's depth test.
const LAMP_DECL_GLSL = `out float vSunZ;\nout vec3 vTileUvW;\nflat out float vSunId;\nflat out float vLampE;\nuniform highp sampler2D uLampTiles;\n${CASTER_ID_GLSL}${LAMP_PANO_GLSL}`;

/**
 * DX-LAMPPANO: a caster's three rows in a half (GLSL and WGSL alike): from `zLo` and `zHi`, the heights its picture or
 * column spans (DX-WORLD3D 1c: from the caster's z, aInstShadow.w, to that plus its own height), and `dist`, its floor
 * point's distance to the lamp: the band of heights this half draws in its own terms (the floor from its base to the top
 * or the lamp's height; the ceiling, mirrored z' = 2E - z, from the mirrored top to the mirrored base or the lamp's
 * height) cut where its landing crosses the reach, so the band within the reach is the projection itself; `row` 0, 0.5 or
 * 1 picks the band's base, that cut or its top. Leaves `zm` (this half's height of the row) and `zReal` (its real one).
 */
function lampRowsGlsl(zLo, zHi, dist, row) {
  const near = (1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6);
  return `  bool lampCeil = uTileWorld.z > 0.5;
  float lampNear = lamp.z * ${near};
  float zA = lampCeil ? 2.0 * lamp.z - ${zHi} : min(${zLo}, lampNear);
  float zB = lampCeil ? min(2.0 * lamp.z - ${zLo}, lampNear) : min(${zHi}, lampNear);
  float zR = clamp(lamp.z * (1.0 - ${dist} / lamp.w), zA, zB);
  float zm = ${row} < 0.25 ? zA : (${row} < 0.75 ? zR : zB);
  float zReal = lampCeil ? 2.0 * lamp.z - zm : zm;
  float w = max(lamp.z - zm, lamp.z / ${LAMP_MAP_MAX_STRETCH.toFixed(1)}) / lamp.z;
`;
}

/** lampRowsGlsl in WGSL. */
function lampRowsWgsl(zLo, zHi, dist, row) {
  const near = (1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6);
  return `  let lampCeil = uniforms.uTileWorld.z > 0.5;
  let lampNear = lamp.z * ${near};
  let zA = select(min(${zLo}, lampNear), 2.0 * lamp.z - ${zHi}, lampCeil);
  let zB = select(min(${zHi}, lampNear), min(2.0 * lamp.z - ${zLo}, lampNear), lampCeil);
  let zR = clamp(lamp.z * (1.0 - ${dist} / lamp.w), zA, zB);
  let zm = select(select(zB, zR, ${row} < 0.75), zA, ${row} < 0.25);
  let zReal = select(zm, 2.0 * lamp.z - zm, lampCeil);
  let w = max(lamp.z - zm, lamp.z / ${LAMP_MAP_MAX_STRETCH.toFixed(1)}) / lamp.z;
`;
}

// The tile, its lamp and the early out, in GLSL; `extra` adds conditions (the columns' cell tests).
export const lampTileGlsl = (extra) => `  // DX-SHADOW3D (F7): this row's lamp (lampShadowMap.js). The stamp row's light z holds its tile + 1 (Pixi writes it), and
  // uLampTiles the tile's lamp: its floor point (y over groundScaleY), height and reach (floor px).
  int tile = int(aInstLight.z + 0.5) - 1;
  vec4 lamp = tile >= 0 ? texelFetch(uLampTiles, ivec2(tile, 0), 0) : vec4(0.0);
  if (tile < 0 || lamp.z <= 0.0 || lamp.w <= 0.0${extra}) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vColor = vec4(0.0);
    vLocal = aQuad;
    vWorld = aInstXY;
    vAtlasUV = aInstUV;
    vRepeat = weedRepeats(aInstTileInv, aInstPage);
    vPlace = weedPlace(vLocal, vWorld, aInstTileInv, aInstTileOff);
    return;
  }
`;

// A landed point into this pass's half of the lamp's tile (uTileWorld: tiles a row, a half's texels, the half: 0 the floor,
// 1 the ceiling; DX-LAMPPANO: a tile is 2S x S and a landing goes into its half by lampPanoUv), drawn with w = 1 / its
// stretch: the lamp's rays make a projective map, and with w the picture (and the height between its rows) spreads over
// its shadow as they carry it. vTileUvW keeps the half's own coordinates for the fragment's clip, read as screen-linear.
/** The lamps' map's outputs from a landing, its w and the caster's quad point (named by the caller's variables). */
function lampOutBodyGlsl(land, w, quad) {
  return `  vec2 tuv = lampPanoUv(${land} - lamp.xy, lamp.w);
  // E-551: the tile's rect (the tiles' texture's row 1: x0, y0, the half's side), in this pass's half (uTileWorld.z).
  vec4 lampRect = texelFetch(uLampTiles, ivec2(tile, 1), 0);
  vec2 px = (vec2(lampRect.y / lampRect.w + uTileWorld.z, lampRect.z / lampRect.w) + tuv) * lampRect.w;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(px, 1.0);
  gl_Position = vec4(clip.xy * ${w}, ${lampClipZGlsl(w)}, ${w});
  if (abs(aInstRotCS.x) > 2.0) gl_Position.x += aInstRotCS.y + aInstDepth + aInstTintBits;
  vTileUvW = vec3(tuv * ${w}, ${w});
  vLampE = lamp.z;
  // N-413: the stamp row's fade (its light's w: maxShadowsPerLight's and maxShadowsPerEntity's cuts) takes the caster's
  // opacity down near a cut.
  vColor = vec4(1.0, castOpacity * clamp(aInstLight.w, 0.0, 1.0), 1.0, 1.0);
  vLocal = ${quad};
  vWorld = aInstXY;
  vAtlasUV = aInstUV;
  vRepeat = weedRepeats(aInstTileInv, aInstPage);
  vPlace = weedPlace(vLocal, vWorld, aInstTileInv, aInstTileOff);
`;
}
const LAMP_OUT_BODY_GLSL = lampOutBodyGlsl('land', 'w', 'lampQuad');
const LAMP_OUT_GLSL = `${LAMP_OUT_BODY_GLSL}}
`;

/**
 * DX-GPUANIM phase 6 step 7: a keyed source whose rows cast piece roots' layers (spriteIndexed.js PIECE_CAST_GLSL). Such a
 * layer is part of the whole character's card, which stands on its clip's ground (the row's x, y) facing its lamp: each
 * column of the layer's strip (aQuad.x) runs from its top (v 0) to its bottom (v 1), its three rows take the heights the
 * cards' rows take (lampRowsGlsl: the band's base, its cut at the reach, its top) within the band of heights the column
 * spans, and each the layer's point at that height on the column, its x across the lamp. A turned layer's rows are lines of
 * one height, so the strip lands as its own picture; a column of one height (a layer laid flat) lands as a line.
 * N-486: a grounded layer (weedPieceGrounded: a turned pose or a tilted one) stands on its seam's row instead (its
 * heights from it, times a tilt's cosine, spriteIndexed.js PIECE_GROUND_GLSL; its foot under its centre on that row): a
 * column's base row is where it crosses the row, so what lies below casts nothing in the card. N-489: in the floor's half
 * such a layer casts each vertex of its
 * strip from where it is over the floor (weedPieceGroundPoint, its width's share across the lamp's ray from the root's
 * foot on the row), along the lamp's ray by its own height (its own w), as the sun's map does; the ceiling's half keeps
 * N-486's card for a part above the lamp. N-487: the layer takes its caster's record as a sprite row does (its kind for
 * the lamps, none cut by the early out above; its opacity), and its baseRadius stands it on its base's edge towards the
 * lamp (spriteIndexed.js PIECE_SUN_GLSL).
 */
const lampPieceGlsl = () => `  if (weedPiece && weedPieceGrounded && uTileWorld.z < 0.5) {
    // N-489: from over the floor along the lamp's ray (spriteIndexed.js PIECE_GROUND_GLSL); its own copy of the outputs, so
    // the card's path below compiles as it did (f2705ee5: on ANGLE's D3D11 a shared one moved a standing layer's map).
    // Its width across the lamp's ray from the root's foot on the row, as the standing card turns: never mirrored (the
    // sense whose x is not negative, sunShadowMap.js sunMapTerms).
    vec2 wpToLamp = lamp.xy - vec2(aInstXY.x + weedPieceSeam.x, (aInstXY.y + weedPieceSeam.y) * uGroundInvScaleY);
    float wpDl = length(wpToLamp);
    vec2 wpDir = wpDl > 1e-3 ? wpToLamp / wpDl : vec2(0.0, -1.0);
    vec2 wpAcross = wpDir.y < 0.0 ? vec2(-wpDir.y, wpDir.x) : vec2(wpDir.y, -wpDir.x);
    vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), wpAcross);
    vec2 wpFloor = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * wpAcross;
    // N-487: on its base's edge towards the lamp, by how much it stands (spriteIndexed.js PIECE_SUN_GLSL).
    wpFloor += wpDir * (castBaseRadius * weedPieceBaseShare());
    // DX-WORLD3D 1c: its height plus the caster's z (aInstShadow.w).
    float wpZ = min(aInstShadow.w + wpG.z * height / uSunK.w, lamp.z * ${(1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6)});
    float wpW = (lamp.z - wpZ) / lamp.z;
    vec2 wpLand = lamp.xy + (wpFloor - lamp.xy) / wpW;
    vSunZ = wpZ;
${lampOutBodyGlsl('wpLand', 'wpW', 'aQuad')}    return;
  }
  if (weedPiece) {
    float wpK = height / uSunK.w;
    vec2 wpTop = weedPiecePoint(vec2(aQuad.x, 0.0), aInstTrim, aInstSize);
    vec2 wpBot = weedPiecePoint(vec2(aQuad.x, 1.0), aInstTrim, aInstSize);
    vec2 foot = vec2(aInstXY.x, aInstXY.y * uGroundInvScaleY);
    vec2 wpFrom = vec2(0.0);
    if (weedPieceGrounded) {
      wpFrom = weedPieceSeam + vec2(weedPiecePoint(vec2(0.5), aInstTrim, aInstSize).x - weedPieceSeam.x, 0.0);
      wpTop -= wpFrom;
      wpBot -= wpFrom;
      // N-515: a tilted step's heights, its tilt's cosine of the drawn ones (1 without a tilt).
      wpTop.y *= weedPieceTiltK;
      wpBot.y *= weedPieceTiltK;
      foot = vec2(aInstXY.x + wpFrom.x, (aInstXY.y + wpFrom.y) * uGroundInvScaleY);
    } else {
      // N-492: a standing card stands from its foot length up (spriteIndexed.js CAST_FOOT_GLSL), the rows below it on the floor.
      wpFrom = vec2(0.0, -${CAST_FOOT_GLSL} * abs(weedPieceScale.y));
      wpTop -= wpFrom;
      wpBot -= wpFrom;
      foot = vec2(aInstXY.x, (aInstXY.y + wpFrom.y) * uGroundInvScaleY);
    }
    // DX-WORLD3D 1c: the column's heights from the caster's z (aInstShadow.w), nothing below it.
    float wpZT = aInstShadow.w - wpTop.y * wpK;
    float wpZB = aInstShadow.w - wpBot.y * wpK;
    float wpLo = max(min(wpZT, wpZB), aInstShadow.w);
    float wpHi = max(max(wpZT, wpZB), wpLo);
    vec2 toLamp = lamp.xy - foot;
    float dl = length(toLamp);
    vec2 dir = dl > 1e-3 ? toLamp / dl : vec2(0.0, -1.0);
    // N-487: the card on its base's edge towards the lamp (spriteIndexed.js PIECE_SUN_GLSL).
    foot += dir * (weedPieceGrounded ? castBaseRadius * weedPieceBaseShare() : castBaseRadius);
    vec2 across = vec2(dir.y, -dir.x);
    // Never mirrored: the sense across the lamp whose x is not negative (sunShadowMap.js sunMapTerms).
    vec2 acrossN = across.x < 0.0 ? -across : across;
    // This half's band of the column's heights: the floor's from its base to its top or near the lamp; the ceiling's, the
    // part above the lamp mirrored (z' = 2E - z). A band the half lacks is one height, its strip a line.
    bool lampCeil = uTileWorld.z > 0.5;
    float lampNear = lamp.z * ${(1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6)};
    float zB = lampCeil ? min(2.0 * lamp.z - wpLo, lampNear) : min(wpHi, lampNear);
    float zA = min(lampCeil ? 2.0 * lamp.z - wpHi : wpLo, zB);
    float zR = clamp(lamp.z * (1.0 - length(foot + wpBot.x * acrossN - lamp.xy) / lamp.w), zA, zB);
    float zm = aQuad.y < 0.25 ? zA : (aQuad.y < 0.75 ? zR : zB);
    float zReal = lampCeil ? 2.0 * lamp.z - zm : zm;
    float w = max(lamp.z - zm, lamp.z / ${LAMP_MAP_MAX_STRETCH.toFixed(1)}) / lamp.z;
    float wpV = abs(wpZT - wpZB) > 1e-4 ? clamp((wpZT - zReal) / (wpZT - wpZB), 0.0, 1.0) : aQuad.y;
    vec2 wpPt = weedPiecePoint(vec2(aQuad.x, wpV), aInstTrim, aInstSize);
    wpPt -= wpFrom;
    vec2 lampQuad = vec2(aQuad.x, wpV);
    vec2 land = lamp.xy + (foot + wpPt.x * acrossN - lamp.xy) / w;
    vSunZ = zReal;
${LAMP_OUT_BODY_GLSL}    return;
  }
`;

/** The source's head up to its anchor, with the lamp map's declarations and the outputs' defaults. */
export function lampHeadGlsl(source, what) {
  const decl = 'uniform vec4 uSunPerp;\n';
  const main = 'void main() {\n';
  const after = '  // weed:afterAnchor\n';
  requireMarks(source, [decl, main, after], `${what} needs the sprite shadow vertex shader`);
  return source
    .slice(0, source.indexOf(after))
    .replace(decl, `${decl}${LAMP_DECL_GLSL}`)
    .replace(main, `${main}  vSunZ = 0.0;\n  vTileUvW = vec3(-1.0, -1.0, 1.0);\n  vLampE = 1.0;\n`)
    // E-395: after a keyed source's prologue (spriteIndexedVertex sets aInstTintBits there), before main's own first line.
    .replace(FIRST_LINE, `  vSunId = casterEntityId(aInstTintBits);\n${FIRST_LINE}`);
}

/**
 * N-530: the lamp card's foot row (instancedSpriteShadow.vert.glsl's sun card says why): the lowest opaque row at anchorY
 * 1, else the anchor's. The card's heights still count from the lowest row, the whole picture standing.
 */
const LAMP_FOOT_ROW_GLSL = `  bool atAnchor = abs(aInstAnchor.y - 1.0) >= 1e-3 && aInstBase.x >= 0.0 && !castFixed;
  float footRow = atAnchor ? aInstAnchor.y * aInstSize.y : aInstTrim.y + aInstTrim.w;
`;

/** LAMP_FOOT_ROW_GLSL in WGSL. */
const LAMP_FOOT_ROW_WGSL = `  let atAnchor = abs(aInstAnchor.y - 1.0) >= 1e-3 && aInstBase.x >= 0.0 && !castFixed;
  let footRow = select(aInstTrim.y + aInstTrim.w, aInstAnchor.y * aInstSize.y, atAnchor);
`;

/**
 * The lamps' map's vertex shader for cards (instancedSpriteShadow.vert.glsl's head, its own body): each stamp row's
 * caster as a card standing on its base (frameBase.js), facing its lamp, each point of the picture landing on the floor
 * along the lamp's ray (lampLanding), in this pass's half of the lamp's tile; its height passed on (vSunZ) for the depth
 * test. A render's frame (its base a contact) casts columns instead (lampMapColumnsVertex). DX-LAMPPANO: drawn on a strip of
 * three rows (lampCardStrip: aQuad.y 0, 0.5, 1 the rows, lampRowsGlsl), the picture's row worked out from each vertex's
 * height; the ceiling pass (uTileWorld.z 1) draws the part above the lamp, mirrored.
 * @param {string} source instancedSpriteShadow.vert.glsl
 */
export function lampMapVertex(source) {
  // DX-GPUANIM phase 6 step 7: a keyed source's piece layers (lampPieceGlsl), their card's height the layer's top.
  const pieces = source.includes('vec2 weedPiecePoint(');
  const zPerRow = 'aInstTrim.w * abs(aInstScale.y) / uSunK.w * height';
  // N-486: a grounded layer's top above its floor row (lampPieceGlsl): under the lamp, nothing in the ceiling's half.
  const pieceTop = '(weedPieceGrounded ? weedPieceGroundTop(aInstTrim, aInstSize) : weedPieceTop(aInstTrim, aInstSize))';
  return `${lampHeadGlsl(source, 'the lamps\' shadow map')}${LAMP_FOOT_ROW_GLSL}  float zPerRow = ${pieces ? `weedPiece ? ${pieceTop} * height / uSunK.w : ${zPerRow}` : zPerRow};
${lampTileGlsl(` || lampKind >= 3 || lampKind == 2 || (lampKind == 0 && aInstBase.x < 0.0 && !${MAPLESS}) || (uTileWorld.z > 0.5 && aInstShadow.w + zPerRow <= lamp.z)`)}${pieces ? lampPieceGlsl() : ''}  vec2 content = aInstTrim.xy + vec2(aQuad.x, 1.0) * aInstTrim.zw;
  // The picture's column at the card's foot, and the foot: under the lowest row, or the base's edge towards the lamp.
  float art = 1.0;
  // N-531: setSprite's anchorX, anchorY without a frame move the foot and its column (instancedSpriteShadow.vert.glsl).
  vec2 footOff = aInstShadow.yz * aInstSize * aInstScale;
  float footCol = anchor.x * aInstSize.x;
  vec2 foot = vec2(aInstXY.x + footOff.x, (aInstXY.y + (footRow - aInstAnchor.y * aInstSize.y) * aInstScale.y + footOff.y) * uGroundInvScaleY);
  if (aInstBase.x >= 1.0) {
    float rx = abs(aInstBase.y) * abs(aInstScale.x);
    float ry = (aInstBase.y < 0.0 ? -aInstBase.y : 0.6 * aInstBase.y) * abs(aInstScale.y);
    // DX-CASTER: the caster's baseRadius corrects the measured radius (instancedSpriteShadow.vert.glsl's castBaseRadius).
    if (castBaseRadius > 0.0) {
      ry = rx > 1e-3 ? ry * castBaseRadius / rx : (aInstBase.y < 0.0 ? castBaseRadius : 0.6 * castBaseRadius);
      rx = castBaseRadius;
    }
    // N-530: on its anchor the base's centre is there; else one radius north of the lowest row, over the base's column.
    footCol = atAnchor ? footCol : aInstBase.x - 1.0 + aInstShadow.y * aInstSize.x;
    foot.x = aInstXY.x + (footCol - aInstAnchor.x * aInstSize.x) * aInstScale.x;
    if (!atAnchor) foot.y -= ry;
    vec2 tc = lamp.xy - foot;
    float tl = length(tc);
    vec2 u = tl > 1e-3 ? tc / tl : vec2(0.0, -1.0);
    foot += u * sqrt(rx * rx * u.x * u.x + ry * ry * u.y * u.y);
  } else if (aInstBase.x < 0.0) {
    // A render asked to cast its card (DX-CASTER): on its contact, that far from the anchor towards the lamp.
    // Drawn for another camera than the scene's, it stands there on its art's floor (instancedSpriteShadow.vert.glsl).
    art = artFloorRatio(aInstBase.y, uGroundInvScaleY);
    vec2 anchorFloor = vec2(aInstXY.x, aInstXY.y * uGroundInvScaleY);
    vec2 tl = lamp.xy - anchorFloor;
    tl.y /= art;
    float tlen = length(tl);
    // N-297: the contact's whole row, in the float's whole part (frameBase.js lutBaseFloats): its centre.
    float reach = (floor(-aInstBase.x - 1.0) + 0.5 - aInstAnchor.y * aInstSize.y) * abs(aInstScale.y) * (uGroundInvScaleY / art);
    vec2 toFoot = (tlen > 1e-3 ? tl / tlen : vec2(0.0, -1.0)) * reach;
    toFoot.y *= art;
    foot = anchorFloor + toFoot;
  }
  // Its columns run across the lamp, never mirrored: the sense whose x is not negative, the picture's right on the screen's
  // right (sunShadowMap.js sunMapTerms; a lamp's card never takes a frame drawn from the lamp).
  if (castFixed) {
    // DX-CASTER: a fixed card stands along the object through its anchor.
    foot = vec2(aInstXY.x, aInstXY.y * uGroundInvScaleY);
    footCol = aInstAnchor.x * aInstSize.x;
  }
  vec2 toLamp = lamp.xy - foot;
  float dl = length(toLamp);
  vec2 dir = dl > 1e-3 ? toLamp / dl : vec2(0.0, -1.0);
  vec2 across = vec2(dir.y, -dir.x);
  if (art != 1.0) {
    vec2 artDir = normalize(vec2(dir.x, dir.y / art));
    across = vec2(artDir.y, -artDir.x * art);
  }
  vec2 acrossN = across.x < 0.0 ? -across : across;
  vec2 p = foot + (content.x - footCol) * aInstScale.x * (castFixed ? castAxis : acrossN);
  // DX-WORLD3D 1c: the card's heights from the caster's z (aInstShadow.w) to that plus the picture's.
${lampRowsGlsl('aInstShadow.w', '(aInstShadow.w + zPerRow)', 'length(p - lamp.xy)', 'aQuad.y')}  vec2 lampQuad = vec2(aQuad.x, 1.0 - (zReal - aInstShadow.w) / max(zPerRow, 1e-3));
  vec2 land = lamp.xy + (p - lamp.xy) / w;
  vSunZ = zReal;
${LAMP_OUT_GLSL}`;
}

/**
 * The lamps' map's vertex shader for a render's columns (sunMapColumnsVertex's grid): each cell of the frame where it is
 * in 3D, the column under it from its floor point to where its top lands along the lamp's ray.
 * @param {string} source instancedSpriteShadow.vert.glsl
 * @param {number} [cells]
 */
export function lampMapColumnsVertex(source, cells = LAMP_MAP_COLUMNS) {
  const quad = 'in vec2 aQuad;\n';
  const main = 'void main() {\n';
  const head = lampHeadGlsl(source, 'the lamps\' shadow map columns');
  if (!hasOnce(head, quad) || !hasOnce(head, main)) {
    throw new Error('WeedJS: the lamps\' shadow map columns need the sprite shadow vertex shader (aQuad, main)');
  }
  const top = head
    .replace(quad, 'in vec4 aCell; // the cell\'s centre in the frame, t (floor 0, top 1), side\nin vec4 aBlock; // E-379: this instance\'s block of its frame (x, y) and the blocks a side (z, 0 or 1: one)\nvec2 aQuad;\nuniform lowp sampler2DArray uTexture;\nuniform sampler2D uMaps;\n')
    .replace(main, `${twinGlsl()}${MAPS_TABLE_GLSL}${main}  float blocks = max(aBlock.z, 1.0);\n  aQuad = (aBlock.xy + aCell.xy) / blocks;\n`);
  return `${top}  vec2 uvc = mix(aInstUV.xy, aInstUV.zw, aQuad);
  // E-496: the cell's twin texel, through its frame's window (the maps table). N-257: only heights stand a column.
  vec4 win = twinWindow(tid);
  vec4 m = twinTexel(uvc, win);
  float cellAlpha = texelFetch(uTexture, ivec3(ivec2(uvc * vec2(textureSize(uTexture, 0))), int(aInstPage)), 0).a;
  float z = twinHeights(win) ? twinZ(m) * height * abs(aInstScale.y) : 0.0;
${lampTileGlsl(` || lampKind >= 3 || lampKind == 1 || (lampKind == 0 && (aInstBase.x >= 0.0 || ${MAPLESS})) || !twinPresent(m) || cellAlpha < 0.5 || z < 0.5 || (uTileWorld.z > 0.5 && aInstShadow.w + z <= lamp.z)`)}  vec2 content = aInstTrim.xy + aQuad * aInstTrim.zw;
  vec2 pix = aInstXY + (content - anchor * aInstSize) * aInstScale;
  vec2 base = vec2(pix.x, (pix.y + uSunK.w * z) * uGroundInvScaleY);
  // The column runs from the lamp's way (radially), its width across.
  vec2 fromLamp = base - lamp.xy;
  float dist = length(fromLamp);
  vec2 across = dist > 1e-3 ? vec2(-fromLamp.y, fromLamp.x) / dist : vec2(1.0, 0.0);
  vec2 cell = abs(aInstTrim.zw * aInstScale) / (${cells.toFixed(1)} * blocks);
  // N-192: half the strip's width at the column's floor point (its side runs -1 to 1), a cell and a tenth with half a px
  // either way; taken before the landing's stretch, it widens with it, as the neighbours' landings spread (a fixed width
  // left gaps under a low lamp, and twice it grew the shadow past its outline near the lamp).
  float halfWidth = 0.55 * max(cell.x, cell.y * uGroundInvScaleY) + 0.5;
  // DX-LAMPPANO: its rows in this half (aCell.z 0, 0.5, 1: lampColumnGrid), as the cards' (lampRowsGlsl); DX-WORLD3D 1c:
  // from the caster's z to that plus the cell's height.
${lampRowsGlsl('aInstShadow.w', '(aInstShadow.w + z)', 'dist', 'aCell.z')}  vec2 lampQuad = aQuad;
  vec2 land = lamp.xy + (fromLamp + across * aCell.w * halfWidth) / w;
  vSunZ = zReal;
${LAMP_OUT_GLSL}`;
}

/**
 * The lamps' map's fragment (GLSL): the sun map's (sunShadowMap.frag.glsl: the silhouette's height, max blending), cut
 * to the row's tile.
 * @param {string} sunMapFrag sunShadowMap.frag.glsl
 */
export function lampMapFragment(sunMapFrag) {
  const varying = 'in float vSunZ;\n';
  const main = 'void main() {\n';
  // N-211: the texel keeps the point's place along its lamp's ray (lampRayDepth), not its height.
  // N-192: the sun's least height step (its three lines) goes with it: a lamp's texel holds a place along its ray.
  const height = '  float h = clamp(vSunZ / 512.0, 0.0, 1.0);\n'
    + '  // N-192: one height step at least (sunShadowMap.js SUN_MAP_MIN_Z): the light pass shades a floor point under a texel\n'
    + '  // above 0, and a caster\'s base (its height under half a step) rounded to an empty texel\'s 0, leaving the floor lit there.\n'
    + '  h = max(h, 1.0 / 255.0);\n';
  requireMarks(sunMapFrag, [varying, main, height], `the lamps' shadow map needs the sun map's fragment`);
  return sunMapFrag
    .replace(varying, `${varying}in vec3 vTileUvW;\nflat in float vLampE;\n`)
    .replace(height, '  float h = clamp(1.0 / (1.0 + abs(vLampE - vSunZ) / max(vLampE, 1e-3)), 0.0, 1.0);\n')
    .replace(
      main,
      `${main}  vec2 tuv = vTileUvW.xy / vTileUvW.z;\n  if (tuv.x < 0.0 || tuv.y < 0.0 || tuv.x >= 1.0 || tuv.y >= 1.0) discard;\n`,
    );
}

const LAMP_FRAGMENT_WGSL = `
${CASTER_ID_WGSL}
${MAP_TEXEL_WGSL}
// DX-SHADOW3D (F7): a caster point's height where its lamp's ray lands, in that lamp's tile, the highest kept by its depth
// (which its vertices write: lampClipZWgsl) with its caster's id (sunShadowMap.frag.glsl).
@fragment
fn mainFragLamp(in: VertexOut) -> @location(0) vec4<f32> {
  let tuv = in.vTileUvW.xy / in.vTileUvW.z;
  if (tuv.x < 0.0 || tuv.y < 0.0 || tuv.x >= 1.0 || tuv.y >= 1.0) { discard; }
  let t = textureSampleLevel(uTexture, uSampler, mix(in.vAtlasUV.xy, in.vAtlasUV.zw, in.vLocal), weedPage(in.vRepeat), 0.0);
  if (t.a < 0.5) { discard; }
  // N-211: the point's place along its lamp's ray (lampRayDepth), in the texel's 8 bits as weedMapTexel scales a height.
  return weedMapTexel(${LAMP_MAP_ZMAX}.0 / (1.0 + abs(in.vLampE - in.vSunZ) / max(in.vLampE, 1e-3)), in.vSunId, in.vColor.g);
}
`;

export const lampTileWgsl = (extra) => `  // DX-SHADOW3D (F7): this row's lamp (lampMapVertex says how).
  let tile = i32(aInstLight.z + 0.5) - 1;
  var lamp = vec4<f32>(0.0);
  if (tile >= 0) { lamp = textureLoad(uLampTiles, vec2<i32>(tile, 0), 0); }
  if (tile < 0 || lamp.z <= 0.0 || lamp.w <= 0.0${extra}) {
    clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
    out.vTileUvW = vec3<f32>(-1.0, -1.0, 1.0);
    return out;
  }
`;

/** LAMP_OUT_BODY_GLSL's twin: the outputs from a landing, its w and the caster's quad point (the caller's names). */
function lampOutBodyWgsl(land, w, quad) {
  return `  let tuv = lampPanoUv(${land} - lamp.xy, lamp.w);
  // E-551: the tile's rect (the tiles' texture's row 1: x0, y0, the half's side), in this pass's half (uTileWorld.z).
  let lampRect = textureLoad(uLampTiles, vec2<i32>(tile, 1), 0);
  let px = (vec2<f32>(lampRect.y / lampRect.w + uniforms.uTileWorld.z, lampRect.z / lampRect.w) + tuv) * lampRect.w;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(px, 1.0);
  out.position = vec4<f32>(clip.xy * ${w}, ${lampClipZWgsl(w)}, ${w});
  if (abs(aInstRotCS.x) > 2.0) {
    out.position.x += aInstRotCS.y + aInstDepth + aInstTintBits;
  }
  out.vTileUvW = vec3<f32>(tuv * ${w}, ${w});
  out.vLampE = lamp.z;
  // N-413: the stamp row's fade (its light's w) takes the caster's opacity down near a cut.
  out.vColor = vec4<f32>(1.0, castOpacity * clamp(aInstLight.w, 0.0, 1.0), 1.0, 1.0);
  out.vLocal = ${quad};
  out.vWorld = aInstXY;
  out.vAtlasUV = aInstUV;
  out.vRepeat = weedRepeats(aInstTileInv, aInstPage);
  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);
  return out;
`;
}
const LAMP_OUT_BODY_WGSL = lampOutBodyWgsl('land', 'w', 'lampQuad');
const LAMP_OUT_WGSL = `${LAMP_OUT_BODY_WGSL}}
`;

/** lampPieceGlsl in WGSL (spriteIndexed.js PIECE_CAST_WGSL's weedCast). */
const lampPieceWgsl = () => `  if (weedCast.on && weedCast.grounded && uniforms.uTileWorld.z < 0.5) {
    // N-489: from over the floor along the lamp's ray (lampPieceGlsl says how).
    let wpToLamp = lamp.xy - vec2<f32>(aInstXY.x + weedCast.seam.x, (aInstXY.y + weedCast.seam.y) * uniforms.uGroundInvScaleY);
    let wpDl = length(wpToLamp);
    var wpDir = vec2<f32>(0.0, -1.0);
    if (wpDl > 1e-3) { wpDir = wpToLamp / wpDl; }
    // Never mirrored: the sense across the ray whose x is not negative.
    let wpAcross = select(vec2<f32>(wpDir.y, -wpDir.x), vec2<f32>(-wpDir.y, wpDir.x), wpDir.y < 0.0);
    let wpG = weedPieceGroundPoint(weedCast, aQuad, aInstTrim, aInstSize, weedPieceStandShare(weedCast, aInstTrim, aInstSize), wpAcross);
    // N-487: on its base's edge towards the lamp, by how much it stands (lampPieceGlsl).
    let wpFloor = vec2<f32>(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uniforms.uGroundInvScaleY) + wpG.w * wpAcross +
      wpDir * (castBaseRadius * weedPieceBaseShare(weedCast));
    // DX-WORLD3D 1c: its height plus the caster's z.
    let wpZ = min(aInstShadow.w + wpG.z * height / uniforms.uSunK.w, lamp.z * ${(1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6)});
    let wpW = (lamp.z - wpZ) / lamp.z;
    let wpLand = lamp.xy + (wpFloor - lamp.xy) / wpW;
    out.vSunZ = wpZ;
${lampOutBodyWgsl('wpLand', 'wpW', 'aQuad')}  }
  if (weedCast.on) {
    let wpK = height / uniforms.uSunK.w;
    var wpTop = weedPiecePoint(weedCast, vec2<f32>(aQuad.x, 0.0), aInstTrim, aInstSize);
    var wpBot = weedPiecePoint(weedCast, vec2<f32>(aQuad.x, 1.0), aInstTrim, aInstSize);
    var foot = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY);
    // N-486: on its frame's floor row (lampPieceGlsl says how).
    var wpFrom = vec2<f32>(0.0);
    if (weedCast.grounded) {
      wpFrom = weedCast.seam + vec2<f32>(weedPiecePoint(weedCast, vec2<f32>(0.5), aInstTrim, aInstSize).x - weedCast.seam.x, 0.0);
      wpTop -= wpFrom;
      wpBot -= wpFrom;
      // N-515: a tilted step's heights (lampPieceGlsl).
      wpTop.y *= weedCast.tiltK;
      wpBot.y *= weedCast.tiltK;
      foot = vec2<f32>(aInstXY.x + wpFrom.x, (aInstXY.y + wpFrom.y) * uniforms.uGroundInvScaleY);
    } else {
      // N-492: a standing card stands from its foot length up (lampPieceGlsl).
      wpFrom = vec2<f32>(0.0, -${CAST_FOOT_WGSL} * abs(weedCast.scale.y));
      wpTop -= wpFrom;
      wpBot -= wpFrom;
      foot = vec2<f32>(aInstXY.x, (aInstXY.y + wpFrom.y) * uniforms.uGroundInvScaleY);
    }
    // DX-WORLD3D 1c: the column's heights from the caster's z, nothing below it.
    let wpZT = aInstShadow.w - wpTop.y * wpK;
    let wpZB = aInstShadow.w - wpBot.y * wpK;
    let wpLo = max(min(wpZT, wpZB), aInstShadow.w);
    let wpHi = max(max(wpZT, wpZB), wpLo);
    let toLamp = lamp.xy - foot;
    let dl = length(toLamp);
    var dir = vec2<f32>(0.0, -1.0);
    if (dl > 1e-3) { dir = toLamp / dl; }
    // N-487: the card on its base's edge towards the lamp (lampPieceGlsl).
    foot += dir * select(castBaseRadius, castBaseRadius * weedPieceBaseShare(weedCast), weedCast.grounded);
    let across = vec2<f32>(dir.y, -dir.x);
    // Never mirrored: the sense across the lamp whose x is not negative.
    let acrossN = select(across, -across, across.x < 0.0);
    // This half's band of the column's heights (lampPieceGlsl says how).
    let lampCeil = uniforms.uTileWorld.z > 0.5;
    let lampNear = lamp.z * ${(1 - 1 / LAMP_MAP_MAX_STRETCH).toFixed(6)};
    let zB = select(min(wpHi, lampNear), min(2.0 * lamp.z - wpLo, lampNear), lampCeil);
    let zA = min(select(wpLo, 2.0 * lamp.z - wpHi, lampCeil), zB);
    let zR = clamp(lamp.z * (1.0 - length(foot + wpBot.x * acrossN - lamp.xy) / lamp.w), zA, zB);
    let zm = select(select(zB, zR, aQuad.y < 0.75), zA, aQuad.y < 0.25);
    let zReal = select(zm, 2.0 * lamp.z - zm, lampCeil);
    let w = max(lamp.z - zm, lamp.z / ${LAMP_MAP_MAX_STRETCH.toFixed(1)}) / lamp.z;
    var wpV = aQuad.y;
    if (abs(wpZT - wpZB) > 1e-4) { wpV = clamp((wpZT - zReal) / (wpZT - wpZB), 0.0, 1.0); }
    var wpPt = weedPiecePoint(weedCast, vec2<f32>(aQuad.x, wpV), aInstTrim, aInstSize);
    wpPt -= wpFrom;
    let lampQuad = vec2<f32>(aQuad.x, wpV);
    let land = lamp.xy + (foot + wpPt.x * acrossN - lamp.xy) / w;
    out.vSunZ = zReal;
${LAMP_OUT_BODY_WGSL}  }
`;

/** The WGSL source split around mainVert's body: its head to the anchor (lamp outputs and binding in), and its rest. */
export function lampPartsWgsl(source, what) {
  const struct = '  @location(5) vPlace: vec2<f32>,\n';
  const after = '  // weed:afterAnchor\n';
  const end = '  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);\n  return out;\n}\n';
  const binding = '@group(2) @binding(3) var<uniform> uniforms: ShadowUniforms;\n';
  requireMarks(source, [struct, after, binding], `${what} needs the sprite shadow WGSL`);
  const from = source.indexOf(after);
  const to = source.indexOf(end, from);
  if (to < 0) throw new Error(`WeedJS: ${what} needs the sprite shadow WGSL (mainVert's end)`);
  // E-395: mainVert's first statement (a keyed source, spriteIndexedWgsl, puts its lets before it).
  const body = '  var out: VertexOut;\n';
  if (!hasOnce(source, body)) throw new Error(`WeedJS: ${what} needs the sprite shadow WGSL (mainVert)`);
  const head = source
    .slice(0, from)
    .replace(struct, `${struct}  @location(6) vSunZ: f32,\n  @location(7) vTileUvW: vec3<f32>,\n  @location(8) @interpolate(flat) vSunId: f32,\n  @location(9) @interpolate(flat) vLampE: f32,\n`)
    .replace(body, `${body}  out.vSunId = casterEntityId(aInstTintBits);\n`)
    .replace(binding, `${binding}// DX-SHADOW3D (F7): the lamps' tiles: a lamp's floor point, height and reach (lampShadowMap.js).\n@group(2) @binding(6) var uLampTiles: texture_2d<f32>;\n${LAMP_PANO_WGSL}`);
  return { head, rest: source.slice(to + end.length) };
}

/**
 * lampMapVertex's WGSL form (WebGPU): instancedSpriteShadow.wgsl's head with the lamp card, and the map's fragment entry
 * `mainFragLamp`.
 * @param {string} source instancedSpriteShadow.wgsl
 */
export function lampMapWgsl(source) {
  const { head, rest } = lampPartsWgsl(source, 'the lamps\' shadow map');
  // DX-GPUANIM phase 6 step 7: a keyed source's piece layers (lampPieceWgsl), their card's height the layer's top.
  const pieces = source.includes('fn weedPiecePoint(');
  const zPerRow = 'aInstTrim.w * abs(aInstScale.y) / uniforms.uSunK.w * height';
  // N-486: a grounded layer's top above its floor row (lampPieceGlsl): under the lamp, nothing in the ceiling's half.
  const pieceZ = '  if (weedCast.on) {\n' +
    '    var wpTopZ = weedPieceTop(weedCast, aInstTrim, aInstSize);\n' +
    '    if (weedCast.grounded) { wpTopZ = weedPieceGroundTop(weedCast, aInstTrim, aInstSize); }\n' +
    '    zPerRow = wpTopZ * height / uniforms.uSunK.w;\n' +
    '  }';
  return `${head}${LAMP_FOOT_ROW_WGSL}${pieces ? `  var zPerRow = ${zPerRow};\n${pieceZ}` : `  let zPerRow = ${zPerRow};`}
${lampTileWgsl(` || lampKind >= 3 || lampKind == 2 || (lampKind == 0 && aInstBase.x < 0.0 && !${MAPLESS}) || (uniforms.uTileWorld.z > 0.5 && aInstShadow.w + zPerRow <= lamp.z)`)}${pieces ? lampPieceWgsl() : ''}  let content = aInstTrim.xy + vec2<f32>(aQuad.x, 1.0) * aInstTrim.zw;
  var art = 1.0;
  // N-531: setSprite's anchorX, anchorY without a frame move the foot and its column (lampMapVertex).
  let footOff = aInstShadow.yz * aInstSize * aInstScale;
  var footCol = anchor.x * aInstSize.x;
  var foot = vec2<f32>(aInstXY.x + footOff.x, (aInstXY.y + (footRow - aInstAnchor.y * aInstSize.y) * aInstScale.y + footOff.y) * uniforms.uGroundInvScaleY);
  if (aInstBase.x >= 1.0) {
    var rx = abs(aInstBase.y) * abs(aInstScale.x);
    var ry = select(0.6 * aInstBase.y, -aInstBase.y, aInstBase.y < 0.0) * abs(aInstScale.y);
    // DX-CASTER: the caster's baseRadius corrects the measured radius.
    if (castBaseRadius > 0.0) {
      ry = select(select(0.6 * castBaseRadius, castBaseRadius, aInstBase.y < 0.0), ry * castBaseRadius / rx, rx > 1e-3);
      rx = castBaseRadius;
    }
    // N-530: on its anchor the base's centre is there; else one radius north of the lowest row, over the base's column.
    if (!atAnchor) {
      footCol = aInstBase.x - 1.0 + aInstShadow.y * aInstSize.x;
      foot.y -= ry;
    }
    foot.x = aInstXY.x + (footCol - aInstAnchor.x * aInstSize.x) * aInstScale.x;
    let tc = lamp.xy - foot;
    let tl = length(tc);
    var u = vec2<f32>(0.0, -1.0);
    if (tl > 1e-3) { u = tc / tl; }
    foot += u * sqrt(rx * rx * u.x * u.x + ry * ry * u.y * u.y);
  } else if (aInstBase.x < 0.0) {
    // A render asked to cast its card (lampMapVertex says how).
    art = artFloorRatio(aInstBase.y, uniforms.uGroundInvScaleY);
    let anchorFloor = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY);
    var tl = lamp.xy - anchorFloor;
    tl.y /= art;
    let tlen = length(tl);
    var tdir = vec2<f32>(0.0, -1.0);
    if (tlen > 1e-3) { tdir = tl / tlen; }
    let reach = (floor(-aInstBase.x - 1.0) + 0.5 - aInstAnchor.y * aInstSize.y) * abs(aInstScale.y) * (uniforms.uGroundInvScaleY / art);
    var toFoot = tdir * reach;
    toFoot.y *= art;
    foot = anchorFloor + toFoot;
  }
  if (castFixed) {
    foot = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY);
    footCol = aInstAnchor.x * aInstSize.x;
  }
  let toLamp = lamp.xy - foot;
  let dl = length(toLamp);
  var dir = vec2<f32>(0.0, -1.0);
  if (dl > 1e-3) { dir = toLamp / dl; }
  var across = vec2<f32>(dir.y, -dir.x);
  if (art != 1.0) {
    let artDir = normalize(vec2<f32>(dir.x, dir.y / art));
    across = vec2<f32>(artDir.y, -artDir.x * art);
  }
  // Never mirrored (lampMapVertex says why).
  let acrossN = select(across, -across, across.x < 0.0);
  let p = foot + (content.x - footCol) * aInstScale.x * select(acrossN, castAxis, castFixed);
  // DX-LAMPPANO: the strip's three rows in this half (lampMapVertex says how).
${lampRowsWgsl('aInstShadow.w', '(aInstShadow.w + zPerRow)', 'length(p - lamp.xy)', 'aQuad.y')}  let lampQuad = vec2<f32>(aQuad.x, 1.0 - (zReal - aInstShadow.w) / max(zPerRow, 1e-3));
  let land = lamp.xy + (p - lamp.xy) / w;
  out.vSunZ = zReal;
${LAMP_OUT_WGSL}${rest}${LAMP_FRAGMENT_WGSL}`;
}

/**
 * lampMapColumnsVertex's WGSL form: a render's columns towards its lamp (aCell instead of aQuad), `mainFragLamp`.
 * @param {string} source instancedSpriteShadow.wgsl
 * @param {number} [cells]
 */
export function lampMapColumnsWgsl(source, cells = LAMP_MAP_COLUMNS) {
  const parts = lampPartsWgsl(source, 'the lamps\' shadow map columns');
  const quad = '  @location(0) aQuad: vec2<f32>,\n';
  // E-395: mainVert's first statement (a keyed source, spriteIndexedWgsl, puts its lets before it).
  const body = '  var out: VertexOut;\n';
  if (!hasOnce(parts.head, quad) || !hasOnce(parts.head, body)) {
    throw new Error('WeedJS: the lamps\' shadow map columns need the sprite shadow WGSL (aQuad, mainVert)');
  }
  const head = parts.head
    .replace(quad, "  @location(0) aCell: vec4<f32>, // the cell's centre in the frame, t (floor 0, top 1), side\n  @location(12) aBlock: vec4<f32>, // E-379: this instance's block of its frame (x, y) and the blocks a side (z)\n")
    .replace(body, `${body}  let blocks = max(aBlock.z, 1.0);\n  let aQuad = (aBlock.xy + aCell.xy) / blocks;\n`)
    .replace(
      '@group(2) @binding(6) var uLampTiles: texture_2d<f32>;\n',
      // uFoot is declared though no lamp column reads it: the program's layout names binding 7 (sunShadowGpuProgram with
      // maps), and Pixi files a resource by the WGSL's declarations. Undeclared, it went to a spare group and group 2
      // had no binding 7, which Pixi reports as "the resource bound as 'uFoot' was destroyed".
      () => "@group(2) @binding(6) var uLampTiles: texture_2d<f32>;\n// DX-MAPS: the atlas's twin page (a column's height).\n@group(2) @binding(5) var uMaps: texture_2d<f32>;\n" +
        `${twinWgsl()}${MAPS_TABLE_WGSL}// DX-SHADOW3D: the renders' footprints (the layout's binding 7; unread here).\n@group(2) @binding(7) var uFoot: texture_2d<f32>;\n`,
    );
  return `${head}  let uvc = mix(aInstUV.xy, aInstUV.zw, aQuad);
  // E-496: the cell's twin texel, through its frame's window (the maps table). N-257: only heights stand a column.
  let win = twinWindow(tid);
  let m = twinTexel(uvc, win);
  let cellAlpha = textureLoad(uTexture, vec2<i32>(uvc * vec2<f32>(textureDimensions(uTexture, 0))), i32(aInstPage), 0).a;
  let z = select(0.0, twinZ(m) * height * abs(aInstScale.y), twinHeights(win));
${lampTileWgsl(` || lampKind >= 3 || lampKind == 1 || (lampKind == 0 && (aInstBase.x >= 0.0 || ${MAPLESS})) || !twinPresent(m) || cellAlpha < 0.5 || z < 0.5 || (uniforms.uTileWorld.z > 0.5 && aInstShadow.w + z <= lamp.z)`)}  let content = aInstTrim.xy + aQuad * aInstTrim.zw;
  let pix = aInstXY + (content - anchor * aInstSize) * aInstScale;
  let base = vec2<f32>(pix.x, (pix.y + uniforms.uSunK.w * z) * uniforms.uGroundInvScaleY);
  let fromLamp = base - lamp.xy;
  let dist = length(fromLamp);
  var across = vec2<f32>(1.0, 0.0);
  if (dist > 1e-3) { across = vec2<f32>(-fromLamp.y, fromLamp.x) / dist; }
  let cell = abs(aInstTrim.zw * aInstScale) / (${cells.toFixed(1)} * blocks);
  // N-192: half the strip's width, widened with the stretch (lampMapColumnsVertex says why).
  let halfWidth = 0.55 * max(cell.x, cell.y * uniforms.uGroundInvScaleY) + 0.5;
  // DX-LAMPPANO: its rows in this half (lampMapColumnsVertex says how).
${lampRowsWgsl('aInstShadow.w', '(aInstShadow.w + z)', 'dist', 'aCell.z')}  let lampQuad = aQuad;
  let land = lamp.xy + (fromLamp + across * aCell.w * halfWidth) / w;
  out.vSunZ = zReal;
${LAMP_OUT_WGSL}${parts.rest}${LAMP_FRAGMENT_WGSL}`;
}

/**
 * DX-LAMPPANO: the cards' strip, drawn instead of the sprite batch's quad: aQuad.x across the picture (0 or 1), aQuad.y the
 * row (0 the band's base, 0.5 where its landing crosses the reach, 1 its top: lampRowsGlsl), two triangles a band.
 * @returns {{ vertices: Float32Array, indices: Uint16Array }}
 */
export function lampCardStrip() {
  return {
    vertices: new Float32Array([0, 0, 1, 0, 0, 0.5, 1, 0.5, 0, 1, 1, 1]),
    indices: new Uint16Array([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4]),
  };
}

/**
 * DX-LAMPPANO: the lamps' columns' grid, sunMapColumnGrid's with three rows a cell side (aCell.z 0, 0.5, 1: the base, the
 * reach's cut, the top), six vertices a cell.
 * @param {number} [cells]
 * @returns {Float32Array}
 */
export function lampColumnGrid(cells = LAMP_MAP_COLUMNS) {
  const corners = [[0, -1], [0.5, -1], [1, -1], [1, 1], [0.5, 1], [0, 1]];
  const out = new Float32Array(cells * cells * corners.length * 4);
  let at = 0;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      for (const [t, side] of corners) {
        out[at++] = (i + 0.5) / cells;
        out[at++] = (j + 0.5) / cells;
        out[at++] = t;
        out[at++] = side;
      }
    }
  }
  return out;
}

/**
 * DX-LAMPPANO: lampColumnGrid's index buffer: each cell's lower band (rows 0 and 0.5) and upper band (0.5 and 1), two
 * triangles each over the corners they share.
 * @param {number} [cells]
 * @returns {Uint16Array}
 */
export function lampColumnIndex(cells = LAMP_MAP_COLUMNS) {
  const out = new Uint16Array(cells * cells * 12);
  for (let c = 0, at = 0; c < cells * cells; c++, at += 12) {
    const v = c * 6;
    out.set([v, v + 1, v + 4, v, v + 4, v + 5, v + 1, v + 2, v + 3, v + 1, v + 3, v + 4], at);
  }
  return out;
}
