// The engine's data tables are RGBA32F textures read with texelFetch: world positions, UVs, page · 65536 + trim. WGSL reads
// them as f32. In GLSL ES 3.00 a plain `sampler2D` is lowp, whatever `precision highp float` says, and what is fetched
// through it has its precision: a phone's GPU may hand back 16-bit floats (an x of 5003 reads 5004, anything past 65504
// infinity). Desktop GPUs ignore the qualifier, so nothing else here or in a sitting can see one missing. The lint
// (weed/float-table-highp) checks the shader strings in src's JS; this test checks the .glsl files, and that every name
// on the list is a real uniform, so neither check goes blind when one is renamed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as espree from 'espree';

import { FLOAT_TABLES, samplerDeclarations, shaderStrings } from '../../scripts/eslint/floatTableHighp.js';

const SRC = path.resolve(fileURLToPath(new URL('../../src', import.meta.url)));
const files = fs.readdirSync(SRC, { recursive: true }).filter((rel) => !rel.startsWith('vendor'));

/** [file, precision or '', uniform] of every `uniform … sampler2D` in src's .glsl files. */
function glslSamplers() {
  const out = [];
  for (const rel of files.filter((f) => f.endsWith('.glsl'))) {
    for (const s of samplerDeclarations(fs.readFileSync(path.join(SRC, rel), 'utf8'))) out.push([rel, s.precision, s.name]);
  }
  return out;
}

test('every float table is read through a highp sampler in the .glsl files', () => {
  for (const [file, precision, name] of glslSamplers()) {
    if (FLOAT_TABLES.includes(name)) assert.equal(precision, 'highp', `${file}: ${name}`);
  }
});

test('every float table on the list is declared in a .glsl file or a shader string', () => {
  const declared = new Set(glslSamplers().map((s) => s[2]));
  for (const rel of files.filter((f) => f.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(SRC, rel), 'utf8');
    if (!source.includes('sampler2D')) continue;
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const [, text] of shaderStrings(ast)) for (const s of samplerDeclarations(text)) declared.add(s.name);
  }
  for (const name of FLOAT_TABLES) assert.ok(declared.has(name), `${name} is declared somewhere`);
});
