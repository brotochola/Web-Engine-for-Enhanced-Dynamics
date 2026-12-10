// The engine's data tables are RGBA32F textures read with texelFetch: world positions, UVs, page · 65536 + trim. WGSL reads
// them as f32. In GLSL ES 3.00 a plain `sampler2D` is lowp, whatever `precision highp float` says, and what is fetched
// through it has its precision: a phone's GPU may hand back 16-bit floats (an x of 5003 reads 5004, anything past 65504
// infinity). Desktop GPUs ignore the qualifier, so nothing else here or in a sitting can see one missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(fileURLToPath(new URL('../../src', import.meta.url)));

/** Every float table's uniform (the sources made with format 'rgba32float'). */
const FLOAT_TABLES = ['uTexLut', 'uMapsLut', 'uLightData', 'uWallRows', 'uLampTiles', 'uPoseTable', 'uAnimStart', 'uLathe', 'uFoot'];

/** [file, precision or '', uniform] of every `uniform … sampler2D` in src's shader files and shader strings. */
function samplers() {
  const out = [];
  for (const rel of fs.readdirSync(SRC, { recursive: true })) {
    if (!/\.(glsl|js)$/.test(rel) || rel.startsWith('vendor')) continue;
    const text = fs.readFileSync(path.join(SRC, rel), 'utf8');
    for (const m of text.matchAll(/uniform\s+(?:(lowp|mediump|highp)\s+)?sampler2D\s+(\w+)/g)) out.push([rel, m[1] ?? '', m[2]]);
  }
  return out;
}

test('every float table is read through a highp sampler in GLSL', () => {
  const found = samplers();
  for (const name of FLOAT_TABLES) {
    const declared = found.filter((s) => s[2] === name);
    assert.ok(declared.length > 0, `${name} is declared somewhere`);
    for (const [file, precision] of declared) assert.equal(precision, 'highp', `${file}: ${name}`);
  }
});
