// N-699: a WebGL program's functions in WGSL, so a test runs the GLSL twin's arithmetic on the CPU through wgslRun.mjs as
// it runs the WGSL program's, instead of matching its lines; or the whole program, its main through an entry of its own
// (glslProgramWgsl, runGlsl). It reads what the engine's shaders are written with: scalar, vector, matrix and unsigned
// types, declarations with or without a value, constants, if and else with or without braces, a bare block, ternaries
// (WGSL's select: both sides are evaluated, so only pure ones), constructors and casts, clamp of a vector between scalar
// literals, mix by a bool vector and the relational functions (greaterThan, notEqual...), a vector's == and != (all, any),
// uintBitsToFloat and floatBitsToUint, unpackHalf2x16, inversesqrt, mod, texture, texelFetch, textureLod and textureSize (the test
// declares a function's texture, and for a sample its sampler, `<texture>Sampler`), a counted for loop with break and
// continue, discard, an out parameter (a private global the test reads after the call, `<function>_<parameter>`, which a
// call statement, or an if whose condition makes the call, assigns to its argument), and a function written on one line.
// Anything else (a while loop, an inout parameter, a struct) is not handled: a test passes its own WGSL for such a
// function (`given`), and a construct the reader does not know fails the run.

import { runWgsl, wgslEntry, wgslResources } from './wgslRun.mjs';

const SCALARS = { float: 'f32', int: 'i32', uint: 'u32', bool: 'bool' };
const VECTOR = /^(u|i|b)?vec([234])$/;
const MATRIX = /^mat([234])(?:x([234]))?$/;

/** A GLSL type's WGSL name. */
export function wgslType(glsl) {
  if (SCALARS[glsl]) return SCALARS[glsl];
  const m = MATRIX.exec(glsl);
  if (m) return `mat${m[1]}x${m[2] ?? m[1]}<f32>`;
  const v = VECTOR.exec(glsl);
  if (!v) throw new Error(`glslAsWgsl: no WGSL type for ${glsl}`);
  return `vec${v[2]}<${{ u: 'u32', i: 'i32', b: 'bool' }[v[1]] ?? 'f32'}>`;
}
const isType = (word) => word in SCALARS || VECTOR.test(word) || MATRIX.test(word);
const widthOf = (glsl) => (glsl in SCALARS ? 1 : Number(VECTOR.exec(glsl)[2]));

/** The text of GLSL function `name` (its header and body), or null. */
export function glslFunction(source, name) {
  const head = new RegExp(`(^|\\n)\\w+ ${name}\\([^)]*\\) \\{`).exec(source);
  if (!head) return null;
  const from = head.index + head[1].length;
  let depth = 0;
  for (let i = source.indexOf('{', from); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(from, i + 1);
  }
  throw new Error(`glslAsWgsl: ${name} has no end`);
}

/** The type a top-level declaration gives `name` (a global, an input or a uniform), or null. */
function globalType(source, name) {
  const m = new RegExp(`^(?:(?:uniform|in|flat in|out|flat out) )?(?:(?:highp|mediump|lowp) )?(\\w+) ${name};`, 'm').exec(source);
  return m && isType(m[1]) ? m[1] : null;
}

/** Where the bracket opened at `at` closes. */
function closing(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[') depth++;
    else if ((text[i] === ')' || text[i] === ']') && --depth === 0) return i;
  }
  throw new Error(`glslAsWgsl: no closing bracket in ${text}`);
}

/** `text` split at `sep` outside brackets. */
/** A top-level `const T a = x, b = y;` as one declaration a line (`const T a = x;`, `const T b = y;`). */
function oneConstALine(source) {
  return source.replace(/^const (\w+) (\w+ = [^;]*,[^;]*);/gm, (all, type, list) => splitTop(list, ',')
    .map((part) => `const ${type} ${part.trim()};`).join('\n'));
}

function splitTop(text, sep) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[') depth++;
    else if (text[i] === ')' || text[i] === ']') depth--;
    else if (depth === 0 && text[i] === sep) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts;
}

/** An expression's ternaries as WGSL selects (select(else, then, condition)), the innermost first. */
function selects(expr) {
  let s = '';
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === '(' || expr[i] === '[') {
      const j = closing(expr, i);
      s += expr[i] + splitTop(expr.slice(i + 1, j), ',').map(selects).join(',') + expr[j];
      i = j;
    } else s += expr[i];
  }
  const parts = splitTop(s, '?');
  if (parts.length === 1) return s;
  // a ? b : c ? d : e — the first condition, then the rest from its matching ':'.
  const rest = parts.slice(1).join('?');
  let nest = 0;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && ch === '?') nest++;
    else if (depth === 0 && ch === ':') {
      if (nest === 0) return `select(${selects(rest.slice(i + 1)).trim()}, ${selects(rest.slice(0, i)).trim()}, ${parts[0].trim()})`;
      nest--;
    }
  }
  throw new Error(`glslAsWgsl: a ternary with no ':' in ${expr}`);
}

/** The operands of a GLSL expression's top-level + - * / (one: none there). A sign after an operator or a bracket is no operator. */
function operands(e) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && '+-*/'.includes(c) && i > 0 && !/[-+*/(,e]$/.test(e.slice(0, i).trimEnd())) {
      parts.push(e.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(e.slice(from));
  return parts.map((p) => p.trim());
}

/** The width of a GLSL expression's value, for a bitcast: a swizzle's, a known name's, or weedClipTexel's (a uvec4); a
 * number's 1; an arithmetic expression's, its widest operand's. */
function valueWidth(expr, types) {
  const e = expr.trim();
  if (/^-?[\d.]+(?:e[-+]?\d+)?[uf]?$/.test(e)) return 1;
  const parts = operands(e);
  if (parts.length > 1) return Math.max(...parts.map((p) => valueWidth(p, types)));
  if (e.startsWith('(') && closing(e, 0) === e.length - 1) return valueWidth(e.slice(1, -1), types);
  const swizzle = /\.([xyzw]{1,4}|[rgba]{1,4})$/.exec(e);
  if (swizzle) return swizzle[1].length;
  if (types[e]) return widthOf(types[e]);
  const element = /^(\w+)\[[^\]]+\]$/.exec(e);
  if (element && VECTOR.test(types[element[1]] ?? '')) return 1;
  // A call's width only where the call is the whole expression (not `f(x).y & 4u`).
  const head = /^(\w+)\(/.exec(e);
  const call = head && closing(e, head[0].length - 1) === e.length - 1 ? head : null;
  if (call && types[`${call[1]}()`]) return widthOf(types[`${call[1]}()`]);
  if (call && isType(call[1])) return widthOf(call[1]);
  if (call && /^(texelFetch|texture|textureLod)$/.test(call[1])) return 4;
  throw new Error(`glslAsWgsl: no width for ${e}`);
}

const RELATIONAL = { lessThan: '<', lessThanEqual: '<=', greaterThan: '>', greaterThanEqual: '>=', equal: '==', notEqual: '!=' };
const RELATIONAL_CALL = /^(lessThanEqual|greaterThanEqual|lessThan|greaterThan|notEqual|equal|not)\(/;

/** Whether a GLSL expression's value is a vector (a constructor's, a known name's, a swizzle's of two or more). */
function isVector(expr, types) {
  const e = expr.trim().replace(/^-/, '');
  if (/^[ui]?vec[234]\(/.test(e)) return true;
  try {
    return valueWidth(e, types) > 1;
  } catch {
    return false;
  }
}

/** GLSL's == and != of two vectors (one bool) as WGSL's all(a == b) and any(a != b), in every bracket and term. */
function vectorCompares(expr, types) {
  let s = '';
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === '(' || expr[i] === '[') {
      const j = closing(expr, i);
      s += expr[i] + splitTop(expr.slice(i + 1, j), ',').map((x) => vectorCompares(x, types)).join(',') + expr[j];
      i = j;
    } else s += expr[i];
  }
  const terms = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(' || s[i] === '[') depth++;
    else if (s[i] === ')' || s[i] === ']') depth--;
    else if (depth === 0 && (s.startsWith('&&', i) || s.startsWith('||', i))) {
      terms.push(s.slice(from, i), s.slice(i, i + 2));
      from = i + 2;
      i++;
    }
  }
  terms.push(s.slice(from));
  return terms.map((term, k) => {
    if (k % 2) return term;
    depth = 0;
    for (let i = 0; i < term.length - 1; i++) {
      if (term[i] === '(' || term[i] === '[') depth++;
      else if (term[i] === ')' || term[i] === ']') depth--;
      else if (depth === 0 && (term.startsWith('==', i) || term.startsWith('!=', i)) && !/[<>=!]/.test(term[i - 1] ?? '')) {
        const [left, right] = [term.slice(0, i), term.slice(i + 2)];
        if (!isVector(left, types) && !isVector(right, types)) return term;
        const lead = /^\s*/.exec(term)[0];
        const tail = /\s*$/.exec(term)[0];
        const op = term.slice(i, i + 2);
        return `${lead}${op === '==' ? 'all' : 'any'}(${left.trim()} ${op} ${right.trim()})${tail}`;
      }
    }
    return term;
  }).join('');
}

/** One GLSL expression in WGSL. */
function expression(expr, types) {
  let e = selects(expr);
  for (const [fn, kind] of [['uintBitsToFloat', 'f32'], ['floatBitsToUint', 'u32'], ['intBitsToFloat', 'f32'], ['floatBitsToInt', 'i32']]) {
    for (let at = e.indexOf(`${fn}(`); at >= 0; at = e.indexOf(`${fn}(`)) {
      const open = at + fn.length;
      const end = closing(e, open);
      const arg = e.slice(open + 1, end);
      const n = valueWidth(arg, types);
      e = `${e.slice(0, at)}bitcast<${n === 1 ? kind : `vec${n}<${kind}>`}>(${arg})${e.slice(end + 1)}`;
    }
  }
  for (let at = e.search(/\bmod\(/); at >= 0; at = e.search(/\bmod\(/)) {
    const end = closing(e, at + 3);
    const [a, b] = splitTop(e.slice(at + 4, end), ',').map((x) => x.trim());
    e = `${e.slice(0, at)}((${a}) - (${b}) * floor((${a}) / (${b})))${e.slice(end + 1)}`;
  }
  // GLSL's clamp of a vector between two scalars: WGSL's takes three of one type, so the bounds become vectors.
  for (const at of [...e.matchAll(/\bclamp\(/g)].map((m) => m.index).reverse()) {
    const end = closing(e, at + 5);
    const args = splitTop(e.slice(at + 6, end), ',').map((x) => x.trim());
    let n = 1;
    try {
      n = valueWidth(args[0], types);
    } catch {
      n = 1;
    }
    if (args.length !== 3 || n === 1) continue;
    const scalar = (x) => {
      try {
        return valueWidth(x, types) === 1;
      } catch {
        return /^-?[\d.]+$/.test(x);
      }
    };
    const widen = (x) => (scalar(x) ? `vec${n}<f32>(${x})` : x);
    e = `${e.slice(0, at)}clamp(${args[0]}, ${widen(args[1])}, ${widen(args[2])})${e.slice(end + 1)}`;
  }
  // mix by a bool vector picks (WGSL's select); then the relational functions as operators.
  for (const at of [...e.matchAll(/\bmix\(/g)].map((m) => m.index).reverse()) {
    const end = closing(e, at + 3);
    const args = splitTop(e.slice(at + 4, end), ',').map((x) => x.trim());
    const pick = args[2] ?? '';
    if (!RELATIONAL_CALL.test(pick) && !/^bvec/.test(types[pick] ?? '')) continue;
    e = `${e.slice(0, at)}select(${args[0]}, ${args[1]}, ${pick})${e.slice(end + 1)}`;
  }
  for (const at of [...e.matchAll(/\b(lessThanEqual|greaterThanEqual|lessThan|greaterThan|notEqual|equal|not)\(/g)].map((m) => m.index).reverse()) {
    const name = /^\w+/.exec(e.slice(at))[0];
    const end = closing(e, at + name.length);
    const args = splitTop(e.slice(at + name.length + 1, end), ',').map((x) => x.trim());
    e = `${e.slice(0, at)}${name === 'not' ? `!(${args[0]})` : `(${args[0]} ${RELATIONAL[name]} ${args[1]})`}${e.slice(end + 1)}`;
  }
  // texture(): a 2D texture's sample (its bias, if given) with the test's sampler, `<texture>Sampler`; a 2D array's at layer z.
  for (const at of [...e.matchAll(/\btexture\((\w+), /g)].map((m) => m.index).reverse()) {
    const end = closing(e, at + 7);
    const [name, uv, bias] = splitTop(e.slice(at + 8, end), ',').map((x) => x.trim());
    const kind = types[name] ?? '';
    if (!/^[ui]?sampler2D(Array)?$/.test(kind)) continue;
    const where = kind.endsWith('Array') ? `(${uv}).xy, i32(round((${uv}).z))` : uv;
    const read = bias === undefined ? `textureSample(${name}, ${name}Sampler, ${where})` : `textureSampleBias(${name}, ${name}Sampler, ${where}, ${bias})`;
    e = `${e.slice(0, at)}${read}${e.slice(end + 1)}`;
  }
  // textureLod() of a 2D array: its layer apart, as texture()'s (a 2D texture's is the rename below).
  for (const at of [...e.matchAll(/\btextureLod\((\w+), /g)].map((m) => m.index).reverse()) {
    const end = closing(e, at + 10);
    const [name, uv, lod] = splitTop(e.slice(at + 11, end), ',').map((x) => x.trim());
    if (!/^[ui]?sampler2DArray$/.test(types[name] ?? '')) continue;
    e = `${e.slice(0, at)}textureSampleLevel(${name}, ${name}Sampler, (${uv}).xy, i32(round((${uv}).z)), ${lod})${e.slice(end + 1)}`;
  }
  e = vectorCompares(e, types);
  return e
    .replace(/\bmat([234])\(/g, 'mat$1x$1<f32>(')
    .replace(/\b(u|i|b)?vec([234])\(/g, (_, k, n) => `vec${n}<${{ u: 'u32', i: 'i32', b: 'bool' }[k] ?? 'f32'}>(`)
    .replace(/\bfloat\(/g, 'f32(')
    .replace(/\buint\(/g, 'u32(')
    .replace(/\bint\(/g, 'i32(')
    .replace(/\bunpackHalf2x16\(/g, 'unpack2x16float(')
    .replace(/\binversesqrt\(/g, 'inverseSqrt(')
    .replace(/\btexelFetch\(/g, 'textureLoad(')
    .replace(/\btextureLod\((\w+), /g, 'textureSampleLevel($1, $1Sampler, ')
    .replace(/\btextureSize\((\w+), ([^)]+)\)/g, 'vec2<i32>(textureDimensions($1, $2))');
}

/** One statement (no braces) in WGSL. */
function statement(text, types) {
  const s = text.trim();
  if (!s) return '';
  const branch = /^(else if|if) \(/.exec(s);
  if (branch) {
    const open = s.indexOf('(');
    const end = closing(s, open);
    const body = s.slice(end + 1).trim();
    const { before, condition } = outCalls(branch[1], s.slice(open + 1, end), types);
    return `${before}${branch[1]} (${expression(condition, types)}) { ${statement(body, types)} }`;
  }
  if (s.startsWith('else ')) return `else { ${statement(s.slice(5), types)} }`;
  if (s === 'return' || s === 'break' || s === 'continue' || s === 'discard') return `${s};`;
  if (/^[\w.[\]]+(\+\+|--)$/.test(s)) return `${s};`;
  const constant = /^const (\w+) (\w+) = ([\s\S]*)$/.exec(s);
  if (constant && isType(constant[1])) {
    types[constant[2]] = constant[1];
    return `let ${constant[2]}: ${wgslType(constant[1])} = ${expression(constant[3], types)};`;
  }
  const call = /^(\w+)\(/.exec(s);
  if (call && types[`${call[1]}()`] && closing(s, call[1].length) === s.length - 1) return callStatement(call[1], s.slice(call[1].length + 1, -1), types);
  const ret = /^return ([\s\S]*)$/.exec(s);
  if (ret) return `return ${expression(ret[1], types)};`;
  const decl = /^(\w+) (\w+)(?: = ([\s\S]*))?$/.exec(s);
  if (decl && isType(decl[1])) {
    types[decl[2]] = decl[1];
    return `var ${decl[2]}: ${wgslType(decl[1])}${decl[3] === undefined ? '' : ` = ${expression(decl[3], types)}`};`;
  }
  const assign = /^([\w.[\]]+) ([-+*/|&]?=) ([\s\S]*)$/.exec(s);
  if (assign) return `${assign[1]} ${assign[2]} ${expression(assign[3], types)};`;
  throw new Error(`glslAsWgsl: no WGSL for the statement ${s}`);
}

/**
 * An if's condition whose calls have out parameters: each such call made before the if (its value a let, its out arguments
 * assigned from their globals, as callStatement does) and read in the condition by its let. An else if cannot have one.
 * The call is made whatever an && or || before it decides (GLSL would skip it): the engine's conditions do not rely on that.
 */
function outCalls(kind, condition, types) {
  let before = '';
  let c = condition;
  for (const m of [...condition.matchAll(/\b(\w+)\(/g)].reverse()) {
    const outs = types[`${m[1]}(out)`] ?? [];
    if (!outs.length) continue;
    if (kind !== 'if') throw new Error(`glslAsWgsl: an else if calls ${m[1]}, which has an out parameter`);
    const end = closing(c, m.index + m[1].length);
    const args = splitTop(c.slice(m.index + m[1].length + 1, end), ',').map((x) => x.trim());
    const given = args.filter((_, i) => !outs.some(([at]) => at === i)).map((a) => expression(a, types));
    const name = `weedOut${types['#outCalls'] = (types['#outCalls'] ?? 0) + 1}`;
    types[name] = types[`${m[1]}()`];
    before += `let ${name} = ${m[1]}(${given.join(', ')}); ${outs.map(([at, global]) => `${args[at]} = ${global};`).join(' ')} `;
    c = `${c.slice(0, m.index)}${name}${c.slice(end + 1)}`;
  }
  return { before, condition: c };
}

/**
 * A call as a statement: a value it returns dropped (`_ =`), each out argument (dropped from the call, which writes the
 * parameter's global) assigned from its global after it.
 */
function callStatement(name, argText, types) {
  const args = argText.trim() ? splitTop(argText, ',').map((x) => x.trim()) : [];
  const outs = types[`${name}(out)`] ?? [];
  const given = args.filter((_, i) => !outs.some(([at]) => at === i)).map((a) => expression(a, types));
  const lines = [`${types[`${name}()`] === 'void' ? '' : '_ = '}${name}(${given.join(', ')});`];
  for (const [at, global] of outs) lines.push(`${args[at]} = ${global};`);
  return lines.join(' ');
}

/** A counted loop's head, `for (int i = a; i < b; i++)`, in WGSL (its counter declared in `types`). */
function forHead(head, types) {
  const m = /^for \((\w+) (\w+) = ([^;]+); ([^;]+); ([^)]+)\)$/.exec(head);
  if (!m || !isType(m[1])) throw new Error(`glslAsWgsl: no WGSL for the loop ${head}`);
  types[m[2]] = m[1];
  return `for (var ${m[2]}: ${wgslType(m[1])} = ${expression(m[3], types)}; ${expression(m[4], types)}; ${m[5].trim()}) {`;
}

/** A function's body: statements at bracket depth 0 end at ';', a block opens at '{' (after if, else if, else, for). */
function body(text, types) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && ch === ';') {
      out.push(statement(text.slice(from, i), types));
      from = i + 1;
    } else if (depth === 0 && ch === '{') {
      const head = text.slice(from, i).trim();
      const branch = /^(else if|if) \(([\s\S]*)\)$/.exec(head);
      if (branch) {
        const { before, condition } = outCalls(branch[1], branch[2], types);
        out.push(`${before}${branch[1]} (${expression(condition, types)}) {`);
      }
      else if (head === 'else') out.push('else {');
      else if (/^for \(/.test(head)) out.push(forHead(head, types));
      else if (head === '') out.push('{');
      else throw new Error(`glslAsWgsl: no WGSL for the block ${head}`);
      from = i + 1;
    } else if (depth === 0 && ch === '}') {
      if (text.slice(from, i).trim()) throw new Error(`glslAsWgsl: a statement with no ';' before '}': ${text.slice(from, i)}`);
      out.push('}');
      from = i + 1;
    }
  }
  if (text.slice(from).trim()) throw new Error(`glslAsWgsl: a statement with no ';': ${text.slice(from)}`);
  return out.filter(Boolean).map((line) => `  ${line}`).join('\n');
}

/**
 * GLSL `functions` of `source` (by name, in the order given: a function before its callers) in WGSL, after its `globals`
 * (by name: a global, an input or a uniform, each a `var<private>` a test sets before its call) and `given`, WGSL of the
 * test's own (a function this reader does not handle, under its GLSL name; `returns` names the GLSL type each returns);
 * `consts`, the top-level constants the functions read, by name; `known`, the GLSL types of names declared elsewhere (a
 * sampler's too).
 * @param {string} source
 * @param {{ functions: string[], globals?: string[], consts?: string[], given?: string, returns?: Record<string, string>,
 *   known?: Record<string, string> }} what
 * @returns {string}
 */
export function glslAsWgsl(glsl, { functions, globals = [], consts = [], given = '', returns = {}, known = {} }) {
  const source = oneConstALine(glsl);
  const types = { ...known };
  const out = [];
  for (const name of consts) {
    const m = new RegExp(`^const (\\w+) ${name} = ([^;]+);`, 'm').exec(source);
    if (!m || !isType(m[1])) throw new Error(`glslAsWgsl: no constant ${name}`);
    types[name] = m[1];
    out.push(`const ${name}: ${wgslType(m[1])} = ${expression(m[2], types)};`);
  }
  for (const name of globals) {
    const type = globalType(source, name);
    if (!type) throw new Error(`glslAsWgsl: no global ${name}`);
    types[name] = type;
    out.push(`var<private> ${name}: ${wgslType(type)};`);
  }
  for (const [name, type] of Object.entries(returns)) types[`${name}()`] = type;
  if (given) out.push(given);
  const text = source.replace(/\/\/[^\n]*/g, '').replace(/\b(highp|mediump|lowp) /g, '');
  for (const name of functions) {
    const fn = glslFunction(text, name);
    if (!fn) throw new Error(`glslAsWgsl: no function ${name}`);
    const [, ret, params] = /^(\w+) \w+\(([^)]*)\) \{/.exec(fn);
    types[`${name}()`] = ret;
    const local = { ...types };
    let inner = fn.slice(fn.indexOf('{') + 1, -1);
    const args = [];
    const outs = [];
    for (const [index, param] of (params.trim() ? params.split(',') : []).entries()) {
      const words = param.trim().split(/\s+/);
      if (words[0] === 'inout') throw new Error(`glslAsWgsl: ${name} has an inout parameter`);
      const [type, arg] = words[0] === 'out' || words[0] === 'in' ? words.slice(1) : words;
      if (words[0] !== 'out') {
        local[arg] = type;
        args.push(`${arg}: ${wgslType(type)}`);
        continue;
      }
      // An out parameter: a private global the test reads, the body's uses of the parameter renamed to it.
      const global = `${name}_${arg}`;
      local[global] = type;
      out.push(`var<private> ${global}: ${wgslType(type)};`);
      outs.push([index, global]);
      inner = inner.replace(new RegExp(`(?<![.\\w])${arg}\\b`, 'g'), global);
    }
    types[`${name}(out)`] = outs;
    const head = `fn ${name}(${args.join(', ')})${ret === 'void' ? '' : ` -> ${wgslType(ret)}`} {`;
    out.push(`${head}\n${body(inner, local)}\n}`);
  }
  return `${out.join('\n')}\n`;
}


const SAMPLER_TYPES = {
  sampler2D: 'texture_2d<f32>', usampler2D: 'texture_2d<u32>', isampler2D: 'texture_2d<i32>',
  sampler2DArray: 'texture_2d_array<f32>', usampler2DArray: 'texture_2d_array<u32>',
};
const DECLARATION =
  /^(?:layout\(location = (\d+)\) )?((?:(?:uniform|in|out|flat|smooth|centroid|const|invariant|highp|mediump|lowp) )*)(\w+) (\w+)(?:\[(\d+)\])?(?: = ([\s\S]+))?$/;
// The built-ins a program may use, by stage: [GLSL type, the WGSL builtin it comes from or goes to, 'out' for an output].
const BUILTINS = {
  vertex: { gl_InstanceID: ['int', 'instance_index'], gl_VertexID: ['int', 'vertex_index'], gl_Position: ['vec4', 'position', 'out'] },
  fragment: {
    gl_FragCoord: ['vec4', 'position'], gl_FrontFacing: ['bool', 'front_facing'], gl_FragColor: ['vec4', null, 'out'],
    gl_FragDepth: ['float', 'frag_depth', 'out'],
  },
};

/** A program's top level: its declarations (each up to its ';') and its functions (a head and a braced body), in order. */
function topLevel(text) {
  const items = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ';') {
      const decl = text.slice(from, i).trim().replace(/\s+/g, ' ');
      if (decl) items.push({ decl });
      from = i + 1;
    } else if (text[i] === '{') {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}' && --depth === 0) break;
      }
      const fn = /^(\w+) (\w+)\(/.exec(text.slice(from, i).trim());
      if (!fn) throw new Error(`glslAsWgsl: no WGSL for the top-level block ${text.slice(from, i).trim()}`);
      items.push({ fn: fn[2], text: text.slice(from, j + 1) });
      from = j + 1;
      i = j;
    }
  }
  if (text.slice(from).trim()) throw new Error(`glslAsWgsl: a top-level statement with no ';': ${text.slice(from)}`);
  return items;
}

/**
 * A whole WebGL program (a vertex or a fragment shader) as a WGSL module whose entry `weedGlslMain` runs its main: its
 * inputs (`in`; gl_InstanceID, gl_VertexID, gl_FragCoord) are the entry's, each `weedIn_<name>`, and its outputs (`out`;
 * gl_Position, gl_FragColor) what it returns, by their names; each uniform is a uniform binding of its own and each
 * sampler a texture with a sampler, `<name>Sampler` (all in group 0); its other globals are private. Only the functions
 * main reaches are read; a test's `given` WGSL stands for those named in `skip`. A 2D array's textureSize gives its
 * width and height alone. The CPU runs one pixel, with no neighbours: `fwidth` (a number) is what fwidth of a vec2 gives
 * in each component (spriteRun.mjs withCpuFwidth's stand-in).
 * @param {string} source
 * @param {'vertex'|'fragment'} stage
 * @param {{ given?: string, skip?: string[], fwidth?: number }} [options]
 * @returns {string}
 */
export function glslProgramWgsl(source, stage, { given: own = '', skip = [], fwidth = NaN } = {}) {
  const given = Number.isNaN(fwidth) ? own : `fn weedCpuFwidth(v: vec2<f32>) -> vec2<f32> { return vec2<f32>(${fwidth.toFixed(6)}); }\n${own}`;
  const read = Number.isNaN(fwidth) ? source : source.split('fwidth(').join('weedCpuFwidth(');
  const text = oneConstALine(read.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/^#[^\n]*/gm, '')
    .replace(/\b(highp|mediump|lowp) /g, ''));
  const items = topLevel(text);
  const fns = items.filter((item) => item.fn);
  // The functions main reaches, in the program's order (each one after those it calls).
  const reached = new Set(['main']);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of fns) {
      if (!reached.has(f.fn) || skip.includes(f.fn)) continue;
      const calls = f.text.slice(f.text.indexOf('{'));
      for (const g of fns) {
        if (reached.has(g.fn) || !new RegExp(`\\b${g.fn}\\(`).test(calls)) continue;
        reached.add(g.fn);
        grew = true;
      }
    }
  }
  const functions = fns.filter((f) => reached.has(f.fn) && !skip.includes(f.fn)).map((f) => f.fn);
  const code = fns.filter((f) => reached.has(f.fn)).map((f) => f.text).join('\n') + given;

  const head = [];
  const known = {};
  const consts = [];
  const inputs = [];
  const outputs = [];
  let binding = 0;
  for (const { decl } of items.filter((item) => item.decl)) {
    if (/^precision /.test(decl)) continue;
    const d = DECLARATION.exec(decl);
    if (!d) throw new Error(`glslAsWgsl: no WGSL for the declaration ${decl}`);
    const [, location, qualifiers, type, name, count, value] = d;
    const words = qualifiers.trim().split(' ');
    known[name] = type;
    if (words.includes('const')) {
      consts.push(name);
      continue;
    }
    if (words.includes('uniform') && SAMPLER_TYPES[type]) {
      head.push(`@group(0) @binding(${binding++}) var ${name}: ${SAMPLER_TYPES[type]};`);
      head.push(`@group(0) @binding(${binding++}) var ${name}Sampler: sampler;`);
      continue;
    }
    const wgsl = count ? `array<${wgslType(type)}, ${count}>` : wgslType(type);
    if (words.includes('uniform')) {
      head.push(`@group(0) @binding(${binding++}) var<uniform> ${name}: ${wgsl};`);
      continue;
    }
    head.push(`var<private> ${name}: ${wgsl}${value === undefined ? '' : ` = ${expression(value, known)}`};`);
    const flat = words.includes('flat');
    if (words.includes('in')) inputs.push({ name, type, flat, at: `@location(${inputs.length})` });
    if (words.includes('out')) outputs.push({ name, type, flat, at: `@location(${location ?? outputs.length})` });
  }
  for (const [name, [type, builtin, out]] of Object.entries(BUILTINS[stage])) {
    if (!new RegExp(`\\b${name}\\b`).test(code)) continue;
    known[name] = type;
    head.push(`var<private> ${name}: ${wgslType(type)};`);
    const at = builtin === null ? '@location(0)' : `@builtin(${builtin})`;
    if (out) outputs.unshift({ name, type, at });
    else inputs.push({ name, type, at, builtin });
  }

  // A varying declared flat, or an integer one (which must be), interpolates flat.
  const flat = (v) => (v.flat || /^(int|uint|[ui]vec[234])$/.test(v.type) ? ' @interpolate(flat)' : '');
  const params = inputs.map((v) => (v.builtin
    ? `${v.at} ${v.builtin}: ${v.builtin === 'position' ? 'vec4<f32>' : v.builtin === 'front_facing' ? 'bool' : 'u32'}`
    : `${v.at}${stage === 'fragment' ? flat(v) : ''} weedIn_${v.name}: ${wgslType(v.type)}`));
  const copies = inputs.map(({ name, type, builtin }) => `  ${name} = ${builtin ? `${wgslType(type)}(${builtin})` : `weedIn_${name}`};`);
  const members = outputs.map((v) => `  ${v.at}${stage === 'vertex' && !v.at.startsWith('@builtin') ? flat(v) : ''} ${v.name}: ${wgslType(v.type)},`);
  const entry = [
    `struct WeedGlslOut {\n${members.join('\n')}\n}`,
    `@${stage}\nfn weedGlslMain(${params.join(', ')}) -> WeedGlslOut {\n${copies.join('\n')}\n  main();\n` +
      `  return WeedGlslOut(${outputs.map((o) => o.name).join(', ')});\n}`,
  ];
  const fnText = glslAsWgsl(text, { functions, consts, given, known });
  return `${head.join('\n')}\n${fnText}${entry.join('\n')}\n`;
}

/**
 * Runs a WebGL program's main once on the CPU (glslProgramWgsl, wgslRun.mjs's runWgsl): `inputs` by the program's
 * names (its `in` values, gl_InstanceID, gl_FragCoord), `resources` by its uniforms' and samplers' names (a sampler's
 * texture as wgslTexture(...)); `pick` leaves out those the program does not declare. Gives back its outputs by name
 * (gl_Position, each `out`) and whether it discarded.
 * @returns {{ out: Record<string, any>, discarded: boolean }}
 */
export function runGlsl(source, stage, inputs = {}, resources = {}, { given = '', skip = [], fwidth = NaN, steps, pick = false } = {}) {
  const wgsl = glslProgramWgsl(source, stage, { given, skip, fwidth });
  const BUILTIN_INPUTS = { gl_InstanceID: 'instance_index', gl_VertexID: 'vertex_index', gl_FragCoord: 'position', gl_FrontFacing: 'front_facing' };
  let named = Object.fromEntries(Object.entries(inputs).map(([name, v]) => [BUILTIN_INPUTS[name] ?? `weedIn_${name}`, v]));
  let bound = resources;
  if (pick) {
    const declared = wgslEntry(wgsl, 'weedGlslMain').inputs;
    const names = wgslResources(wgsl);
    named = Object.fromEntries(Object.entries(named).filter(([name]) => name in declared));
    bound = Object.fromEntries(Object.entries(resources).filter(([name]) => name in names));
  }
  return runWgsl(wgsl, 'weedGlslMain', named, bound, steps ? { steps } : {});
}
