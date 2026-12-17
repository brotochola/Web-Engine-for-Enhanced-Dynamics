/**
 * weed/safe-import-alias: a module-level copy of an import (`const Grid = GridImport;`, `const F = FRAME_FLAGS;`) is
 * safe. Hot modules copy imports into module consts because TurboFan folds a module const, and the typed arrays its
 * class holds, but reads an import's cell at run time (HOW_WE_MEASURE, "Imports in hot code"). The copy runs when its
 * module evaluates, so it holds only when:
 * - the module it is imported from is not in this module's import cycle (it cannot import this module back): in a cycle
 *   the copy may run before that module has evaluated, and throw;
 * - the binding is not a `let` or a `var` where it is declared (re-exports followed): the copy would keep its first value.
 *
 * A copy is a top-level declaration whose initializer is a binding imported by name or as default from a relative module.
 */
import path from 'node:path';

import { importsReach, parseModule, pathKey, resolveRelative } from './modules.js';

/** The identifiers a declaration's pattern binds. */
function* boundNames(pattern) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') yield pattern.name;
  else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) yield* boundNames(p.type === 'RestElement' ? p.argument : p.value);
  else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) yield* boundNames(e);
  else if (pattern.type === 'AssignmentPattern') yield* boundNames(pattern.left);
  else if (pattern.type === 'RestElement') yield* boundNames(pattern.argument);
}

/** How module `file` declares its top-level `local`: 'const', 'let', 'var', 'function', 'class', or a further import. */
function localDeclaration(ast, file, local) {
  for (const statement of ast.body) {
    const node = statement.type === 'ExportNamedDeclaration' && statement.declaration ? statement.declaration : statement;
    if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations) for (const name of boundNames(d.id)) if (name === local) return { kind: node.kind };
    } else if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id?.name === local) {
      return { kind: node.type === 'FunctionDeclaration' ? 'function' : 'class' };
    } else if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers) {
        if (spec.local.name !== local) continue;
        if (spec.type === 'ImportNamespaceSpecifier') return { kind: 'namespace' };
        const dep = resolveRelative(file, node.source.value);
        return dep ? { dep, name: spec.type === 'ImportDefaultSpecifier' ? 'default' : spec.imported.name } : null;
      }
    }
  }
  return null;
}

/**
 * How the binding module `file` exports as `name` is declared, re-exports followed: { kind, file } or null when it
 * cannot be read (a package, a name not found).
 */
function exportedDeclaration(file, name, depth = 0) {
  const ast = depth > 16 ? null : parseModule(file);
  if (!ast) return null;
  const follow = (found) => {
    if (!found) return null;
    if (found.kind) return { kind: found.kind, file };
    return exportedDeclaration(found.dep, found.name, depth + 1);
  };
  const stars = [];
  for (const statement of ast.body) {
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default') return { kind: 'const', file };
    if (statement.type === 'ExportAllDeclaration') {
      const dep = resolveRelative(file, statement.source.value);
      if (statement.exported) {
        if ((statement.exported.name ?? statement.exported.value) === name) return { kind: 'namespace', file };
      } else if (dep) stars.push(dep);
      continue;
    }
    if (statement.type !== 'ExportNamedDeclaration') continue;
    if (statement.declaration) {
      const d = statement.declaration;
      const names = d.type === 'VariableDeclaration' ? d.declarations.flatMap((v) => [...boundNames(v.id)]) : [d.id?.name];
      if (names.includes(name)) return follow(localDeclaration(ast, file, name));
      continue;
    }
    for (const spec of statement.specifiers) {
      if ((spec.exported.name ?? spec.exported.value) !== name) continue;
      const local = spec.local.name ?? spec.local.value;
      if (statement.source) {
        const dep = resolveRelative(file, statement.source.value);
        return dep ? exportedDeclaration(dep, local, depth + 1) : null;
      }
      return follow(localDeclaration(ast, file, local));
    }
  }
  if (name === 'default') return null;
  for (const dep of stars) {
    const found = exportedDeclaration(dep, name, depth + 1);
    if (found) return found;
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'a module-level copy of an import comes from outside the import cycle and copies no let' },
    schema: [],
    messages: {
      cycle:
        '`{{name}}` copies `{{local}}` when this module evaluates, but {{dep}} imports this module back (an import cycle): the copy may run before {{dep}} has evaluated, and throw. Read the import where it is used, or break the cycle.',
      mutable: '`{{name}}` copies `{{local}}`, which {{where}} declares with `{{kind}}`: the copy would keep its first value.',
    },
  },
  create(context) {
    return {
      Program(program) {
        const file = context.physicalFilename;
        const rel = (f) => path.relative(context.cwd, f).replace(/\\/g, '/');
        const imports = new Map();
        for (const statement of program.body) {
          if (statement.type !== 'ImportDeclaration') continue;
          const dep = resolveRelative(file, statement.source.value);
          if (!dep) continue;
          for (const spec of statement.specifiers) {
            if (spec.type === 'ImportNamespaceSpecifier') continue;
            imports.set(spec.local.name, { dep, name: spec.type === 'ImportDefaultSpecifier' ? 'default' : spec.imported.name ?? spec.imported.value });
          }
        }
        if (!imports.size) return;
        const cycles = new Map();
        const inCycle = (dep) => {
          const key = pathKey(dep);
          if (!cycles.has(key)) cycles.set(key, importsReach(dep, file));
          return cycles.get(key);
        };
        for (const statement of program.body) {
          const node = statement.type === 'ExportNamedDeclaration' && statement.declaration ? statement.declaration : statement;
          if (node.type !== 'VariableDeclaration') continue;
          for (const d of node.declarations) {
            if (d.id.type !== 'Identifier' || d.init?.type !== 'Identifier') continue;
            const from = imports.get(d.init.name);
            if (!from) continue;
            const data = { name: d.id.name, local: d.init.name, dep: rel(from.dep) };
            if (inCycle(from.dep)) context.report({ node: d, messageId: 'cycle', data });
            const declared = exportedDeclaration(from.dep, from.name);
            if (declared && (declared.kind === 'let' || declared.kind === 'var')) {
              context.report({ node: d, messageId: 'mutable', data: { ...data, where: rel(declared.file), kind: declared.kind } });
            }
          }
        }
      },
    };
  },
};
