#!/usr/bin/env node
/**
 * Makes the `.lpc` characters of demos/img/lpc, the ones the demos and the tests load, with the owner's character
 * generator (characters.lpc, published at https://brotochola.github.io/characters.lpc/): "Random man" or
 * "Random woman" then "Character file (.lpc)", again and again, and the four Buenos Aires police presets.
 *
 *   node scripts/lpcRandomCharacters.mjs [--men 22] [--women 21] [--no-police] [--out demos/img/lpc]
 *                                        [--url <generator>] [--headed]
 *
 * The men are m01, m02..., the women w01, w02..., the police police-man, police-woman, police-classic-man and
 * police-classic-woman. `index.json` beside them lists them all, men and women in turn, then the police. A download that
 * fails or repeats an earlier character (the same character.json) is tried again. To use a generator change before it
 * is published, run the generator's dev server (`npm run dev` in characters.lpc) and pass its address as --url.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from '../tests/bench/benchChromium.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const POLICE = ['police-man', 'police-woman', 'police-classic-man', 'police-classic-woman'];

function parseArgs(argv) {
  const out = {
    men: 22,
    women: 21,
    police: true,
    out: path.join(repoRoot, 'demos/img/lpc'),
    url: 'https://brotochola.github.io/characters.lpc/',
    headed: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--men') out.men = Math.max(0, Number(argv[++i]) | 0);
    else if (a === '--women') out.women = Math.max(0, Number(argv[++i]) | 0);
    else if (a === '--no-police') out.police = false;
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--url') out.url = String(argv[++i]);
    else if (a === '--headed') out.headed = true;
  }
  return out;
}

/** The bytes of entry `wanted` of a zip (a .lpc), stored or deflated: its central directory walked by hand. */
function zipEntry(file, wanted) {
  const buf = fs.readFileSync(file);
  // End of central directory: the last 0x06054b50.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file}: not a zip`);
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let e = 0; e < entries; e++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const lNameLen = buf.readUInt16LE(local + 26);
      const lExtraLen = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + size);
      return method === 8 ? zlib.inflateRawSync(data) : data;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`${file}: no ${wanted}`);
}

/** The order of the files: men and women in turn (as many as there are), then the police. */
function plan({ men, women, police }) {
  const jobs = [];
  for (let k = 0; k < Math.max(men, women); k++) {
    const n = String(k + 1).padStart(2, '0');
    if (k < men) jobs.push({ name: `m${n}`, kind: 'man' });
    if (k < women) jobs.push({ name: `w${n}`, kind: 'woman' });
  }
  if (police) for (const preset of POLICE) jobs.push({ name: preset, preset });
  return jobs;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });
  const browser = await chromium.launch({ headless: !opts.headed, args: ['--mute-audio'] });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => console.warn(`page error: ${err.message}`));
  await page.goto(opts.url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForSelector('#random-man:not([disabled])', { timeout: 180000 });

  const jobs = plan(opts);
  const seen = new Set();
  const names = [];
  for (const job of jobs) {
    const file = path.join(opts.out, `${job.name}.lpc`);
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      try {
        if (job.preset) await page.selectOption('#character-preset', job.preset);
        else await page.click(`#random-${job.kind}`);
        // The generator draws the new character before its download is ready; the button is the gate.
        const button = await page.waitForSelector('#download-lpc', { state: 'attached', timeout: 60000 });
        await page.waitForFunction(() => {
          const b = document.getElementById('download-lpc');
          return b && !b.disabled && !b.classList.contains('is-loading');
        }, null, { timeout: 120000 });
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 180000 }),
          button.evaluate((b) => b.click()),
        ]);
        await download.saveAs(file);
        const hash = crypto.createHash('sha1').update(zipEntry(file, 'character.json')).digest('hex');
        if (seen.has(hash)) {
          console.log(`${job.name}: the same character as an earlier one, again`);
          fs.rmSync(file);
          continue;
        }
        seen.add(hash);
        names.push(`${job.name}.lpc`);
        done = true;
        console.log(`${job.name}: ${(fs.statSync(file).size / 1048576).toFixed(2)} MB (${names.length}/${jobs.length})`);
      } catch (err) {
        console.warn(`${job.name}: ${err.message.split('\n')[0]}; trying again`);
      }
    }
    if (!done) console.warn(`${job.name}: given up`);
  }
  fs.writeFileSync(path.join(opts.out, 'index.json'), `${JSON.stringify({ characters: names }, null, 1)}\n`);
  await browser.close();
  console.log(`${names.length} characters in ${opts.out}`);
  if (names.length < jobs.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
