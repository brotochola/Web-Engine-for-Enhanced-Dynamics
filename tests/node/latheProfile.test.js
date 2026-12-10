// DX-LATHE: a frame's lathe profile (src/render/latheProfile.js), measured from pictures drawn here: a tree (a trunk under a
// round crown) and a post, beside the base the atlas measures with the same alpha test.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LATHE_PROFILE_FLOATS, LATHE_RINGS, LATHE_TEXELS, latheProfileLayout, measureLatheProfile, writeLatheRow,
} from '../../src/render/latheProfile.js';
import { FOOTPRINT_TEXELS, measureStandingBase } from '../../src/render/frameBase.js';

/** A w x h picture as an opaque mask, its alpha test (sourceFrames.js's closure over the sheet's alpha) and its rows' spans. */
function picture(w, h, paint) {
  const mask = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (paint(i + 0.5, j + 0.5)) mask[j * w + i] = 1;
  const opaque = (i, j) => mask[j * w + i] === 1;
  const span = (j) => {
    let lo = -1;
    let hi = -1;
    for (let i = 0; i < w; i++) if (opaque(i, j)) { if (lo < 0) lo = i; hi = i; }
    return lo < 0 ? null : { centre: (lo + hi + 1) / 2, radius: (hi - lo + 1) / 2 };
  };
  return { opaque, span };
}

/** The profile's rings as [centre, radius] pairs. */
const rings = (out, at = 0) => Array.from({ length: LATHE_RINGS }, (_, k) => [out[at + 4 + 2 * k], out[at + 5 + 2 * k]]);
/** The row ring k was read from (the measure's own rule: k / (rings - 1) of the rows over the lowest row). */
const ringRow = (k, bottom, top) => Math.min(bottom - 1, Math.max(top, Math.floor(bottom - (k / (LATHE_RINGS - 1)) * (bottom - top))));

// A tree 48 x 80: a trunk 6 px wide (columns 21..26) from the bottom up to row 50, under a crown 20 px round centred at (24, 30).
const TREE_W = 48;
const TREE_H = 80;
const tree = picture(TREE_W, TREE_H, (x, y) => (y >= 50 && x >= 21 && x <= 27) || (x - 24) ** 2 + (y - 30) ** 2 <= 400);

test('a tree: rings from its lowest row to its crown\'s top, the trunk\'s narrow, the crown\'s its rows\' half widths', () => {
  const base = measureStandingBase(tree.opaque, TREE_W, TREE_H);
  const out = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(tree.opaque, TREE_W, TREE_H, base, out);
  // The header: the rings, the lowest row's bottom edge (the base's), the crown's top row, the base's depth radius.
  assert.deepEqual(Array.from(out.subarray(0, 4)), [LATHE_RINGS, 80, 10, Math.fround(base.ry)]);
  const r = rings(out);
  // The trunk's rings (rows 50 and below): 3 px round its column.
  for (let k = 0; k < LATHE_RINGS; k++) {
    const row = ringRow(k, 80, 10);
    const s = tree.span(row);
    assert.deepEqual(r[k], [s.centre, s.radius], `ring ${k} is row ${row}'s span`);
    if (row >= 50) assert.deepEqual(r[k], [24, 3]);
  }
  // The crown's widest ring is its middle's, 20 px round; its top ring is narrow.
  assert.equal(Math.max(...r.map(([, radius]) => radius)), 20);
  assert.ok(r[LATHE_RINGS - 1][1] <= 4);
  // Every ring on the tree's axis.
  for (const [centre] of r) assert.equal(centre, 24);
});

test('a post: every ring the post\'s half width on its column; firstRow skips the empty rows above it', () => {
  const post = picture(16, 64, (x, y) => y >= 4 && x >= 6 && x <= 10);
  const base = measureStandingBase(post.opaque, 16, 64);
  const out = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(post.opaque, 16, 64, base, out);
  assert.deepEqual(Array.from(out.subarray(0, 3)), [LATHE_RINGS, 64, 4]);
  for (const ring of rings(out)) assert.deepEqual(ring, [8, 2]);
  const skipped = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(post.opaque, 16, 64, base, skipped, 0, 4);
  assert.deepEqual(skipped, out);
});

test('a gap in the picture pinches the lathe to the axis there, on the ring below\'s centre', () => {
  // A ball floating over a stick: rows 20..27 empty.
  const lamp = picture(32, 64, (x, y) => (y >= 28 && x >= 15 && x <= 17) || (x - 16) ** 2 + (y - 10) ** 2 <= 81);
  const out = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(lamp.opaque, 32, 64, measureStandingBase(lamp.opaque, 32, 64), out);
  const r = rings(out);
  const empty = r.filter((_, k) => !lamp.span(ringRow(k, out[1], out[2])));
  assert.ok(empty.length >= 1);
  for (const [centre, radius] of empty) assert.deepEqual([centre, radius], [16, 0]);
});

test('an empty frame has no profile (0 rings), and a profile is written where it is asked', () => {
  const none = picture(8, 8, () => false);
  const out = new Float32Array(3 * LATHE_PROFILE_FLOATS).fill(7);
  measureLatheProfile(none.opaque, 8, 8, measureStandingBase(none.opaque, 8, 8), out, LATHE_PROFILE_FLOATS);
  assert.ok(out.subarray(LATHE_PROFILE_FLOATS, 2 * LATHE_PROFILE_FLOATS).every((v) => v === 0));
  assert.equal(out[0], 7);
  assert.equal(out[2 * LATHE_PROFILE_FLOATS], 7);
});

test('the profiles\' texture: a profile a row of LATHE_TEXELS (the footprints\' shape), wrapped past the largest side', () => {
  assert.equal(LATHE_TEXELS, 1 + LATHE_RINGS / 2);
  assert.equal(LATHE_TEXELS, FOOTPRINT_TEXELS);
  const profile = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(tree.opaque, TREE_W, TREE_H, measureStandingBase(tree.opaque, TREE_W, TREE_H), profile);
  const texture = new Float32Array(4 * LATHE_PROFILE_FLOATS).fill(9);
  writeLatheRow(texture, 2, profile);
  assert.deepEqual(texture.subarray(2 * LATHE_PROFILE_FLOATS, 3 * LATHE_PROFILE_FLOATS), profile);
  writeLatheRow(texture, 1, null);
  assert.ok(texture.subarray(LATHE_PROFILE_FLOATS, 2 * LATHE_PROFILE_FLOATS).every((v) => v === 0));
  // A row of another array of profiles.
  const many = new Float32Array(2 * LATHE_PROFILE_FLOATS);
  many.set(profile, LATHE_PROFILE_FLOATS);
  writeLatheRow(texture, 0, many, LATHE_PROFILE_FLOATS);
  assert.deepEqual(texture.subarray(0, LATHE_PROFILE_FLOATS), profile);
  assert.deepEqual(latheProfileLayout(3000), { perRow: 1, width: LATHE_TEXELS, height: 3000 });
  // 20 000 frames on a 4096 side: 5 a texture row, profile p at texel 9 (p % 5), row p / 5 (the same floats as one a row).
  const wide = latheProfileLayout(20000, 4096);
  assert.deepEqual(wide, { perRow: 5, width: 5 * LATHE_TEXELS, height: 4000 });
  assert.ok(wide.width * wide.height * 4 >= 20000 * LATHE_PROFILE_FLOATS);
});
