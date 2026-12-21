// F4: the kernels' column tables are written once (src/wasm/kernelTables.js); scripts/kernelHeaders.mjs writes each as
// its kernel's C enum, which scripts/buildWasm.mjs compiles (its --check: the same bytes as the committed engine.wasm).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { KERNEL_HEADERS, cSlotName, kernelHeaderText, writeKernelHeaders } from '../../scripts/kernelHeaders.mjs';
import * as tables from '../../src/wasm/kernelTables.js';

/** A header's enum names, in order. */
const enumNames = (text) => /enum \{\n([\s\S]*?)\n\};/.exec(text)[1].split(',').map((s) => s.trim());

test('a slot name in C is its prefix and the name in UPPER_SNAKE', () => {
  assert.equal(cSlotName('', 'bRotC'), 'B_ROT_C');
  assert.equal(cSlotName('', 'bOwnerLife'), 'B_OWNER_LIFE');
  assert.equal(cSlotName('', 'pXY'), 'P_XY');
  assert.equal(cSlotName('T_', 'edge32Fx'), 'T_EDGE32_FX');
  assert.equal(cSlotName('T_', 'dist64'), 'T_DIST64');
  assert.equal(cSlotName('AGG_', 'nearD2'), 'AGG_NEAR_D2');
  assert.equal(cSlotName('COL_', 'x'), 'COL_X');
});

test('every table is a list of its own names, and its enum numbers them in order, then the count', () => {
  for (const spec of KERNEL_HEADERS) {
    const slots = tables[spec.list];
    assert.ok(Array.isArray(slots) && slots.length > 0, `${spec.list} is a list`);
    assert.equal(new Set(slots).size, slots.length, `${spec.list} names each slot once`);
    const names = enumNames(kernelHeaderText(spec, tables));
    assert.deepEqual(names, [...slots.map((s) => cSlotName(spec.prefix, s)), spec.count], spec.header);
  }
});

test('the headers are one a kernel, each a kernel of wasm/', () => {
  const headers = KERNEL_HEADERS.map((s) => s.header);
  assert.equal(new Set(headers).size, headers.length);
  // A header's kernel is its name's (fooTable.h: foo.c), or the one it names (a second table of a kernel's file).
  for (const spec of KERNEL_HEADERS) {
    const kernel = spec.kernel ?? spec.header.replace('Table.h', '.c');
    assert.ok(fs.existsSync(new URL(`../../wasm/${kernel}`, import.meta.url)), spec.header);
    assert.ok(fs.readFileSync(new URL(`../../wasm/${kernel}`, import.meta.url), 'utf8').includes(`"gen/${spec.header}"`),
      `${kernel} includes gen/${spec.header}`);
  }
});

test('a header carries its values as defines, and is written only when its text changed', () => {
  const gather = KERNEL_HEADERS.find((s) => s.list === 'GATHER_SLOTS');
  assert.match(kernelHeaderText(gather, tables), new RegExp(`^#define GATHER_ARGS_SLOT ${tables.GATHER_ARGS_SLOT}u$`, 'm'));
  assert.ok(tables.GATHER_SLOTS.length <= tables.GATHER_ARGS_SLOT, 'the args come after the slots');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-headers-'));
  try {
    writeKernelHeaders(dir, tables);
    const file = path.join(dir, gather.header);
    assert.equal(fs.readFileSync(file, 'utf8'), kernelHeaderText(gather, tables));
    const old = new Date(Math.floor(fs.statSync(file).mtimeMs / 1000) * 1000 - 60000);
    fs.utimesSync(file, old, old);
    writeKernelHeaders(dir, tables);
    assert.equal(Math.round(fs.statSync(file).mtimeMs), old.getTime(), 'an unchanged header is not rewritten');
    assert.equal(fs.readdirSync(dir).length, KERNEL_HEADERS.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a list a revision lacks is said, not written as an empty enum', () => {
  assert.throws(() => kernelHeaderText({ header: 'x.h', list: 'NO_SUCH', prefix: '', count: 'N' }, tables), /no NO_SUCH/);
  assert.throws(() => kernelHeaderText({ header: 'x.h', list: 'L', prefix: '', count: 'N' }, { L: ['a', 'A'] }), /twice/);
});
