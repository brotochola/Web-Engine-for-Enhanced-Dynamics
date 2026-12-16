/**
 * glFrameRecorder.mjs --upload-hashes (BACKLOG_END_PLAN stage 2.0, question 3): whether an upload sends again the bytes
 * the frame before sent. uploadHashKit runs in the Pixi worker, which rebuilds it from its source text (recordInWorker's
 * `uploadKit`), so it is self-contained: no import, no name from outside it. formatUploadHashes prints its summary.
 * tests/node/glUploadHashes.test.js checks both, and recordInWorker with them on a fake context.
 */

/** The functions the recorder's wrappers call in the worker, each described where it is defined. */
export function uploadHashKit() {
  const FNV_PRIME = 0x01000193;
  const FNV_SEED = 0x811c9dc5;

  /** Murmur3's finaliser: every bit of `h` reaches every bit of the result (a bijection, so no change is lost). */
  function finalMix(h) {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * FNV-1a over `length` bytes of `buf` (an ArrayBuffer or SharedArrayBuffer) from byte `offset`, from state `h`: a
   * 32-bit little-endian word at a time, the tail a byte at a time. The same bytes give the same hash at any alignment,
   * and one changed word always changes it (each step is a bijection of the state).
   */
  function hashBytes(buf, offset, length, h) {
    const words = length >>> 2;
    if ((offset & 3) === 0) {
      const w = new Int32Array(buf, offset, words);
      for (let i = 0; i < words; i++) h = Math.imul(h ^ w[i], FNV_PRIME);
    } else {
      const b = new Uint8Array(buf, offset, words << 2);
      for (let i = 0; i < b.length; i += 4) h = Math.imul(h ^ (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)), FNV_PRIME);
    }
    const tail = new Uint8Array(buf, offset + (words << 2), length & 3);
    for (let i = 0; i < tail.length; i++) h = Math.imul(h ^ tail[i], FNV_PRIME);
    return h;
  }

  /**
   * What an upload call reads from memory: { buffer, offset, rowBytes, rows, stride, bytes, dst } for a typed array (or
   * ArrayBuffer) source, where `dst` says where it writes (a buffer's byte offset; a texture's x, y and z folded into one
   * number). { unhashed: 'alloc' } for a call that only allocates (a size, a null source), 'pbo' for one that reads a
   * bound pixel-unpack buffer, 'image' for an image, canvas or bitmap. `rowLength`: UNPACK_ROW_LENGTH (0: the region's
   * width), so a texture's rows are hashed without the bytes between them; `texelBytes(format, type)`.
   */
  function uploadRegion(name, a, rowLength, texelBytes) {
    const isBuffer = (v) => v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer);
    if (name === 'bufferData' || name === 'bufferSubData') {
      // bufferData(target, data|size, usage, srcOffset, length), bufferSubData(target, dstByteOffset, data, srcOffset,
      // length): the offset and length count elements of the view.
      const sub = name === 'bufferSubData';
      let src = sub ? a[2] : a[1];
      if (isBuffer(src)) src = new Uint8Array(src);
      if (!ArrayBuffer.isView(src)) return { unhashed: 'alloc' };
      const bpe = src.BYTES_PER_ELEMENT || 1;
      const start = Math.min(src.byteLength, (a[3] | 0) * bpe);
      const count = a[4] ? Math.min(src.byteLength - start, (a[4] | 0) * bpe) : src.byteLength - start;
      return { buffer: src.buffer, offset: src.byteOffset + start, rowBytes: count, rows: 1, stride: count, bytes: count, dst: sub ? a[1] | 0 : 0 };
    }
    // [width, height, depth, format, type, source, srcOffset, x, y, z] by call; a shorter call (WebGL 1's form) takes an
    // image.
    let at = null;
    if (name === 'texSubImage2D' && a.length >= 9) at = [a[4], a[5], 1, a[6], a[7], a[8], a[9], a[2], a[3], 0];
    else if (name === 'texImage2D' && a.length >= 9) at = [a[3], a[4], 1, a[6], a[7], a[8], a[9], 0, 0, 0];
    else if (name === 'texSubImage3D' && a.length >= 11) at = [a[5], a[6], a[7], a[8], a[9], a[10], a[11], a[2], a[3], a[4]];
    else if (name === 'texImage3D' && a.length >= 10) at = [a[3], a[4], a[5], a[7], a[8], a[9], a[10], 0, 0, 0];
    if (at === null) return { unhashed: 'image' };
    const [w, h, d, format, type, src, srcOffset, x, y, z] = at;
    if (src === null || src === undefined) return { unhashed: 'alloc' };
    if (typeof src === 'number') return { unhashed: 'pbo' };
    if (!ArrayBuffer.isView(src)) return { unhashed: 'image' };
    const rowBytes = w * texelBytes(format, type);
    const stride = rowLength > 0 ? rowLength * texelBytes(format, type) : rowBytes;
    const offset = src.byteOffset + (srcOffset | 0) * (src.BYTES_PER_ELEMENT || 1);
    const room = src.byteOffset + src.byteLength - offset;
    // A view shorter than the region (WebGL refuses that call) hashes the rows it holds.
    const rows = rowBytes > 0 && room >= rowBytes ? Math.min(h * d, Math.floor((room - rowBytes) / stride) + 1) : 0;
    return { buffer: src.buffer, offset, rowBytes, rows, stride, bytes: rowBytes * rows, dst: (x + Math.imul(y, 40503) + Math.imul(z, 65599)) | 0 };
  }

  /** uploadRegion's bytes hashed, row by row. */
  function hashRegion(r) {
    let h = FNV_SEED;
    for (let i = 0; i < r.rows; i++) h = hashBytes(r.buffer, r.offset + i * r.stride, r.rowBytes, h);
    return finalMix(h);
  }

  /**
   * Uploads by GL object (a buffer or a texture) and frame. A frame's calls on one object fold into one signature (where
   * each wrote and its bytes' hash, in order, and their sum of bytes); when the frame ends, each object's is compared
   * with its own last one (sameOwn) and with every signature of the frame before, any object's (samePrev: a ring that
   * sends the same bytes to its other slot counts). The frame the window opened in (`startFrame`) and the one it ends in
   * are left out: either may be cut. A frame with a call it could not read (an image, a pixel-unpack buffer) is
   * `unknown`, compared with nothing.
   */
  function createUploadTally(startFrame) {
    const byKey = new Map();
    let frame = startFrame;
    let open = [];
    let prevFrame = NaN;
    let prevSigs = new Set();
    let compared = 0;
    const closeFrame = () => {
      const sigs = new Set();
      const follows = prevFrame === frame - 1;
      for (const s of open) {
        s.frames++;
        s.calls += s.frameCalls;
        s.bytes += s.frameBytes;
        if (s.frameUnknown) {
          s.unknown++;
          s.lastSig = '';
          continue;
        }
        const sig = `${s.frameBytes}:${finalMix(s.frameHash)}`;
        if (sig === s.lastSig) s.sameOwn++;
        if (follows && prevSigs.has(sig)) s.samePrev++;
        s.lastSig = sig;
        sigs.add(sig);
      }
      prevSigs = sigs;
      prevFrame = frame;
      open = [];
      compared++;
    };
    return {
      /** One call on `key` in frame `f`: its bytes, hashRegion's hash (NaN: not read) and where it wrote. */
      add(key, f, bytes, hash, dst) {
        if (f !== frame) {
          if (open.length > 0) closeFrame();
          frame = f;
        }
        if (f === startFrame) return;
        let s = byKey.get(key);
        if (s === undefined) {
          s = {
            frames: 0, calls: 0, bytes: 0, sameOwn: 0, samePrev: 0, unknown: 0, lastSig: '',
            frame: NaN, frameCalls: 0, frameBytes: 0, frameHash: 0, frameUnknown: false,
          };
          byKey.set(key, s);
        }
        if (s.frame !== f) {
          s.frame = f;
          s.frameCalls = 0;
          s.frameBytes = 0;
          s.frameHash = FNV_SEED;
          s.frameUnknown = false;
          open.push(s);
        }
        s.frameCalls++;
        s.frameBytes += bytes;
        if (hash !== hash) s.frameUnknown = true;
        else s.frameHash = Math.imul(Math.imul(s.frameHash ^ dst, FNV_PRIME) ^ hash, FNV_PRIME);
      },
      /** The frames compared (the open one left out) and each object's totals over them. */
      finish() {
        const rows = [];
        for (const [key, s] of byKey) {
          if (s.frames > 0) rows.push({ key, frames: s.frames, calls: s.calls, bytes: s.bytes, sameOwn: s.sameOwn, samePrev: s.samePrev, unknown: s.unknown });
        }
        return { frames: compared, rows };
      },
    };
  }

  /**
   * The engine's frames on a stack, nearest first, at most `max` ("_commitOpaqueRows (instancedSpriteBatch.js:2295) <
   * ..."): a file under /src/, Pixi's bundle (/src/vendor/) and the recorder's wrappers left out.
   */
  function callSite(stack, max = 2) {
    const out = [];
    for (const line of String(stack || '').split('\n')) {
      const m = /^\s*at (?:(.*?) \()?(\S+?):(\d+):\d+\)?\s*$/.exec(line);
      if (m === null || !/\/src\//.test(m[2]) || /\/src\/vendor\//.test(m[2])) continue;
      const fn = m[1] ? m[1].replace(/^async /, '') : '';
      out.push(`${fn ? `${fn} ` : ''}(${m[2].split('/').pop()}:${m[3]})`);
      if (out.length === max) break;
    }
    return out.join(' < ');
  }

  return { hashBytes, uploadRegion, hashRegion, createUploadTally, callSite };
}

/** A size in bytes as glFrameRecorder prints it: 13.7 MB, 96.0 KB, 512 B. */
function sizeText(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * The lines glFrameRecorder prints for recordInWorker's `uploadHashes`: per buffer or texture, the KB it was sent a
 * frame (over every frame of the window), the frames it was uploaded in, how many of those sent bytes the frame before
 * sent (any object's: a ring's other slot counts) and how many the bytes of its own last upload, the ones it could not
 * read, and what it is (its id, Pixi's label, its size, the attributes that read it, the engine code that uploaded it).
 * @param {{ framesCompared: number, rows: object[] }} uh
 * @param {{ max?: number }} [opts]
 * @returns {string[]}
 */
export function formatUploadHashes(uh, { max = 25 } = {}) {
  const lines = [
    `uploads compared frame to frame (--upload-hashes, ${uh.framesCompared} frames with uploads; the hashing ran inside the calls: ` +
      'this run\'s GPU times and speed are not a measurement):',
    '  KB/frame  frames   same as the frame before  same as its last  unread  buffer or texture',
  ];
  for (const r of uh.rows.slice(0, max)) {
    const size = r.sizeBytes > 0 ? sizeText(r.sizeBytes) : r.dims;
    const what = [r.label, r.name ? `(${r.name})` : '', size, r.attributes ? `[${r.attributes}]` : '', r.site ? `at ${r.site}` : '']
      .filter(Boolean).join(' ');
    lines.push(`  ${r.kbPerFrame.toFixed(1).padStart(8)}  ${`${r.framesUploaded}/${uh.framesCompared}`.padStart(7)}  ` +
      `${String(r.sameAsFrameBefore).padStart(24)}  ${String(r.sameAsOwnLast).padStart(16)}  ${String(r.unread).padStart(6)}  ${what}`);
  }
  if (uh.rows.length > max) lines.push(`  ... ${uh.rows.length - max} more in --output's JSON`);
  return lines;
}
