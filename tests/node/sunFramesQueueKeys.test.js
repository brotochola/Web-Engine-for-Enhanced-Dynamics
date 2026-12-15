// LW-6 (LIGHTING_WORKER_PLAN.md, "Found while building LW-2"): the keyed caster scan (wasm/gpuPack.c
// casters_keyed_scan) takes a row's type from the queue's type column and a sprite row's entity from its key without the
// emit's marks (KEY_CHANGED, KEY_TEX_ONLY), not from pre-render's collector arrays (_renderableType, _renderableIndex),
// which pre-render's next collect overwrites in the vsync the lighting worker reads the slot. LW-2's golden frames
// (tests/helpers/lightPassShadowFrames.mjs) run with those arrays scrambled after pre-render published the frame and
// before the lighting worker's pack, and the pass writes the golden's rows byte for byte; the frames' keys carry both
// marks on rows the sun frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GPU_KEYED_CASTER_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { KEY_CHANGED, KEY_TEX_ONLY, LIGHTS, N, runShadowFrames } from '../helpers/lightPassShadowFrames.mjs';

// LW-2's golden (lightPassGolden.test.js SHADOW_GOLDEN): each frame's counts (sun/stamp/ways/lights; its flags left
// out) and the rows' hashes. LW-6 re-recorded `sun` alone: frame 9's queue was not the collector's rows (its count one
// over pre-render's collect), and the scan took no sun frames from the collector's arrays then; it reads the queue's
// columns now, and frame 9's 18 caster rows take the sun's frames (with their own frame words put back, the hash is
// LW-2's 0x1d5e284f).
const GOLDEN = {
  counts: '0:66/51/53/6 1:66/49/53/6 2:66/49/53/6 3:66/54/3/6 4:66/53/3/6 5:66/53/3/6 6:66/54/1/6 7:66/50/53/6 '
    + '8:66/50/53/6 9:66/49/2/6 10:66/49/2/6 11:66/46/2/6 12:66/46/2/6 13:66/45/53/6 14:66/42/53/6 15:66/42/53/6 '
    + '16:66/42/53/6 17:66/32/53/6 18:66/32/53/6 19:66/32/53/6 20:66/26/53/6 21:66/25/53/6 22:66/23/53/6 23:66/22/53/5 '
    + '24:66/21/53/5 25:66/19/53/5',
  sun: '0xe221040f',
  ways: '0xa5be917b',
  stamp: '0xc872420d',
  stampIdx: '0x71aba9ac',
  ids: '0xe45ce315',
  fades: '0xe190b758',
};

const KEY_FLAGS = (KEY_CHANGED | KEY_TEX_ONLY) >>> 0;

/** Another caster than entity e (a light's row, the glow's, gets a caster too). */
const wrongEntity = (e) => (e >= LIGHTS ? LIGHTS + ((e - LIGHTS + 37) % (N - LIGHTS)) : LIGHTS + 5);

/**
 * The sun rows that took a frame of the sun's, by their key's marks: on each frame the scan wrote this frame
 * (lighting's interval 1, not the declined one), each caster row's frame word against its own frame (the texture + 1,
 * negative mirrored), and its key float against the queue's key without its marks.
 */
function markedFramed() {
  const out = { changed: 0, texOnly: 0, rows: 0 };
  const afterPack = (pre, f, rows, got) => {
    if (f.interval !== 1 || f.decline) return;
    const bits = new Uint32Array(got.sunRows.buffer, got.sunRows.byteOffset, got.sun * GPU_KEYED_CASTER_FLOATS);
    let k = 0;
    for (let i = 0; i < rows && k < got.sun; i++) {
      if (pre.renderQueueType[i] === 3 || !(pre.renderQueueShadowH[i] > 0)) continue;
      const row = k++;
      const key = pre.renderQueueKey[i] >>> 0;
      assert.equal(got.sunRows[row * GPU_KEYED_CASTER_FLOATS + 2], (key & ~KEY_FLAGS) >>> 0,
        `frame ${f.k} row ${row}: its key`);
      const tex = pre.renderQueueTextureId[i] + 1;
      const own = pre.renderQueueScaleX[i] < 0 ? (0x80000000 | tex) >>> 0 : tex;
      const word = bits[row * GPU_KEYED_CASTER_FLOATS + 3];
      if (word === own) continue;
      out.rows++;
      if ((key & KEY_TEX_ONLY) !== 0) out.texOnly++;
      else if ((key & KEY_CHANGED) !== 0) out.changed++;
    }
  };
  return { out, afterPack };
}

/** A run's counts and hashes against the golden's. */
function assertGolden(run, what) {
  assert.ok(run.totals.sun > 500 && run.totals.stamp > 500 && run.totals.ways > 0 && run.totals.ids > 0,
    `${what}: the frames reach what they are there for (${JSON.stringify(run.totals)})`);
  assert.equal(run.counts, GOLDEN.counts, `${what}: each frame's counts (sun/stamp/ways/lights)`);
  for (const key of ['sun', 'ways', 'stamp', 'stampIdx', 'ids', 'fades']) {
    assert.equal(run.hashes[key], GOLDEN[key], `${what}: ${key}'s bytes`);
  }
}

test('LW-6: the collector\'s arrays scrambled before the pack, the shadows\' rows are the golden\'s', async (t) => {
  // One run (pre-render is one instance a process: a second boot does not start from the golden's state), two ways of
  // scrambling by turns: on even frames no row type the scan would take for a sprite's and each row another caster's
  // entity; on odd frames each row another caster's entity alone (its types the queue's, as the emit writes them).
  const marks = markedFramed();
  const run = await runShadowFrames({
    beforePack(pre, f, rows) {
      if (f.k % 2 === 0) pre._renderableType.fill(0xff);
      for (let i = 0; i < rows; i++) pre._renderableIndex[i] = wrongEntity(pre._renderableIndex[i]);
    },
    afterPack: marks.afterPack,
  });
  t.diagnostic(JSON.stringify({ hashes: run.hashes, marked: marks.out }));
  assertGolden(run, 'the collector\'s arrays scrambled');
  // The keys' marks are there on rows that take the sun's frame: the kernel strips them to find the entity.
  assert.ok(marks.out.changed > 5, `rows marked KEY_CHANGED that take the sun's frame (${marks.out.changed})`);
  assert.ok(marks.out.texOnly > 5,
    `rows marked KEY_CHANGED | KEY_TEX_ONLY that take the sun's frame (${marks.out.texOnly})`);
});
