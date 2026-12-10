// E-603: normal maps that are alike, kept once. Two characters of one body have nearly the same normals under the same
// part ("walk up 3, torso"), so a window of the twin page (twinPage.js) reads another's instead of keeping its own. A
// sheet's json says which part a frame draws and where in the part's own space it lies (frames[name].part); windows of
// one part are laid over each other by that.
//
// The window that lends its map (the host) need not cover the one that joins it: the texels it lacks take the joining
// window's own normals, its box growing where it must. So an opaque pixel always finds a normal (a texel without one is
// lit as a flat card), and a window that joined reads exactly its own normals there.

import { decodeOctahedral } from '../../render/spriteMaps.js';
import { evenTexels, TWIN_PAD } from '../../render/mapsTable.js';

/**
 * A mean lets a small region be very different (an arm across a chest, long hair over a shoulder): at most FAR_SHARE of
 * a window's texels may be off by more than FAR_TIMES the limit.
 */
const FAR_TIMES = 3;
const FAR_SHARE = 0.05;
/** A host's distance when it does not serve. */
const TOO_FAR = Infinity;

/**
 * assets.shareNormalsWithinDegrees, checked: degrees from 0 (identical maps only) to 180.
 * @param {unknown} value
 * @returns {number}
 */
export function shareNormalsAngle(value) {
  if (typeof value === 'number' && value >= 0 && value <= 180) return value;
  throw new RangeError(
    'WeedJS: config.assets.shareNormalsWithinDegrees is the mean angle, in degrees, within which two frames of one part ' +
      `share a normal map: 0 (identical maps only) to 180. Got ${typeof value === 'string' ? JSON.stringify(value) : String(value)}.`,
  );
}

/**
 * The texels a w x h window takes in the twin page: even sides (twinPage.js placeMapRects) and the empty texels around it.
 * @param {number} w
 * @param {number} h
 */
export function windowRoom(w, h) {
  return (evenTexels(w) + 2 * TWIN_PAD) * (evenTexels(h) + 2 * TWIN_PAD);
}

/**
 * Give the windows of one part whose normals are alike one map: every window that joins another gets `host`, and the
 * host's `words` and box hold what all of them read. In each part the largest is tried first, and each window joins the
 * closest host, unless growing the host for it takes as much room as a window of its own.
 * @param {Array<{ words: Uint32Array, w: number, h: number, left: number, top: number, part: string | null,
 *   host: object | null }>} windows `words`: its twin texels (normals alone: B and A, 0 where it has none); `left`, `top`:
 *   its corner in its part's space; a window of no part stays as it is
 * @param {number} withinDegrees the largest mean angle between a window's normals and its host's, where both have one
 */
export function shareAlikeNormals(windows, withinDegrees) {
  if (!(withinDegrees > 0)) return;
  const parts = new Map();
  for (const w of windows) {
    if (w.part === null) continue;
    const list = parts.get(w.part);
    if (list === undefined) parts.set(w.part, [w]);
    else list.push(w);
  }
  const limit = (withinDegrees * Math.PI) / 180;
  const normals = unitNormals();
  for (const list of parts.values()) {
    list.sort((a, b) => b.w * b.h - a.w * a.h);
    const hosts = [];
    for (const w of list) {
      const host = closestHost(w, hosts, normals, limit);
      if (host === null) hosts.push(w);
      else joinHost(w, host);
    }
  }
}

/** The host whose normals are closest to window `m`'s, or null when none is within the limit or worth its growth. */
function closestHost(m, hosts, normals, limit) {
  if (hosts.length === 0) return null;
  let opaque = 0;
  for (let i = 0; i < m.words.length; i++) if (m.words[i] !== 0) opaque++;
  const own = windowRoom(m.w, m.h);
  let closest = null;
  let best = TOO_FAR;
  for (const host of hosts) {
    const w = Math.max(m.left + m.w, host.left + host.w) - Math.min(m.left, host.left);
    const h = Math.max(m.top + m.h, host.top + host.h) - Math.min(m.top, host.top);
    if (windowRoom(w, h) - windowRoom(host.w, host.h) >= own) continue;
    const d = distance(m, host, normals, limit, opaque, best);
    if (d < best) {
      best = d;
      closest = host;
    }
  }
  return closest;
}

/**
 * How far window `m`'s normals are from a host's: the sum of the angles between them (radians) over the texels both have,
 * which over its `opaque` texels is the mean error it would be lit with (where the host has none it reads its own). TOO_FAR
 * when their mean over the texels both have is past `limit`, when too many are far off (FAR_SHARE), or when the sum
 * reaches `best`, which another host has.
 */
function distance(m, host, normals, limit, opaque, best) {
  const a = m.words;
  const b = host.words;
  const ox = m.left - host.left;
  const oy = m.top - host.top;
  const x0 = Math.max(0, -ox);
  const x1 = Math.min(m.w, host.w - ox);
  const y1 = Math.min(m.h, host.h - oy);
  const most = Math.min(best, limit * opaque);
  const cosFar = Math.cos(Math.min(FAR_TIMES * limit, Math.PI));
  const farMost = FAR_SHARE * opaque;
  let both = 0;
  let far = 0;
  let sum = 0;
  for (let y = Math.max(0, -oy); y < y1; y++) {
    const row = y * m.w;
    const toHost = (y + oy) * host.w + ox - row;
    for (let i = row + x0, end = row + x1; i < end; i++) {
      const p = a[i];
      const q = b[i + toHost];
      if (p === 0 || q === 0) continue;
      both++;
      if (p === q) continue;
      const u = (p >>> 16) * 3;
      const v = (q >>> 16) * 3;
      const dot = normals[u] * normals[v] + normals[u + 1] * normals[v + 1] + normals[u + 2] * normals[v + 2];
      if (dot < cosFar) far++;
      // acos by Abramowitz and Stegun 4.4.45 (7e-5 rad): Math.acos took most of the compare.
      const c = Math.min(1, Math.abs(dot));
      const angle = Math.sqrt(1 - c) * (1.5707288 + c * (-0.2121144 + c * (0.074261 - 0.0187293 * c)));
      sum += dot < 0 ? Math.PI - angle : angle;
    }
    if (sum >= most || far > farMost) return TOO_FAR;
  }
  return sum <= limit * both ? sum : TOO_FAR;
}

/** Window `m` reads its host's map from now on: the host grows to cover it, and takes its normals where it has none. */
function joinHost(m, host) {
  const left = Math.min(m.left, host.left);
  const top = Math.min(m.top, host.top);
  const w = Math.max(m.left + m.w, host.left + host.w) - left;
  const h = Math.max(m.top + m.h, host.top + host.h) - top;
  if (w !== host.w || h !== host.h) {
    const words = new Uint32Array(w * h);
    for (let y = 0; y < host.h; y++) {
      words.set(host.words.subarray(y * host.w, (y + 1) * host.w), (host.top - top + y) * w + host.left - left);
    }
    host.words = words;
    host.left = left;
    host.top = top;
    host.w = w;
    host.h = h;
  }
  for (let y = 0; y < m.h; y++) {
    const to = (m.top - top + y) * w + m.left - left;
    for (let x = 0; x < m.w; x++) {
      const texel = m.words[y * m.w + x];
      if (texel !== 0 && host.words[to + x] === 0) host.words[to + x] = texel;
    }
  }
  m.host = host;
}

/** Every octahedral normal as a unit vector, x, y, z at 3 x (a twin texel's word >>> 16: B in the low byte, A in the high). */
function unitNormals() {
  const out = new Float32Array(65536 * 3);
  for (let a = 1; a <= 253; a++) {
    for (let b = 1; b <= 253; b++) out.set(decodeOctahedral(b, a), ((a << 8) | b) * 3);
  }
  return out;
}
