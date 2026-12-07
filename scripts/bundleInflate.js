/**
 * DX-BUNDLE: a gzip stream inflated synchronously, in the page, by the single-file bundles.
 *
 * Each bundle carries the engine's page code (the page entry and the code it shares with the workers) gzipped inside
 * it, once, and runs it as the bundle is evaluated: a classic script's `WEED.GameObject` must exist when the script
 * ends, and DecompressionStream only answers in a promise. buildBundle.js writes this function into the bundle's entry
 * by its text (weedGunzipSync.toString()), so it refers to nothing outside itself.
 *
 * RFC 1951 (deflate) inside RFC 1952 (gzip). Codes of up to FAST bits are read from one table lookup; a longer one
 * (rare: a literal or a distance the block hardly uses) is decoded bit by bit, as zlib's puff does. The trailer's
 * CRC-32 is not checked: the bytes are the bundle's own.
 *
 * @param {Uint8Array} src a whole gzip member
 * @returns {Uint8Array} the inflated bytes
 */
export function weedGunzipSync(src) {
  if (src.length < 18 || src[0] !== 0x1f || src[1] !== 0x8b || src[2] !== 8) throw new Error('weedGunzipSync: not gzip');
  var flags = src[3];
  var ip = 10;
  if (flags & 4) ip += 2 + (src[ip] | (src[ip + 1] << 8));
  if (flags & 8) while (src[ip++] !== 0);
  if (flags & 16) while (src[ip++] !== 0);
  if (flags & 2) ip += 2;
  var end = src.length - 8;
  var size = (src[end + 4] | (src[end + 5] << 8) | (src[end + 6] << 16) | (src[end + 7] << 24)) >>> 0;
  var out = new Uint8Array(size);
  var op = 0;
  var bitBuf = 0;
  var bitCnt = 0;

  var FAST = 10;
  var FAST_MASK = (1 << FAST) - 1;
  var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
    4097, 6145, 8193, 12289, 16385, 24577];
  var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  // A Huffman code: count[len] codes of each length, sym[] in canonical order, fast[] by the next FAST bits read
  // (symbol << 4 | length; 0 for a code longer than FAST).
  function makeCode(maxSymbols) {
    return { count: new Uint16Array(16), sym: new Uint16Array(maxSymbols), fast: new Int32Array(FAST_MASK + 1) };
  }
  var offs = new Uint16Array(16);
  function build(code, lengths, n) {
    var count = code.count;
    var sym = code.sym;
    var fast = code.fast;
    var len, i;
    count.fill(0);
    for (i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    offs[1] = 0;
    for (len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
    for (i = 0; i < n; i++) if (lengths[i] !== 0) sym[offs[lengths[i]]++] = i;
    fast.fill(0);
    var canon = 0;
    var index = 0;
    for (len = 1; len <= FAST; len++) {
      for (var k = 0; k < count[len]; k++) {
        var rev = 0;
        for (var b = 0; b < len; b++) rev |= ((canon >> b) & 1) << (len - 1 - b);
        var entry = (sym[index] << 4) | len;
        for (var j = rev; j <= FAST_MASK; j += 1 << len) fast[j] = entry;
        canon++;
        index++;
      }
      canon <<= 1;
    }
  }

  function need(k) {
    while (bitCnt < k) {
      // Past the deflate data the bits read are zeros: a code read near the end may look ahead of its own length, by
      // two bytes at most. Further than that the stream was cut short.
      if (ip > end + 4) throw new Error('weedGunzipSync: truncated stream');
      bitBuf |= (ip < end ? src[ip] : 0) << bitCnt;
      ip++;
      bitCnt += 8;
    }
  }
  function bits(k) {
    need(k);
    var v = bitBuf & ((1 << k) - 1);
    bitBuf >>>= k;
    bitCnt -= k;
    return v;
  }
  function decode(code) {
    need(15);
    var entry = code.fast[bitBuf & FAST_MASK];
    if (entry !== 0) {
      var l = entry & 15;
      bitBuf >>>= l;
      bitCnt -= l;
      return entry >>> 4;
    }
    var count = code.count;
    var c = 0;
    var first = 0;
    var index = 0;
    for (var len = 1; len <= 15; len++) {
      c |= bitBuf & 1;
      bitBuf >>>= 1;
      bitCnt--;
      var cnt = count[len];
      if (c - cnt < first) return code.sym[index + (c - first)];
      index += cnt;
      first = (first + cnt) << 1;
      c <<= 1;
    }
    throw new Error('weedGunzipSync: bad code');
  }

  var lit = makeCode(288);
  var dist = makeCode(32);
  var clCode = makeCode(19);
  var lengths = new Uint8Array(320);
  var fixedLit = null;
  var fixedDist = null;

  function inflateBlock(lc, dc) {
    for (;;) {
      var s = decode(lc);
      if (s < 256) {
        out[op++] = s;
        continue;
      }
      if (s === 256) return;
      s -= 257;
      if (s >= 29) throw new Error('weedGunzipSync: bad length');
      var len = LEN_BASE[s] + (LEN_EXTRA[s] ? bits(LEN_EXTRA[s]) : 0);
      var d = decode(dc);
      if (d >= 30) throw new Error('weedGunzipSync: bad distance');
      var back = DIST_BASE[d] + (DIST_EXTRA[d] ? bits(DIST_EXTRA[d]) : 0);
      if (back > op) throw new Error('weedGunzipSync: distance too far back');
      var from = op - back;
      if (back >= len) {
        out.copyWithin(op, from, from + len);
        op += len;
      } else {
        for (var k = 0; k < len; k++) out[op++] = out[from + k];
      }
    }
  }

  var last;
  do {
    last = bits(1);
    var type = bits(2);
    if (type === 0) {
      // Stored: drop to a byte boundary; the whole bytes still in the bit buffer are given back to the input.
      bitBuf >>>= bitCnt & 7;
      bitCnt -= bitCnt & 7;
      ip -= bitCnt >> 3;
      bitBuf = 0;
      bitCnt = 0;
      var n = src[ip] | (src[ip + 1] << 8);
      if ((n ^ (src[ip + 2] | (src[ip + 3] << 8))) !== 0xffff) throw new Error('weedGunzipSync: bad stored block');
      ip += 4;
      out.set(src.subarray(ip, ip + n), op);
      ip += n;
      op += n;
    } else if (type === 1) {
      if (!fixedLit) {
        fixedLit = makeCode(288);
        fixedDist = makeCode(32);
        var i;
        for (i = 0; i < 144; i++) lengths[i] = 8;
        for (; i < 256; i++) lengths[i] = 9;
        for (; i < 280; i++) lengths[i] = 7;
        for (; i < 288; i++) lengths[i] = 8;
        build(fixedLit, lengths, 288);
        for (i = 0; i < 30; i++) lengths[i] = 5;
        build(fixedDist, lengths, 30);
      }
      inflateBlock(fixedLit, fixedDist);
    } else if (type === 2) {
      var nlen = bits(5) + 257;
      var ndist = bits(5) + 1;
      var ncode = bits(4) + 4;
      lengths.fill(0, 0, 19);
      for (var c = 0; c < ncode; c++) lengths[CL_ORDER[c]] = bits(3);
      build(clCode, lengths, 19);
      var at = 0;
      while (at < nlen + ndist) {
        var sym = decode(clCode);
        if (sym < 16) {
          lengths[at++] = sym;
          continue;
        }
        var repeat, value = 0;
        if (sym === 16) {
          if (at === 0) throw new Error('weedGunzipSync: repeat with no length');
          value = lengths[at - 1];
          repeat = 3 + bits(2);
        } else if (sym === 17) {
          repeat = 3 + bits(3);
        } else {
          repeat = 11 + bits(7);
        }
        if (at + repeat > nlen + ndist) throw new Error('weedGunzipSync: too many lengths');
        while (repeat--) lengths[at++] = value;
      }
      build(lit, lengths, nlen);
      build(dist, lengths.subarray(nlen, nlen + ndist), ndist);
      inflateBlock(lit, dist);
    } else {
      throw new Error('weedGunzipSync: bad block type');
    }
  } while (!last);
  if (op !== size) throw new Error('weedGunzipSync: ' + op + ' bytes inflated, the trailer says ' + size);
  return out;
}
