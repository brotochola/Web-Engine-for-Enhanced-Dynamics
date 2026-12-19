// N-691: what a GLSL ES 3.00 shader declares at its top level, by name: its inputs, outputs, uniforms, constants and
// functions, read from the declarations (comments and function bodies left out), whatever the lines around them say.
// WebGL has no CPU run in Node: a test holds a GLSL form's interface here, and its arithmetic through the WGSL twin
// that runs (wgslRun.mjs), or through the particle shaders' own transpiler (gpuParticleShaderRun.mjs).

const QUALIFIERS = /\b(?:highp|mediump|lowp|smooth|centroid|invariant)\s+/g;

/** The text at brace depth 0, comments out: each function's body becomes `{}`. */
function topLevel(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '{') {
      if (depth === 0) out += '{';
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) out += '}';
    } else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * @param {string} source
 * @returns {{ in: Record<string, string>, out: Record<string, string>, uniform: Record<string, string>,
 *   const: Record<string, { type: string, value: string }>, flat: Set<string>, functions: Record<string, string>,
 *   locations: Record<string, number> }}
 *   types as written (`vec2`, `highp usampler2D` as `usampler2D`); `flat` the inputs and outputs declared flat;
 *   `locations` the `layout(location = n)` of those that have one
 */
export function glslDeclarations(source) {
  const decl = { in: {}, out: {}, uniform: {}, const: {}, flat: new Set(), functions: {}, locations: {} };
  const text = topLevel(source).replace(/^\s*#[^\n]*$/gm, ' ');
  for (const raw of text.split(/;|\}/)) {
    const statement = raw.replace(QUALIFIERS, '').replace(/\s+/g, ' ').trim();
    if (!statement || statement.startsWith('precision ')) continue;
    const fn = /^(\w+) (\w+)\([^)]*\) ?\{$/.exec(statement);
    if (fn) {
      decl.functions[fn[2]] = fn[1];
      continue;
    }
    const layout = /^layout ?\( ?location ?= ?(\d+) ?\) ?(.*)$/.exec(statement);
    const rest = layout ? layout[2] : statement;
    const flat = /^flat /.test(rest);
    const m = /^(?:flat )?(in|out|uniform|const) (\w+) (.+)$/.exec(rest);
    if (!m) continue;
    const [, kind, type, names] = m;
    for (const part of names.split(/,(?![^(]*\))/)) {
      const [, name, value] = /^ ?(\w+)(?:\[\w*\])? ?(?:= ?(.+))?$/.exec(part) ?? [];
      if (!name) continue;
      if (kind === 'const') decl.const[name] = { type, value: value?.trim() ?? '' };
      else decl[kind][name] = type;
      if (flat) decl.flat.add(name);
      if (layout) decl.locations[name] = Number(layout[1]);
    }
  }
  return decl;
}
