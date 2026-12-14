/**
 * weed/fields-in-constructor: a field that a method of a worker class or a per-frame object writes on a frame path
 * exists from the constructor (CLAUDE.md, "Engine code rules"; N-32 in ENGINE_CODE_RULES.md). A field first written
 * after the frame loop starts changes the object's hidden class, and V8 throws away every optimized method that checked
 * the old one: the first "render queue full" warning once deoptimized a pre-render method every frame for 8 s.
 *
 * Declared: what the constructor writes (and the methods it calls, before any function of its own), a class field, and
 * what the superclass declares (its file read when the class extends a relatively imported one). Methods that run before
 * the frame loop may write anything: the constructor, `initialize`, the methods named in `bootMethods`, and a method
 * whose only uses are calls made directly by one of those (initialize's steps). Every other method's write of
 * `this.x =` (also `||=`, `??=`, `&&=`) must hit a declared field, or one of the class's `bornInBoot` (a typed array
 * whose class is known only in initialize, E-71). A write by name (`this[key] =`) is out of sight: the class lists the
 * names it writes so in `writtenByName`, and each of those must be declared.
 *
 * Options: { bootMethods, bornInBoot, writtenByName }, each { [className]: string[] }.
 */
import fs from 'node:fs';
import path from 'node:path';

import * as espree from 'espree';

const ASSIGN_OPS = new Set(['=', '||=', '??=', '&&=']);

/** Every child node of `node` (the AST's own keys; `parent` left out). */
function* children(node) {
  for (const key of Object.keys(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v.type === 'string') yield v;
    } else if (value && typeof value.type === 'string') {
      yield value;
    }
  }
}

/** A member's name: `x` for `x`, `#x` for a private one, null when computed. */
function keyName(member) {
  if (member.computed) return null;
  if (member.key.type === 'Identifier') return member.key.name;
  if (member.key.type === 'PrivateIdentifier') return `#${member.key.name}`;
  if (member.key.type === 'Literal') return String(member.key.value);
  return null;
}

/** `this.x` → 'x' (`this.#x` → '#x'); anything else null. */
function thisMember(node) {
  if (node?.type !== 'MemberExpression' || node.object.type !== 'ThisExpression') return null;
  if (node.computed) return node.property.type === 'Literal' ? String(node.property.value) : undefined;
  return node.property.type === 'PrivateIdentifier' ? `#${node.property.name}` : node.property.name;
}

/**
 * What one method's body does with `this`: its writes, its writes by name, the methods it calls directly (not from a
 * function of its own) and the other uses of `this.m`. An arrow function shares the method's `this`; a function or a
 * class of its own does not, and is not entered.
 */
function scanMethod(fn) {
  const out = { writes: [], directWrites: new Set(), byName: [], directCalls: new Set(), otherUses: new Set() };
  const visit = (node, nested) => {
    if (node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
    if (node.type === 'ArrowFunctionExpression') nested = true;
    if (node.type === 'AssignmentExpression' && ASSIGN_OPS.has(node.operator)) {
      const name = thisMember(node.left);
      if (name === undefined) out.byName.push(node);
      else if (name !== null) {
        out.writes.push({ name, node, nested });
        if (!nested) out.directWrites.add(name);
      }
    }
    if (node.type === 'CallExpression' && !nested) {
      const name = thisMember(node.callee);
      if (name) {
        out.directCalls.add(name);
        for (const arg of node.arguments) visit(arg, nested);
        return;
      }
    }
    if (node.type === 'MemberExpression') {
      const name = thisMember(node);
      if (name) out.otherUses.add(name);
    }
    for (const child of children(node)) visit(child, nested);
  };
  if (fn.body) visit(fn.body, false);
  return out;
}

/**
 * A class body's instance methods by name, and its fields: the instance fields it declares and its accessors (a write
 * through a setter adds no field).
 */
function readClass(classNode) {
  const methods = new Map();
  const fields = new Set();
  for (const member of classNode.body.body) {
    if (member.static) continue;
    const name = keyName(member);
    if (name === null) continue;
    if (member.type === 'PropertyDefinition') fields.add(name);
    else if (member.kind === 'get' || member.kind === 'set') {
      // Its body is a frame path like any method's, under a name no call reaches.
      fields.add(name);
      methods.set(`${member.kind} ${name}`, { member, scan: scanMethod(member.value) });
    } else if (member.type === 'MethodDefinition') methods.set(name, { member, scan: scanMethod(member.value) });
  }
  return { methods, fields };
}

/** The fields the constructor writes, also through the methods it calls before any function of its own. */
function constructorFields({ methods, fields }) {
  const declared = new Set(fields);
  const ctor = methods.get('constructor');
  if (!ctor) return declared;
  const seen = new Set(['constructor']);
  const queue = [ctor];
  while (queue.length) {
    const { scan } = queue.pop();
    for (const name of scan.directWrites) declared.add(name);
    for (const call of scan.directCalls) {
      if (seen.has(call) || !methods.has(call)) continue;
      seen.add(call);
      queue.push(methods.get(call));
    }
  }
  return declared;
}

const parsedFiles = new Map();

/** A module's AST, parsed once per lint run (null when it cannot be read). */
function parseFile(file) {
  if (!parsedFiles.has(file)) {
    let ast = null;
    try {
      ast = espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      ast = null;
    }
    parsedFiles.set(file, ast);
  }
  return parsedFiles.get(file);
}

/** The class `name` declared at the top of a module (exported or not). */
function findClass(ast, name) {
  for (const statement of ast.body) {
    const node = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement;
    if (node?.type === 'ClassDeclaration' && node.id?.name === name) return node;
  }
  return null;
}

/**
 * The fields a superclass declares (with its own superclasses'), found through the module's imports, or the class
 * declared in the same module; null when it cannot be read (a package, a call, a name not found).
 */
function superclassFields(ast, file, superClass, depth = 0) {
  if (!superClass || depth > 8) return new Set();
  if (superClass.type !== 'Identifier') return null;
  let target = null;
  let targetFile = file;
  let targetAst = ast;
  for (const statement of ast.body) {
    if (statement.type !== 'ImportDeclaration') continue;
    for (const spec of statement.specifiers) {
      if (spec.local.name !== superClass.name) continue;
      const source = String(statement.source.value);
      if (!source.startsWith('.') || spec.type !== 'ImportSpecifier') return null;
      targetFile = path.resolve(path.dirname(file), source);
      targetAst = parseFile(targetFile);
      if (!targetAst) return null;
      target = findClass(targetAst, spec.imported.name);
    }
  }
  if (!target && targetAst === ast) target = findClass(ast, superClass.name);
  if (!target) return null;
  const inherited = superclassFields(targetAst, targetFile, target.superClass, depth + 1);
  if (inherited === null) return null;
  return new Set([...inherited, ...constructorFields(readClass(target))]);
}

/** Methods that run before the frame loop: the named ones, and those only ever called directly by one of them. */
function bootMethods(methods, named) {
  const boot = new Set(['constructor', 'initialize', ...named]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name] of methods) {
      if (boot.has(name)) continue;
      let calls = 0;
      let elsewhere = false;
      for (const [caller, { scan }] of methods) {
        if (scan.directCalls.has(name)) {
          if (boot.has(caller)) calls++;
          else elsewhere = true;
        }
        if (scan.otherUses.has(name)) elsewhere = true;
      }
      if (calls > 0 && !elsewhere) {
        boot.add(name);
        grew = true;
      }
    }
  }
  return boot;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'a field a frame path writes is declared in the constructor (CLAUDE.md, N-32)' },
    schema: [
      {
        type: 'object',
        properties: {
          bootMethods: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
          bornInBoot: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
          writtenByName: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      undeclared: '`this.{{name}}` is written in {{method}}(), a frame path, but the constructor does not declare it: declare it there with its final type (CLAUDE.md).',
      byName: 'A field written by name (`this[…] =`) in {{method}}() is out of this rule\'s sight: list its names in writtenByName for {{className}} (eslint.config.js).',
      byNameUndeclared: '{{className}} writes `this.{{name}}` by name, and the constructor does not declare it.',
    },
  },
  create(context) {
    const options = context.options[0] || {};
    const listed = (key, className) => (options[key] && options[key][className]) || [];
    const check = (classNode) => {
      const className = classNode.id?.name ?? '(anonymous class)';
      const info = readClass(classNode);
      const inherited = superclassFields(context.sourceCode.ast, context.physicalFilename, classNode.superClass);
      // A superclass out of reach: what it declares is unknown, so nothing can be said.
      if (inherited === null) return;
      const declared = new Set([...inherited, ...constructorFields(info), ...listed('bornInBoot', className)]);
      const boot = bootMethods(info.methods, listed('bootMethods', className));
      const byName = listed('writtenByName', className);
      for (const name of byName) {
        if (!declared.has(name)) context.report({ node: classNode.id ?? classNode, messageId: 'byNameUndeclared', data: { className, name } });
      }
      for (const [method, { scan }] of info.methods) {
        if (boot.has(method)) continue;
        for (const write of scan.writes) {
          if (!declared.has(write.name)) context.report({ node: write.node.left, messageId: 'undeclared', data: { name: write.name, method } });
        }
        if (!byName.length) {
          for (const node of scan.byName) context.report({ node: node.left, messageId: 'byName', data: { method, className } });
        }
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};
