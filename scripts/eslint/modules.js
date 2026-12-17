/**
 * Other modules' syntax trees, for the rules that look past the file they lint (a superclass's fields, where an imported
 * binding is declared, the import graph). Each file is parsed once and parsed again when it changes on disk, so an editor's
 * long-lived ESLint sees an edit to a module the linted one imports.
 */
import fs from 'node:fs';
import path from 'node:path';

import * as espree from 'espree';

const parsed = new Map();

/** A module's AST (null when it cannot be read or parsed). */
export function parseModule(file) {
  let mtime;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const hit = parsed.get(file);
  if (hit && hit.mtime === mtime) return hit.ast;
  let ast = null;
  try {
    ast = espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    ast = null;
  }
  parsed.set(file, { mtime, ast });
  return ast;
}

/** The file a relative specifier names from `file`; null for a package or a URL. */
export function resolveRelative(file, specifier) {
  const source = String(specifier);
  if (!source.startsWith('./') && !source.startsWith('../')) return null;
  return path.resolve(path.dirname(file), source);
}

/**
 * The modules `ast` (the module at `file`) imports statically, by relative path: imports, bare imports and re-exports,
 * every edge that orders evaluation. A dynamic `import()` is not one.
 */
export function staticImports(ast, file) {
  const out = [];
  for (const statement of ast.body) {
    if (statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration' && statement.type !== 'ExportAllDeclaration') continue;
    if (!statement.source) continue;
    const dep = resolveRelative(file, statement.source.value);
    if (dep) out.push(dep);
  }
  return out;
}

/** A path as a key: Windows paths compare without case (ESLint may hand a file over as `d:\…` or `D:\…`). */
export const pathKey = process.platform === 'win32' ? (file) => path.resolve(file).toLowerCase() : (file) => path.resolve(file);

/** Whether `target` is reachable from `from` through static relative imports (`from` itself counts). */
export function importsReach(from, target) {
  const goal = pathKey(target);
  const seen = new Set([pathKey(from)]);
  const stack = [from];
  while (stack.length) {
    const file = stack.pop();
    if (pathKey(file) === goal) return true;
    const ast = parseModule(file);
    if (!ast) continue;
    for (const dep of staticImports(ast, file)) {
      const key = pathKey(dep);
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(dep);
    }
  }
  return false;
}
