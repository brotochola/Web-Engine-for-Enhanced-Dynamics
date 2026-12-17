/**
 * weed/hoisted-loop-reads: the loops of the methods it is given read their columns from locals (H-19, the collect hoist
 * of the Math-allocation audit). Inside a loop of such a method, nothing reads:
 * - `this.x` when the loop does not write `this.x` (a call `this.m()` is a method, not a field);
 * - `X.y` for an `X` declared or imported at the module's top (a component's static column, `SpriteRenderer.boundsHalfW`;
 *   a call `X.m()` is left alone);
 * - through an optional chain (`?.`): a test per element, of what does not change in the loop.
 * They are read into consts before the loop. A configured method that is missing, or has no loop, is reported, so a
 * rename does not leave the rule guarding nothing.
 *
 * Options: { methods: { [className]: string[] } }.
 */
const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);
const OWN_THIS = new Set(['FunctionExpression', 'FunctionDeclaration', 'ClassDeclaration', 'ClassExpression']);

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

/** A member's key: its name, or a computed string literal; null otherwise. */
function memberName(member) {
  if (!member.computed) return member.property.type === 'PrivateIdentifier' ? `#${member.property.name}` : member.property.name;
  return member.property.type === 'Literal' ? String(member.property.value) : null;
}

/** `this.x` → 'x'; anything else null. */
const thisField = (node) => (node?.type === 'MemberExpression' && node.object.type === 'ThisExpression' ? memberName(node) : null);

/** The loops of a function body that no other loop holds (a nested function's own loops are not this method's). */
function outermostLoops(node, out = []) {
  if (LOOPS.has(node.type)) {
    out.push(node);
    return out;
  }
  for (const child of children(node)) if (!OWN_THIS.has(child.type) && child.type !== 'ArrowFunctionExpression') outermostLoops(child, out);
  return out;
}

/** Visits a subtree with `this` the method's (arrow functions entered, functions and classes of their own not). */
function walk(node, visit) {
  visit(node);
  for (const child of children(node)) if (!OWN_THIS.has(child.type)) walk(child, visit);
}

/** Visits what a loop runs on every pass: not a `for`'s init, nor what a `for…of` or `for…in` walks over. */
function walkLoop(loop, visit) {
  const parts = loop.type === 'ForStatement' ? [loop.test, loop.update, loop.body] : loop.type === 'ForInStatement' || loop.type === 'ForOfStatement' ? [loop.body] : [loop.test, loop.body];
  for (const part of parts) if (part) walk(part, visit);
}

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'the loops of the configured methods read fields, static columns and optional chains from locals (H-19)' },
    schema: [
      {
        type: 'object',
        properties: { methods: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } },
        additionalProperties: false,
      },
    ],
    messages: {
      field: '`this.{{name}}` is read in a loop of {{method}}() that does not write it: read it into a const before the loop (H-19).',
      column: '`{{object}}.{{name}}` is read in a loop of {{method}}(): read it into a const before the loop (H-19).',
      optional: 'An optional chain (`?.`) in a loop of {{method}}(): test once, before the loop (H-19).',
      missing: '{{className}} has no method {{method}}, which eslint.config.js names for weed/hoisted-loop-reads.',
      noLoop: '{{className}}.{{method}}() has no loop for weed/hoisted-loop-reads to guard (eslint.config.js).',
    },
  },
  create(context) {
    const methods = context.options[0]?.methods ?? {};
    const { sourceCode } = context;

    /** Whether `identifier` names a binding at the module's top (an import, a class, a const). */
    const moduleBinding = (identifier) => {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const v = scope.set.get(identifier.name);
        if (v) return v.scope.type === 'module' && v.defs.length > 0;
      }
      return false;
    };

    const checkLoop = (loop, method) => {
      const written = new Set();
      walkLoop(loop, (node) => {
        const target = node.type === 'AssignmentExpression' ? node.left : node.type === 'UpdateExpression' ? node.argument : null;
        const name = thisField(target);
        if (name !== null) written.add(name);
      });
      walkLoop(loop, (node) => {
        if ((node.type === 'MemberExpression' || node.type === 'CallExpression') && node.optional) {
          context.report({ node, messageId: 'optional', data: { method } });
        }
        if (node.type !== 'MemberExpression') return;
        const callee = node.parent?.type === 'CallExpression' && node.parent.callee === node;
        if (callee || node.computed) return;
        if (node.object.type === 'ThisExpression') {
          const name = memberName(node);
          if (!written.has(name)) context.report({ node, messageId: 'field', data: { name, method } });
        } else if (node.object.type === 'Identifier' && moduleBinding(node.object)) {
          context.report({ node, messageId: 'column', data: { object: node.object.name, name: memberName(node), method } });
        }
      });
    };

    const check = (classNode) => {
      const className = classNode.id?.name;
      const wanted = className && Object.hasOwn(methods, className) ? methods[className] : null;
      if (!wanted) return;
      for (const method of wanted) {
        const member = classNode.body.body.find((m) => m.type === 'MethodDefinition' && !m.computed && m.key.name === method);
        if (!member) {
          context.report({ node: classNode.id, messageId: 'missing', data: { className, method } });
          continue;
        }
        const loops = outermostLoops(member.value.body);
        if (!loops.length) context.report({ node: member.key, messageId: 'noLoop', data: { className, method } });
        for (const loop of loops) checkLoop(loop, method);
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};
