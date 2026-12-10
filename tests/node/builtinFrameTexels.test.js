// E-378: the atlas packs its built-ins without a scan, so _white and _empty read as never scanned and every pass that
// wants binary frames (the edge pass's plain cull, E-448's opaque pass) left them out; they carry the texels a scan would
// give (frameBase.js BUILTIN_FRAME_TEXELS).
import test from 'node:test';
import assert from 'node:assert/strict';

import { AtlasSheet, builtinFrame } from '../../src/core/atlas/packedFrame.js';
import { BUILTIN_FRAME_TEXELS } from '../../src/render/frameBase.js';

test('the built-ins drawn solid or empty have their texels (binary); the others were not read', () => {
  const texelsOf = (name) => {
    const { texels, solidTexels, solidRect } = builtinFrame(new AtlasSheet(0, ''), { name, image: { width: 8, height: 8 } });
    return { texels, solidTexels, solidRect };
  };
  // E-576: _white solid to its edges, its largest solid rectangle the whole square.
  assert.deepEqual(texelsOf('_white'), { texels: 0, solidTexels: 64, solidRect: [0, 0, 8, 8] });
  assert.deepEqual(texelsOf('_empty'), { texels: 0, solidTexels: 0, solidRect: undefined });
  for (const name of ['_whiteCircle', 'toString']) assert.equal(texelsOf(name).texels, -1, `${name}: antialiased, or no built-in of ours`);
  assert.ok(Object.isFrozen(BUILTIN_FRAME_TEXELS._white));
});
