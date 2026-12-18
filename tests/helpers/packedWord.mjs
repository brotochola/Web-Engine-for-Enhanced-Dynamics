// M15: checks of a word that packs several fields. A word's layout is its fields by name, each [shift, bits, largest]:
// `largest` is the largest value the engine can ask for (a limit it checks, the largest of an enum), never the field's
// own mask, so a limit raised past its bits fails here.
import assert from 'node:assert/strict';

/** A field's mask in its word, as a number. */
export const maskOf = ([shift, bits]) => (2 ** bits - 1) * 2 ** shift;

/**
 * Each field of `word` fits its bits, all of them fit `width` bits (24 for a word a float carries), and none overlaps
 * another.
 * @param {string} word its name, for the messages
 * @param {number} width
 * @param {Record<string, [number, number, number]>} fields
 */
export function checkLayout(word, width, fields) {
  let taken = 0n;
  for (const [name, field] of Object.entries(fields)) {
    const [shift, bits, largest] = field;
    assert.ok(Number.isInteger(largest) && largest > 0, `${word}.${name}: its largest value is ${largest}`);
    assert.ok(largest < 2 ** bits, `${word}.${name}: ${bits} bits hold ${2 ** bits - 1} at most, the engine allows ${largest}`);
    assert.ok(shift + bits <= width, `${word}.${name}: bit ${shift + bits - 1} of a word of ${width}`);
    const mask = BigInt(maskOf(field));
    assert.equal(taken & mask, 0n, `${word}.${name} overlaps another field`);
    taken |= mask;
  }
}

/**
 * The word's own pack and unpack give every field back: all at 0, all at their largest, and each one alone at its largest
 * and alone at 0, so a field that carries into its neighbour, or reads a neighbour's bit, shows.
 * @param {string} word
 * @param {Record<string, [number, number, number]>} fields
 * @param {(values: Record<string, number>) => number} pack
 * @param {(packed: number) => Record<string, number>} unpack
 */
export function checkRoundTrip(word, fields, pack, unpack) {
  const names = Object.keys(fields);
  const filled = (of) => Object.fromEntries(names.map((name) => [name, of(name) ? fields[name][2] : 0]));
  const cases = [filled(() => false), filled(() => true)];
  for (const name of names) cases.push(filled((n) => n === name), filled((n) => n !== name));
  for (const values of cases) {
    assert.deepEqual(unpack(pack(values)), values, `${word} gives back ${JSON.stringify(values)}`);
  }
}

/** `flags`' values are single bits, each another one, under bit `width`. */
export function checkFlags(word, width, flags) {
  checkLayout(word, width, Object.fromEntries(Object.entries(flags).map(([name, bit]) => [name, [Math.log2(bit >>> 0), 1, 1]])));
}

const CONSTANT = /^(?:0x[0-9a-fA-F]+[uU]?|[0-9]+[uU]?|<<|>>|[()|+*\s-])+$/;

/** The #defines of a C file that are whole numbers, or shifts, sums and ors of them (the others are left out), by name. */
export function cDefines(source) {
  const out = {};
  for (const [, name, text] of source.matchAll(/^#define ([A-Z_][A-Z0-9_]*) +(.+)$/gm)) {
    const value = text.replace(/\/\*.*$/, '').trim();
    if (!CONSTANT.test(value)) continue;
    out[name] = new Function(`return ${value.replace(/\b(0x[0-9a-fA-F]+|[0-9]+)[uU]\b/g, '$1')}`)() >>> 0;
  }
  return out;
}

/**
 * The bits of the u32 `name` that a shader's text reads, `(name >> s) & m`, `name >> s` or `name & m`: each read's mask in
 * the word, once each, smallest first.
 * @param {string} source GLSL or WGSL
 * @param {string} name the variable, as written ("s1.x")
 * @returns {number[]}
 */
export function bitReads(source, name) {
  const id = name.replace(/[.()+]/g, '\\$&');
  const num = '(0x[0-9a-fA-F]+|[0-9]+)u?';
  const masks = new Set();
  for (const [, shift, shifted, plain] of source.matchAll(new RegExp(`(?<![\\w.])${id} (?:>> ${num}(?:\\) & ${num})?|& ${num})`, 'g'))) {
    if (plain !== undefined) masks.add(Number(plain));
    else masks.add((shifted === undefined ? 0xffffffff : Number(shifted)) * 2 ** Number(shift) % 2 ** 32);
  }
  return [...masks].sort((a, b) => a - b);
}

/**
 * A GLSL or WGSL function of plain numbers as a JS one: its body's declarations, casts and literals put in JS, a
 * vec3 as an array. Enough for a word's decode; anything else throws as it is compiled or run.
 * @param {string} source the shader
 * @param {string} name the function
 */
export function shaderFunction(source, name) {
  const found = new RegExp(`(?:\\w+|fn) ${name}\\(([^)]*)\\)[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(source);
  assert.ok(found, `the shader has a function ${name}`);
  const params = found[1].split(',').map((p) => /(\w+)\s*:/.exec(p)?.[1] ?? p.trim().split(/\s+/).pop());
  const body = found[2]
    .replace(/\b(?:float|int|uint|let|var) (\w+) =/g, 'let $1 =')
    .replace(/return vec3(?:<\w+>)?\((.*)\) \* ([0-9.]+);/g, 'return [$1].map((v) => v * $2);')
    .replace(/\b([0-9]+)u\b/g, '$1')
    .replace(/\b(?:u32|i32|int|uint)\(/g, 'Math.trunc(')
    .replace(/\b(?:f32|float)\(/g, 'Number(')
    .replace(/(?<!\.)\bfloor\(/g, 'Math.floor(');
  return new Function(...params, body);
}

/**
 * F4, N-696: the constants a shader's text declares at its top level, by name, as numbers: GLSL's
 * `const uint A = 1u, B = 2u;` (uint, int or float), WGSL's `const A = 1u; const B = 2.0;`.
 * @param {string} source
 * @returns {Record<string, number>}
 */
export function shaderConstants(source) {
  const out = {};
  for (const [, list] of source.matchAll(/(?<=^|; )const (?:(?:uint|int|float) )?([^;]+);/gm)) {
    for (const declaration of list.split(', ')) {
      const [, name, value] = /^(\w+) = ([0-9.e+-]+)u?$/.exec(declaration) ?? assert.fail(`a constant: ${declaration}`);
      out[name] = Number(value);
    }
  }
  return out;
}
