// M17: no name a shader of the engine declares is a word its language reserves. One that is (`target`, `filter`, `half`,
// `input`, a gl_ prefix) fails the compile on the GPU, where no node test sees it, and on WebGPU a failed pipeline can take
// the tab down. The names come from src/shaders and from every string of src/ (shaders are written there too, whole and in
// pieces), each language's against its own list (tests/helpers/shaderNames.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { glslNames, jsStrings, reservedName, shaderStrings, wgslNames } from '../helpers/shaderNames.mjs';
import { readEngineShader } from './engineShaderSources.mjs';
import { faceMapWgsl } from '../../src/render/faceMap.js';
import { entityMarkWgsl } from '../../src/render/lightEdges.js';
import { pixelDepthWgsl } from '../../src/render/pixelDepth.js';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const READERS = { glsl: glslNames, wgsl: wgslNames };

/** Every text that may be a shader: [where, its languages, text]. A string of a module may be either; each reader finds only its own. */
function shaderTexts() {
  const out = [];
  for (const entry of fs.readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const where = path.relative(SRC, file).replaceAll('\\', '/');
    const language = /\.(glsl|wgsl)$/.exec(where)?.[1];
    if (!entry.isFile() || where.startsWith('vendor/') || !(language || where.endsWith('.js'))) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (language) out.push([where, [language], source]);
    else for (const text of shaderStrings(source)) out.push([where, ['glsl', 'wgsl'], text]);
  }
  return out;
}

/** The names of `texts` by language, each [where, kind, name]; a struct declared in one text is a type in all of them. */
function declaredNames(texts) {
  const names = { glsl: [], wgsl: [] };
  for (const language of Object.keys(names)) {
    const own = texts.filter(([, languages]) => languages.includes(language));
    const structs = new Set(own.flatMap(([, , text]) => READERS[language](text)).filter(([kind]) => kind === 'struct').map(([, name]) => name));
    for (const [where, , text] of own) for (const [kind, name] of READERS[language](text, structs)) names[language].push([where, kind, name]);
  }
  return names;
}

const badNames = (names) => Object.entries(names).flatMap(([language, list]) => list
  .filter(([, , name]) => reservedName(language, name))
  .map(([where, kind, name]) => `${where}: ${kind} ${name} (${reservedName(language, name)})`));

test('the collector sees a reserved name planted in each kind of declaration', () => {
  const planted = {
    glsl: [
      ['#define', '#define half 2\n'], ['struct', 'struct input { float a; };'], ['block', 'uniform common { float a; };'],
      ['variable', 'uniform Frame { float a; } active;'], ['function', 'float filter(float a) { return a; }'],
      ['function', 'void cast() {}'], ['variable', 'uniform highp usampler2D sample;'], ['variable', 'in vec2 patch;'],
      ['variable', 'layout(location = 1) out vec4 output;'], ['variable', 'const int long = 4;'],
      ['variable', 'float f(vec2 a, inout mat3x2 template) {'], ['variable', 'struct S { vec2 a; uvec4 union; };'],
      ['variable', 'float a = max(b, c), fixed = 1.0;'], ['variable', 'vec4 a, b, class;'], ['variable', 'float[3] goto;'],
      ['variable', 'bool static[4];'], ['variable', 'for (int short = 0; short < 4; short++)'], ['variable', 'Ray resource = r;'],
      ['variable', 'float gl_Mine = 1.0;'], ['function', 'vec2 two__parts(vec2 a) {'], ['variable', 'uniform float webgl_x;'],
    ],
    wgsl: [
      ['struct', 'struct target { a: f32 }'], ['alias', 'alias type = f32;'], ['function', 'fn filter(a: f32) -> f32 {'],
      ['variable', 'let move = 1.0;'], ['variable', 'var ref: vec2<f32>;'], ['variable', 'var<private> self = 0;'],
      ['variable', '@group(0) @binding(1) var<storage, read_write> shared: array<u32>;'], ['variable', 'const common = 3u;'],
      ['variable', '@id(1) override precision: f32 = 1.0;'], ['variable', 'for (var from = 0u; from < 4u; from++) {'],
      ['parameter or field', 'fn f(a: f32, meta: vec4<f32>) {'], ['parameter or field', 'fn f(out: ptr<function, f32>, match: Ray) {'],
      ['parameter or field', 'struct S { @location(0) smooth: vec2<f32>, b: f32 }'], ['variable', 'let __a = 1;'],
      ['variable', '@group(0) @binding(0) var resource: texture_2d<f32>;'],
    ],
  };
  for (const [language, cases] of Object.entries(planted)) {
    for (const [kind, text] of cases) {
      const bad = READERS[language](text, ['Ray']).filter(([, name]) => reservedName(language, name));
      assert.deepEqual(bad.map(([k]) => k), [kind], `${language}: ${text}`);
    }
  }
  // What is no declaration, or is reserved in the other language only.
  assert.deepEqual(glslNames('// float half;\n/* vec2 input; */ x = vec4(float(a), b); return vec2(1.0);'), []);
  assert.deepEqual(wgslNames('// let move = 1;\nx = select(1.0, 2.0, a); case 1: { return f32(b); }'), []);
  assert.equal(reservedName('glsl', 'target'), null);
  assert.equal(reservedName('wgsl', 'half'), null);
});

test('a module\'s strings: joined pieces, escapes, templates and what is inside their holes', () => {
  const js = String.raw`
    // 'float comment;'
    const re = /['"]/g, half = a / b; /* "float block;" */
    const one = 'float a;\n' + // why
      "float b;" + ${'`'}float ${'$'}{name}; ${'$'}{wide ? 'vec2 wide;' : ''} vec2 c;${'`'};
    f('vec3 d;', x + 'vec3 e;');
    g(${'`'}a ${'$'}{ { k: ${'`'}float deep;${'`'} }.k } b${'`'});
  `;
  assert.deepEqual(jsStrings(js), ['float a;\nfloat b;float □; □ vec2 c;', 'vec2 wide;', '', 'vec3 d;', 'vec3 e;', 'a □ b', 'float deep;']);
  assert.deepEqual(shaderStrings("f('var self = globalThis;', 'return this.x;', 'let a = 1;')"), ['let a = 1;']);
});

test('no shader of the engine declares a name its language reserves', () => {
  const texts = shaderTexts();
  const names = declaredNames(texts);
  // So many shaders and names that a reader gone blind shows (2026-12: 40 files, 25 modules, 891 GLSL and 973 WGSL names).
  const places = new Set(Object.values(names).flat().map(([where]) => where));
  const files = [...places].filter((where) => !where.endsWith('.js'));
  assert.equal(files.length, fs.readdirSync(path.join(SRC, 'shaders')).length, 'a file of src/shaders gave no name');
  assert.ok(places.size - files.length >= 20, `${places.size - files.length} modules with shader text`);
  for (const [language, least] of [['glsl', 800], ['wgsl', 880]]) {
    const count = new Set(names[language].map(([, , name]) => name)).size;
    assert.ok(count >= least, `${count} ${language} names`);
  }
  for (const where of ['render/spriteIndexed.js', 'render/pixelDepth.js', 'render/webgl/staticsScatterGl.js', 'render/webgpu/staticsScatterGpu.js']) {
    assert.ok(places.has(where), `${where} gave names`);
  }
  assert.deepEqual(badNames(names), []);
});

test('nor do the entries whose names are made as the program is built', () => {
  const words = faceMapWgsl(readEngineShader('instancedSprite.wgsl'), { gbuf: true });
  const built = [
    ['pixel depth', ['wgsl'], pixelDepthWgsl(words, { gbuf: true, faces: true })],
    ['the floor mark', ['wgsl'], pixelDepthWgsl(words, { gbuf: true, cull: 'floorMark' })],
    ['the entities\' mark', ['wgsl'], entityMarkWgsl(readEngineShader('instancedSprite.wgsl'))],
  ];
  const names = declaredNames(built);
  const entries = names.wgsl.filter(([, kind, name]) => kind === 'function' && /^mainFrag.+/.test(name));
  assert.ok(entries.length >= 4, `${entries.length} made entries`);
  assert.deepEqual(badNames(names), []);
});
