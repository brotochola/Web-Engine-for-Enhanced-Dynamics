/**
 * Functions of src/box2d/weedjsPost.js run as shipped. The file is the physics worker's classic glue, one closure over
 * Box2D's module that a Node test cannot instantiate whole; this takes each named function's source (braces matched)
 * and evaluates it in a scope whose free names (the closure's other functions and its state) are `env`'s properties, so
 * an assignment to a closure variable lands on env. With `calls`, a free name that is in neither env nor the global
 * scope is a stand-in that pushes its name onto `calls` and returns 0 (the closure's other steps, in their order).
 */
import { readFileSync } from 'node:fs';

const POST = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');

/** The source of `function <name>(...) { ... }`, its braces matched past strings, templates and comments. */
function functionSource(name) {
  const start = POST.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`weedjsPost.js has no function ${name}`);
  // Each entry: the brace depth at which a template literal's ${ } closes back into the template.
  const templates = [];
  let depth = 0;
  let i = POST.indexOf('{', POST.indexOf(')', start));
  for (; i < POST.length; i++) {
    const c = POST[i];
    const next = POST[i + 1];
    if (c === '/' && next === '/') {
      i = POST.indexOf('\n', i);
    } else if (c === '/' && next === '*') {
      i = POST.indexOf('*/', i) + 1;
    } else if (c === "'" || c === '"') {
      for (i++; POST[i] !== c; i++) if (POST[i] === '\\') i++;
    } else if (c === '`' || (c === '}' && templates.at(-1) === depth)) {
      if (c === '}') templates.pop();
      // Inside a template: to its end, or into a ${ }.
      for (i++; POST[i] !== '`'; i++) {
        if (POST[i] === '\\') i++;
        else if (POST[i] === '$' && POST[i + 1] === '{') {
          templates.push(depth);
          i++;
          break;
        }
      }
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      return POST.slice(start, i + 1);
    }
  }
  throw new Error(`weedjsPost.js: function ${name} has no end`);
}

/**
 * @param {string[]} names the functions to take as shipped
 * @param {object} env the closure's other names
 * @param {string[]} [calls] where the stand-ins for the names env lacks record their calls
 * @returns {Record<string, Function>}
 */
export function weedjsPostFunctions(names, env, calls) {
  const scope = calls
    ? new Proxy(env, {
      has: (target, key) => key in target || (typeof key === 'string' && !(key in globalThis)),
      get: (target, key) => (key in target || typeof key !== 'string'
        ? target[key]
        : () => {
          calls.push(key);
          return 0;
        }),
    })
    : env;
  const body = names.map(functionSource).join('\n');
  // Sloppy mode, for `with`: the closure's free names resolve to env's.
  return new Function('scope', `with (scope) { return (function () {\n${body}\nreturn { ${names.join(', ')} };\n})(); }`)(scope);
}
