/**
 * OL-4 (ONE_LIGHT_PLAN.md, final B): a lamp's walls as a row the light pass reads.
 *
 * The visibility sweep gives each lamp a polygon around it: where its light gets before a wall stops it (hits at their
 * distance, free directions past its radius). The old pass drew that polygon as a fan. Here it becomes a row of a float
 * texture (uWallRows, a row a lamp) and the light pass asks it, for a pixel's floor point, whether the lamp sees it:
 * the pixel's direction picks the polygon's edge that covers it, and the side of that edge the point lies on says lit
 * or shaded. The edge is the fan's own, so the shadow's border is the same line.
 *
 * A row, in RGBA float texels:
 * - texel 0: the vertex count (0: nothing stops this lamp), the first vertex's angle, the lamp's floor point (x, y);
 * - texels 1 .. WALL_BIN_TEXELS: for each of WALL_BINS directions, four a texel, the vertex to start the search from;
 * - texels WALL_VERT0 ..: the vertices in the sweep's order (rising atan2), each its offset to the lamp (x, y), its angle
 *   (wallAngle, unwrapped so it only rises) and the code of the edge that starts at it; then the first vertex again, a
 *   whole turn later, to close the polygon.
 *
 * An edge's code: 0 for an edge that stops nothing (the far boundary, between two free rays), else the wall's G-buffer id
 * times 256 plus its opacity in 1..255 (ShadowCaster.opacity). Beyond a wall's edge a
 * pixel keeps lighting.lightBehindWalls of the lamp plus what the wall lets through, and the wall itself is lit, which is what the
 * old pass's fills did: its own pixels whole (the id the G-buffer wrote for the pixel) or, with lighting.wallDepth, whatever
 * lies within that depth of the edge the lamp reaches, fading (a wall drawn by a mesh has no id).
 */

/** Directions a row indexes. A power of two, four a texel. */
export const WALL_BINS = 256;
/** Texels the directions' index takes. */
const WALL_BIN_TEXELS = WALL_BINS / 4;
/** A row's first vertex texel. */
export const WALL_VERT0 = 1 + WALL_BIN_TEXELS;
/**
 * The most vertices a row holds, whatever lighting.maxPolygonVertices is (a scene may set that in the thousands, and a
 * row is as wide as its cap): a polygon with more is thinned to fit (the lighting worker keeps one vertex in every few). N-300:
 * 1024, so a merged polygon (512 polar rays and the sweep's vertices kept among them, visibilitySweep.c MERGE_MAX_VERTS)
 * fits whole. The light pass's per-pixel walk is unchanged: a bin start, then 32 steps (WALL_WALK).
 */
export const WALL_ROW_MAX_VERTS = 1024;

/**
 * writeWallRow's lamp (x, y, in the polygon's world px) and 1 / the floor's scale (camera.floorScaleY): doubles in a typed
 * array, since a double in an argument is boxed when the call is not inlined (E-85), and this runs once a lamp a frame.
 * The row is written in the floor's terms (y over the floor's scale), where the light pass works: the map is affine, so
 * the polygon's edges stay the sight lines they are and its vertices keep their order around the lamp.
 */
export const WALL_ROW_ARGS = new Float64Array([0, 0, 1]);

/** writeWallRow's scratch: how many vertices each bin is the first to see, and one more slot for those no bin sees. */
const BIN_MARKS = new Int32Array(WALL_BINS + 1);

/** Texels a row takes for polygons of up to `maxVerts` vertices (the closing vertex included). */
export function wallRowTexels(maxVerts) {
  return WALL_VERT0 + (maxVerts | 0) + 1;
}

/**
 * The shared buffer a scene's rows are published in (the lighting worker writes it, Pixi reads it): `headerInts` int32
 * (the rows written, each row's lamp (its entity), at `signatureAt` the frame's signature, two words: OL-10, and at
 * `serialAt` the number of the sweep that wrote them: E-658), then the rows' floats from `rowsByte`, then (LW-6) from
 * `seenByte` the lamps the sweep looked at, `seenInts` int32 (their count, then each one's entity: a lamp seen with no
 * row has no wall in its reach or casts no shadow; Pixi holds a lamp the newest sweep did not look at dark). A signature
 * whose second word is 0 says nothing (the frame is not known to be any other's).
 * @param {number} maxLights rows it holds (lighting.maxLights)
 * @param {number} maxVerts lighting.maxPolygonVertices; a row holds at most WALL_ROW_MAX_VERTS of them (`rowVerts`)
 */
export function wallRowsLayout(maxLights, maxVerts) {
  const rowVerts = Math.max(3, Math.min(maxVerts | 0, WALL_ROW_MAX_VERTS));
  const rowTexels = wallRowTexels(rowVerts);
  const rowFloats = 4 * rowTexels;
  const lights = Math.max(1, maxLights | 0);
  const signatureAt = 1 + lights;
  const serialAt = signatureAt + 2;
  const headerInts = serialAt + 1;
  const rowsByte = (4 * headerInts + 15) & ~15;
  const seenByte = rowsByte + lights * rowFloats * 4;
  const seenInts = 1 + lights;
  return {
    rowVerts, rowTexels, rowFloats, lights, headerInts, signatureAt, serialAt, rowsByte, seenByte, seenInts,
    bytes: seenByte + 4 * seenInts,
  };
}

/**
 * LW-6: a sweep's lamps (`lights`, [count, entity...]: the list it was given) as the lamps it looked at, into a buffer's
 * seen list (wallRowsLayout's `seenByte`, `seenInts` words), as many as the list has room for. No lights: none.
 * @param {Int32Array} seen the list
 * @param {Uint32Array|null} lights
 */
export function writeSeenLamps(seen, lights) {
  const room = seen.length - 1;
  let n = lights !== null ? lights[0] | 0 : 0;
  if (n > room) n = room;
  if (n < 0) n = 0;
  for (let k = 0; k < n; k++) seen[1 + k] = lights[1 + k];
  seen[0] = n;
}

/**
 * E-658: which of the two buffers holds the newest rows (0 or 1). The writer sweeps into the other one, and stores the
 * sweep's number at `serialAt` once its rows are written, so the buffer with the larger number is whole. A sweep runs on
 * the frames whose light reads it (lighting.updateInterval), not every frame, so the queue frame's parity does not say
 * which buffer is newest.
 * @param {Int32Array} headerA the first buffer's header
 * @param {Int32Array} headerB the second's
 * @param {number} serialAt wallRowsLayout's serialAt
 */
export function newestWallRows(headerA, headerB, serialAt) {
  return ((Atomics.load(headerB, serialAt) - Atomics.load(headerA, serialAt)) | 0) > 0 ? 1 : 0;
}

/**
 * A direction's place around the lamp, in [0, 4): a quarter turn is one unit, rising with atan2(y, x). The shaders'
 * wallAngle, with float32 steps where they have them.
 */
export function wallAngle(x, y) {
  const sum = Math.fround(Math.abs(x) + Math.abs(y));
  const t = Math.fround(x / (sum > 1e-6 ? sum : 1e-6));
  return y >= 0 ? Math.fround(1 - t) : Math.fround(3 + t);
}

/** An edge's code from its wall's G-buffer id's low part (gbufWord.js gbufIdLow, 1..65535; N-185: the light pass
 * compares it with a pixel's id's low part past 65 536 entities) and opacity (0..1]; never 0, which reads "stops nothing". */
export function wallEdgeCode(gbufId, opacity) {
  let o = Math.round(opacity * 255);
  if (o < 1) o = 1;
  else if (o > 255) o = 255;
  return gbufId * 256 + o;
}

/** A row that stops nothing (a lamp with no walls in reach). */
export function writeEmptyWallRow(out, o) {
  out[o] = 0;
  out[o + 1] = 0;
  out[o + 2] = 0;
  out[o + 3] = 0;
}

/**
 * Write a lamp's row from its visibility polygon. The lamp and the floor's scale are WALL_ROW_ARGS.
 * @param {Float32Array} out the rows
 * @param {number} o the row's first float
 * @param {Float32Array} xs the polygon's vertices (world px), in the sweep's order (rising atan2 around the lamp)
 * @param {Float32Array} ys
 * @param {Float32Array} codes each vertex's own code: 0 where its ray hit nothing, else the wall it hit (wallEdgeCode)
 * @param {number} n vertices (at most the maxVerts the row was sized for)
 * @returns {number} the vertices written (0: the row stops nothing)
 */
export function writeWallRow(out, o, xs, ys, codes, n) {
  if (n < 3) {
    writeEmptyWallRow(out, o);
    return 0;
  }
  const lx = WALL_ROW_ARGS[0];
  const ly = WALL_ROW_ARGS[1];
  const floorInv = WALL_ROW_ARGS[2];
  const v0 = o + 4 * WALL_VERT0;
  const x0 = Math.fround(xs[0] - lx);
  const y0 = Math.fround((ys[0] - ly) * floorInv);
  const ang0 = wallAngle(x0, y0);
  let prevRaw = ang0;
  let turned = 0;
  // The directions' index (OL-8): for each bin, the vertex before the last one at or under the bin's start (one early,
  // so a direction the shader rounds into the bin before still finds its edge by walking on). Counted: a vertex is at
  // or under bin b's start, ang0 + b / 64, from bin ceil(64 * (its angle - ang0)) on (the angles are float32 and under
  // 8, so that difference and its product are exact); each vertex marks that bin, and the running count of the marks
  // is how many vertices each bin sees, in integers, with no branch a bin. It was a walk of the 256 bins against the
  // vertices' angles, a comparison a bin and a branch that ends on a different vertex each time. Two other forms were
  // slower (wallRowMicrobench, 2026-11-18): filling the bins by runs as the vertices go by wins under 32 vertices and
  // loses 18 % at 128 (its inner loop ends on a different bin each vertex), and counting in the row's own floats
  // carries the count through a float each bin.
  const marks = BIN_MARKS;
  for (let b = 0; b <= WALL_BINS; b++) marks[b] = 0;
  for (let i = 0; i < n; i++) {
    const rx = Math.fround(xs[i] - lx);
    const ry = Math.fround((ys[i] - ly) * floorInv);
    if (i > 0) {
      // Unwrapped: each vertex turns on from the one before it, never back (two vertices on one ray may read an ulp apart).
      const raw = wallAngle(rx, ry);
      let step = raw - prevRaw;
      if (step < -2) step += 4;
      else if (step > 2) step -= 4;
      if (step > 0) turned += step;
      if (turned > 4) turned = 4;
      prevRaw = raw;
      // The first bin that starts at or over this vertex's angle; a whole turn on, none (the scratch's last slot).
      let reach = Math.ceil(64 * (Math.fround(ang0 + turned) - ang0)) | 0;
      if (reach > WALL_BINS) reach = WALL_BINS;
      marks[reach]++;
    }
    const v = v0 + 4 * i;
    out[v] = rx;
    out[v + 1] = ry;
    out[v + 2] = ang0 + turned;
    // The edge from this vertex to the next lies on the wall the next vertex hit, or, where that ray is free, on the wall
    // this one hit: an edge stops nothing only when both its ends are free rays (the far boundary). A wall's last hit
    // and the free ray after it are usually one ray (an edge with no width); in a merged polygon (a compound solid in
    // reach: a vertex a polar bin) they are a bin apart, and the edge between them is the wall's shadow line.
    const next = codes[i + 1 < n ? i + 1 : 0];
    out[v + 3] = next !== 0 ? next : codes[i];
  }
  const close = v0 + 4 * n;
  out[close] = x0;
  out[close + 1] = y0;
  out[close + 2] = ang0 + 4;
  out[close + 3] = 0;

  // The running count: the vertices after the first that a bin's start is at or over; the one before the last of them.
  const bins = o + 4;
  let seen = 0;
  for (let b = 0; b < WALL_BINS; b++) {
    seen += marks[b];
    out[bins + b] = seen > 1 ? seen - 1 : 0;
  }
  out[o] = n;
  out[o + 1] = ang0;
  out[o + 2] = lx;
  out[o + 3] = ly * floorInv;
  return n;
}
