// N-699: a WebGL program's functions in WGSL, so a test runs the GLSL twin's arithmetic on the CPU through wgslRun.mjs as
// it runs the WGSL program's, instead of matching its lines. It reads what the engine's vertex functions are written
// with: scalar, vector and unsigned types, declarations with or without a value, if and else with or without braces,
// ternaries (WGSL's select: both sides are evaluated, so only pure ones), constructors and casts, clamp of a vector between
// scalar literals, uintBitsToFloat and floatBitsToUint, unpackHalf2x16, mod, texelFetch, textureLod and textureSize (the
// test declares the texture, and for textureLod its sampler, `<texture>Sampler`), constants, a counted for loop with break
// and continue, an out parameter (a private global the test reads after the call, `<function>_<parameter>`), and a
// function written on one line. Anything else (a while loop, a matrix, an inout parameter) is not handled: a test passes
// its own WGSL for such a function (`given`), and a construct the reader does not know fails the run.

const SCALARS = { float: 'f32', int: 'i32', uint: 'u32', bool: 'bool' };
const VECTOR = /^(u|i|b)?vec([234])$/;

/** A GLSL type's WGSL name. */
export function wgslType(glsl) {
  if (SCALARS[glsl]) return SCALARS[glsl];
  const v = VECTOR.exec(glsl);
  if (!v) throw new Error(`glslAsWgsl: no WGSL type for ${glsl}`);
  return `vec${v[2]}<${{ u: 'u32', i: 'i32', b: 'bool' }[v[1]] ?? 'f32'}>`;
}
const isType = (word) => word in SCALARS || VECTOR.test(word);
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

/** The width of a GLSL expression's value, for a bitcast: a swizzle's, a known name's, or weedClipTexel's (a uvec4). */
function valueWidth(expr, types) {
  const e = expr.trim();
  const swizzle = /\.([xyzw]{1,4}|[rgba]{1,4})$/.exec(e);
  if (swizzle) return swizzle[1].length;
  if (types[e]) return widthOf(types[e]);
  const call = /^(\w+)\(/.exec(e);
  if (call && types[`${call[1]}()`]) return widthOf(types[`${call[1]}()`]);
  if (call && isType(call[1])) return widthOf(call[1]);
  throw new Error(`glslAsWgsl: no width for ${e}`);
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
  // GLSL's clamp of a vector between two scalar literals: WGSL's takes three of one type, so the bounds become vectors.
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
    const widen = (x) => (/^-?[\d.]+$/.test(x) ? `vec${n}<f32>(${x})` : x);
    e = `${e.slice(0, at)}clamp(${args[0]}, ${widen(args[1])}, ${widen(args[2])})${e.slice(end + 1)}`;
  }
  return e
    .replace(/\b(u|i|b)?vec([234])\(/g, (_, k, n) => `vec${n}<${{ u: 'u32', i: 'i32', b: 'bool' }[k] ?? 'f32'}>(`)
    .replace(/\bfloat\(/g, 'f32(')
    .replace(/\buint\(/g, 'u32(')
    .replace(/\bint\(/g, 'i32(')
    .replace(/\bunpackHalf2x16\(/g, 'unpack2x16float(')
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
    return `${branch[1]} (${expression(s.slice(open + 1, end), types)}) { ${statement(body, types)} }`;
  }
  if (s.startsWith('else ')) return `else { ${statement(s.slice(5), types)} }`;
  if (s === 'return' || s === 'break' || s === 'continue') return `${s};`;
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
      if (branch) out.push(`${branch[1]} (${expression(branch[2], types)}) {`);
      else if (head === 'else') out.push('else {');
      else if (/^for \(/.test(head)) out.push(forHead(head, types));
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
 * `consts`, the top-level constants the functions read, by name.
 * @param {string} source
 * @param {{ functions: string[], globals?: string[], consts?: string[], given?: string, returns?: Record<string, string> }} what
 * @returns {string}
 */
export function glslAsWgsl(source, { functions, globals = [], consts = [], given = '', returns = {} }) {
  const types = {};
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
  const text = source.replace(/\/\/[^\n]*/g, '');
  for (const name of functions) {
    const fn = glslFunction(text, name);
    if (!fn) throw new Error(`glslAsWgsl: no function ${name}`);
    const [, ret, params] = /^(\w+) \w+\(([^)]*)\) \{/.exec(fn);
    types[`${name}()`] = ret;
    const local = { ...types };
    let inner = fn.slice(fn.indexOf('{') + 1, -1);
    const args = [];
    for (const param of params.trim() ? params.split(',') : []) {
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
      inner = inner.replace(new RegExp(`(?<![.\\w])${arg}\\b`, 'g'), global);
    }
    const head = `fn ${name}(${args.join(', ')})${ret === 'void' ? '' : ` -> ${wgslType(ret)}`} {`;
    out.push(`${head}\n${body(inner, local)}\n}`);
  }
  return `${out.join('\n')}\n`;
}
