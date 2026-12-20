import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from '../tests/bench/benchChromium.mjs';
import { BUNDLE_ARTIFACTS, FILE_MODE_ARTIFACTS, FILE_MODE_DIR, SCENE_WORKER_NAMES } from './buildBundle.js';
import { createStaticBenchmarkServer } from '../tests/helpers/createStaticBenchmarkServer.mjs';
import { analyzePng, captureCanvasPng } from '../tests/helpers/visualPngCompare.mjs';
import { BOX2D_MEMORY_MB_DEFAULT } from '../src/box2d/box2dMemory.js';
import { box2dBlockPages } from '../src/util/box2dEngineBlock.js';

const MB = 1024 * 1024;
/** Of the 8 squares of attachedDecorationSmokeScene.js, 64 world px each: half of one, whatever the canvas scale. */
const ATTACHED_SMOKE_MIN_PIXELS = 2000;

/**
 * Box2D's own share of its memory on the page: the whole memory less the pages Phase 4 grew it by for the engine's
 * block (scene.box2dBlock), which physics.wasmMemoryMB does not count.
 */
async function box2dOwnBytes(page) {
  const { total, block } = await page.evaluate(() => {
    const scene = window.game?.currentScene;
    return { total: scene?.box2dHotFields?.sab?.byteLength ?? 0, block: scene?.box2dBlock?.bytes ?? 0 };
  });
  return total - (block > 0 ? box2dBlockPages(block) * 65536 : 0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const ENGINE_WASM_SHA256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'src', 'wasm', 'engine.wasm'))).digest('hex');

const missing = BUNDLE_ARTIFACTS.filter((name) => !fs.existsSync(path.join(dist, name)));
if (missing.length) {
  console.error(
    `Missing dist artifacts: ${missing.join(', ')}. Run pnpm make_bundle (or test:bundle:build).`,
  );
  process.exit(1);
}

// The file mode (SST-8), when this dist/ was built with it (buildBundle.js --files): the same scene, its workers
// started from the files beside the bundle.
const fileModeBundles = fs.existsSync(path.join(dist, FILE_MODE_DIR))
  ? FILE_MODE_ARTIFACTS.map((name) => `${FILE_MODE_DIR}/${name}`)
  : [];
const missingFileMode = fileModeBundles.filter((name) => !fs.existsSync(path.join(dist, name)));
if (missingFileMode.length) {
  console.error(`dist/${FILE_MODE_DIR}/ lacks ${missingFileMode.join(', ')}: run node scripts/buildBundle.js --files.`);
  process.exit(1);
}
if (!fileModeBundles.length) console.log(`dist/${FILE_MODE_DIR}/ not built (node scripts/buildBundle.js --files): file mode skipped`);

const server = await createStaticBenchmarkServer(root);
// Muted: a headless Chrome plays on the machine's speakers otherwise.
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
let failed = false;

try {
  for (const bundle of [...BUNDLE_ARTIFACTS, ...fileModeBundles]) {
    const errors = [];
    const page = await browser.newPage();
    const workerUrls = [];
    page.on('worker', (w) => workerUrls.push(w.url()));
    const fileModeRequests = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    // npm installs ship dist/ only: a bundle must not reach into /src/ (this server has it, a game's would not).
    const srcRequests = [];
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith('/src/')) srcRequests.push(p);
      if (p.startsWith(`/dist/${FILE_MODE_DIR}/`)) fileModeRequests.push(p);
    });

    const url = `http://127.0.0.1:${server.port}/dist/smoke.html?bundle=${encodeURIComponent(bundle)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

    const result = await page.waitForFunction(() => {
      const info = document.getElementById('info');
      const text = info ? info.textContent || '' : '';
      if (/error|fail/i.test(text) && !/Loading/i.test(text)) return { ok: false, text };
      if (/ready|running|balls|spawn|fps/i.test(text)) return { ok: true, text };
      return null;
    }, { timeout: 90000 }).then((h) => h.jsonValue()).catch(async () => {
      const text = await page.locator('#info').textContent().catch(() => '');
      return { ok: false, text: text || 'timeout' };
    });

    let canvasBlack = false;
    if (result?.ok) {
      const visualReady = await page.waitForFunction(
        () => Boolean(window.__weedVisual?.ready),
        undefined,
        { timeout: 90000 },
      ).then(() => true).catch(() => false);
      if (!visualReady) {
        result.ok = false;
        result.text = `${result.text || ''} (workers never ready)`;
      } else {
        await page.locator('#info').evaluate((el) => {
          el.style.display = 'none';
        }).catch(() => {});
        // `ready` is the renderer's first frame counted, which can still be an empty one: the capture tries again for
        // up to 5 s before it calls the canvas black (one bundle in two runs of eight read black there, at random).
        let analysis = await analyzePng(page, await captureCanvasPng(page));
        let tries = 1;
        for (; analysis.nonBlack < 100 && tries < 20; tries++) {
          await page.waitForTimeout(250);
          analysis = await analyzePng(page, await captureCanvasPng(page));
        }
        console.log(`  canvas: nonBlack=${analysis.nonBlack}/${analysis.pixels} max=${analysis.maxChannel}`
          + (tries > 1 ? ` (capture ${tries})` : ''));
        if (analysis.nonBlack < 100) {
          canvasBlack = true;
        }
      }
    }

    // ESM bundles: named imports work and are the same objects as WEED.X.
    if (result?.ok && bundle.includes('.esm.')) {
      const bad = await page.evaluate(async (file) => {
        const mod = await import(`/dist/${file}`);
        const names = ['Scene', 'GameEngine', 'GameObject', 'RigidBody', 'Collider', 'Tween', 'Camera', 'Keyboard'];
        return names.filter((n) => typeof mod[n] !== 'function' || mod[n] !== mod.default[n]);
      }, bundle).catch((e) => [`import failed: ${e.message}`]);
      if (bad.length) {
        result.ok = false;
        result.text = `${result.text || ''} (named exports missing or not WEED.X: ${bad.join(', ')})`;
      } else {
        console.log('  named exports OK');
      }
      // WEED.params follows loadScene's { params }: a getter, or the bundle's frozen copy keeps the page's query.
      const liveParams = await page.evaluate(async (file) => {
        const { default: WEED } = await import(`/dist/${file}`);
        return typeof Object.getOwnPropertyDescriptor(WEED, 'params')?.get === 'function';
      }, bundle).catch(() => false);
      if (!liveParams) {
        result.ok = false;
        result.text = `${result.text || ''} (WEED.params is not a getter)`;
      } else {
        console.log('  WEED.params live');
      }
    }

    // Box2D's memory size travels in the physics worker's name (physics.wasmMemoryMB); a bundle that
    // lost it would get the glue's 512 MB fallback.
    if (result?.ok) {
      const reserved = await box2dOwnBytes(page);
      if (reserved !== BOX2D_MEMORY_MB_DEFAULT * MB) {
        result.ok = false;
        result.text = `${result.text || ''} (Box2D memory ${reserved / MB} MB, expected ${BOX2D_MEMORY_MB_DEFAULT})`;
      } else {
        console.log(`  Box2D memory ${BOX2D_MEMORY_MB_DEFAULT} MB OK`);
      }
    }

    // SST-2: the page compiles engine.wasm once, from WEED.EngineWasmUrl: it must hold the committed module.
    if (result?.ok) {
      const digest = await page.evaluate(async () => {
        const href = window.WEED?.EngineWasmUrl;
        if (typeof href !== 'string') return `EngineWasmUrl is ${href}`;
        const response = await fetch(href);
        const bytes = href.startsWith('data:application/gzip')
          ? await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
          : await response.arrayBuffer();
        return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
      }).catch((e) => `EngineWasmUrl unreadable: ${e.message}`);
      if (digest !== ENGINE_WASM_SHA256) {
        result.ok = false;
        result.text = `${result.text || ''} (WEED.EngineWasmUrl: ${digest.length === 64 ? 'not engine.wasm' : digest})`;
      } else {
        console.log('  EngineWasmUrl holds engine.wasm');
      }
    }

    await page.close();

    // The file mode loads every worker's code, Box2D and both wasm modules from its folder over HTTP (cacheable);
    // the single-file bundle makes them all from its strings. Its engine workers are blobs that importScripts
    // their files; Box2D starts from its file.
    if (result?.ok && bundle.startsWith(`${FILE_MODE_DIR}/`)) {
      const needed = [
        // customWorkerHost starts only for a scene with workers of its own, and lightingWorker only for a scene with
        // shadows or walls (LW-5): this one has neither.
        ...SCENE_WORKER_NAMES.filter((name) => name !== 'customWorkerHost' && name !== 'lightingWorker').map((name) => `/workers/${name}.min.js`),
        '/workers/worker_common.min.js',
        '/box2d/box2dWasm.js',
        '/box2d/box2dWasm.wasm',
      ];
      const notLoaded = needed.filter((suffix) => !fileModeRequests.some((p) => p.endsWith(suffix)));
      const engineWasm = fileModeRequests.some((p) => p.endsWith('.wasm') && !p.endsWith('/box2dWasm.wasm'));
      if (!engineWasm) notLoaded.push('the engine wasm');
      const box2dWorker = workerUrls.some((u) => u.endsWith('/box2d/box2dWasm.js'));
      if (notLoaded.length || !box2dWorker) {
        result.ok = false;
        result.text = `${result.text || ''} (file mode: not loaded ${notLoaded.join(', ') || 'none'}; `
          + `Box2D worker ${box2dWorker ? 'from its file' : 'missing'}; workers ${workerUrls.join(', ')})`;
      } else {
        const assetWorkers = fileModeRequests.filter((p) => /\/workers\/(atlas|tilemap)Worker\.min\.js$/.test(p)).length;
        console.log(`  file mode: ${fileModeRequests.length} requests to dist/${FILE_MODE_DIR}/, ${workerUrls.length} workers, ${assetWorkers} asset worker file(s)`);
      }
    }

    if (srcRequests.length && result) {
      result.ok = false;
      result.text = `${result.text || ''} (fetched ${srcRequests.length} file(s) from /src/, e.g. ${srcRequests[0]})`;
    }

    const fatal = errors.filter((e) =>
      /importScripts|worker_common|Failed to fetch|DecompressionStream|WebAssembly|wasm unavailable|invalid URL/i.test(e),
    );

    console.log(`${bundle}:`, result);
    if (fatal.length) {
      console.log('  fatal errors:');
      for (const e of fatal.slice(0, 8)) console.log('   ', e);
    }

    if (!result?.ok || fatal.length || canvasBlack) {
      failed = true;
      if (canvasBlack) console.log('  FAIL: canvas all-black');
      if (errors.length && !fatal.length) {
        console.log('  page errors:');
        for (const e of errors.slice(0, 8)) console.log('   ', e);
      }
    } else {
      console.log('  OK');
    }
  }

  // physics.wasmMemoryMB through a bundle: a size of its own, and one too small for the scene, which
  // must stop with the error that names the key rather than silently.
  const sized = BUNDLE_ARTIFACTS[0];
  for (const [mb, expectOutOfMemory] of [[64, false], [16, true]]) {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${server.port}/dist/smoke.html?bundle=${encodeURIComponent(sized)}&physicsMemoryMB=${mb}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let ok;
    let detail;
    if (expectOutOfMemory) {
      ok = await page
        .waitForFunction(() => /Box2D ran out of memory: physics\.wasmMemoryMB is 16 MB/.test(
          document.getElementById('fatal-error-overlay')?.textContent || ''), undefined, { timeout: 60000 })
        .then(() => true, () => false);
      detail = ok ? 'out-of-memory error on screen' : 'no out-of-memory error within 60 s';
    } else {
      const reserved = await page
        .waitForFunction(() => window.game?.currentScene?.box2dHotFields?.sab?.byteLength, undefined, { timeout: 60000 })
        .then(() => box2dOwnBytes(page), () => 0);
      ok = reserved === mb * MB;
      detail = `Box2D memory ${reserved / MB} MB`;
    }
    await page.close();
    console.log(`${sized} ?physicsMemoryMB=${mb}: ${detail} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) failed = true;
  }

  // N-115: the scene above draws no decoration. Here the only sprites are decorations attached to entities, so a
  // bundle that loses them reads black. Through the bench page, which maps /src/index.js to a dist ESM bundle (the
  // file mode's too: loadWaterfall --weed-bundle files/… loads it this way).
  for (const bundle of [...BUNDLE_ARTIFACTS, ...fileModeBundles].filter((name) => name.includes('.esm.'))) {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?weedBundle=${encodeURIComponent(bundle)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 60000 });
    await page.evaluate(() =>
      window.__WEED_BENCHMARK__.prepare({
        warmupMs: 1500,
        durationMs: 500,
        sampleIntervalMs: 100,
        sceneModule: '/tests/helpers/attachedDecorationSmokeScene.js',
        sceneExport: 'AttachedDecorationSmokeScene',
        canvasWidth: 640,
        canvasHeight: 360,
      }),
    );
    await page.waitForTimeout(2500);
    const { nonBlack } = await analyzePng(page, await captureCanvasPng(page));
    await page.close();
    const ok = nonBlack >= ATTACHED_SMOKE_MIN_PIXELS;
    console.log(`${bundle} attached decorations: ${nonBlack} pixels ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) failed = true;
  }

  // DX-MESSAGES: sendFast and send between entities on two logic workers, send from the page, and MyScene.send /
  // Scene.send from an entity in a bundle worker (whose Scene is SceneCore) back to the page's scene.
  for (const bundle of [...BUNDLE_ARTIFACTS, ...fileModeBundles].filter((name) => name.includes('.esm.'))) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?weedBundle=${encodeURIComponent(bundle)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 60000 });
    await page.evaluate(() =>
      window.__WEED_BENCHMARK__.prepare({
        warmupMs: 1500,
        durationMs: 500,
        sampleIntervalMs: 100,
        sceneModule: '/tests/helpers/messagesSmokeScene.js',
        sceneExport: 'MessagesSmokeScene',
        canvasWidth: 640,
        canvasHeight: 360,
      }),
    );
    const heard = await page
      .waitForFunction(
        () => {
          const h = window.__messagesSmoke;
          return h && h.viaScene.length === h.count && h.viaOwnClass.length === h.count ? h : null;
        },
        undefined,
        { timeout: 30000 },
      )
      .then((h) => h.jsonValue(), async () => page.evaluate(() => window.__messagesSmoke ?? null));
    await page.close();
    const ok = Boolean(heard) && heard.viaScene.length === heard.count && heard.viaOwnClass.length === heard.count;
    console.log(`${bundle} messages: ${JSON.stringify(heard)} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) {
      failed = true;
      for (const e of errors.slice(0, 8)) console.log('   ', e);
    }
  }

  // N-657: a scene whose files use the module forms the bundle's old import rewriter broke (a list of exports, a
  // destructured export, re-exports, a namespace import, import text in a string). Every worker imports them as they
  // are, so the sum a logic worker sends is the page's.
  for (const bundle of [...BUNDLE_ARTIFACTS, ...fileModeBundles].filter((name) => name.includes('.esm.'))) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    const url = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?weedBundle=${encodeURIComponent(bundle)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 60000 });
    const got = await page
      .evaluate(() =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: 1500,
          durationMs: 500,
          sampleIntervalMs: 100,
          sceneModule: '/tests/helpers/moduleFormsSmokeScene.js',
          sceneExport: 'ModuleFormsSmokeScene',
          canvasWidth: 640,
          canvasHeight: 360,
        }),
      )
      .then(() => page.waitForFunction(() => window.__moduleFormsSmoke ?? null, undefined, { timeout: 30000 }))
      .then((h) => h.jsonValue())
      .catch((e) => {
        errors.push(String(e));
        return null;
      });
    await page.close();
    const ok = Boolean(got) && got.worker.sum === got.page.sum && got.worker.url === got.page.url;
    console.log(`${bundle} module forms: ${JSON.stringify(got)} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) {
      failed = true;
      for (const e of errors.slice(0, 8)) console.log('   ', e);
    }
  }
} finally {
  await browser.close();
  await server.close();
}

if (failed) {
  console.error('bundle browser smoke failed');
  process.exitCode = 1;
} else {
  console.log(`smoke-bundle-browser OK (all ${BUNDLE_ARTIFACTS.length}${fileModeBundles.length ? `, and the file mode's ${fileModeBundles.length}` : ''})`);
}
