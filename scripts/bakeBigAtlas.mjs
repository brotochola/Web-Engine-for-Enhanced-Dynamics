/**
 * Bakes a scene's atlas from the command line, as the debug UI's Scene tab does (src/core/atlas/atlasBake.js, which lists
 * the files), and prints the line the scene loads it with.
 *
 *   node scripts/bakeBigAtlas.mjs --scene /demos/predatorScene/predatorScene.js --export PredatorScene \
 *     --out demos/img/baked/PredatorScene [--query key=value ...] [--ffmpeg] [--headed]
 *
 * --query: the page's address, for a scene that reads its own settings from it (WEED.params).
 * --ffmpeg: the pictures compressed again by the ffmpeg on the PATH, which looks longer for what repeats than the browser
 *   does, and kept where that is smaller. Their pixels are compared: the same ones, or the bake stops.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '../tests/bench/benchChromium.mjs';

import { createStaticBenchmarkServer } from '../tests/helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const UPLOAD = '/__bake';
/** The names a bake writes, and those of the format before this one, which it replaces. */
const BAKED_FILE = /^bigAtlas(-\d+)?\.(bin|webp|png|json)$|^bigAtlas(_maps\.png|\.sources\.json)$/;
const MB = 1048576;

function parseArgs(argv) {
  const opts = { headed: false, ffmpeg: false, query: new URLSearchParams() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--scene') opts.scene = argv[++i];
    else if (arg === '--export') opts.export = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else if (arg === '--query') opts.query.append(...argv[++i].split('='));
    else if (arg === '--ffmpeg') opts.ffmpeg = true;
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

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
const pixelsHash = (file) => ffmpeg('-i', file, '-pix_fmt', 'rgba', '-f', 'md5', '-');

/** A lossless WebP compressed again with all of the encoder's effort, kept when it is smaller. */
async function squeeze(file) {
  const tried = `${file}.tried.webp`;
  try {
    ffmpeg('-i', file, '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6', '-quality', '100', '-pix_fmt', 'bgra', tried);
    if (pixelsHash(tried) !== pixelsHash(file)) throw new Error(`ffmpeg changed the pixels of ${path.basename(file)}`);
    const [before, after] = (await Promise.all([fs.stat(file), fs.stat(tried)])).map(({ size }) => size);
    if (after < before) await fs.rename(tried, file);
    console.log(`  ffmpeg: ${path.basename(file)} ${(before / MB).toFixed(2)} -> ${(after / MB).toFixed(2)} MB${after < before ? '' : ', kept as it was'}`);
  } finally {
    await fs.rm(tried, { force: true });
  }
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
        files.set(file, bytes);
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

    console.log(`Baked ${opts.export} into ${opts.out}: ${baked.size.w}x${baked.size.h}, ${baked.frames} frames, ${baked.sheets} sheets, `
      + `${baked.characters} characters, packed in ${(baked.packMs / 1000).toFixed(1)} s`);
    for (const [name, bytes] of files) console.log(`  ${name}  ${(bytes.length / MB).toFixed(2)} MB`);
    if (opts.ffmpeg) for (const name of files.keys()) if (name.endsWith('.webp')) await squeeze(path.join(outDir, name));
    const url = (name) => `'/${path.relative(repoRoot, path.join(outDir, name)).split(path.sep).join('/')}'`;
    const [data, image] = files.keys();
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
