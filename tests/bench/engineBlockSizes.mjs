/**
 * E-678: the engine block's size by region, for a scene and a pool size, without a browser (a tool; it changes nothing in
 * the engine and measures no time).
 *
 * With physics the engine block (box2dEngineBlock.js) is a block of Box2D's memory: Box2D's own pages
 * (physics.wasmMemoryMB) and the block must fit the 2 GB a wasm32 memory takes. The block is the render-queue memory's
 * regions (renderQueueMemory.js renderQueueMemoryMap) and the spatial publish regions after them. This builds the scene as
 * Scene.init does up to the block's plan (the scene's own constructor and config, its piece characters read from their
 * files, the GPU's limits) and lists every region with its bytes, the bytes a unit of the knob (a character), and the plan
 * the engine makes: whether the block fits and by how much it passes.
 *
 *   node tests/bench/engineBlockSizes.mjs                      lpcCrowdScene ?variety=8 at 100 000 and 179 000 characters
 *   node tests/bench/engineBlockSizes.mjs --at 50000,100000,200000 --top 30
 *   node tests/bench/engineBlockSizes.mjs --scene /tests/bench/stressScenes/keyedPackStressScene.js \
 *     --scene-export KeyedPackStressScene --knob sprites --query "" --at 385000
 *   --json out.json                                            every region of every size, as JSON
 *   --max-texture N                                            the GPU's largest texture side (default 32768, the GTX 1650's
 *                                                              WebGL): the keyed statics table's room, asked only past the
 *                                                              portable limits, as Scene.init asks
 *   From Git Bash set MSYS_NO_PATHCONV=1 for --scene, or /tests/... becomes C:/Program Files/Git/tests/...
 *
 * Each size is built in a child process of its own: a scene module reads its query when it is imported. Not counted:
 * the blocks of Box2D's memory made once the atlas is in (the sun frames' pool, the emit's texture tables, N-719's opaque
 * pass's frame tables: a few MB).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isCli, parseArgs } from './microbenchHelpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(ROOT, p)).href;
const MB = 1048576;
/** Box2D's module imports at most 32768 pages of 64 KB (box2dEngineBlock.js BOX2D_MAX_PAGES). */
const MAX_PAGES = 32768;

const DEFAULTS = {
  scene: '/tests/bench/stressScenes/lpcCrowdScene.js',
  'scene-export': 'LpcCrowdScene',
  knob: 'characters',
  query: 'variety=8',
  at: '100000,179000',
  top: 25,
  'max-texture': 32768,
};

function muteConsole() {
  const saved = { log: console.log, warn: console.warn, info: console.info, debug: console.debug };
  console.log = console.warn = console.info = console.debug = () => {};
  return () => Object.assign(console, saved);
}

/**
 * Build the scene at one query and return its block: every region of the render-queue part (bytes), the spatial part,
 * Box2D's pages and the plan. Runs in a process of its own (a scene module reads its query when it is imported).
 */
export async function blockOf({ scene: scenePath, sceneExport, query, maxTexture }) {
  const search = query ? `?${String(query).replace(/^\?/, '')}` : '';
  globalThis.location = { search };
  await import('../helpers/registerWebRoot.mjs');
  const { setSceneParams } = await import(src('src/core/sceneParams.js'));
  setSceneParams(search);
  // The piece characters' sheets are decoded for the atlas, which the block does not need: their size is enough.
  globalThis.createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });
  const restore = muteConsole();
  try {
    const mod = await import(src(scenePath.replace(/^\//, '')));
    const SceneClass = mod[sceneExport];
    if (typeof SceneClass !== 'function') throw new Error(`${scenePath} exports no ${sceneExport}`);
    const sb = await import(src('src/util/sceneSharedBuffers.js'));
    const blk = await import(src('src/util/box2dEngineBlock.js'));
    const rqm = await import(src('src/util/renderQueueMemory.js'));
    const { box2dMemoryPages } = await import(src('src/box2d/box2dMemory.js'));
    const { loadPieceAssets } = await import(src('src/core/pieceAssets.js'));
    const { gpuLimitsForScene } = await import(src('src/render/gpuLimits.js'));
    const { assertSceneLoadLimits } = await import(src('src/util/sceneLoadLimits.js'));
    const scene = new SceneClass({ canvas: null });
    scene.config.canvasWidth = 1920;
    scene.config.canvasHeight = 1080;
    // Scene.init's order: the piece characters (their largest frame of pieces sizes the queue), the entity slots, the
    // load limits, the GPU's limits where the keyed table passes the portable ones, the lights, then the block.
    const assets = SceneClass.assets || {};
    const read = async (url) => {
      const bytes = fs.readFileSync(path.join(ROOT, url.replace(/^\//, '')));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    };
    const pieces = await loadPieceAssets(
      { LpcCharacters: assets.LpcCharacters || {}, AdobeAnimateAnimations: assets.AdobeAnimateAnimations || {} },
      { lit: false, read },
    );
    scene._pieceCharacters = pieces.characters;
    scene.totalEntityCount = sb.sceneEntitySlots(scene.totalEntityCount);
    assertSceneLoadLimits(scene);
    const probe = async () => ({ maxStorageBytes: 2 ** 31 - 4, maxBufferBytes: 2 ** 31 - 4, maxTextureSize: maxTexture });
    scene.gpuLimits = await gpuLimitsForScene(scene.config, { rows: sb.staticsRowsNeeded(scene), lights: sb.lightsWanted(scene) }, probe);
    sb.resolveMaxLights(scene);
    const spec = sb.renderQueueMemorySpec(scene);
    const map = rqm.renderQueueMemoryMap(...spec.args, spec.collect, spec.painter);
    const spatialBytes = sb.spatialBlockBytes(scene);
    const physics = Boolean(scene._physicsEnabled);
    const plan = physics ? blk.box2dBlockPlan(scene) : null;
    return {
      query,
      entities: scene.totalEntityCount,
      queueRows: spec.maxVisibleRenderables,
      instances: spec.maxSpriteInstances,
      physics,
      box2dBytes: physics ? box2dMemoryPages(scene.config.physics) * 65536 : 0,
      regions: Object.entries(map.regions).map(([name, r]) => ({ name, bytes: r.bytes, owner: r.owner })),
      queueBytes: map.bytes,
      spatialBytes,
      plan: plan ? { bytes: plan.bytes, pages: plan.pages, spatialBytes: plan.spatialBytes } : null,
      error: physics ? blk.box2dBlockError(scene) : null,
    };
  } finally {
    restore();
  }
}

/** The pages Box2D's memory and the block take (box2dEngineBlock.js box2dBlockPages), whether or not they fit. */
function pagesOf(r, withSpatial) {
  const bytes = Math.ceil(r.queueBytes / 64) * 64 + (withSpatial ? r.spatialBytes : 0);
  return Math.ceil(r.box2dBytes / 65536) + Math.ceil((bytes + (1 << 20)) / 65536);
}

function report(results, { knob, top }) {
  const fmt = (b) => (b / MB).toFixed(1).padStart(9);
  for (const r of results) {
    const units = r.unit;
    console.log(`\n${r.label}: ${r.entities} entities, ${r.queueRows} queue rows, ${r.instances} sprite instances, `
      + `physics ${r.physics ? 'on' : 'off'}`);
    console.log(`${'region'.padEnd(24)} ${'MB'.padStart(9)} ${`B/${knob}`.padStart(12)}  owner`);
    const sorted = [...r.regions].sort((a, b) => b.bytes - a.bytes);
    for (const g of sorted.slice(0, top)) {
      console.log(`${g.name.padEnd(24)} ${fmt(g.bytes)} ${(g.bytes / units).toFixed(1).padStart(12)}  ${g.owner}`);
    }
    const rest = sorted.slice(top).reduce((s, g) => s + g.bytes, 0);
    console.log(`${`(${Math.max(0, sorted.length - top)} more)`.padEnd(24)} ${fmt(rest)} ${(rest / units).toFixed(1).padStart(12)}`);
    console.log(`${'render-queue part'.padEnd(24)} ${fmt(r.queueBytes)} ${(r.queueBytes / units).toFixed(1).padStart(12)}`);
    console.log(`${'spatial part'.padEnd(24)} ${fmt(r.spatialBytes)} ${(r.spatialBytes / units).toFixed(1).padStart(12)}  `
      + `${r.plan ? (r.plan.spatialBytes > 0 ? 'in the block' : 'left out of the block (a memory of its own)') : '-'}`);
    if (r.physics) {
      const pages = pagesOf(r, r.plan ? r.plan.spatialBytes > 0 : false);
      const over = (pages - MAX_PAGES) * 65536;
      console.log(`${"Box2D's own memory".padEnd(24)} ${fmt(r.box2dBytes)}`);
      console.log(`Box2D's memory with the block: ${fmt(pages * 65536)} MB of ${MAX_PAGES * 65536 / MB} MB: `
        + (r.plan ? `fits (${(-over / MB).toFixed(1)} MB to spare)` : `does not load (${(over / MB).toFixed(1)} MB over: ${r.error})`));
    }
  }
  // The block grows linearly with the knob: the wall where the render-queue part and Box2D's memory reach 2 GB (the spatial
  // part leaves the block before that), from the first and last sizes.
  if (results.length >= 2) {
    const a = results[0];
    const b = results[results.length - 1];
    const slope = (b.queueBytes - a.queueBytes) / (b.unit - a.unit);
    if (slope > 0 && a.physics) {
      const room = MAX_PAGES * 65536 - a.box2dBytes - (1 << 20) - a.queueBytes;
      console.log(`\nper ${knob}: ${slope.toFixed(0)} bytes of render-queue part; the wall (render-queue part + Box2D's `
        + `${(a.box2dBytes / MB).toFixed(0)} MB = 2 GB): about ${Math.floor(a.unit + room / slope)} ${knob}`);
    }
  }
}

async function main() {
  const opts = { ...DEFAULTS, ...parseArgs() };
  if (opts.json === true) throw new Error('--json takes the file to write: --json out.json');
  if (opts.one) {
    const r = await blockOf({ scene: opts.scene, sceneExport: opts['scene-export'], query: opts.one === true ? '' : String(opts.one), maxTexture: +opts['max-texture'] });
    process.stdout.write(`${JSON.stringify(r)}\n`);
    return;
  }
  const sizes = String(opts.at).split(',').map((s) => parseInt(s, 10)).filter((n) => n > 0);
  const base = String(opts.query || '');
  const results = sizes.map((n) => {
    const query = [base, `${opts.knob}=${n}`].filter(Boolean).join('&');
    const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--one', query, '--scene', opts.scene,
      '--scene-export', opts['scene-export'], '--max-texture', String(opts['max-texture'])], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const r = JSON.parse(out.trim().split('\n').pop());
    return { ...r, unit: n, label: `${path.basename(opts.scene)} ?${query}` };
  });
  report(results, { knob: opts.knob, top: +opts.top });
  if (opts.json) fs.writeFileSync(path.resolve(String(opts.json)), JSON.stringify(results, null, 1));
}

if (isCli(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
