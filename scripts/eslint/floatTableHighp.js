/**
 * weed/float-table-highp: a shader string in the source reads each of the engine's float tables through a
 * `highp sampler2D`. The tables are RGBA32F textures read with texelFetch: world positions, UVs, page · 65536 + trim. In
 * GLSL ES 3.00 a plain `sampler2D` is lowp, whatever `precision highp float` says, and what is fetched through it has
 * its precision: a phone's GPU may hand back 16-bit floats (an x of 5003 reads 5004, anything past 65504 infinity).
 * Desktop GPUs ignore the qualifier, so no sitting here can see one missing. The .glsl files are checked by
 * tests/node/floatTablePrecision.test.js, with the same list.
 *
 * Options: { tables: string[] } (default FLOAT_TABLES).
 */

/** Every float table's uniform (the sources made with format 'rgba32float'). */
export const FLOAT_TABLES = ['uTexLut', 'uMapsLut', 'uLightData', 'uWallRows', 'uLampTiles', 'uPoseTable', 'uAnimStart', 'uLathe', 'uFoot'];

/** Every `uniform … sampler2D` declared in a piece of GLSL: { precision ('' for none), name, text (the declaration) }. */
export function samplerDeclarations(glsl) {
  return [...glsl.matchAll(/uniform\s+(?:(lowp|mediump|highp)\s+)?sampler2D\s+(\w+)/g)].map((m) => ({ precision: m[1] ?? '', name: m[2], text: m[0] }));
}

/** The strings of a syntax tree that may hold GLSL: [node, text] of every string literal and template piece. */
export function* shaderStrings(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') yield [node, node.value];
  else if (node.type === 'TemplateElement') yield [node, node.value.cooked ?? node.value.raw];
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v.type === 'string') yield* shaderStrings(v);
    } else if (value && typeof value.type === 'string') yield* shaderStrings(value);
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'a float table is read through a highp sampler2D in a shader string' },
    schema: [{ type: 'object', properties: { tables: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      lowp: '{{name}} is a float table, declared `uniform {{precision}}sampler2D`: declare it `uniform highp sampler2D`, or a phone reads it as 16-bit floats.',
    },
  },
  create(context) {
    const tables = new Set(context.options[0]?.tables ?? FLOAT_TABLES);
    const { sourceCode } = context;
    const check = (node, text) => {
      if (!text.includes('sampler2D')) return;
      for (const declaration of samplerDeclarations(text)) {
        if (!tables.has(declaration.name) || declaration.precision === 'highp') continue;
        // On the declaration's own line when the source spells it as it reads (no escapes inside it).
        const at = sourceCode.getText(node).indexOf(declaration.text);
        const loc = at < 0 ? node.loc : { start: sourceCode.getLocFromIndex(node.range[0] + at), end: sourceCode.getLocFromIndex(node.range[0] + at + declaration.text.length) };
        const precision = declaration.precision ? `${declaration.precision} ` : '';
        context.report({ node, loc, messageId: 'lowp', data: { name: declaration.name, precision } });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
