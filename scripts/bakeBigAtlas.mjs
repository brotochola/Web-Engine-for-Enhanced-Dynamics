/**
 * Bakes a scene's atlas: its textures, spritesheets and piece characters (.lpc, Adobe Animate), packed as the scene itself
 * packs them, into the files a scene loads instead of them (assets.bigAtlas: { data, image }).
 *   bigAtlas.bin            what is in the atlas and the characters' tables (src/core/atlas/atlasFile.js), and the names of:
 *   bigAtlas.webp           the first page (a PNG where WebP does not fit, past 16 383 px a side); bigAtlas-<n>.webp, the others
 *   bigAtlas_maps.png       the height and normal maps' page, when a sheet has them
 *   bigAtlas.sources.json   every file it was baked from with its SHA-256, so a test can tell a bake older than its sources
 *
 *   node scripts/bakeBigAtlas.mjs --scene /demos/predatorScene/predatorScene.js --export PredatorScene \
 *     --out demos/img/baked/PredatorScene [--query key=value ...] [--headed]
 *
 * --query: the page's address, for a scene that reads its own settings from it (WEED.params).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../tests/helpers/createStaticBenchmarkServer.mjs';
import { encodeRgbaPng } from './rgbaPng.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const UPLOAD = '/__bake';
const SOURCES_FILE = 'bigAtlas.sources.json';
/** The names a bake writes, and those of the format before this one, which it replaces. */
const BAKED_FILE = /^bigAtlas(-\d+)?\.(bin|webp|png|json)$|^bigAtlas_maps\.png$/;

function parseArgs(argv) {
  const opts = { headed: false, query: new URLSearchParams() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--scene') opts.scene = argv[++i];
    else if (arg === '--export') opts.export = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else if (arg === '--query') opts.query.append(...argv[++i].split('='));
    else if (arg === '--headed') opts.headed = true;
    else throw new Error(`bakeBigAtlas: unknown argument ${arg}`);
  }
  if (!opts.scene || !opts.export || !opts.out) throw new Error('bakeBigAtlas: --scene, --export and --out are required');
  return opts;
}

async function launch(headless) {
  const args = ['--mute-audio'];
  return chromium.launch({ headless, channel: 'chrome', args }).catch(() => chromium.launch({ headless, args }));
}

/** The SHA-256 of each file a bake was made from, by its URL. */
async function sourceHashes(urls) {
  const hashes = {};
  for (const url of urls) {
    const bytes = await fs.readFile(path.join(repoRoot, url.split(/[?#]/, 1)[0]));
    hashes[url] = createHash('sha256').update(bytes).digest('hex');
  }
  return hashes;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(repoRoot, opts.out);
  /** @type {Map<string, Buffer>} the files as the page posts them: written together once it has sent them all */
  const files = new Map();
  const server = await createStaticBenchmarkServer(repoRoot, 0, {
    uploads: {
      [UPLOAD]: (bytes, params) => {
        const file = params.get('file');
        if (!BAKED_FILE.test(file)) throw new Error(`not a bake's file: ${file}`);
        files.set(file, params.has('w') ? encodeRgbaPng(Number(params.get('w')), Number(params.get('h')), bytes) : bytes);
      },
    },
  });
  const browser = await launch(!opts.headed);
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error('[bake pageerror]', error));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') console.error(`[bake ${msg.type()}]`, msg.text());
    });
    await page.goto(`http://127.0.0.1:${server.port}/scripts/bakeBigAtlas.html?${opts.query}`, { waitUntil: 'networkidle' });
    const baked = await page.evaluate(
      async (p) => (await import('/scripts/bakeAtlasPage.js')).bakeScene(p),
      { sceneModule: opts.scene, sceneExport: opts.export, upload: UPLOAD },
    );

    await fs.mkdir(outDir, { recursive: true });
    for (const name of await fs.readdir(outDir)) {
      if (BAKED_FILE.test(name) && !files.has(name)) await fs.rm(path.join(outDir, name));
    }
    for (const [name, bytes] of files) await fs.writeFile(path.join(outDir, name), bytes);
    await fs.writeFile(path.join(outDir, SOURCES_FILE), `${JSON.stringify(await sourceHashes(baked.sources), null, 2)}\n`);

    const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;
    console.log(`Baked ${opts.export} into ${opts.out}: ${baked.size.w}x${baked.size.h}, ${baked.frames} frames, ${baked.sheets} sheets, `
      + `${baked.characters} characters, packed in ${(baked.packMs / 1000).toFixed(1)} s`);
    for (const name of baked.files) console.log(`  ${name}  ${mb(files.get(name).length)}`);
    const url = (name) => `'/${path.relative(repoRoot, path.join(outDir, name)).split(path.sep).join('/')}'`;
    const [data, image] = baked.files;
    console.log(`The scene loads it with assets.bigAtlas: { data: ${url(data)}, image: ${url(image)} }`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
