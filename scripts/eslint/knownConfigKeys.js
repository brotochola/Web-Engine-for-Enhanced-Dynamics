/**
 * weed/known-config-keys: every key of a scene config section the engine reads (or writes) is a key of the schema in
 * src/util/configKeys.js (DX-GUARDS C1, a misspelt config key named at load). A key the source reads and the schema
 * does not know would be named to every game that sets it, as a key that does nothing.
 *
 * A config is what `config`, `sceneConfig` or `_config` names (a variable, or a property: `this.config`, `data.config`).
 * From there the rule follows the schema down `config.physics.liquidFun.maxCount`, optional chains, string keys, a
 * section held in a variable (`const phys = config.physics || {}; phys.gravity`, `const { sun } = config.lighting`) and
 * destructuring (`const { gravity } = config.physics`). A name the game chooses (a layer, an audio channel) is any key,
 * and the keys under it are checked against its node; a node the schema leaves to the game (ANY) is not checked, nor are
 * top-level keys (a scene may carry its own data there).
 */
import { ANY, NAMED, SCENE_CONFIG_SCHEMA } from '../../src/util/configKeys.js';

const ROOT_NAMES = new Set(['config', 'sceneConfig', '_config']);
const ROOT = { root: true, node: SCENE_CONFIG_SCHEMA, path: '' };

/** A schema node whose keys are checked: a section (an object); not a value (true) nor the game's (ANY). */
const isSection = (v) => v !== null && typeof v === 'object' && v !== ANY;

/** A member's key: its name, or a computed string literal; null when computed from anything else. */
function memberKey(member) {
  if (!member.computed) return member.property.type === 'Identifier' ? member.property.name : null;
  return member.property.type === 'Literal' && typeof member.property.value === 'string' ? member.property.value : null;
}

/** A destructuring property's key, as memberKey. */
function propertyKey(property) {
  if (!property.computed) return property.key.type === 'Identifier' ? property.key.name : property.key.type === 'Literal' ? String(property.key.value) : null;
  return property.key.type === 'Literal' && typeof property.key.value === 'string' ? property.key.value : null;
}

/**
 * The node below `ref` at `key` (null `key`: a computed one), when it is a section; null otherwise. `unknown` is set
 * when the key is not in a node that names its keys.
 */
function childOf(ref, key) {
  const { node } = ref;
  if (ref.root) {
    const section = key !== null && Object.hasOwn(node, key) ? node[key] : undefined;
    return isSection(section) ? { node: section, path: key } : null;
  }
  if (key !== null && Object.hasOwn(node, key)) return isSection(node[key]) ? { node: node[key], path: `${ref.path}.${key}` } : null;
  if (Object.hasOwn(node, NAMED)) return { node: node[NAMED], path: `${ref.path}.${key ?? '[…]'}` };
  return key === null ? null : { unknown: true };
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'every config.<section>.<key> the engine reads is a key of src/util/configKeys.js (DX-GUARDS C1)' },
    schema: [],
    messages: {
      unknown: 'config.{{path}} is not a key of the scene config (src/util/configKeys.js): add it there, or give it a default in configDefaults.js.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const variables = new Map();

    const findVariable = (identifier) => {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const v = scope.set.get(identifier.name);
        if (v) return v;
      }
      return null;
    };

    /** The node a destructuring pattern binds `target` to, from `ref`. */
    const followPattern = (pattern, target, ref) => {
      if (pattern.type === 'AssignmentPattern') return followPattern(pattern.left, target, ref);
      if (pattern === target) return ref;
      if (pattern.type !== 'ObjectPattern') return null;
      for (const property of pattern.properties) {
        if (property.type !== 'Property') continue;
        const child = childOf(ref, propertyKey(property));
        if (!child || child.unknown) continue;
        const found = followPattern(property.value, target, child);
        if (found) return found;
      }
      return null;
    };

    /** The config node an expression holds: ROOT, a section { node, path }, or null. */
    const resolve = (expr) => {
      switch (expr.type) {
        case 'ChainExpression':
          return resolve(expr.expression);
        case 'LogicalExpression':
          return expr.operator === '||' || expr.operator === '??' ? resolve(expr.left) : null;
        case 'Identifier': {
          if (ROOT_NAMES.has(expr.name)) return ROOT;
          const variable = findVariable(expr);
          if (!variable || variable.defs.length !== 1) return null;
          if (variables.has(variable)) return variables.get(variable);
          variables.set(variable, null);
          const def = variable.defs[0];
          let ref = null;
          if (def.type === 'Variable' && def.node.init) {
            const base = resolve(def.node.init);
            if (base) ref = followPattern(def.node.id, def.name, base);
          }
          variables.set(variable, ref);
          return ref;
        }
        case 'MemberExpression': {
          const key = memberKey(expr);
          if (!expr.computed && ROOT_NAMES.has(key)) return ROOT;
          const parent = resolve(expr.object);
          if (!parent) return null;
          const child = childOf(parent, key);
          return child && !child.unknown ? child : null;
        }
        default:
          return null;
      }
    };

    const check = (reportNode, parent, key) => {
      if (key === null || parent.root) return;
      if (childOf(parent, key)?.unknown) context.report({ node: reportNode, messageId: 'unknown', data: { path: `${parent.path}.${key}` } });
    };

    const checkPattern = (pattern, ref) => {
      if (pattern.type === 'AssignmentPattern') return checkPattern(pattern.left, ref);
      if (pattern.type !== 'ObjectPattern') return;
      for (const property of pattern.properties) {
        if (property.type !== 'Property') continue;
        const key = propertyKey(property);
        check(property.key, ref, key);
        const child = childOf(ref, key);
        if (child && !child.unknown) checkPattern(property.value, child);
      }
    };

    return {
      MemberExpression(node) {
        const key = memberKey(node);
        if (key === null || (!node.computed && ROOT_NAMES.has(key))) return;
        const parent = resolve(node.object);
        if (parent) check(node.property, parent, key);
      },
      VariableDeclarator(node) {
        if (node.id.type !== 'ObjectPattern' || !node.init) return;
        const ref = resolve(node.init);
        if (ref) checkPattern(node.id, ref);
      },
    };
  },
};
