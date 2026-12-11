// Every binding that crosses a file of an ES module build, read through a local const (DX-ESBUILD, EB-0).
//
// V8 keeps an imported or exported binding in a cell, and TurboFan loads that cell at each read, also inside the file
// that exports it: `Transform.x[i]` then checks the class's map and loads the array, its address and its length, where a
// local binding has all of them folded into the code. So `import { a } …` becomes `import { a as a$i } …; const a = a$i`,
// and `export { a }` becomes `const a$e = a; export { a$e as a }`. A binding assigned after its declaration keeps its
// cell: its readers need the new value.

import { createRequire } from 'node:module';
import path from 'node:path';

const { parseSync, traverse } = createRequire(import.meta.url)('@babel/core');

function programOf(code) {
  const ast = parseSync(code, { sourceType: 'module', configFile: false, babelrc: false });
  let scope;
  traverse(ast, { Program(p) { scope = p.scope; p.stop(); } });
  return { body: ast.program.body, scope };
}

/**
 * @param {Record<string, string>} files the build's files by name, importing each other by './name' (esbuild's chunks:
 *   no two import each other, or a const would be read before it is set)
 * @returns {Record<string, string>} the same files, aliased
 */
export function aliasModuleBindings(files) {
  const modules = Object.entries(files).map(([name, code]) => ({ name, code, ...programOf(code) }));
  const fixed = (scope, name) => scope.bindings[name]?.constantViolations.length === 0;
  const ownExports = (body) => body.filter((s) => s.type === 'ExportNamedDeclaration' && !s.source).flatMap((s) => s.specifiers);
  const live = new Set(); // 'file:export' of what is assigned later
  for (const m of modules) for (const e of ownExports(m.body)) if (!fixed(m.scope, e.local.name)) live.add(`${m.name}:${e.exported.name}`);

  const out = {};
  for (const { name, code, body, scope } of modules) {
    const edits = []; // [start, end, text]
    const imports = body.filter((s) => s.type === 'ImportDeclaration');
    const locals = [];
    for (const s of imports) for (const e of s.specifiers) {
      if (e.type !== 'ImportSpecifier' || live.has(`${path.posix.basename(s.source.value)}:${e.imported.name}`)) continue;
      edits.push([e.start, e.end, `${e.imported.name} as ${e.local.name}$i`]);
      locals.push(`${e.local.name}=${e.local.name}$i`);
    }
    if (locals.length) edits.push([imports.at(-1).end, imports.at(-1).end, `;const ${locals.join(',')};`]);
    const exported = [];
    for (const e of ownExports(body)) {
      if (!fixed(scope, e.local.name) || scope.bindings[e.local.name].kind === 'module') continue;
      edits.push([e.start, e.end, `${e.local.name}$e as ${e.exported.name}`]);
      if (!exported.includes(`${e.local.name}$e=${e.local.name}`)) exported.push(`${e.local.name}$e=${e.local.name}`);
    }
    if (exported.length) edits.push([code.length, code.length, `\n;const ${exported.join(',')};`]);
    out[name] = edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]).reduce((text, [a, b, t]) => text.slice(0, a) + t + text.slice(b), code);
  }
  return out;
}
