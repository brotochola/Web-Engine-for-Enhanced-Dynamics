import path from 'path';
import os from 'os';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import webpack from 'webpack';
import TerserPlugin from 'terser-webpack-plugin';
import { MINIFY_RESERVED_NAMES } from './scripts/minifyReservedNames.js';
import { debugStubAliases as makeDebugStubAliases } from './scripts/debugStubAliases.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// After Terser and the obfuscator. An earlier stage is stripped (comments: false)
// or rewritten when OBFUSCATE=true.
const authorBanner = new webpack.BannerPlugin({
    banner: 'WeedJS by Facundo Saiegh — https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics',
    stage: webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE,
});

// Worker files that need to be bundled separately
const workerEntries = {
    'workers/logicWorker': './src/workers/logicWorker.js',
    'workers/pixiWorker': './src/workers/pixiWorker.js',
    'workers/spatialWorker': './src/workers/spatialWorker.js',
    'workers/miscWorker': './src/workers/miscWorker.js',
    'workers/preRenderWorker': './src/workers/preRenderWorker.js',
    // LW-5: a scene with lighting.shadows or lighting.walls starts it (src/util/lightingWorkerRule.js).
    'workers/lightingWorker': './src/workers/lightingWorker.js',
    // DX-CUSTOMWORKER: the host that runs a game's own worker class (one blob, however many custom workers a scene has).
    'workers/customWorkerHost': './src/workers/customWorkerHost.js',
    // The asset workers (src/core/assetWorkerClient.js): short-lived, each one file of its own (see workerCommon).
    'workers/atlasWorker': './src/workers/atlasWorker.js',
    'workers/tilemapWorker': './src/workers/tilemapWorker.js',
    // CR-39: the physics worker, one file of its own too: it shares little with the scene workers, and it should not
    // wait for their common code to start Box2D. buildBundle.js puts Box2D's glue and wasm beside it (never webpack).
    'workers/physicsWorker': './src/box2d/physicsWorker.js',
};
/** The entries that stay one file of their own, out of worker_common. */
const OWN_FILE_CHUNKS = new Set(['workers/atlasWorker', 'workers/tilemapWorker', 'workers/physicsWorker']);

// DX-BUNDLE: the page's code is built in the same pass as the workers', so a module both use is written once, in
// worker_common, and the single-file bundle carries it once. The bundle evaluates worker_common and then this entry,
// from their text (scripts/buildBundle.js): the entry's JSONP runtime takes a chunk pushed before it ran (the workers'
// importScripts runtime does not), its base URI is fixed because in a bundle the page names no file by URL (engine.wasm
// is a data URL, the worklet and the CSS come from the bundle's strings), and its exports are a variable the bundle reads.
const PAGE_CHUNK = 'page';
const pageEntry = {
    import: './src/index.js',
    chunkLoading: 'jsonp',
    publicPath: '',
    baseUri: 'about:blank',
    library: { type: 'var', name: '__weedPage' },
};

/** In how many scene workers' chunks (not the page's, not one of OWN_FILE_CHUNKS) a module is. */
function sceneWorkerChunkCount(module, chunkGraph) {
    let count = 0;
    for (const chunk of chunkGraph.getModuleChunksIterable(module)) {
        if (chunk.name && chunk.name !== PAGE_CHUNK && !OWN_FILE_CHUNKS.has(chunk.name)) count++;
    }
    return count;
}

/**
 * The page entry's export names, beside its chunk (page.exports.json): the ESM bundle declares each one, since it
 * takes them from the page code it evaluates and not from an import.
 */
class PageExportsPlugin {
    apply(compiler) {
        compiler.hooks.thisCompilation.tap('PageExportsPlugin', (compilation) => {
            compilation.hooks.processAssets.tap(
                { name: 'PageExportsPlugin', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
                () => {
                    const entry = compilation.entries.get(PAGE_CHUNK);
                    const module = entry && compilation.moduleGraph.getModule(entry.dependencies[0]);
                    const names = module && compilation.moduleGraph.getExportsInfo(module).getProvidedExports();
                    if (!Array.isArray(names)) {
                        compilation.errors.push(new webpack.WebpackError('PageExportsPlugin: the page entry has no static export list'));
                        return;
                    }
                    compilation.emitAsset(`${PAGE_CHUNK}.exports.json`, new webpack.sources.RawSource(JSON.stringify(names)));
                },
            );
        });
    }
}

// Check if we should obfuscate
const shouldObfuscate = process.env.OBFUSCATE === 'true';
// The build's input hash (scripts/buildBundle.js sets it): the atlas cache's key names the bundle's code by it.
const buildInputsDefine = new webpack.DefinePlugin({
    __WEED_BUILD_INPUTS__: JSON.stringify(process.env.WEED_BUILD_INPUTS || ''),
});
// N-250: webpack-obfuscator's import alone took about 46 s of every build; load it only for an obfuscated one.
// Required, not awaited at the top: webpack-cli 5 require()s a .js config, and Node 22 refuses to require() an
// ES module with a top-level await (ERR_REQUIRE_ASYNC_MODULE), so no bundle built at all.
const WebpackObfuscator = shouldObfuscate ? createRequire(import.meta.url)('webpack-obfuscator') : null;

// Production mode: swap debug modules with no-op stubs
const isProd = process.env.WEED_PROD === 'true';
const debugStubAliases = makeDebugStubAliases(__dirname, isProd);

// Obfuscator options
const obfuscatorOptions = {
    rotateStringArray: true,
    stringArray: true,
    stringArrayThreshold: 0.75,
    deadCodeInjection: false,
    debugProtection: false,
    disableConsoleOutput: false,
    identifierNamesGenerator: 'hexadecimal',
    log: false,
    numbersToExpressions: true,
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: true,
    splitStringsChunkLength: 10,
    transformObjectKeys: true,
    unicodeEscapeSequence: false
};

// Cap terser worker_threads parallelism. The default (cpus-1) can spawn 15+
// worker threads on big machines; each one gets V8's default ~2GB heap and
// can OOM ("Worker terminated due to reaching memory limit") while minifying
// the worker bundles that inline pixi + the whole src/ tree. A small fixed
// cap keeps build speed reasonable while bounding peak memory.
const TERSER_PARALLEL = Math.max(
    1,
    Math.min(4, (os.cpus().length || 2) - 1)
);

/** Terser's options; `console` says which console calls go. */
function terserOptions(compressConsole) {
    return {
        keep_classnames: true,
        compress: {
            ...compressConsole,
            drop_debugger: true,
            // E-469: terser writes a function with one caller in another scope into that caller as a function
            // expression called on the spot: a closure made at each call. reduce_funcs: false keeps it a function
            // (terser 5 still reads this "legacy" option for exactly that); one whose body is an expression is still inlined.
            reduce_funcs: false,
        },
        mangle: {
            reserved: MINIFY_RESERVED_NAMES,
        },
        format: {
            comments: false
        }
    };
}
const PAGE_ASSET = new RegExp(`^${PAGE_CHUNK}\\.min\\.js$`);
const COMMON_ASSET = /^workers\/worker_common\.min\.js$/;

const optimization = {
    minimize: true,
    minimizer: [
        // The workers' own code. The debug build keeps console.warn and console.error: the engine's warnings and
        // DX-GUARDS' run-time checks speak from the workers. Production drops every console call.
        new TerserPlugin({
            parallel: TERSER_PARALLEL,
            exclude: [PAGE_ASSET, COMMON_ASSET],
            terserOptions: terserOptions({ drop_console: isProd, pure_funcs: ['console.debug', 'console.log'] }),
            extractComments: false
        }),
        // The code the workers share, which the page runs too (DX-BUNDLE): console.warn and console.error stay in
        // production, as the page's code always kept them (Layer and others use them as API).
        new TerserPlugin({
            parallel: TERSER_PARALLEL,
            include: COMMON_ASSET,
            terserOptions: terserOptions({ drop_console: false, pure_funcs: ['console.debug', 'console.log'] }),
            extractComments: false
        }),
        // The page's own code: console.warn and console.error in production, console.log too in the debug build.
        new TerserPlugin({
            parallel: TERSER_PARALLEL,
            include: PAGE_ASSET,
            terserOptions: terserOptions({
                drop_console: false,
                pure_funcs: isProd ? ['console.debug', 'console.log'] : ['console.debug'],
            }),
            extractComments: false
        }),
    ]
};

// The engine's code for the single-file bundles: the workers, and the page's code (DX-BUNDLE, see pageEntry).
// The scene workers' shared modules are extracted once into workers/worker_common.min.js (import-scripts), which the
// page's code uses too. buildBundle.js embeds that chunk once and rewrites the workers' importScripts URL to a blob URL
// at createWorker() time.
const workersConfig = {
    mode: 'production',
    devtool: false,
    entry: { ...workerEntries, [PAGE_CHUNK]: pageEntry },
    output: {
        // buildBundle.js runs the debug and the production pass at once, each into a folder of its own.
        path: process.env.WEED_WORKERS_OUT_DIR || path.resolve(__dirname, 'dist'),
        filename: '[name].min.js',
        chunkFilename: '[name].min.js',
        // The page evaluates these chunks too, and in Node (the bundle's tests) there is no self.
        globalObject: 'globalThis',
        // The debug and the production chunks never share a registry when both bundles are evaluated in one page.
        chunkLoadingGlobal: isProd ? 'weedChunks' : 'weedDebugChunks',
        chunkLoading: 'import-scripts',
        enabledChunkLoadingTypes: ['import-scripts', 'jsonp'],
    },
    target: 'webworker',
    module: {
        // One chunk per entry: a dynamic import (the debug overlay, the save code) is part of its importer's chunk.
        parser: { javascript: { dynamicImportMode: 'eager' } },
    },
    optimization: {
        ...optimization,
        runtimeChunk: false,
        splitChunks: {
            chunks: 'all',
            minSize: 0,
            cacheGroups: {
                default: false,
                defaultVendors: false,
                workerCommon: {
                    name: 'workers/worker_common',
                    // A module two scene workers use. The page counts for nothing here (a module of the page and one
                    // worker stays in both, so no worker reaches its code across chunks for the page's sake), but the
                    // page takes from worker_common every module that lands there.
                    test: (module, { chunkGraph }) =>
                        /[\\/]src[\\/]/.test(module.nameForCondition() || '') && sceneWorkerChunkCount(module, chunkGraph) >= 2,
                    // The asset workers and physics stay whole: an atlas pack, a tilemap parse or Box2D should not
                    // start by loading the scene workers' common code for the few modules it shares with them.
                    chunks: (chunk) => !OWN_FILE_CHUNKS.has(chunk.name),
                    minChunks: 1,
                    priority: 10,
                    reuseExistingChunk: true,
                    enforce: true,
                },
            },
        },
    },
    plugins: [
        ...(shouldObfuscate ? [new WebpackObfuscator(obfuscatorOptions, [])] : []),
        authorBanner,
        buildInputsDefine,
        new PageExportsPlugin(),
    ],
    resolve: {
        extensions: ['.js'],
        alias: debugStubAliases,
        symlinks: false,
    },
    // N-251: modules and loaders by the path they were found at, not through a symlink (and Node's own resolution the
    // same way: buildBundle.js runs webpack with --preserve-symlinks). A worktree whose node_modules is a junction to
    // the main folder's resolved its loaders and style-loader's runtime into the main folder, and those paths went
    // into module identifiers and assets, so its bundles differed from the main folder's build of the same sources.
    resolveLoader: { symlinks: false },
};

export default [workersConfig];
