// lpcCrowdScene ?atlas=<side>: the opaque filler picture that makes the atlas that big. The characters alone pack into
// about 8192 a side (38 of them, the most the 16-bit frame ids reach), so the scene adds this picture to the atlas and
// never draws it: the atlas then holds side × about side texels, built, uploaded and sampled as a full one would be.
// A paletted PNG (two grey squares of 256 px in turn): a few hundred kB on disk for any size, decoded to RGBA as any
// texture.
//   node tests/bench/stressScenes/lpcCrowd/atlasFillPng.mjs <width> <height> <out.png>
// lpcCrowdScene names it tests/results/lpcCrowd/atlas-fill-<side>.png (out of git: lpcCharacters.js LPC_GENERATED_DIR).
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import zlib from 'node:zlib';

const [width, height] = [Number(process.argv[2]), Number(process.argv[3])];
const outPath = process.argv[4];
if (!(width > 0 && height > 0 && outPath)) {
  console.error('usage: node atlasFillPng.mjs <width> <height> <out.png>');
  process.exit(1);
}

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const file = createWriteStream(outPath);
file.write(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(width, 0);
ihdr.writeUInt32BE(height, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 3; // paletted
file.write(chunk('IHDR', ihdr));
file.write(chunk('PLTE', Buffer.from([0x50, 0x50, 0x50, 0x90, 0x90, 0x90])));

// The rows, deflated as they are made (one IDAT a deflate output piece).
const deflate = zlib.createDeflate({ level: 6 });
const idats = [];
deflate.on('data', (d) => idats.push(chunk('IDAT', d)));
const rows = [0, 1].map((phase) => {
  const row = Buffer.alloc(width + 1); // filter byte 0, then one palette index a texel
  for (let x = 0; x < width; x++) row[x + 1] = (((x >> 8) + phase) & 1);
  return row;
});
for (let y = 0; y < height; y++) {
  if (!deflate.write(rows[(y >> 8) & 1])) await once(deflate, 'drain');
  while (idats.length) file.write(idats.shift());
}
deflate.end();
await once(deflate, 'end');
for (const c of idats) file.write(c);
file.end(chunk('IEND', Buffer.alloc(0)));
await once(file, 'finish');
console.log(`${outPath}: ${width} x ${height}`);
