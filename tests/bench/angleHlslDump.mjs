#!/usr/bin/env node
/**
 * The HLSL ANGLE makes of a WebGL program (E-406): compiles each program in headed Chrome's WebGL2 (ANGLE on D3D11) and
 * writes its translated source (WEBGL_debug_shaders) to <out>/<name>.hlsl, with its link time. tests/bench/
 * d3dShaderStats.ps1 then compiles those with the system's d3dcompiler_47 and reports instruction slots, temp registers
 * and texture fetches. The programs come from one of two places:
 *  - Built from the engine's sources here, as the engine builds them (no scene), each with a stand-in vertex shader that
 *    writes the fragment shader's inputs: group `light`, the light pass's fragment shader by flag (faceMap.js
 *    lightingSource: plain, flat, light3d, predator...), the default; group `sprite` (E-422, E-519), the sprite
 *    programs' fragment shaders (the colour pass's, plain and with pixel depth: the opaque program, the edge one, the
 *    vertex-depth one; the G-buffer's, with words), with the twin page in each format.
 *  - From a running scene (--scene, --scene-export, --query): every WebGL program the Pixi worker holds (Pixi's GlProgram
 *    objects reachable from its renderer: the batches' shaders, the passes', Pixi's own), with its real vertex shader,
 *    named by Pixi's program name (the `#define SHADER_NAME` GlProgram writes from its `name`: `<batch>-opaque-rows`,
 *    `decal-tiles`...). Such a program also gets <name>.vs.hlsl and <name>.vert.glsl: its vertex shader's HLSL (the
 *    fetches a vertex makes for its pose and statics), which d3dShaderStats.ps1 compiles as vs_5_0.
 * --program <name|regex>: `light` or `sprite` (no scene) picks that group; anything else is a regular expression (case
 *   ignored) matched against each program's name, its `<group>/<name>` and its sources' #define lines. Without it: the
 *   light pass's variants (no scene), or every program the scene drew with (Pixi bound it at least once).
 * --list: print every program it can see, the picked ones marked with *, and stop (without --scene, no browser starts).
 *
 *   node tests/bench/angleHlslDump.mjs [--program light|sprite|<regex>] [--list] [--out dir] [--max-lights 16]
 *     [--channel chrome|chromium]
 *   node tests/bench/angleHlslDump.mjs --scene /demos/bunnyMarkScene/bunnyMarkScene.js --scene-export BunnyMarkScene [--query k=v]
 *     [--warmup-ms 8000] [--program <regex>] [--list] [--out dir] [--viewport WxH] [--channel chrome|chromium]
 * --out: tests/results/angle-hlsl, a scene's under it in a folder named by its export. --channel: chrome (the installed
 * Chrome, the discrete GPU here) or chromium (Playwright's, the integrated one). From Git Bash set MSYS_NO_PATHCONV=1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { openBenchScene, viewportArg } from './glFrameRecorder.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const importSrc = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);

/** The groups built from the engine's sources (no scene). */
export const BUILT_GROUPS = ['light', 'sprite'];

const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const full = (s) => (s.startsWith('#version') ? s : HEADER + s);
const LIGHT_VARIANTS = {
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
const LIGHT_VERTEX = '#version 300 es\nin vec2 aPosition;\nout vec2 vTextureCoord;\nvoid main() { vTextureCoord = aPosition; gl_Position = vec4(aPosition, 0.0, 1.0); }\n';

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

/** Group `light`: the light pass's fragment shader by flag (E-406), MAX_LIGHTS set to `maxLights`. */
async function lightPrograms(maxLights) {
  const { lightingSource } = await importSrc('src/render/faceMap.js');
  const frag = fs.readFileSync(path.join(repoRoot, 'src/shaders/lightingBasic.frag.glsl'), 'utf8');
  return Object.entries(LIGHT_VARIANTS).map(([name, flags]) => ({
    group: 'light', name, fragment: full(lightingSource(frag, flags).replace(/MAX_LIGHTS/g, maxLights)), vertex: LIGHT_VERTEX, realVertex: false,
  }));
}

/** Group `sprite`: the sprite programs' fragment shaders, as the engine builds them (E-422, E-519). */
async function spritePrograms() {
  const { withShaderChunks } = await importSrc('src/render/shaderChunks.js');
  const { pixelDepthFragment } = await importSrc('src/render/pixelDepth.js');
  const { faceFragmentGlsl } = await importSrc('src/render/faceMap.js');
  const { setTwinFormat } = await importSrc('src/render/twinTexel.js');
  const read = (p) => withShaderChunks(fs.readFileSync(path.join(repoRoot, p), 'utf8'));
  const color = read('src/shaders/instancedSprite.frag.glsl');
  const face = read('src/shaders/faceMap.frag.glsl');
  const out = { spriteColour: color };
  for (const format of ['heightAndNormal', 'normalOnly']) {
    setTwinFormat(format);
    out[`opaque-${format}`] = pixelDepthFragment(color, { gbuf: true });
    out[`edge-${format}`] = pixelDepthFragment(color, { gbuf: true, edge: true });
    out[`gbuffer-${format}`] = faceFragmentGlsl(face, { gbuf: true });
  }
  out.vertexDepth = pixelDepthFragment(color, { gbuf: true, vertexDepth: true });
  setTwinFormat('heightAndNormal');
  return Object.entries(out).map(([name, src]) => ({ group: 'sprite', name, fragment: src, vertex: vertexFor(src), realVertex: false }));
}

/** Every program built from the engine's sources: `light`'s, then `sprite`'s. */
export async function builtPrograms({ maxLights = '16' } = {}) {
  return [...(await lightPrograms(String(maxLights))), ...(await spritePrograms())];
}

/**
 * Runs in the Pixi worker (Playwright sends its source, so it is self-contained): every Pixi GlProgram reachable from
 * the worker's renderer (self.pixiRenderer: its batches' shaders, Pixi's application and systems), walked over own data
 * properties, arrays, Maps and Sets, with no getter run and no typed array read; one per source pair, with whether Pixi
 * bound it (its program data is in the shader system's `_programDataHash`, keyed by the GlProgram's `_key`).
 */
export function programsInWorker({ maxVisits = 3000000 } = {}) {
  const GlProgram = self.PIXI && self.PIXI.GlProgram;
  const px = self.pixiRenderer;
  if (!GlProgram || !px) return { error: 'no Pixi renderer in this worker' };
  const renderer = px.pixiApp && px.pixiApp.renderer;
  if (!renderer || !renderer.gl) return { error: 'no WebGL renderer in the Pixi worker (a WebGPU backend? --query backend=webgl)' };
  const bound = (renderer.shader && renderer.shader._programDataHash) || {};
  const found = new Map();
  const seen = new Set();
  const stack = [px];
  const push = (v) => {
    if (v !== null && typeof v === 'object' && !seen.has(v)) stack.push(v);
  };
  let visits = 0;
  while (stack.length > 0 && visits < maxVisits) {
    const o = stack.pop();
    if (seen.has(o)) continue;
    seen.add(o);
    visits++;
    try {
      if (o instanceof GlProgram) {
        if (typeof o.vertex !== 'string' || typeof o.fragment !== 'string') continue; // destroyed
        const key = `${o.vertex}\n//--\n${o.fragment}`;
        const used = o._key !== undefined && bound[o._key] !== undefined;
        const had = found.get(key);
        if (had) had.used = had.used || used;
        else found.set(key, { vertex: o.vertex, fragment: o.fragment, used });
        continue;
      }
      if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && o instanceof SharedArrayBuffer)) continue;
      if (o instanceof Map) {
        for (const [k, v] of o) {
          push(k);
          push(v);
        }
      } else if (o instanceof Set) {
        for (const v of o) push(v);
      } else if (Array.isArray(o)) {
        for (let i = 0; i < o.length; i++) push(o[i]);
      } else {
        for (const k of Object.keys(o)) {
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d && 'value' in d) push(d.value);
        }
      }
    } catch {
      // A host object that refuses to be read: its contents are not walked.
    }
  }
  return { visits, truncated: stack.length > 0, programs: [...found.values()] };
}

/**
 * A program's name from Pixi's `#define SHADER_NAME <name>-fragment[-N]` (GlProgram writes it from its `name` option and
 * numbers a repeat), as `<name>[-N]`; a source that names itself keeps its name; '' when there is none.
 */
export function programName(fragment) {
  const m = /^[ \t]*#define[ \t]+SHADER_NAME[ \t]+(\S+)/m.exec(fragment);
  return m ? m[1].replace(/-fragment(-\d+)?$/, '$1') : '';
}

/** programsInWorker's programs as records: group `scene`, a name each (made safe for a file, a repeat numbered ~2). */
export function sceneProgramRecords(found) {
  const count = new Map();
  const records = found.map((p, i) => {
    const base = (programName(p.fragment) || `program-${i + 1}`).replace(/[^\w.-]/g, '_');
    const n = (count.get(base) || 0) + 1;
    count.set(base, n);
    return { group: 'scene', name: n > 1 ? `${base}~${n}` : base, vertex: p.vertex, fragment: p.fragment, realVertex: true, used: p.used };
  });
  return records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const defineLines = (src) => src.split('\n').filter((line) => /^[ \t]*#define\b/.test(line));

/**
 * The programs `--program` picks: none given, the light pass's variants (no scene) or the ones the scene drew with
 * (all, if it drew with none); `light` or `sprite` (no scene), that group; else a regular expression, case ignored,
 * matched against each program's name, its `<group>/<name>` and each #define line of its sources.
 */
export function pickPrograms(programs, pattern, fromScene) {
  if (pattern === undefined) {
    if (!fromScene) return programs.filter((p) => p.group === 'light');
    const used = programs.filter((p) => p.used);
    return used.length > 0 ? used : programs;
  }
  const s = String(pattern);
  if (!fromScene && BUILT_GROUPS.includes(s)) return programs.filter((p) => p.group === s);
  const re = new RegExp(s, 'i');
  return programs.filter((p) => re.test(p.name) || re.test(`${p.group}/${p.name}`)
    || defineLines(p.vertex).some((l) => re.test(l)) || defineLines(p.fragment).some((l) => re.test(l)));
}

/** --list's lines: each program, * where picked, whether the scene drew with it, its shaders' lengths. */
export function formatProgramList(programs, picked) {
  const marked = new Set(picked);
  const width = Math.max(...programs.map((p) => p.group.length + 1 + p.name.length), 4);
  const lines = (src) => src.split('\n').length;
  return programs.map((p) => {
    const use = p.used === undefined ? '' : `${(p.used ? 'used' : 'not used').padEnd(8)}  `;
    return `${marked.has(p) ? '*' : ' '} ${`${p.group}/${p.name}`.padEnd(width)}  ${use}` +
      `vertex ${lines(p.vertex)} lines${p.realVertex ? '' : ' (a stand-in)'}, fragment ${lines(p.fragment)} lines`;
  });
}

/**
 * Runs in a page: compiles and links one program (`vs`, `fs`) in the page's WebGL2 context and returns each shader's
 * status, the logs of what failed, the link time and ANGLE's translation of each shader (null without
 * WEBGL_debug_shaders); the objects are deleted after.
 */
function compileInPage([vs, fs]) {
  const gl = document.getElementById('c').getContext('webgl2');
  const dbg = gl.getExtension('WEBGL_debug_shaders');
  const mk = (type, s) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    return sh;
  };
  const v = mk(gl.VERTEX_SHADER, vs);
  const f = mk(gl.FRAGMENT_SHADER, fs);
  const vertOk = gl.getShaderParameter(v, gl.COMPILE_STATUS);
  const fragOk = gl.getShaderParameter(f, gl.COMPILE_STATUS);
  const p = gl.createProgram();
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  const t0 = performance.now();
  gl.linkProgram(p);
  const ok = gl.getProgramParameter(p, gl.LINK_STATUS);
  const linkMs = performance.now() - t0;
  const log = [
    vertOk ? '' : `vertex: ${gl.getShaderInfoLog(v)}`,
    fragOk ? '' : `fragment: ${gl.getShaderInfoLog(f)}`,
    ok || !vertOk || !fragOk ? '' : `link: ${gl.getProgramInfoLog(p)}`,
  ].filter(Boolean).join('\n');
  const r = {
    vertOk, fragOk, ok, linkMs: Math.round(linkMs), log,
    hlsl: dbg ? dbg.getTranslatedShaderSource(f) : null, vertexHlsl: dbg ? dbg.getTranslatedShaderSource(v) : null,
  };
  gl.deleteProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  return r;
}

/** Compiles each of `programs` in a page of `browser` and writes its files to `out`, a line each. */
async function dumpPrograms(browser, programs, out) {
  fs.mkdirSync(out, { recursive: true });
  const page = await browser.newPage();
  await page.setContent('<canvas id="c" width="64" height="64"></canvas>');
  for (const p of programs) {
    const r = await page.evaluate(compileInPage, [p.vertex, p.fragment]);
    if (r.hlsl) fs.writeFileSync(path.join(out, `${p.name}.hlsl`), r.hlsl);
    fs.writeFileSync(path.join(out, `${p.name}.glsl`), p.fragment);
    if (p.realVertex) {
      if (r.vertexHlsl) fs.writeFileSync(path.join(out, `${p.name}.vs.hlsl`), r.vertexHlsl);
      fs.writeFileSync(path.join(out, `${p.name}.vert.glsl`), p.vertex);
    }
    const ok = (b) => (b ? 'ok' : 'FAILED');
    const sizes = r.hlsl ? `HLSL ${r.hlsl.length} chars${p.realVertex && r.vertexHlsl ? `, vertex's ${r.vertexHlsl.length}` : ''}` : 'HLSL unavailable';
    console.log(`${p.name}: compile ${ok(r.fragOk)}${p.realVertex ? ` (vertex ${ok(r.vertOk)})` : ''}, link ${ok(r.ok)} in ${r.linkMs} ms, ${sizes}` +
      `${r.log ? `\n${r.log}` : ''}`);
  }
  await page.close();
}

/** The scene's programs (programsInWorker), read once it has run `opts.warmupMs`; its page closed after. */
async function scenePrograms(browser, port, opts) {
  const { page, worker } = await openBenchScene(browser, port, opts);
  const found = await worker.evaluate(programsInWorker, { maxVisits: 3000000 });
  await rememberBenchWindow(page);
  await page.close();
  if (found.error) throw new Error(found.error);
  console.log(`${found.programs.length} WebGL programs in ${opts.sceneExport}'s Pixi worker (${found.visits} objects walked` +
    `${found.truncated ? '; stopped at the limit, some may be missing' : ''})`);
  return sceneProgramRecords(found.programs);
}

async function main() {
  const args = parseArgs();
  const fromScene = typeof args.scene === 'string';
  if ((fromScene && typeof args['scene-export'] !== 'string') || args.program === true) {
    console.error('usage: angleHlslDump.mjs [--program light|sprite|<regex>] [--list] [--out dir] [--max-lights 16] [--channel chrome|chromium]\n' +
      '       angleHlslDump.mjs --scene <module> --scene-export <Class> [--query k=v] [--warmup-ms 8000] [--program <regex>] [--list] ' +
      '[--out dir] [--viewport WxH] [--channel chrome|chromium]');
    process.exitCode = 2;
    return;
  }
  const channel = typeof args.channel === 'string' ? args.channel : 'chrome';
  let server = null;
  let browser = null;
  try {
    let programs;
    if (fromScene) {
      server = await createStaticBenchmarkServer(repoRoot);
      browser = await chromium.launch({ headless: false, channel, args: ['--mute-audio', ...benchWindowArgs()] });
      programs = await scenePrograms(browser, server.port, {
        scene: args.scene, sceneExport: String(args['scene-export']), query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
        warmupMs: Number(args['warmup-ms'] ?? 8000), ...viewportArg(args.viewport),
      });
    } else {
      programs = await builtPrograms({ maxLights: String(args['max-lights'] || 16) });
    }
    let picked;
    try {
      picked = pickPrograms(programs, args.program, fromScene);
    } catch (e) {
      console.error(`--program: ${e.message}`);
      process.exitCode = 2;
      return;
    }
    if (args.list || picked.length === 0) {
      if (picked.length === 0) console.error(`no program matches --program ${args.program}; the programs:`);
      for (const line of formatProgramList(programs, picked)) console.log(line);
      if (picked.length === 0) process.exitCode = 1;
      return;
    }
    if (!browser) browser = await chromium.launch({ headless: false, channel, args: ['--mute-audio'] });
    const out = path.resolve(String(args.out || path.join(repoRoot, 'tests/results/angle-hlsl', fromScene ? String(args['scene-export']) : '')));
    await dumpPrograms(browser, picked, out);
    console.log(`wrote ${out}`);
  } finally {
    await browser?.close();
    await server?.close?.();
  }
}

if (isCli(import.meta.url)) await main();
