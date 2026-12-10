// The guide's and the README's `js` examples, without TypeScript (npm run test:node downloads nothing): each parses,
// each name it takes from the engine exists, each scene `config` it shows has only keys the engine reads. The examples'
// members and options are type-checked by scripts/checkGuideExamples.mjs (npm run check:types).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { guideExamples, loadParser, walk } from '../../scripts/guideExamples.mjs';
import { unknownConfigKeys } from '../../src/util/configKeys.js';
import * as engine from '../../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const parse = loadParser();
const skip = parse ? false : '@babel/parser is not installed (a worktree without node_modules): npm install first';
const examples = parse ? guideExamples(root, parse) : [];

/** Every piece of every example, as `{ where: 'docs/guide/X.md:120', ast }`. */
const pieces = examples.flatMap((e) => e.pieces.map((p) => ({ where: `${e.file}:${p.line}`, ast: p.ast })));

/** The nodes of `type` in a piece. */
function nodesOf(ast, type) {
  const found = [];
  walk(ast, (n) => void (n.type === type && found.push(n)));
  return found;
}

test('every js example parses, whole or piece by piece', { skip }, () => {
  assert.deepEqual(examples.flatMap((e) => e.unread.map((u) => `${e.file}:${u.line} ${u.error}`)), []);
  assert.ok(examples.length > 100, `${examples.length} examples read`);
});

/** The engine for a source that is the engine itself (the package, its debug build, the source index, the CDN's bundle). */
const isEngine = (source) => /^(@weed\.js\/engine(\/debug)?|\/src\/index\.js|https:\/\/cdn\.jsdelivr\.net\/.*weed.*)$/.test(source);
const modules = new Map();

/** The module an example imports: the engine's, a file of this repo's src (false: it is not there), or null (the game's own). */
async function moduleOf(source) {
  if (isEngine(source)) return engine;
  if (!source.startsWith('/src/')) return null;
  if (!modules.has(source)) {
    const file = path.join(root, source);
    modules.set(source, fs.existsSync(file) ? await import(pathToFileURL(file).href) : false);
  }
  return modules.get(source);
}

test('every name an example imports from the engine, or from a file of src, is exported', { skip }, async () => {
  const problems = [];
  for (const { where, ast } of pieces) {
    for (const node of nodesOf(ast, 'ImportDeclaration')) {
      const source = node.source.value;
      const mod = await moduleOf(source);
      if (mod === false) problems.push(`${where} ${source} is not a file`);
      for (const s of mod ? node.specifiers : []) {
        const name = s.imported?.name ?? s.imported?.value;
        if (name && !(name in mod)) problems.push(`${where} ${name} is not exported by ${source}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('every name an example destructures from WEED or WEED.enums is there', { skip }, () => {
  const problems = [];
  for (const { where, ast } of pieces) {
    for (const node of nodesOf(ast, 'VariableDeclarator')) {
      const init = node.init;
      if (node.id.type !== 'ObjectPattern' || !init) continue;
      const from = init.name === 'WEED' ? engine.default : init.object?.name === 'WEED' && init.property?.name === 'enums' ? engine.default.enums : null;
      for (const p of from ? node.id.properties : []) if (p.key && !(p.key.name in from)) problems.push(`${where} ${p.key.name}`);
    }
  }
  assert.deepEqual(problems, []);
});

/** An object literal as a plain object of its keys: a nested literal nested, any other value 1. */
function keysOf(node) {
  if (node.type !== 'ObjectExpression') return 1;
  const out = {};
  for (const p of node.properties) {
    const key = p.key && !p.computed ? (p.key.name ?? p.key.value) : undefined;
    if (key !== undefined) out[key] = p.type === 'ObjectProperty' ? keysOf(p.value) : 1;
  }
  return out;
}

test('every `static config` an example shows has only keys the engine reads', { skip }, () => {
  const unknown = [];
  let shown = 0;
  for (const { where, ast } of pieces) {
    for (const node of nodesOf(ast, 'ClassProperty')) {
      if (!node.static || node.key.name !== 'config' || node.value?.type !== 'ObjectExpression') continue;
      shown++;
      for (const item of unknownConfigKeys(keysOf(node.value))) {
        unknown.push(`${where} config.${item.path}${item.nearest ? ` (did you mean ${item.nearest}?)` : ''}`);
      }
    }
  }
  assert.ok(shown > 10, `${shown} configs shown`);
  assert.deepEqual(unknown, []);
});
