// N-489, N-515 (moved here from tests/node/lpcTilt.test.js by N-699): spriteIndexed.js PIECE_GROUND_GLSL / PIECE_GROUND_WGSL
// in JS, a grounded piece layer's points over the floor. A layer is a w x h rectangle (mirrored across its width with
// `mirror`, its matrix R(turn) diag(-1, 1) as a mirrored .lpc layer's) turned by `turn` about its anchor on its bottom edge
// (`ax` of its width from the left, the middle unless given) at `foot` (screen px from the root's ground point, y down), as
// an .lpc frame places its pieces; `seamY` is its seam's row from that point and `seamX` the seam's x (its own pivot's in
// a turned pose, PIECE_STEP_TURNED_POSE; 0 unless given); `tilt` (degrees) a tilted step's, whose seam is the ground
// point. lpcTilt.test.js holds the landings it gives; spriteIndexed.test.js runs the programs' functions against it.
import { PIECE_TILT_STEPS } from '../../src/render/pieceClipTable.js';

/** A tilt's code (pieceClipTable.js stepTiltCode) from its cosine as the asset holds it (a float32). */
export const tiltCode = (deg) => 1 + Math.round(Math.fround(Math.cos((deg * Math.PI) / 180)) * PIECE_TILT_STEPS);
export const SLAB_ROWS = 2;
export const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];

/** Corner q's offset from the anchor (`ax` of its width from the left, the middle, and `ay` of its height from the top,
 * the bottom edge, unless given), unscaled and unturned. */
export function layerLocal(L, q) {
  return [(q[0] - (L.ax ?? 0.5)) * L.w, (q[1] - (L.ay ?? 1)) * L.h];
}
/** The layer's matrix (M00, M01, M10, M11): R(turn) diag(-1 mirrored or 1, 1). */
export function layerMatrix(L) {
  const c = Math.cos(L.turn);
  const s = Math.sin(L.turn);
  const m = L.mirror ? -1 : 1;
  return [c * m, -s, s * m, c];
}
/** Where corner q is drawn. */
export function layerPoint(L, q) {
  const [lx, ly] = layerLocal(L, q);
  const [m00, m01, m10, m11] = layerMatrix(L);
  return [L.foot[0] + m00 * lx + m01 * ly, L.foot[1] + m10 * lx + m11 * ly];
}
/**
 * The layer's turn as weedPieceRead splits its matrix. A mirrored layer reads as turned half a turn (its y scale
 * negative), which the landing does not see: each of its terms is even in t.
 */
export function layerTurn(L) {
  const [m00, , m10] = layerMatrix(L);
  const sx = Math.sqrt(m00 * m00 + m10 * m10);
  return [m00 / sx, m10 / sx];
}
/** weedPieceTiltK (1 without a tilt, as the code packs it) and weedPieceTip (a tilted step's: the root's turn, none). */
export const tiltK = (L) => (L.tilt ? (tiltCode(L.tilt) - 1) / PIECE_TILT_STEPS : 1);
export const layerTip = (L) => (L.tilt ? [1, 0] : layerTurn(L));

/** weedPieceGroundTop, weedPieceStandShare, weedPieceGroundPoint and weedPieceBaseShare. */
export function groundTop(L) {
  return (L.seamY - Math.min(...CORNERS.map((q) => layerPoint(L, q)[1]))) * tiltK(L);
}
export function standShare(L) {
  const x = Math.min(Math.max(groundTop(L) / SLAB_ROWS - 1, 0), 1);
  return x * x;
}
/** PIECE_TURNED_LEAST_SPAN: a standing untilted layer's least across extent, a share of its width. */
export const LEAST_SPAN = 0.75;
/** The layer's x edge in u (weedPieceGroundPoint's du): corner (1, y) less corner (0, y), along its tip. */
export function layerSpanU(L) {
  const [tx, ty] = layerTip(L);
  const a = layerPoint(L, [1, 0]);
  const b = layerPoint(L, [0, 0]);
  return tx * (a[0] - b[0]) + ty * (a[1] - b[1]);
}
/** `spread` false: the terms without the least span (what N-489 and N-515's parity compare). */
export function groundPoint(L, q, stand, across, spread = true) {
  const p = layerPoint(L, q);
  const [tx, ty] = layerTip(L);
  const k = tiltK(L);
  const dx = p[0] - (L.seamX ?? 0);
  const dy = p[1] - L.seamY;
  const u = tx * dx + ty * dy;
  const v = ty * dx - tx * dy;
  const h = v * tx;
  const lean = ty * ty * ty * ty;
  const cw = lean * tx + (1 - lean) * Math.sign(tx);
  const wide = stand * u * cw;
  const slab = SLAB_ROWS * (1 - stand * Math.abs(tx));
  const facing = Math.min(Math.max(Math.sign(tx) * (across[0] * tx + across[1] * ty) * 5, -1), 1);
  const fw = 1 + (facing - 1) * lean ** 3;
  let w = wide * fw;
  if (spread) {
    const du = layerSpanU(L);
    const span = (across[0] * cw * (1 - stand) + across[1] * lean * ty + stand * cw * fw) * du;
    const least = L.tilt ? 0 : LEAST_SPAN * stand * (1 - lean ** 8) * Math.abs(du);
    w += (q[0] - 0.5) * (span < 0 ? -1 : 1) * Math.max(least - Math.abs(span), 0);
  }
  return [
    (L.seamX ?? 0) + lean * v * ty + u * cw - wide,
    L.seamY + Math.max(-h, 0) - (1 - k) * Math.max(h, 0) + lean * u * ty,
    Math.max(slab, k * h),
    w,
  ];
}
export function baseShare(L) {
  const k = tiltK(L);
  const s = L.tilt ? 1 - k * k : layerTip(L)[1] ** 2;
  return 1 - s * s;
}

