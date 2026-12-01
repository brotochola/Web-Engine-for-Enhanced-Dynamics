#!/usr/bin/env node
/**
 * Downloads random `.lpc` characters from the owner's LPC generator fork (published at
 * https://brotochola.github.io/characters.lpc/): "Random man" or "Random woman", then "Character file (.lpc)", again
 * and again. lpcCrowdScene's `?variety=N` draws a crowd of them (DX-GPUANIM, DX-ONEPATH): many different characters
 * at once fill the atlas and the piece clip table the way a game's cast would.
 *
 *   node scripts/lpcRandomCharacters.mjs [--count 80] [--out tests/fixtures/lpc/crowd] [--url <generator>] [--headed]
 *
 * The files (about 1.6 MB each) stay out of git (.gitignore); `index.json` beside them lists them for the scene.
 * Men and women alternate. A download that fails or repeats an earlier character (same character.json) is retried.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = { count: 80, out: path.join(repoRoot, 'tests/fixtures/lpc/crowd'), url: 'https://brotochola.github.io/characters.lpc/', headed: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--count') out.count = Math.max(1, Number(argv[++i]) | 0);
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--url') out.url = String(argv[++i]);
    else if (a === '--headed') out.headed = true;
  }
  return out;
}

/** The character.json inside a .lpc (a zip): what makes two downloads the same character. Read with the browser's own
 * DecompressionStream would need a page; here the zip's central directory is walked by hand (stored or deflated). */
async function characterJsonOf(file) {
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
    if (name === 'character.json') {
      const lNameLen = buf.readUInt16LE(local + 26);
      const lExtraLen = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + size);
      const zlib = await import('node:zlib');
      return method === 8 ? zlib.inflateRawSync(data).toString('utf8') : data.toString('utf8');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`${file}: no character.json`);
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

  const seen = new Set();
  const names = [];
  let made = 0;
  let tries = 0;
  while (made < opts.count && tries < opts.count * 3) {
    tries++;
    const kind = made % 2 === 0 ? 'man' : 'woman';
    const name = `${kind === 'man' ? 'm' : 'w'}${String((made >> 1) + 1).padStart(2, '0')}`;
    const file = path.join(opts.out, `${name}.lpc`);
    try {
      await page.click(`#random-${kind}`);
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
      const hash = crypto.createHash('sha1').update(await characterJsonOf(file)).digest('hex');
      if (seen.has(hash)) {
        console.log(`${name}: the same character as an earlier one, again`);
        fs.rmSync(file);
        continue;
      }
      seen.add(hash);
      names.push(`${name}.lpc`);
      made++;
      console.log(`${name}: ${(fs.statSync(file).size / 1048576).toFixed(2)} MB (${made}/${opts.count})`);
    } catch (err) {
      console.warn(`${name}: ${err.message.split('\n')[0]}; trying again`);
    }
  }
  fs.writeFileSync(path.join(opts.out, 'index.json'), `${JSON.stringify({ characters: names }, null, 1)}\n`);
  await browser.close();
  console.log(`${made} characters in ${opts.out}`);
  if (made < opts.count) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
