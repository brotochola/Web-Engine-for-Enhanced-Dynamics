/**
 * The builds kernelThroughBuild.mjs runs a kernel through. Each takes { kernels: [{ name, file }], dir } and returns
 * { [name]: the files d8 loads, in order }; a `.mjs` one is loaded as a module.
 *
 *   webpack         the product's worker pass (webpack.config.js, production), with each kernel as one more worker entry:
 *                   what two scene workers share comes from workers/worker_common.min.js, the rest is in its own chunk.
 *   esbuild-chunks  N-172's first trial (f42b6c34): ES module workers and esbuild's shared chunks, its own minifier.
 *   esbuild-chunks-terser  N-172's second (ab247001): the same, each file compressed by Terser after it.
 *   esbuild-chunks-aliases  the first again, every binding that crosses a file read through a local const
 *                   (d8/moduleAliases.mjs).
 *   esbuild-whole   ES modules again, each with all its code: no import between files.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { debugStubAliases } from '../../scripts/debugStubAliases.js';
import { kernelEntry, kernelSource } from './d8/kernelSource.mjs';
import { aliasModuleBindings } from './d8/moduleAliases.mjs';
import { STUBS } from './d8/shims.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const TESTS_DIR = path.join(root, 'tests') + path.sep;
const SCENE_WORKERS = ['spatialWorker', 'logicWorker', 'pixiWorker', 'particleWorker', 'preRenderWorker', 'customWorkerHost'];

/** How a kernel's report (writeReport) leaves d8, which writes no files: one line, this and the JSON text as a string. */
export const REPORT_MARK = '@@kernel-report ';

/** The stub of a node:* module; node:fs prints what it is asked to write. */
export function nodeStub(name) {
  const stub = STUBS[name];
  if (!stub) throw new Error(`no d8 stub for ${name}`);
  return stub.replace('writeFileSync() {}', () => `writeFileSync(_, text) { print(${JSON.stringify(REPORT_MARK)} + JSON.stringify(String(text))); }`);
}

async function buildWebpack({ kernels, dir }) {
  process.env.WEED_PROD = 'true';
  const webpack = require('webpack');
  const [config] = (await import(pathToFileURL(path.join(root, 'webpack.config.js')).href)).default;
  const kernelChunk = (name) => `workers/kernel_${name}`;
  const own = new Set(kernels.map((k) => kernelChunk(k.name)));
  config.context = root;
  config.output.path = dir;
  for (const k of kernels) {
    config.entry[kernelChunk(k.name)] = { import: kernelEntry(k.file, k.name, dir, root), publicPath: `${pathToFileURL(dir).href}/`, baseUri: 'about:blank' };
  }
  // A kernel does not count as a scene worker, so each engine module stays where the product has it.
  const common = config.optimization.splitChunks.cacheGroups.workerCommon;
  const sharedInProduct = common.test;
  common.test = (module, { chunkGraph }) => sharedInProduct(module, {
    chunkGraph: { getModuleChunksIterable: (m) => [...chunkGraph.getModuleChunksIterable(m)].filter((c) => !own.has(c.name)) },
  });
  // The kernel's own files go through the loader the engine's do.
  config.module.rules.push({ test: (file) => file.startsWith(TESTS_DIR), use: [config.module.rules[0].use, path.join(here, 'd8', 'kernelSource.mjs')] });
  config.plugins.push(new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
    const file = path.join(dir, `${resource.request.replace(/\W/g, '_')}.stub.mjs`);
    fs.writeFileSync(file, nodeStub(resource.request));
    resource.request = file;
  }));
  const stats = await new Promise((resolve, reject) => webpack(config, (e, s) => (e ? reject(e) : resolve(s))));
  if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }));
  return Object.fromEntries(kernels.map((k) => [k.name, [path.join(dir, `${kernelChunk(k.name)}.min.js`)]]));
}

/** The old trial's plugin (the production build's debug stubs, engine.wasm by a literal URL) and the kernels' needs. */
function esbuildPlugin() {
  const norm = (p) => path.resolve(p).toLowerCase();
  const stubs = new Map(Object.entries(debugStubAliases(root, true)).map(([from, to]) => [norm(from), to]));
  const wasm = pathToFileURL(path.join(root, 'src', 'wasm', 'engine.wasm')).href;
  return {
    name: 'weed-kernels',
    setup(build) {
      build.onResolve({ filter: /\.js$/ }, async (args) => {
        if (args.pluginData === 'weed' || args.kind === 'entry-point') return undefined;
        const r = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: 'weed' });
        const stub = r.errors.length === 0 && stubs.get(norm(r.path));
        return stub ? { path: stub } : r;
      });
      build.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'node-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'node-stub' }, (args) => ({ contents: nodeStub(args.path), loader: 'js' }));
      build.onLoad({ filter: /\.m?js$/ }, (args) => {
        const source = fs.readFileSync(args.path, 'utf8');
        if (args.path.startsWith(TESTS_DIR)) return { contents: kernelSource(source, args.path), loader: 'js' };
        if (/[\\/]wasm[\\/]engine\.js$/.test(args.path)) return { contents: source.split("'./engine.wasm', import.meta.url").join(JSON.stringify(wasm)), loader: 'js' };
        return undefined;
      });
    },
  };
}

/** @param {{ splitting: boolean, terser?: boolean, aliases?: boolean }} how */
async function buildEsbuild({ kernels, dir }, { splitting, terser = false, aliases = false }) {
  const esbuild = require('esbuild');
  const entries = Object.fromEntries(kernels.map((k) => [`kernel_${k.name}`, kernelEntry(k.file, k.name, dir, root)]));
  const workers = splitting ? Object.fromEntries(SCENE_WORKERS.map((name) => [name, `src/workers/${name}.js`])) : {};
  const built = await esbuild.build({
    absWorkingDir: root, entryPoints: { ...workers, ...entries }, outdir: dir, entryNames: '[name]', chunkNames: 'chunk-[hash]', outExtension: { '.js': '.mjs' },
    bundle: true, write: false, format: 'esm', splitting, target: 'chrome120', charset: 'utf8', legalComments: 'none',
    minifyWhitespace: true, minifyIdentifiers: true, minifySyntax: true, keepNames: true,
    define: { __WEED_BUILD_INPUTS__: '""' }, drop: ['debugger', 'console'], pure: ['console.debug', 'console.log'],
    logLevel: 'error', plugins: [esbuildPlugin()],
  });
  const texts = Object.fromEntries(built.outputFiles.map((file) => [path.basename(file.path), file.text]));
  for (const [name, text] of Object.entries(aliases ? aliasModuleBindings(texts) : texts)) {
    let code = text;
    if (terser) {
      const out = await require('terser').minify(code, { module: true, ecma: 2022, compress: { reduce_funcs: false, passes: 1 }, mangle: true, format: { comments: false } });
      code = out.code;
    }
    fs.writeFileSync(path.join(dir, name), code);
  }
  return Object.fromEntries(kernels.map((k) => [k.name, [path.join(dir, `kernel_${k.name}.mjs`)]]));
}

export const BUILDS = {
  webpack: buildWebpack,
  'esbuild-chunks': (job) => buildEsbuild(job, { splitting: true }),
  'esbuild-chunks-terser': (job) => buildEsbuild(job, { splitting: true, terser: true }),
  'esbuild-chunks-aliases': (job) => buildEsbuild(job, { splitting: true, aliases: true }),
  'esbuild-whole': (job) => buildEsbuild(job, { splitting: false }),
};
