// M17: the names a shader declares, in GLSL ES 3.00 and in WGSL, the words each language reserves, and the string
// literals of a JS module (a shader written in JS is one, or a few joined by +).

const words = (text) => new Set(text.trim().split(/\s+/));

/** GLSL ES 3.00 (§3.8): its keywords, then the words it reserves (as ANGLE's lexer has them; `packed` is GLSL ES 1.00's alone). */
export const GLSL_RESERVED = words(`
  const uniform layout centroid flat smooth break continue do for while switch case default if else in out inout
  float int void bool true false invariant discard return struct lowp mediump highp precision
  mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4
  vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 uint uvec2 uvec3 uvec4
  sampler2D sampler3D samplerCube sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow
  isampler2D isampler3D isamplerCube isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray
  attribute varying coherent volatile restrict readonly writeonly resource atomic_uint noperspective patch sample
  subroutine common partition active asm class union enum typedef template this goto inline noinline public static
  extern external interface long short double half fixed unsigned superp input output
  hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sampler3DRect filter
  image1D image2D image3D imageCube iimage1D iimage2D iimage3D iimageCube uimage1D uimage2D uimage3D uimageCube
  image1DArray image2DArray iimage1DArray iimage2DArray uimage1DArray uimage2DArray
  image1DShadow image2DShadow image1DArrayShadow image2DArrayShadow imageBuffer iimageBuffer uimageBuffer
  sampler1D sampler1DShadow sampler1DArray sampler1DArrayShadow isampler1D isampler1DArray usampler1D usampler1DArray
  sampler2DRect sampler2DRectShadow isampler2DRect usampler2DRect samplerBuffer isamplerBuffer usamplerBuffer
  sampler2DMS isampler2DMS usampler2DMS sampler2DMSArray isampler2DMSArray usampler2DMSArray
  sizeof cast namespace using`);

/** WGSL: its keywords, then the spec's reserved words (gpuweb's wgsl/wgsl.reserved.plain). */
export const WGSL_RESERVED = words(`
  alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let
  loop override requires return struct switch true var while
  NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch class
  co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr
  constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern
  external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import inline
  instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil
  noexcept noinline nointerpolation non_coherent noncoherent noperspective null nullptr of operator package packoffset
  partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref regardless register
  reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std
  subroutine super target template this thread_local throw trait try type typedef typeid typename typeof union unless
  unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield`);

/**
 * Why `name` may not be declared in `language`, or null: a word of its list; in GLSL the gl_ prefix, two underscores in a
 * row, and WebGL's own prefixes; in WGSL two leading underscores, or _ alone.
 * @param {'glsl'|'wgsl'} language
 * @param {string} name
 */
export function reservedName(language, name) {
  if (language === 'glsl') {
    if (GLSL_RESERVED.has(name)) return 'a GLSL ES 3.00 word';
    if (name.startsWith('gl_')) return 'the gl_ prefix';
    if (name.includes('__')) return 'two underscores in a row';
    return /^_?webgl_/.test(name) ? 'a WebGL prefix' : null;
  }
  if (WGSL_RESERVED.has(name)) return 'a WGSL word';
  return name === '_' || name.startsWith('__') ? 'leading underscores' : null;
}

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');

const GLSL_TYPE = '(?:float|int|uint|bool|void|[iub]?vec[234]|mat[234](?:x[234])?|[iu]?sampler(?:2D|3D|Cube|2DArray)(?:Shadow)?)';
const WGSL_TYPE = '(?:[fiu]32|f16|bool|vec[234]|mat[234]x[234]|array|ptr|atomic|texture_\\w+|sampler(?:_comparison)?)';

/**
 * The names a GLSL text declares, as [kind, name]: #defines, structs and uniform blocks with their instances, functions,
 * and every variable (uniforms, inputs and outputs, parameters, fields, locals, the second of `float a, b` too).
 * @param {string} source a whole shader or a piece of one
 * @param {Iterable<string>} [structs] the struct types other pieces declare
 * @returns {Array<[string, string]>}
 */
export function glslNames(source, structs = []) {
  const text = withoutComments(source);
  const out = [];
  for (const [, name] of text.matchAll(/^[ \t]*#define[ \t]+(\w+)/gm)) out.push(['#define', name]);
  const types = new Set(structs);
  for (const [, kind, name, instance] of text.matchAll(/\b(struct|uniform|in|out)\s+(\w+)\s*\{[^}]*\}\s*(\w+)?/g)) {
    out.push([kind === 'struct' ? 'struct' : 'block', name]);
    if (kind === 'struct') types.add(name);
    if (instance) out.push(['variable', instance]);
  }
  const type = types.size > 0 ? `(?:${GLSL_TYPE}|${[...types].join('|')})` : GLSL_TYPE;
  const isType = new RegExp(`^${type}$`);
  for (const found of text.matchAll(new RegExp(`\\b${type}(?:\\s*\\[[^\\]]*\\])?\\s+(\\w+)\\s*(?=([=;,()[]|$))`, 'g'))) {
    if (found[2] === '(') {
      out.push(['function', found[1]]);
      continue;
    }
    out.push(['variable', found[1]]);
    // The rest of `float a = f(x, y), b;`: a name after each comma outside parentheses, up to the statement's end.
    let depth = 0;
    for (let i = found.index + found[0].length; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (--depth < 0) break;
      } else if (c === ';' && depth === 0) break;
      else if (c === ',' && depth === 0) {
        const next = /^\s*(\w+)\s*[=,;[]/.exec(text.slice(i + 1, i + 80));
        if (next === null || isType.test(next[1])) break;
        out.push(['variable', next[1]]);
      }
    }
  }
  return out;
}

/**
 * The names a WGSL text declares, as [kind, name]: structs, aliases, functions, let, const, override and var of any
 * kind, parameters and fields (what a type's colon follows).
 * @param {string} source a whole shader or a piece of one
 * @param {Iterable<string>} [structs] the struct types other pieces declare
 * @returns {Array<[string, string]>}
 */
export function wgslNames(source, structs = []) {
  const text = withoutComments(source);
  const out = [];
  const types = new Set(structs);
  for (const [, kind, name] of text.matchAll(/\b(struct|alias)\s+(\w+)\s*[{=]/g)) {
    out.push([kind, name]);
    types.add(name);
  }
  for (const [, name] of text.matchAll(/\bfn\s+(\w+)\s*\(/g)) out.push(['function', name]);
  for (const [, name] of text.matchAll(/\b(?:let|const|override|var(?:\s*<[^>]*>)?)\s+(\w+)\s*[=:;]/g)) out.push(['variable', name]);
  const type = types.size > 0 ? `(?:${WGSL_TYPE}|${[...types].join('|')})` : WGSL_TYPE;
  // A `var x: f32` was counted above.
  for (const found of text.matchAll(new RegExp(`(\\b(?:let|const|override|var(?:\\s*<[^>]*>)?)\\s+)?\\b(\\w+)\\s*:\\s*${type}\\b`, 'g'))) {
    if (found[1] === undefined) out.push(['parameter or field', found[2]]);
  }
  return out;
}

/** What a template's `${…}` becomes in jsStrings: no letter, so a name made of one is not taken for a name. */
const HOLE = '□';

/** A literal that is JS (a `new Function` body): `this.` and globalThis are in no shader. */
const isJs = (text) => /\bglobalThis\b|\bthis\./.test(withoutComments(text));

/** A JS module's literals that may be shader text (jsStrings, without the JS ones). */
export const shaderStrings = (js) => jsStrings(js).filter((text) => !isJs(text));

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

/**
 * A JS module's string and template literals, those joined by + as one, each `${…}` as HOLE in its place (a literal
 * inside one is another entry).
 * @param {string} js
 * @returns {string[]}
 */
export function jsStrings(js) {
  const out = [];
  // Whether a string that starts now continues the last one: only a + (and blanks or comments) since it ended.
  let joins = 0; // 0: no string just ended; 1: one did; 2: and a + followed
  let last = ''; // the last code character or word, to tell a regex from a division
  let i = 0;
  const add = (text) => {
    if (joins === 2) out[out.length - 1] += text;
    else out.push(text);
    joins = 1;
    last = '"';
  };
  const escape = () => {
    const c = js[i + 1];
    if (c === 'u' || c === 'x') {
      const hex = /^\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))/.exec(js.slice(i, i + 12));
      if (hex) {
        i += hex[0].length;
        return String.fromCodePoint(parseInt(hex[1] ?? hex[2] ?? hex[3], 16));
      }
    }
    i += c === '\r' && js[i + 2] === '\n' ? 3 : 2;
    return c === '\n' || c === '\r' ? '' : ESCAPES[c] ?? c;
  };
  const after = (end, from) => {
    const found = js.indexOf(end, from);
    return found < 0 ? js.length : found + end.length;
  };
  // Code up to the `}` that closes a template's hole, or to the end.
  const code = (inHole) => {
    let depth = 0;
    while (i < js.length) {
      const c = js[i];
      const two = js.slice(i, i + 2);
      if (two === '//') i = after('\n', i);
      else if (two === '/*') i = after('*/', i + 2);
      else if (c === "'" || c === '"') {
        let text = '';
        for (i++; i < js.length && js[i] !== c;) text += js[i] === '\\' ? escape() : js[i++];
        i++;
        add(text);
      } else if (c === '`') {
        // Its holes' own literals are entries after it, so its own is placed first.
        const joined = joins === 2 ? out.length - 1 : out.push('') - 1;
        let text = '';
        for (i++; i < js.length && js[i] !== '`';) {
          if (js[i] === '\\') text += escape();
          else if (js[i] === '$' && js[i + 1] === '{') {
            i += 2;
            joins = 0;
            last = '(';
            code(true);
            text += HOLE;
          } else text += js[i++];
        }
        i++;
        out[joined] += text;
        // A string joined to this one would go to the last entry, which a hole's literal may be.
        joins = joined === out.length - 1 ? 1 : 0;
        last = '"';
      } else if (c === '/' && (/[(,=:[!&|?{};+\-*%~^<>]/.test(last) || last === '' || /^(?:return|typeof|case|in|of|do|else|void|delete|throw|new)$/.test(last))) {
        let inClass = false;
        for (i++; i < js.length && (js[i] !== '/' || inClass); i++) {
          if (js[i] === '\\') i++;
          else if (js[i] === '[') inClass = true;
          else if (js[i] === ']') inClass = false;
        }
        i++;
        last = '"';
        joins = 0;
      } else if (/\s/.test(c)) i++;
      else if (/[\w$]/.test(c)) {
        last = /^[\w$]+/.exec(js.slice(i, i + 200))[0];
        i += last.length;
        joins = 0;
      } else {
        if (inHole && c === '}' && depth === 0) {
          i++;
          return;
        }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        joins = c === '+' && joins === 1 && js[i + 1] !== '+' && js[i + 1] !== '=' ? 2 : 0;
        last = c;
        i++;
      }
    }
  };
  code(false);
  return out;
}
