// N-569 (FOOTPRINT_COLLIDER_PLAN.md step 4, the engine's half): a footprint written in an isometricPrism sheet's json wins
// over the one inferred from its picture (the frame's own `footprint`, else meta.footprints by its place), read as the
// inferred one is (around the frame's pivot, on its art's floor), so the light and fitToFootprint take the corrected back.
// The visual editor that writes it is the visual_editor branch's (not on main).
import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { convexOutline } from '../../src/core/footprintCollider.js';

const G = 0.5;
const HS = 0.75;
const W = 200;
const H = 160;
const AX = 100;
const AY = 120;
/** A box's plan turned 30°: 100 x 60 floor px around the anchor. */
const PLAN = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map(([x, y]) => {
  const t = Math.PI / 6;
  return [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)];
});

/** Whether (x, y) lies inside a convex polygon of positive winding (x, y flat). */
function inside(hull, x, y) {
  const n = hull.length / 2;
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    if ((hull[j * 2] - hull[k * 2]) * (y - hull[k * 2 + 1]) - (hull[j * 2 + 1] - hull[k * 2 + 1]) * (x - hull[k * 2]) < 0) return false;
  }
  return true;
}

function picture() {
  const pts = [];
  for (const [x, y] of PLAN) pts.push(AX + x, AY + y * G, AX + x, AY + y * G - 50 * HS);
  const hull = convexOutline(pts, pts.length / 2);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (inside(hull, i + 0.5, j + 0.5)) data.fill(200, (j * W + i) * 4, (j * W + i) * 4 + 4);
  return data;
}

/** The sheet packed (isometricPrism: true, the 2:1 camera), its frame's entry and meta as given; the atlas's json and tables. */
async function pack(entry = {}, meta = {}) {
  const { MemImage, memPng, packByName, withFetch, withMemCanvas } = await import('./startupAtlasFixtures.mjs');
  const json = { frames: { box: { frame: { x: 0, y: 0, w: W, h: H }, pivot: { x: AX / W, y: AY / H }, ...entry } }, animations: { box: ['box'] }, meta };
  const files = { '/b.json': JSON.stringify(json), '/b.png': memPng(new MemImage(W, H, picture())) };
  const assets = { spritesheets: { iso: { json: '/b.json', png: '/b.png', isometricPrism: true } } };
  const opts = { maxAtlasWidth: 512, maxAtlasHeight: 512, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, sceneFloorScaleY: G, sceneHeightScaleY: HS };
  return withMemCanvas(() => withFetch(files, () => packByName(assets, opts)));
}

/** A hand's correction of the back: the inferred plan, its back corner pulled 20 floor px further back. */
const HAND = [[-43.3, -25.98], [6.7, -60.62], [43.3, 25.98], [-6.7, 51.96]];

test('without a written footprint the inferred one stands; a frame\'s own footprint wins over it, maps and height still inferred', async () => {
  const inferred = await pack();
  const plan = inferred.json.frames.iso_box.footprint;
  assert.ok(Array.isArray(plan) && plan.length >= 4, 'inferred');
  const written = await pack({ footprint: HAND });
  assert.deepEqual(written.json.frames.iso_box.footprint, HAND.map(([x, y]) => [Math.fround(x), Math.fround(y)]));
  assert.ok(written.json.frames.iso_box.base.contact >= 0, 'it stands on its contact as before');
  assert.ok(written.mapsTexels !== null, 'its maps are still made');
});

test('meta.footprints by the frame\'s place wins too, and the frame\'s own wins over meta.footprints', async () => {
  const byMeta = await pack({}, { footprints: [HAND] });
  assert.deepEqual(byMeta.json.frames.iso_box.footprint, HAND.map(([x, y]) => [Math.fround(x), Math.fround(y)]));
  const other = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const both = await pack({ footprint: other }, { footprints: [HAND] });
  assert.deepEqual(both.json.frames.iso_box.footprint, other);
  // Not a polygon: ignored, the inferred one stands.
  const broken = await pack({ footprint: [[0, 0], [1, 'x'], [2, 2]] });
  assert.ok(broken.json.frames.iso_box.footprint.length >= 4);
});

test('fitToFootprint takes the written footprint, read around the frame\'s pivot on its art\'s floor, as the inferred one', async () => {
  const packed = await pack({ footprint: HAND });
  for (const C of [Transform, SpriteRenderer, Collider, RigidBody]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(2)), 2);
  SpriteSheetRegistry.installAtlas(packed.atlas);
  try {
    const id = SpriteSheetRegistry.spritesheetNameToId.get('iso');
    const f = SpriteSheetRegistry.footprintOf(id, 0);
    assert.equal(f.floorScaleY, G);
    assert.deepEqual([f.anchorX, f.anchorY].map(Math.fround), [AX / W, AY / H].map(Math.fround));
    SpriteRenderer.active[0] = 1;
    SpriteRenderer.spritesheetId[0] = id;
    SpriteRenderer.animationState[0] = 0;
    SpriteRenderer.anchorX[0] = 0.5;
    SpriteRenderer.anchorY[0] = 1;
    SpriteRenderer.scaleX[0] = 1;
    SpriteRenderer.scaleY[0] = 1;
    Collider.active[0] = 1;
    assert.equal(Collider.fitToFootprint(0), true);
    const base = Collider.polyBase(0);
    const got = Array.from({ length: Collider.polyCount[0] }, (_, k) => [Collider.polyVertexX[base + k], Collider.polyVertexY[base + k]]);
    // The sprite on (0.5, 1), the footprint around the pivot (AX, AY): moved by the difference.
    const want = HAND.map(([x, y]) => [x + AX - 0.5 * W, y * G + AY - H]);
    for (const [x, y] of want) assert.ok(got.some(([u, v]) => Math.abs(u - x) < 0.01 && Math.abs(v - y) < 0.01), `(${x}, ${y}) in ${JSON.stringify(got)}`);
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
});
