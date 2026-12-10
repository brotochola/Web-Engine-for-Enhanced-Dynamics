/**
 * The `js` examples of the guide's pages and the README: where they are and how they read, for
 * scripts/checkGuideExamples.mjs (types) and tests/node/guideExamples.test.js (syntax, imports, config keys).
 *
 * An example is a fragment more often than a program: a class's members, an object's entries, statements that use `this`.
 * So an example is read in the first form that parses: a module, a class body, an object's entries. One that mixes
 * forms (a class's members, then statements), or whose statements use `this` beside other code, is read piece by piece,
 * a piece ending at a blank line.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** `open` and `close` make the form a program: the code starts on the line after `open`. */
const FORMS = [
  { form: 'module', open: '', close: '' },
  { form: 'class', open: 'class X {', close: '}' },
  { form: 'object', open: '({', close: '})' },
];

export const guideFiles = (root) => [
  ...fs.readdirSync(path.join(root, 'docs/guide')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/guide/${f}`),
  'README.md',
];

/** @babel/parser's `parse`; null where the package is not installed (a worktree without node_modules). */
export function loadParser() {
  try {
    return createRequire(import.meta.url)('@babel/parser').parse;
  } catch {
    return null;
  }
}

/** The nodes of a syntax tree, depth first, as `visit(node)`; a visit that returns false skips the node's children. */
export function walk(node, visit) {
  if (!node || typeof node.type !== 'string' || visit(node) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'extra') continue;
    const child = node[key];
    if (Array.isArray(child)) for (const c of child) walk(c, visit);
    else if (child && typeof child === 'object') walk(child, visit);
  }
}

/** True when the program uses `this` outside any function or class: statements lifted from a method. */
export function usesTopLevelThis(ast) {
  let found = false;
  walk(ast, (node) => {
    if (node.type === 'ThisExpression') found = true;
    return !/^(Class|FunctionDeclaration|FunctionExpression|ObjectMethod)/.test(node.type);
  });
  return found;
}

/** A fragment's "and so on", `{ ... }` or `, ...)`, is not JavaScript: take it out, keeping the line. */
const elide = (line) => line.replace(/\{\s*\.\.\.\s*\}/g, '{}').replace(/,?\s*\.\.\.\s*(?=[)\]}])/g, '');

/** The first form `code` parses in: `{ form, open, close, ast }`, or `{ error }` with the message of the first. */
function readAs(parse, code) {
  let error = null;
  for (const f of FORMS) {
    try {
      const text = f.open ? `${f.open}\n${code}\n${f.close}` : code;
      const ast = parse(text, { sourceType: 'module', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
      return { ...f, ast };
    } catch (e) {
      error ??= `${e.message}`;
    }
  }
  return { error };
}

/** Blank-line-separated runs of `lines` as [first, last) index pairs. */
function runs(lines) {
  const out = [];
  for (let i = 0; i < lines.length; ) {
    if (!lines[i].trim()) { i++; continue; }
    let j = i;
    while (j < lines.length && lines[j].trim()) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

/** The pieces `lines` (an example's) reads as; `unread` has the pieces that parse in no form. */
function readPieces(parse, lines, firstLine) {
  const rs = runs(lines);
  const whole = readAs(parse, lines.join('\n'));
  const lone = !whole.error && !(whole.form === 'module' && usesTopLevelThis(whole.ast) && rs.length > 1);
  if (lone) return { pieces: [{ line: firstLine, code: lines.join('\n'), ...whole }], unread: [] };
  const pieces = [];
  const unread = [];
  for (let a = 0; a < rs.length; ) {
    // The shortest stretch of runs from `a` that parses: a blank line inside a class does not end it.
    let b = a;
    let got = { error: 'unread' };
    while (b < rs.length && got.error) got = readAs(parse, lines.slice(rs[a][0], rs[b++][1]).join('\n'));
    if (got.error) {
      unread.push({ line: firstLine + rs[a][0], error: got.error });
      a++;
    } else {
      pieces.push({ line: firstLine + rs[a][0], code: lines.slice(rs[a][0], rs[b - 1][1]).join('\n'), ...got });
      a = b;
    }
  }
  return { pieces, unread };
}

/**
 * Every ```js / ```javascript / ```mjs block of the guide's pages and the README, read: `{ file, line, pieces, unread }`
 * (`line`: the first line of code; each piece has `line`, `code`, `form`, `open`, `close`, `ast`).
 */
export function guideExamples(root, parse) {
  const out = [];
  for (const file of guideFiles(root)) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const fence = /^(\s*)```(?:js|javascript|mjs)\s*$/.exec(lines[i]);
      if (!fence) continue;
      let end = i + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      const body = lines.slice(i + 1, end).map((l) => elide(l.startsWith(fence[1]) ? l.slice(fence[1].length) : l));
      out.push({ file, line: i + 2, ...readPieces(parse, body, i + 2) });
      i = end;
    }
  }
  return out;
}
