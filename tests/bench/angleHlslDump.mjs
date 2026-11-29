#!/usr/bin/env node
/**
 * The HLSL ANGLE makes of the light pass (E-406): builds the light pass's GLSL the way the engine does (faceMap.js
 * lightingSource, its variants by flag), compiles it in headed Chrome's WebGL2 (ANGLE on D3D11) with a trivial vertex
 * shader, and writes each variant's translated source (WEBGL_debug_shaders) to <out>/<variant>.hlsl, with its link
 * time. tests/bench/d3dShaderStats.ps1 then compiles those with the system's d3dcompiler_47 and reports instruction
 * slots, temp registers and texture fetches.
 * --program sprite (E-422, E-519): the sprite programs' fragment shaders instead, as the engine builds them: the colour
 * pass's (plain, and with pixel depth: the opaque program, the edge one, the vertex-depth one) and the G-buffer's (with
 * words), with the twin page in each format; each with a vertex shader that writes its inputs.
 *
 *   node tests/bench/angleHlslDump.mjs [--out dir] [--max-lights 16] [--program light|sprite]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

import { parseArgs } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = parseArgs();
const out = path.resolve(String(args.out || path.join(repoRoot, 'tests/results/angle-hlsl')));
const maxLights = String(args['max-lights'] || 16);
const { lightingSource } = await import(pathToFileURL(path.join(repoRoot, 'src/render/faceMap.js')).href);
const frag = fs.readFileSync(path.join(repoRoot, 'src/shaders/lightingBasic.frag.glsl'), 'utf8');
const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const full = (s) => (s.startsWith('#version') ? s : HEADER + s);
const VARIANTS = {
  plain: {},
  flat: { faces: false, sunMap: true, lampMap: true },
  light3d: { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true },
  light3dPixelArt: { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true, pixelArt: true },
  light3dNoLamps: { faces: true, sunMap: true, selfShadow: true, ids: true },
  // What scenes with shadows ship (E-531): Predator's (the maps, the G-buffer's ids) and ?light3d=1's (self-shadow, the
  // floor's edges at half resolution with pixel depth).
  predator: { faces: true, sunMap: true, lampMap: true, ids: true },
  predatorLight3d: { faces: true, sunMap: true, selfShadow: true, lampMap: true, ids: true, edges: true },
};
const VERT = '#version 300 es\nin vec2 aPosition;\nout vec2 vTextureCoord;\nvoid main() { vTextureCoord = aPosition; gl_Position = vec4(aPosition, 0.0, 1.0); }\n';

/** A vertex shader that writes zeros to every input a fragment shader reads (its `in` lines, flat ones flat). */
function vertexFor(fragSource) {
  const outs = [];
  const sets = [];
  for (const m of fragSource.matchAll(/^(flat )?in (\w+) (\w+);/gm)) {
    outs.push(`${m[1] || ''}out ${m[2]} ${m[3]};`);
    sets.push(`  ${m[3]} = ${m[2]}(0);`);
  }
  return `#version 300 es\nin vec2 aPosition;\n${outs.join('\n')}\nvoid main() {\n${sets.join('\n')}\n  gl_Position = vec4(aPosition, 0.0, 1.0);\n}\n`;
}

/** --program sprite: name -> [fragment source, vertex source], as the engine builds them (E-422, E-519). */
async function spriteVariants() {
  const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
  const { withShaderChunks } = await mod('src/render/shaderChunks.js');
  const { pixelDepthFragment } = await mod('src/render/pixelDepth.js');
  const { faceFragmentGlsl } = await mod('src/render/faceMap.js');
  const { setTwinFormat } = await mod('src/render/twinTexel.js');
  const read = (p) => withShaderChunks(fs.readFileSync(path.join(repoRoot, p), 'utf8'));
  const color = read('src/shaders/instancedSprite.frag.glsl');
  const face = read('src/shaders/faceMap.frag.glsl');
  const out = { spriteColour: color };
  for (const format of ['heightAndNormal', 'heightOnly', 'normalOnly']) {
    setTwinFormat(format);
    out[`opaque-${format}`] = pixelDepthFragment(color, { gbuf: true });
    out[`edge-${format}`] = pixelDepthFragment(color, { gbuf: true, edge: true });
    out[`gbuffer-${format}`] = faceFragmentGlsl(face, { gbuf: true });
  }
  out.vertexDepth = pixelDepthFragment(color, { gbuf: true, vertexDepth: true });
  setTwinFormat('heightAndNormal');
  return Object.fromEntries(Object.entries(out).map(([k, src]) => [k, [src, vertexFor(src)]]));
}
const PROGRAMS = args.program === 'sprite'
  ? await spriteVariants()
  : Object.fromEntries(Object.entries(VARIANTS).map(([k, flags]) => [k, [full(lightingSource(frag, flags).replace(/MAX_LIGHTS/g, maxLights)), VERT]]));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--mute-audio'] });
try {
  const page = await browser.newPage();
  await page.setContent('<canvas id="c" width="64" height="64"></canvas>');
  for (const [name, [src, vert]] of Object.entries(PROGRAMS)) {
    const r = await page.evaluate(([vs, fs]) => {
      const gl = document.getElementById('c').getContext('webgl2');
      const dbg = gl.getExtension('WEBGL_debug_shaders');
      const mk = (type, s) => { const sh = gl.createShader(type); gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
      const v = mk(gl.VERTEX_SHADER, vs);
      const f = mk(gl.FRAGMENT_SHADER, fs);
      const fragOk = gl.getShaderParameter(f, gl.COMPILE_STATUS);
      const p = gl.createProgram();
      gl.attachShader(p, v);
      gl.attachShader(p, f);
      const t0 = performance.now();
      gl.linkProgram(p);
      const ok = gl.getProgramParameter(p, gl.LINK_STATUS);
      const linkMs = performance.now() - t0;
      return { fragOk, ok, linkMs: Math.round(linkMs), log: fragOk ? '' : gl.getShaderInfoLog(f), hlsl: dbg ? dbg.getTranslatedShaderSource(f) : null };
    }, [vert, src]);
    if (r.hlsl) fs.writeFileSync(path.join(out, `${name}.hlsl`), r.hlsl);
    fs.writeFileSync(path.join(out, `${name}.glsl`), src);
    console.log(`${name}: compile ${r.fragOk ? 'ok' : 'FAILED'}, link ${r.ok ? 'ok' : 'FAILED'} in ${r.linkMs} ms, HLSL ${r.hlsl ? `${r.hlsl.length} chars` : 'unavailable'}${r.log ? `\n${r.log}` : ''}`);
  }
} finally {
  await browser.close();
}
console.log(`wrote ${out}`);
