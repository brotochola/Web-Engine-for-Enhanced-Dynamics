// E-560: the production bundles' shaders without their comments and indentation (scripts/shaderStrip.js). The engine edits
// shader text when the renderer loads it, by exact marks: a mark stripping removed would throw at a scene's load, or
// worse, pick another branch. The last test strips the engine as the build does (src's shader literals and the shader
// files) and makes every program the edits make from both: the same code, comments and spaces aside.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { HOLE, needleSet, stripBundleShaders, stripShaderText } from '../../scripts/shaderStrip.js';
import { readEngineShaders } from '../../scripts/buildBundle.js';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const strip = (text, needles = []) => {
  const r = stripShaderText(text, { needles: needleSet(needles) });
  return r === null ? null : r.text;
};

test('comments, indentation, trailing spaces and blank lines go; every line of code keeps its line end', () => {
  const src = '#version 300 es\n// the sprite\nprecision highp float; // all of it\n\n/* a block\n   of two lines */\n' +
    'void main() {\n    float a = 1.0;   \n    a = a/*inside*/+ 1.0;\n}\n';
  assert.equal(strip(src), '#version 300 es\nprecision highp float;\nvoid main() {\nfloat a = 1.0;\na = a + 1.0;\n}\n');
  // WGSL alike, attributes and all.
  assert.equal(strip('struct V {\n  @location(0) uv: vec2<f32>, // the uv\n}\n'), 'struct V {\n@location(0) uv: vec2<f32>,\n}\n');
});

test('the comments the engine reads stay with their line: includes, #if blocks, weed: marks', () => {
  const src = 'x;\n// #include pixiGroups.wgsl\n  // #if GBUF\n  y; // gbuf only\n  // #endif GBUF\n    // weed:sunCard\nz;\n';
  assert.equal(strip(src), 'x;\n// #include pixiGroups.wgsl\n  // #if GBUF\ny;\n  // #endif GBUF\n    // weed:sunCard\nz;\n');
});

test('a text is left as it is where the tokenizer could read it two ways', () => {
  assert.equal(strip('a;\n/* WGSL nests /* these */ */\nb;\n'), null);
  assert.equal(strip('a;\n/* never closed\nb;\n'), null);
  assert.equal(strip('#define F(x) \\\n  x\nvoid main() {}\n'), null, 'a line continuation');
  assert.equal(strip('a;\r\nb;\n'), null, 'a CR');
  assert.equal(strip(' of it */\nvoid main() {}\n'), null, 'it starts inside a comment');
  assert.equal(strip('#define X 1 /* one\n  space */ + 2\nvoid main() {}\n'), null, "a directive's comment over two lines");
  assert.equal(strip('var url = "http://x";\nvoid main() {}\n'), null, 'not a shader');
  assert.notEqual(strip('fn f(p: ptr<function, f32>) {\n  // a pointer\n}\n'), null, "WGSL's function address space");
});

test("a text's first line keeps its indentation and line end, its last line without one stays whole: code joins text there", () => {
  assert.equal(strip('  // a\n  b;\n  c; // c'), '  \nb;\n  c; // c');
  assert.equal(strip('/* a */x;\ny;\n'), ' x;\ny;\n', "a comment's space before the first code");
  // A template's ${…} inside a comment keeps the comment: the expression's text stays commented.
  assert.equal(strip(`x;\n// ${HOLE} lights\ny;\n`), `x;\n// ${HOLE} lights\ny;\n`);
  assert.equal(strip(`x;\n  ${HOLE} // the lights\ny;\n`), `x;\n${HOLE}\ny;\n`);
});

test('a needle keeps the bytes stripping would take from under it, and is found as often as before', () => {
  const src = 'void main() {\n  float a = 1.0; // note\n  // weed:afterAnchor\n  float b = a;\n}\n';
  // replaceOnce(source, '  float a = 1.0; // note\n', …): the line stays whole.
  assert.ok(strip(src, ['  float a = 1.0; // note\n']).includes('  float a = 1.0; // note\n'));
  // Indentation only: the comment after it still goes.
  const indented = strip(src, ['  float b = ']);
  assert.ok(indented.includes('\n  float b = a;\n') && !indented.includes('note'), indented);
  // A needle that stripping would make occur: '  float a = 1.0;\n  float b' is not in the source, and must not be after.
  const made = strip('void main() {\n  float a = 1.0;\n  // gone\n  float b = a;\n}\n', ['float a = 1.0;\nfloat b']);
  assert.ok(!made.includes('float a = 1.0;\nfloat b'), made);
  // Words of prose inside a comment are not the code's: a needle of a few words does not keep a comment.
  assert.equal(strip('x;\n// the light pass\ny;\n', ['the light pass']), 'x;\ny;\n');
});

test('a needle that crosses a join keeps the part inside the text', () => {
  // `${head}  float b = a;\n…`: the code looks for 'a;\n  float b', whose head is in the text before.
  const out = strip('  float b = a;\n  float c = b;\n', ['x = a;\n  float b']);
  assert.ok(out.startsWith('  float b'), out);
  const tail = strip(`${HOLE}\n  float b = a;\n  float c = b;\n`, ['x;\n  float b']);
  assert.ok(tail.includes('\n  float b'), tail);
});

/** Shader text with its comments, indentation and blank lines gone: what the GPU's compiler reads of it. */
function canon(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '').split('\n').map((l) => l.trim())
    .filter((l) => l.length > 0).join('\n');
}

/** src/ copied with its shader literals stripped as the production build strips the workers' (stripBundleShaders). */
function strippedSrc(dir) {
  const scripts = {};
  const walkDir = (rel) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walkDir(r);
      else if (e.name.endsWith('.js')) scripts[r] = fs.readFileSync(path.join(ROOT, r), 'utf8');
    }
  };
  walkDir('src');
  const { scripts: out, files, stats } = stripBundleShaders({ scripts, files: readEngineShaders(), sourceType: 'module' });
  fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  for (const [rel, code] of Object.entries(out)) if (code !== scripts[rel]) fs.writeFileSync(path.join(dir, rel), code);
  return { files, stats };
}

/** The engine's shader edits, each from the files it takes (`file(name)` as the renderer holds one). */
async function programs(srcUrl, file) {
  const m = async (rel) => import(new URL(rel, srcUrl).href);
  const { withShaderChunks } = await m('render/shaderChunks.js');
  const { additiveFragGlsl } = await m('render/shaderVariants.js');
  const face = await m('render/faceMap.js');
  const depth = await m('render/pixelDepth.js');
  const indexed = await m('render/spriteIndexed.js');
  const opaque = await m('render/opaquePass.js');
  const snap = await m('render/pixelSnap.js');
  const sun = await m('render/sunShadowMap.js');
  const lamp = await m('render/lampShadowMap.js');
  const volume = await m('render/volumeShadowMap.js');
  const particles = await m('render/gpuParticleDepth.js');
  const particleLights = await m('render/gpuParticleLights.js');
  const { mipmapBiasSource } = await m('render/mipmapBias.js');
  const { withTwinGlsl } = await m('render/twinTexel.js');
  const f = (name) => withShaderChunks(file(name));
  const V = () => f('instancedSprite.vert.glsl');
  const F = () => f('instancedSprite.frag.glsl');
  const W = () => f('instancedSprite.wgsl');
  const SV = () => f('instancedSpriteShadow.vert.glsl');
  const SW = () => f('instancedSpriteShadow.wgsl');
  const indexedWgsl = () => indexed.spriteIndexedWgsl(face.faceMapWgsl(W()));
  return {
    'additive sprite': () => additiveFragGlsl(F()),
    'additive particle': () => additiveFragGlsl(f('gpuParticle.frag.glsl')),
    'face map vertex': () => face.faceMapVertex(V()),
    'face map vertex, G-buffer': () => face.faceMapVertex(face.gbufAttributeGlsl(V()), { gbuf: true }),
    'unshaded mask': () => face.unshadedMaskVertex(face.faceMapVertex(V())),
    'face map WGSL': () => face.faceMapWgsl(W()),
    'face map WGSL, G-buffer, unshaded': () => face.faceMapWgsl(face.gbufAttributeWgsl(W()), { gbuf: true, unshaded: true, unshadedMask: true }),
    'face vertex WGSL': () => face.faceVertexWgsl(face.gbufAttributeWgsl(W()), { gbuf: true, unshadedMask: true }),
    'G-buffer fragment': () => face.faceGbufFragment(f('faceMap.frag.glsl')),
    'G-buffer fragment, unshaded': () => face.faceGbufFragment(f('faceMap.frag.glsl'), { unshaded: true }),
    'face fragment': () => face.faceFragmentGlsl(f('faceMap.frag.glsl'), { gbuf: true }),
    'face fragment, unshaded': () => face.faceFragmentGlsl(f('faceMap.frag.glsl'), { unshaded: true }),
    'twin readers': () => withTwinGlsl(f('faceMap.frag.glsl')),
    'lighting GLSL': () => face.lightingSource(f('lightingBasic.frag.glsl'), { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true, walls: true }),
    'lighting GLSL, plain': () => face.lightingSource(f('lightingBasic.frag.glsl'), { faces: false, sunMap: false, pixelArt: true, dither: true }),
    'lighting WGSL': () => face.lightingSource(f('lightingBasic.wgsl'), { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true, edges: true }),
    'pixel depth vertex': () => depth.pixelDepthVertex(V()),
    'pixel depth vertex, G-buffer': () => depth.pixelDepthVertex(face.gbufAttributeGlsl(V()), { gbuf: true, faces: true, plainEdge: true }),
    'pixel depth fragment': () => depth.pixelDepthFragment(F(), { edge: true, gbuf: true, faces: true }),
    'pixel depth WGSL': () => depth.pixelDepthWgsl(face.gbufAttributeWgsl(W()), { gbuf: true, faces: true, plainEdge: true }),
    'G-buffer depth vertex': () => depth.gbufDepthVertex(face.faceMapVertex(face.gbufAttributeGlsl(V()), { gbuf: true })),
    'G-buffer depth fragment': () => depth.gbufDepthFragment(face.faceGbufFragment(f('faceMap.frag.glsl'))),
    'G-buffer depth WGSL': () => depth.gbufDepthWgsl(face.faceMapWgsl(face.gbufAttributeWgsl(W()), { gbuf: true })),
    'indexed vertex': () => indexed.spriteIndexedVertex(face.faceMapVertex(V())),
    'indexed vertex, G-buffer words': () => indexed.gbufWordFromStaticsGlsl(indexed.spriteIndexedVertex(face.faceMapVertex(face.gbufAttributeGlsl(V()), { gbuf: true }))),
    'indexed WGSL': indexedWgsl,
    'indexed WGSL, G-buffer words': () => indexed.gbufWordFromStaticsWgsl(indexed.spriteIndexedWgsl(face.faceMapWgsl(face.gbufAttributeWgsl(W()), { gbuf: true }))),
    'indexed shadow vertex': () => indexed.spriteIndexedVertex(SV(), { shadow: true, casterRows: true, light: true }),
    'indexed shadow WGSL': () => indexed.spriteIndexedWgsl(SW(), { shadow: true, casterRows: true, light: true }),
    'opaque fragment': () => opaque.opaqueFragment(F()),
    'opaque row vertex': () => opaque.opaqueRowVertex(indexed.spriteIndexedVertex(face.faceMapVertex(V())), true),
    'opaque slots WGSL': () => opaque.opaqueFragmentWgsl(opaque.opaqueSlotsVertexWgsl(opaque.opaqueKeyedDepthWgsl(indexedWgsl(), true), { poseBlock: 4096 })),
    'opaque keyed depth WGSL': () => opaque.opaqueKeyedDepthWgsl(indexedWgsl(), false),
    'pixel snap GLSL': () => snap.pixelSnapGlsl(V()),
    'pixel snap WGSL': () => snap.pixelSnapWgsl(W()),
    'mip bias': () => mipmapBiasSource(F(), -1) + mipmapBiasSource(W(), -1),
    'sun map vertex': () => sun.sunMapVertex(SV()),
    'sun map columns vertex': () => sun.sunMapColumnsVertex(SV()),
    'sun map WGSL': () => sun.sunMapWgsl(SW()),
    'sun map columns WGSL': () => sun.sunMapColumnsWgsl(SW()),
    'sun map volumes': () => sun.volumeMapVertex(f('meshUvFill.vert.glsl')),
    'lamp map vertex': () => lamp.lampMapVertex(SV()),
    'lamp map vertex, keyed': () => lamp.lampMapVertex(indexed.spriteIndexedVertex(SV(), { shadow: true, casterRows: true })),
    'lamp map columns vertex': () => lamp.lampMapColumnsVertex(SV()),
    'lamp map fragment': () => lamp.lampMapFragment(f('sunShadowMap.frag.glsl')),
    'lamp map WGSL': () => lamp.lampMapWgsl(SW()),
    'lamp map WGSL, keyed': () => lamp.lampMapWgsl(indexed.spriteIndexedWgsl(SW(), { shadow: true, casterRows: true })),
    'lamp map columns WGSL': () => lamp.lampMapColumnsWgsl(SW()),
    'volume map WGSL': () => volume.volumeMapWgsl(f('meshUvFill.wgsl')),
    'volume lamp vertex': () => volume.volumeLampVertex(f('meshUvFill.vert.glsl')),
    'volume lamp WGSL': () => volume.volumeLampWgsl(f('meshUvFill.wgsl')),
    'sorted particle vertex': () => particles.sortedParticleVertex(f('gpuParticle.vert.glsl'), 'solid'),
    'sorted particle fragment': () => particles.sortedParticleFragment(f('gpuParticle.frag.glsl'), 'solid'),
    'sorted particle WGSL': () => particles.sortedParticleWgsl(f('gpuParticle.wgsl'), 'solid'),
    'particle places vertex': () => particles.particlePlacesVertex(f('gpuParticle.vert.glsl')),
    'particle places WGSL': () => particles.particlePlacesWgsl(f('gpuParticle.wgsl')),
    'particle light vertex': () => particleLights.particleLightVertex(f('gpuParticle.vert.glsl')),
    'particle light WGSL': () => particleLights.particleLightWgsl(f('gpuParticle.wgsl')),
  };
}

test("the engine's shader edits make the same programs from the production bundle's stripped shaders", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-shader-strip-'));
  try {
    const { files, stats } = strippedSrc(dir);
    assert.ok(stats.files >= 30 && stats.fileStripped < 0.8 * stats.fileBytes, `files ${stats.fileBytes} -> ${stats.fileStripped}`);
    assert.ok(stats.literals >= 100 && stats.literalStripped < 0.95 * stats.literalBytes,
      `literals ${stats.literalBytes} -> ${stats.literalStripped}`);
    const rawFiles = readEngineShaders();
    const byName = (all) => (name) => {
      const text = all[`/src/shaders/${name}`];
      if (typeof text !== 'string') throw new Error(`no shader ${name}`);
      return text;
    };
    const raw = await programs(pathToFileURL(path.join(ROOT, 'src/')), byName(rawFiles));
    const stripped = await programs(pathToFileURL(path.join(dir, 'src/')), byName(files));
    let made = 0;
    for (const [name, build] of Object.entries(raw)) {
      const before = build();
      const after = stripped[name]();
      assert.equal(typeof before, 'string', name);
      assert.equal(canon(after), canon(before), name);
      assert.ok(after.length < before.length, `${name}: ${before.length} -> ${after.length}`);
      made++;
    }
    assert.ok(made >= 50, `${made} programs`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
