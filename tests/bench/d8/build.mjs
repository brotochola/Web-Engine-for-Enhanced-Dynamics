// Bundle a WeedJS Node kernel into one ES module that d8 can run: node:* modules become small stubs, `process`
// is a shim with the given argv, and every module keeps its own import.meta.url (so isCli() is true only for the
// entry). The engine code is bundled as is (no minify).
// N-236: D8KIT_NATIVE=1 leaves the engine's own files (the repo's src/) native ES modules that d8 loads itself, as
// Chrome's --src runs do: esbuild turns every top-level const of a bundled module into var, which changes what
// TurboFan folds. It cuts both ways: a bundled rebuildChecked ran 43 ns an entity against 25 native (2026-11-16), and
// bodyPackMicrobench 187 ops/s bundled against 114 native (2026-11-22). Say the mode beside any d8 timing. In native
// mode the kernel and its tests/ helpers are bundled and the shims go to <out>.prelude.js, a plain script d8 must run
// before the module (runKernels.sh passes it), since a native module evaluates before any banner. Write <out> inside
// the repo's tests/bench (and delete it after) when the kernel imports a worker by a relative path.
//   node build.mjs <repo-relative kernel> <out.mjs> [kernel args...]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { STUBS, d8Prelude } from './shims.mjs';

// WEED_REPO points the kit at another tree.
const REPO = (process.env.WEED_REPO || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')).split(path.sep).join('/');
const esbuild = createRequire(path.join(REPO, 'package.json'))('esbuild');

const [kernel, out, ...kernelArgs] = process.argv.slice(2);
const entry = path.resolve(REPO, kernel);
const entryUrl = pathToFileURL(entry).href;

const banner = d8Prelude({ entry, args: kernelArgs, repo: REPO });

const BUNDLE_ALL = process.env.D8KIT_NATIVE !== '1';
const SRC_DIR = path.resolve(REPO, 'src') + path.sep;

const plugin = {
  name: 'd8',
  setup(b) {
    // N-236: a relative import into the repo's src/ stays an import of that file, by its absolute path (d8 imports a
    // plain path), so the engine's modules run as the browser runs them.
    if (!BUNDLE_ALL) {
      b.onResolve({ filter: /^\.{1,2}\// }, (a) => {
        const abs = path.resolve(a.resolveDir, a.path);
        if (!abs.startsWith(SRC_DIR)) return null;
        return { path: abs.split(path.sep).join('/'), external: true };
      });
    }
    b.onResolve({ filter: /^node:/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => {
      if (!STUBS[a.path]) throw new Error(`no d8 stub for ${a.path}`);
      return { contents: STUBS[a.path], loader: 'js' };
    });
    // Each module's own URL, as a literal.
    b.onLoad({ filter: /\.(m?js)$/ }, (a) => {
      const src = fs.readFileSync(a.path, 'utf8');
      if (!src.includes('import.meta.url')) return null;
      return { contents: src.split('import.meta.url').join(JSON.stringify(pathToFileURL(a.path).href)), loader: 'js' };
    });
  },
};

const prelude = out.replace(/\.m?js$/, '') + '.prelude.js';
if (BUNDLE_ALL) {
  if (fs.existsSync(prelude)) fs.rmSync(prelude);
} else {
  fs.writeFileSync(prelude, banner + '\n');
}
await esbuild.build({
  entryPoints: [entry], bundle: true, format: 'esm', platform: 'neutral', target: 'esnext', outfile: out,
  ...(BUNDLE_ALL ? { banner: { js: banner } } : {}), plugins: [plugin], logLevel: 'warning', minify: false, keepNames: false,
});
console.log(`built ${out} from ${kernel} (${entryUrl})${BUNDLE_ALL ? ', all bundled' : `, src/ native; run ${prelude} first`}`);
