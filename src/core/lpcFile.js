/**
 * DX-GPUANIM phase 5: the `.lpc` character file of the owner's LPC generator fork
 * (Universal-LPC-Spritesheet-Character-Generator-extended, sources/extended/lpc-file.ts), version 2.
 *
 * A `.lpc` is a plain ZIP (DEFLATE) renamed (the document version 4: frames defined once, actions as steps, every frame
 * resting on its action's anchor, a turned pose naming its turn):
 *   lpc.json                       { format: 'lpc', version: 2, doc, character? }
 *   character-extended.json        the extended document (format 'lpc-extended', version 4; meta.image, meta.maps
 *                                  name the PNGs)
 *   character-extended.png         the atlas of pieces
 *   character-extended-normal.png  } the lighting maps (meta.maps), the atlas's layout
 *   character-extended-height.png  }
 *   character.json                 the generator's configuration
 *   credits.txt, credits.csv
 *
 * The old container ("LPC", a version byte, gzip of a Pack2 document) is not read.
 */

/** The ZIP layout's version this reader takes (lpc.json's `version`). */
export const LPC_VERSION = 2;
/**
 * The extended document's format and the version this reader takes (version 4: `frames` the only table of frames, each
 * resting on its action's `ground`, the anchor, with no ground point of its own; `turn` on a turned pose; `shadow.view`
 * 'fromCamera' on a frame each light casts as the camera sees it, animationClips.js frameShadowView).
 */
export const LPC_DOC_FORMAT = 'lpc-extended';
export const LPC_DOC_VERSION = 4;

const MANIFEST = 'lpc.json';
const DOC = 'character-extended.json';
const CHARACTER = 'character.json';

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/**
 * The entries of a ZIP, by name. Stored and DEFLATE entries; sizes and offsets from the central directory (a writer
 * that streams puts them after the data, as the browser's CompressionStream writers do). No ZIP64, no encryption.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export async function readZip(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // The end of central directory record: 22 bytes and a comment of up to 65 535, at the end.
  let eocd = -1;
  for (let at = u8.length - 22; at >= 0 && at >= u8.length - 22 - 0xffff; at--) {
    if (view.getUint32(at, true) === SIG_EOCD) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error('WeedJS: not a ZIP (no end of central directory)');
  const entries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || entries === 0xffff) throw new Error('WeedJS: ZIP64 is not supported');
  const decoder = new TextDecoder();
  const files = {};
  let at = cdOffset;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > u8.length || view.getUint32(at, true) !== SIG_CENTRAL) throw new Error('WeedJS: malformed ZIP central directory');
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(u8.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if ((flags & 1) !== 0) throw new Error(`WeedJS: ZIP entry ${name} is encrypted`);
    if (local + 30 > u8.length || view.getUint32(local, true) !== SIG_LOCAL) throw new Error(`WeedJS: malformed ZIP entry ${name}`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + compressed > u8.length) throw new Error(`WeedJS: ZIP entry ${name} runs past the file`);
    const data = u8.subarray(start, start + compressed);
    let out;
    if (method === METHOD_STORED) out = data.slice();
    else if (method === METHOD_DEFLATE) out = await inflateRaw(data);
    else throw new Error(`WeedJS: ZIP entry ${name} uses compression method ${method}`);
    if (out.length !== size) throw new Error(`WeedJS: ZIP entry ${name} is ${out.length} bytes, its header says ${size}`);
    files[name] = out;
  }
  return files;
}

/**
 * Raw DEFLATE data inflated with the platform's DecompressionStream (browsers, workers, Node 18+).
 * @param {Uint8Array} data
 * @returns {Promise<Uint8Array>}
 */
async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A file name the document gives, or the export's default (no paths). */
const fileName = (v, fallback) => (typeof v === 'string' && v !== '' && !v.includes('/') ? v : fallback);

/**
 * @typedef {object} LpcContents
 * @property {object} doc the extended document: meta, pieces, frames, actions, parts, credits
 * @property {Uint8Array} png the atlas, PNG bytes
 * @property {{ normal: Uint8Array, height: Uint8Array }|null} maps the lighting maps (PNG bytes, the atlas's layout), or
 *   null when the file has none
 * @property {object|null} character the generator's configuration, or null
 * @property {{ txt: string, csv: string }|null} credits the credits files, or null
 */

/**
 * The contents of a `.lpc` file. Throws a WeedJS error on anything else: not a ZIP, a newer version, a document of
 * another format, a missing atlas.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Promise<LpcContents>}
 */
export async function decodeLpc(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 4 || u8[0] !== 0x50 || u8[1] !== 0x4b) throw new Error('WeedJS: not a .lpc file (a .lpc is a ZIP)');
  const files = await readZip(u8);
  const decoder = new TextDecoder();
  const json = (name) => (files[name] ? JSON.parse(decoder.decode(files[name])) : undefined);
  const manifest = json(MANIFEST);
  const m = isRecord(manifest) ? manifest : {};
  if (typeof m.version === 'number' && m.version > LPC_VERSION) {
    throw new Error(`WeedJS: .lpc version ${m.version} is newer than this reader (${LPC_VERSION})`);
  }
  const doc = json(typeof m.doc === 'string' ? m.doc : DOC);
  if (!isRecord(doc)) throw new Error('WeedJS: malformed .lpc file (no extended document)');
  if (doc.format !== LPC_DOC_FORMAT) throw new Error(`WeedJS: .lpc document format ${JSON.stringify(doc.format)}, not "${LPC_DOC_FORMAT}"`);
  if (doc.version !== LPC_DOC_VERSION) {
    throw new Error(`WeedJS: .lpc document version ${JSON.stringify(doc.version)}: this reader takes version ${LPC_DOC_VERSION} (every frame on its anchor, turned poses named); export it again from the generator`);
  }
  const meta = isRecord(doc.meta) ? doc.meta : {};
  const maps = isRecord(meta.maps) ? meta.maps : {};
  const png = files[fileName(meta.image, 'character-extended.png')];
  if (!png) throw new Error('WeedJS: malformed .lpc file (no atlas image)');
  const normal = files[fileName(maps.normal, 'character-extended-normal.png')];
  const height = files[fileName(maps.height, 'character-extended-height.png')];
  const character = json(typeof m.character === 'string' ? m.character : CHARACTER);
  const txt = files['credits.txt'];
  const csv = files['credits.csv'];
  return {
    doc,
    png,
    maps: normal && height ? { normal, height } : null,
    character: isRecord(character) ? character : null,
    credits: txt && csv ? { txt: decoder.decode(txt), csv: decoder.decode(csv) } : null,
  };
}
