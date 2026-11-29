#!/usr/bin/env node
/**
 * E-522's premise: does a frame wait on the atlas's texture bandwidth, and what would a block-compressed atlas save?
 * In the Pixi worker of a running scene (WebGL), the atlas (and its twin page, where there is one) is read back from the
 * GPU and remade as stand-ins of the same layout, bound in its place under the same Pixi source (the GlTexture's
 * WebGLTexture swapped, so every program samples it with the same UVs; nothing in the engine changes):
 *   - rgba8: the same RGBA8 texels with the mip levels made here (a 2 x 2 box, as generateMipmap), the control: any
 *     difference from orig is the swap's, not the format's;
 *   - bc7: BC7 (EXT_texture_compression_bptc), 8 bits a texel, mode 6 from each block's bounding box (alpha weighted, so
 *     the discards keep their texels), the same mip levels: the bytes a KTX2 atlas transcoded to BC7 (or ASTC 4x4, ETC2
 *     RGBA: 8 bits a texel too) would fetch;
 *   - bc1: BC1 (WEBGL_compressed_texture_s3tc), 4 bits a texel, 1-bit alpha (ETC1S's BC1 target);
 *   - half: RGBA8 at half the width and height (a quarter of the texels), the same UVs;
 *   - bc7maps: bc7, and the twin page in BC7 too (light3d's G-buffer reads it).
 * Block formats want every level's sides multiples of 4 (WebGL's rule), so every stand-in is today's level 0 resampled
 * (nearest: the texel at a UV stays the texel at that UV) to the nearest size within 3 % whose sides halve that way
 * through up to 8 levels (4094 x 1562 -> 4096 x 1536, 8 levels; a texture without mip levels: the next multiple of 4),
 * the same size and levels for each, so rgba8 and bc7 differ in the texels' format alone (orig against rgba8 shows
 * what the resampling and the levels past 8 change). Premultiplied data stays premultiplied (the readback is what Pixi
 * uploaded). The variants then take turns, round after round (ABC, CBA, ...), each
 * recorded by glFrameRecorder's per-draw timer queries (--gpu-draws) for --record-ms: every draw's GPU ms a frame by
 * pass viewport, program and geometry, medians over the rounds and each variant's change against rgba8 round by round.
 * After each swap the next binds are counted: a bind of a texture of the family that is not the variant's ("stale")
 * means something kept the old one. The stand-ins' encode times and their error (alpha crossing 0.5, RGB RMSE at level
 * 0) are reported, with the atlas's and the twin page's GPU bytes today and in BC7/ASTC 4x4 and BC1.
 *
 *   node tests/bench/atlasFormatProbe.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene
 *     [--query k=v&k2=v2] [--warmup-ms 15000] [--record-ms 3000] [--settle-ms 500] [--rounds 4]
 *     [--variants orig,rgba8,bc7,half] [--channel chrome|chromium] [--shots dir] [--output probe.json]
 * The default variants add bc7maps where the scene has a twin page. --shots saves the page in the first round, one
 * picture a variant (a stand-in decoded wrong shows there). From Git Bash set MSYS_NO_PATHCONV=1. Headed Chrome, muted
 * (a headless one draws on a software path).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { recordInWorker, withGpuClocks } from './glFrameRecorder.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Each variant: the stand-in each texture gets (none: the original). */
export const VARIANTS = {
  orig: {},
  rgba8: { atlas: 'rgba8' },
  bc7: { atlas: 'bc7' },
  bc1: { atlas: 'bc1' },
  half: { atlas: 'half' },
  bc7maps: { atlas: 'bc7', maps: 'bc7' },
};

/** GPU bytes of a texture of w x h with `levels` mip levels, at `blockBytes` a 4 x 4 block (0: RGBA8, 4 bytes a texel). */
export function textureBytes(w, h, levels, blockBytes = 0) {
  let total = 0;
  for (let i = 0; i < levels; i++) {
    const lw = Math.max(1, w >> i);
    const lh = Math.max(1, h >> i);
    total += blockBytes ? Math.ceil(lw / 4) * Math.ceil(lh / 4) * blockBytes : lw * lh * 4;
  }
  return total;
}

/**
 * Runs in the Pixi worker: reads the atlas (and the twin page) back, makes the stand-ins `kinds` asks for
 * ({ atlas: [...formats], maps: [...] }) and keeps them on self.__e522. Self-contained (Playwright sends its source).
 */
export async function buildStandInsInWorker({ kinds }) {
  const px = self.pixiRenderer;
  const renderer = px?.pixiApp?.renderer;
  const gl = renderer?.gl;
  if (!gl) return { error: 'no WebGL context in the Pixi worker (a WebGPU backend?)' };
  const ts = renderer.texture;
  const assets = px.assets;
  const src = { atlas: assets?.spritesheets?.bigAtlas?.source ?? null, maps: assets?.atlasMapsSource ?? null };
  if (!src.atlas) return { error: 'no bigAtlas source in the Pixi worker' };
  const bptc = gl.getExtension('EXT_texture_compression_bptc');
  const s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');

  // The state this touches, put back at the end.
  const unit = gl.getParameter(gl.ACTIVE_TEXTURE);
  const bound2d = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const readFbo = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const unpackBuf = gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING);
  const packBuf = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
  const store = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_ALIGNMENT, gl.UNPACK_ROW_LENGTH,
    gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_PIXELS, gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_ROWS, gl.PACK_SKIP_PIXELS]
    .map((p) => [p, gl.getParameter(p)]);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  for (const p of [gl.UNPACK_ROW_LENGTH, gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_PIXELS, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_ROWS, gl.PACK_SKIP_PIXELS]) gl.pixelStorei(p, 0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 4);

  const MIPS = new Set([gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR_MIPMAP_NEAREST, gl.NEAREST_MIPMAP_LINEAR, gl.NEAREST_MIPMAP_NEAREST]);
  const W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
  const IDX = new Uint8Array(65);
  for (let q = 0; q <= 64; q++) {
    let best = 0;
    for (let i = 1; i < 16; i++) if (Math.abs(W4[i] - q) < Math.abs(W4[best] - q)) best = i;
    IDX[q] = best;
  }

  // A 2 x 2 box (generateMipmap's), the last row or column repeated on an odd side.
  const down = (l, nw, nh) => {
    const s = l.data;
    const d = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const y0 = Math.min(2 * y, l.h - 1);
      const y1 = Math.min(2 * y + 1, l.h - 1);
      for (let x = 0; x < nw; x++) {
        const x0 = Math.min(2 * x, l.w - 1);
        const x1 = Math.min(2 * x + 1, l.w - 1);
        const a = (y0 * l.w + x0) * 4;
        const b = (y0 * l.w + x1) * 4;
        const c = (y1 * l.w + x0) * 4;
        const e = (y1 * l.w + x1) * 4;
        const o = (y * nw + x) * 4;
        for (let k = 0; k < 4; k++) d[o + k] = (s[a + k] + s[b + k] + s[c + k] + s[e + k] + 2) >> 2;
      }
    }
    return { data: d, w: nw, h: nh };
  };
  // `count` levels from l0, each a box of the one before (l0's sides divisible by 2^(count-1)).
  const chain = (l0, count) => {
    const levels = [l0];
    while (levels.length < count) {
      const l = levels[levels.length - 1];
      levels.push(down(l, l.w >> 1, l.h >> 1));
    }
    return levels;
  };
  // Nearest resampling to nw x nh: the texel at a UV stays the texel at that UV (within one texel).
  const resample = (l, nw, nh) => {
    if (nw === l.w && nh === l.h) return l;
    const s32 = new Uint32Array(l.data.buffer, l.data.byteOffset, l.w * l.h);
    const d = new Uint8Array(nw * nh * 4);
    const d32 = new Uint32Array(d.buffer);
    const xs = new Int32Array(nw);
    for (let x = 0; x < nw; x++) xs[x] = Math.min(l.w - 1, Math.floor(((x + 0.5) * l.w) / nw));
    for (let y = 0; y < nh; y++) {
      const row = Math.min(l.h - 1, Math.floor(((y + 0.5) * l.h) / nh)) * l.w;
      for (let x = 0; x < nw; x++) d32[y * nw + x] = s32[row + xs[x]];
    }
    return { data: d, w: nw, h: nh };
  };
  // The stand-ins' size: block formats want every level's sides multiples of 4 (WebGL's rule), so sides divisible by
  // 4 x 2^(levels-1), the nearest such size within 3 % of each side, with as many of today's levels as allow it (up
  // to 8: 4096 x 1536 for 4094 x 1562; the levels past 8 are under 16 px). Every stand-in has that size and those
  // levels, so rgba8 and bc7 differ in the format alone.
  const standInSize = (w, h, levelsToday) => {
    const fit = (d, unit) => Math.max(unit, Math.round(d / unit) * unit);
    for (let n = Math.min(levelsToday, 8); n >= 1; n--) {
      const unit = 4 << (n - 1);
      const sw = fit(w, unit);
      const sh = fit(h, unit);
      if (Math.abs(sw - w) <= 0.03 * w && Math.abs(sh - h) <= 0.03 * h) return { sw, sh, levels: n };
    }
    return { sw: fit(w, 4), sh: fit(h, 4), levels: 1 };
  };

  // BC7 mode 6: one subset, RGBA endpoints of 7 bits and a p-bit each, 4-bit indices. Endpoints: the block's bounding
  // box (low end's p-bit 0, high end's 1, so the box is inside); indices by projection on its diagonal, alpha weighted
  // 4 times so a texel's alpha (the discards) moves least.
  const encodeBc7 = (l, stats) => {
    const { data: s, w, h } = l;
    const bw = (w + 3) >> 2;
    const bh = (h + 3) >> 2;
    const out = new Uint8Array(bw * bh * 16);
    const o32 = new Uint32Array(out.buffer);
    const t = new Int32Array(64);
    const idx = new Int32Array(16);
    const words = new Uint32Array(4);
    let pos = 0;
    const put = (v, n) => {
      const wi = pos >>> 5;
      const off = pos & 31;
      words[wi] |= v << off;
      if (off + n > 32) words[wi + 1] |= v >>> (32 - off);
      pos += n;
    };
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let r0 = 255, g0 = 255, b0 = 255, a0 = 255, r1 = 0, g1 = 0, b1 = 0, a1 = 0;
        for (let ty = 0; ty < 4; ty++) {
          const y = Math.min(by * 4 + ty, h - 1);
          for (let tx = 0; tx < 4; tx++) {
            const x = Math.min(bx * 4 + tx, w - 1);
            const si = (y * w + x) * 4;
            const k = (ty * 4 + tx) * 4;
            const r = s[si], g = s[si + 1], b = s[si + 2], a = s[si + 3];
            t[k] = r; t[k + 1] = g; t[k + 2] = b; t[k + 3] = a;
            if (r < r0) r0 = r; if (r > r1) r1 = r;
            if (g < g0) g0 = g; if (g > g1) g1 = g;
            if (b < b0) b0 = b; if (b > b1) b1 = b;
            if (a < a0) a0 = a; if (a > a1) a1 = a;
          }
        }
        r0 &= 0xfe; g0 &= 0xfe; b0 &= 0xfe; a0 &= 0xfe;
        r1 |= 1; g1 |= 1; b1 |= 1; a1 |= 1;
        const dr = r1 - r0, dg = g1 - g0, db = b1 - b0, da = a1 - a0;
        const dd = dr * dr + dg * dg + db * db + 4 * da * da;
        for (let i = 0; i < 16; i++) {
          const k = i * 4;
          let q = Math.round((((t[k] - r0) * dr + (t[k + 1] - g0) * dg + (t[k + 2] - b0) * db + 4 * (t[k + 3] - a0) * da) * 64) / dd);
          q = q < 0 ? 0 : q > 64 ? 64 : q;
          idx[i] = IDX[q];
        }
        let e0r = r0, e0g = g0, e0b = b0, e0a = a0, e1r = r1, e1g = g1, e1b = b1, e1a = a1;
        if (idx[0] & 8) {
          e0r = r1; e0g = g1; e0b = b1; e0a = a1; e1r = r0; e1g = g0; e1b = b0; e1a = a0;
          for (let i = 0; i < 16; i++) idx[i] = 15 - idx[i];
        }
        if (stats) {
          for (let i = 0; i < 16; i++) {
            const k = i * 4;
            const wt = W4[idx[i]];
            const da2 = ((64 - wt) * e0a + wt * e1a + 32) >> 6;
            if ((da2 >= 128) !== (t[k + 3] >= 128)) stats.flips++;
            if (t[k + 3] > 0) {
              const er = (((64 - wt) * e0r + wt * e1r + 32) >> 6) - t[k];
              const eg = (((64 - wt) * e0g + wt * e1g + 32) >> 6) - t[k + 1];
              const eb = (((64 - wt) * e0b + wt * e1b + 32) >> 6) - t[k + 2];
              stats.se += er * er + eg * eg + eb * eb;
              stats.n += 3;
            }
            stats.texels++;
          }
        }
        words[0] = 0; words[1] = 0; words[2] = 0; words[3] = 0;
        pos = 0;
        put(1 << 6, 7);
        put(e0r >> 1, 7); put(e1r >> 1, 7); put(e0g >> 1, 7); put(e1g >> 1, 7);
        put(e0b >> 1, 7); put(e1b >> 1, 7); put(e0a >> 1, 7); put(e1a >> 1, 7);
        put(e0r & 1, 1); put(e1r & 1, 1);
        put(idx[0], 3);
        for (let i = 1; i < 16; i++) put(idx[i], 4);
        const o = (by * bw + bx) * 4;
        o32[o] = words[0]; o32[o + 1] = words[1]; o32[o + 2] = words[2]; o32[o + 3] = words[3];
      }
    }
    return { data: out, w, h };
  };

  // BC1 with its 1-bit alpha: a block with a texel under alpha 0.5 takes the 3-colour mode (index 3 transparent black,
  // premultiplied data's own), else the 4-colour mode; endpoints the opaque texels' bounding box.
  const encodeBc1 = (l, stats) => {
    const { data: s, w, h } = l;
    const bw = (w + 3) >> 2;
    const bh = (h + 3) >> 2;
    const out = new Uint8Array(bw * bh * 8);
    const o16 = new Uint16Array(out.buffer);
    const o32 = new Uint32Array(out.buffer);
    const t = new Int32Array(64);
    const c565 = (r, g, b) => ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let r0 = 255, g0 = 255, b0 = 255, r1 = 0, g1 = 0, b1 = 0, opaque = 0, clear = 0;
        for (let ty = 0; ty < 4; ty++) {
          const y = Math.min(by * 4 + ty, h - 1);
          for (let tx = 0; tx < 4; tx++) {
            const x = Math.min(bx * 4 + tx, w - 1);
            const si = (y * w + x) * 4;
            const k = (ty * 4 + tx) * 4;
            const r = s[si], g = s[si + 1], b = s[si + 2], a = s[si + 3];
            t[k] = r; t[k + 1] = g; t[k + 2] = b; t[k + 3] = a;
            if (a < 128) { clear++; continue; }
            opaque++;
            if (r < r0) r0 = r; if (r > r1) r1 = r;
            if (g < g0) g0 = g; if (g > g1) g1 = g;
            if (b < b0) b0 = b; if (b > b1) b1 = b;
          }
        }
        let c0 = 0, c1 = 0, bits = 0;
        const dr = r1 - r0, dg = g1 - g0, db = b1 - b0;
        const dd = dr * dr + dg * dg + db * db;
        const lo = c565(r0, g0, b0), hi = c565(r1, g1, b1);
        if (opaque === 0) {
          bits = -1;
        } else if (clear > 0 || lo === hi) {
          // 3-colour mode (c0 <= c1): 0 = low end, 1 = high end, 2 = their middle, 3 = transparent black.
          c0 = lo; c1 = hi;
          for (let i = 15; i >= 0; i--) {
            const k = i * 4;
            let ix = 3;
            if (t[k + 3] >= 128) {
              const f = dd > 0 ? ((t[k] - r0) * dr + (t[k + 1] - g0) * dg + (t[k + 2] - b0) * db) / dd : 0;
              ix = f < 0.25 ? 0 : f > 0.75 ? 1 : 2;
            }
            bits = (bits << 2) | ix;
          }
        } else {
          // 4-colour mode (c0 > c1): 0 = high end, 1 = low end, 2 = 2/3 high, 3 = 1/3 high.
          c0 = hi; c1 = lo;
          for (let i = 15; i >= 0; i--) {
            const k = i * 4;
            const f = ((t[k] - r0) * dr + (t[k + 1] - g0) * dg + (t[k + 2] - b0) * db) / dd;
            bits = (bits << 2) | (f > 5 / 6 ? 0 : f > 0.5 ? 2 : f > 1 / 6 ? 3 : 1);
          }
        }
        if (stats) {
          for (let i = 0; i < 16; i++) {
            const ix = (bits >>> (2 * i)) & 3;
            const visible = !(c0 <= c1 && ix === 3);
            if (visible !== (t[i * 4 + 3] >= 128)) stats.flips++;
            stats.texels++;
          }
        }
        const o = (by * bw + bx) * 4;
        o16[o] = c0; o16[o + 1] = c1;
        o32[(o >> 1) + 1] = bits;
      }
    }
    return { data: out, w, h };
  };

  const errs = [];
  const st = { gl, ts, src, orig: {}, standIns: {}, info: {}, family: [] };
  const t00 = performance.now();
  try {
    for (const kind of ['atlas', 'maps']) {
      const source = src[kind];
      if (!source) continue;
      const g = ts.getGlSource(source);
      const tex = g.texture;
      st.orig[kind] = tex;
      st.family.push(tex);
      const w = source.pixelWidth | 0;
      const h = source.pixelHeight | 0;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const P = {
        min: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER),
        mag: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER),
        wrapS: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S),
        wrapT: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T),
        maxLevel: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL),
        immutable: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_IMMUTABLE_FORMAT),
        immutableLevels: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_IMMUTABLE_LEVELS),
        aniso: aniso ? gl.getTexParameter(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT) : 1,
      };
      const mipmapped = MIPS.has(P.min);
      const levelsToday = mipmapped ? (source.mipLevelCount | 0) || Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
      const info = {
        width: w, height: h, label: source.label || '', mipmapped, mipLevelCount: source.mipLevelCount | 0, levelsToday,
        minFilter: P.min, magFilter: P.mag, maxLevel: P.maxLevel, immutable: P.immutable, immutableLevels: P.immutableLevels,
        anisotropy: P.aniso, glInternalFormat: g.internalFormat, glType: g.type, standIns: {},
      };
      st.info[kind] = info;
      const want = kinds[kind] || [];
      if (!want.length) continue;
      // Level 0 back from the GPU: what Pixi uploaded (premultiplied for the atlas, raw for the twin page).
      const tr = performance.now();
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const status = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER);
      const l0 = { data: new Uint8Array(w * h * 4), w, h };
      if (status === gl.FRAMEBUFFER_COMPLETE) gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, l0.data);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
      gl.deleteFramebuffer(fbo);
      info.readbackMs = Math.round(performance.now() - tr);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        errs.push(`${kind}: readback framebuffer status 0x${status.toString(16)}`);
        continue;
      }
      const size = standInSize(w, h, levelsToday);
      info.standInSize = `${size.sw}x${size.sh}`;
      info.standInLevels = size.levels;
      let full = null;
      // Every stand-in's levels: today's level 0 resampled to the stand-in size, then its boxes.
      const fullChain = () => (full ??= chain(resample(l0, size.sw, size.sh), size.levels));
      for (const fmt of want) {
        const te = performance.now();
        let levels = null;
        let internal = gl.RGBA8;
        let compressed = false;
        const stats = { flips: 0, texels: 0, se: 0, n: 0 };
        if (fmt === 'rgba8') levels = fullChain();
        // A quarter of the texels: the chain from its level 1 (mipmapped), or level 0 boxed once.
        else if (fmt === 'half') levels = size.levels > 1 ? fullChain().slice(1) : [down(fullChain()[0], size.sw >> 1, size.sh >> 1)];
        else if (fmt === 'bc7' || fmt === 'bc1') {
          const ext = fmt === 'bc7' ? bptc : s3tc;
          if (!ext) { errs.push(`${kind}:${fmt}: no ${fmt === 'bc7' ? 'EXT_texture_compression_bptc' : 'WEBGL_compressed_texture_s3tc'}`); continue; }
          internal = fmt === 'bc7' ? ext.COMPRESSED_RGBA_BPTC_UNORM_EXT : ext.COMPRESSED_RGBA_S3TC_DXT1_EXT;
          compressed = true;
          const enc = fmt === 'bc7' ? encodeBc7 : encodeBc1;
          levels = fullChain().map((l, i) => enc(l, i === 0 ? stats : null));
        } else { errs.push(`${kind}:${fmt}: unknown stand-in`); continue; }
        const encodeMs = performance.now() - te;
        const tu = performance.now();
        const t2 = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t2);
        let bytes = 0;
        for (let i = 0; i < levels.length; i++) {
          const l = levels[i];
          if (compressed) gl.compressedTexImage2D(gl.TEXTURE_2D, i, internal, l.w, l.h, 0, l.data);
          else gl.texImage2D(gl.TEXTURE_2D, i, gl.RGBA8, l.w, l.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, l.data);
          bytes += l.data.byteLength;
        }
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels.length - 1);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, P.min);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, P.mag);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, P.wrapS);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, P.wrapT);
        if (aniso && P.aniso > 1) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, P.aniso);
        const err = gl.getError();
        if (err) errs.push(`${kind}:${fmt}: GL error 0x${err.toString(16)} on upload`);
        st.standIns[`${kind}:${fmt}`] = t2;
        st.family.push(t2);
        info.standIns[fmt] = {
          levels: levels.length, size: `${levels[0].w}x${levels[0].h}`, bytes, encodeMs: Math.round(encodeMs),
          uploadMs: Math.round(performance.now() - tu),
          alphaFlips: stats.texels ? stats.flips / stats.texels : null,
          rgbRmse: stats.n ? Math.sqrt(stats.se / stats.n) : null,
        };
      }
      full = null;
    }
  } finally {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.activeTexture(unit);
    gl.bindTexture(gl.TEXTURE_2D, bound2d);
    for (const [p, v] of store) gl.pixelStorei(p, v);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, unpackBuf);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, packBuf);
  }
  self.__e522 = st;
  return {
    info: st.info, errors: errs, totalMs: Math.round(performance.now() - t00),
    extensions: { bptc: !!bptc, s3tc: !!s3tc, aniso: !!aniso },
    renderer: (() => {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    })(),
  };
}

/**
 * Runs in the Pixi worker: binds variant `spec`'s stand-ins (the originals where it names none) under the Pixi sources,
 * then counts for `checkMs` the binds of the family's textures: `stale` ones are not the variant's.
 */
export async function useStandInsInWorker({ spec, checkMs }) {
  const st = self.__e522;
  if (!st) return { error: 'no stand-ins (buildStandInsInWorker first)' };
  const { gl, ts } = st;
  const wanted = new Set();
  for (const kind of ['atlas', 'maps']) {
    const source = st.src[kind];
    if (!source) continue;
    const fmt = spec[kind] || null;
    const tex = fmt ? st.standIns[`${kind}:${fmt}`] : st.orig[kind];
    if (!tex) return { error: `no stand-in ${kind}:${fmt}` };
    ts.getGlSource(source).texture = tex;
    ts.unbind({ source });
    wanted.add(tex);
  }
  const family = new Set(st.family);
  const proto = Object.getPrototypeOf(gl);
  const bindTexture = Object.getOwnPropertyDescriptor(proto, 'bindTexture').value;
  let stale = 0;
  let good = 0;
  gl.bindTexture = function (target, tex) {
    if (family.has(tex)) {
      if (wanted.has(tex)) good++;
      else stale++;
    }
    return bindTexture.call(this, target, tex);
  };
  await new Promise((resolve) => setTimeout(resolve, checkMs));
  delete gl.bindTexture;
  return { stale, good };
}

/** A per-draw row's key across windows: its pass's viewport, its program's samplers and its geometry (ids dropped). */
export function drawKey(label) {
  const m = /^fbo#\d+ (\S+) prog#\d+ \[[^\]]*\] draw \d+: prog#\d+ \[([^\]]*)\] vao#\d+((?: \([^)]*\))?)/.exec(label);
  if (m) return `${m[1]} [${m[2]}]${m[3]}`;
  return label.replace(/\{[^}]*\}$/, '').replace(/#\d+/g, '#').trim();
}

const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** The windows' medians by variant and key, and each variant's change against `control` round by round. */
export function summarise(windows, variants, control) {
  const keys = new Map();
  for (const w of windows) {
    for (const [k, r] of Object.entries(w.byKey)) {
      const e = keys.get(k) || { key: k, instances: 0, tex: r.tex };
      e.instances = Math.max(e.instances, r.instances);
      keys.set(k, e);
    }
  }
  const rounds = [...new Set(windows.map((w) => w.round))];
  const value = (w, k) => (k === '(all draws)' ? w.gpuMs : w.byKey[k]?.ms ?? 0);
  const rows = [];
  for (const k of ['(all draws)', ...keys.keys()]) {
    const row = { key: k, instances: keys.get(k)?.instances ?? 0, tex: keys.get(k)?.tex ?? '', variants: {} };
    for (const v of variants) {
      const ws = windows.filter((w) => w.variant === v);
      const ms = ws.map((w) => value(w, k));
      const changes = [];
      for (const r of rounds) {
        const a = windows.find((w) => w.round === r && w.variant === control);
        const b = windows.find((w) => w.round === r && w.variant === v);
        if (a && b && value(a, k) > 0) changes.push(value(b, k) / value(a, k) - 1);
      }
      row.variants[v] = { median: median(ms), all: ms, change: median(changes), changes };
    }
    rows.push(row);
  }
  const base = (r) => r.variants[control]?.median ?? 0;
  rows.sort((a, b) => (a.key === '(all draws)' ? -1 : b.key === '(all draws)' ? 1 : base(b) - base(a)));
  return rows;
}

export async function probeAtlasFormats(opts) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: false, channel: opts.channel ?? 'chrome', args: ['--mute-audio', ...benchWindowArgs()] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${opts.query ? `&${opts.query}` : ''}`);
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
    await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
      sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: opts.scene, e: opts.sceneExport });
    await page.waitForTimeout(opts.warmupMs);
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) throw new Error('no Pixi worker');
    let variants = opts.variants;
    const hasMaps = await worker.evaluate(() => Boolean(self.pixiRenderer?.assets?.atlasMapsSource));
    if (!opts.variantsGiven && hasMaps) variants = [...variants, 'bc7maps'];
    if (!hasMaps) variants = variants.filter((v) => !VARIANTS[v]?.maps);
    const kinds = { atlas: [], maps: [] };
    for (const v of variants) {
      const spec = VARIANTS[v];
      if (!spec) throw new Error(`unknown variant ${v} (${Object.keys(VARIANTS).join(', ')})`);
      for (const kind of ['atlas', 'maps']) if (spec[kind] && !kinds[kind].includes(spec[kind])) kinds[kind].push(spec[kind]);
    }
    const built = await worker.evaluate(buildStandInsInWorker, { kinds });
    if (built.error) return built;
    if (built.errors.length) console.error(`stand-ins: ${built.errors.join('; ')}`);
    variants = variants.filter((v) => Object.entries(VARIANTS[v]).every(([kind, fmt]) => built.info[kind]?.standIns?.[fmt]));
    const control = variants.includes('rgba8') ? 'rgba8' : variants[0];
    const windows = [];
    for (let r = 0; r < opts.rounds; r++) {
      const order = r % 2 === 0 ? variants : [...variants].reverse();
      for (const v of order) {
        const check = await worker.evaluate(useStandInsInWorker, { spec: VARIANTS[v], checkMs: opts.settleMs });
        if (check.error) throw new Error(check.error);
        if (opts.shots && r === 0) {
          fs.mkdirSync(opts.shots, { recursive: true });
          await page.screenshot({ path: path.join(opts.shots, `${v}.png`) });
        }
        const { result, clocks } = await withGpuClocks(() => worker.evaluate(recordInWorker,
          { ms: opts.recordMs, gpuPasses: false, gpuDraws: true, probeScissor: null }));
        if (result.error) throw new Error(result.error);
        if (!result.gpu) throw new Error('no EXT_disjoint_timer_query_webgl2 in this context');
        const byKey = {};
        for (const row of result.gpu.passes) {
          const k = drawKey(row.label);
          const e = byKey[k] || (byKey[k] = { ms: 0, instances: 0, draws: 0, tex: (/\{([^}]*)\}$/.exec(row.label) || [])[1] || '' });
          e.ms += row.msPerFrame;
          e.instances += row.instancesPerFrame;
          e.draws += row.drawsPerFrame;
        }
        windows.push({ round: r, variant: v, frames: result.frames, ms: result.ms, gpuMs: result.gpu.msPerFrame, disjoint: result.gpu.disjoint,
          lost: result.gpu.lost, stale: check.stale, good: check.good, clocks, bytesTexture: result.perFrame.bytesTexture, byKey });
        console.error(`round ${r + 1}/${opts.rounds} ${v.padEnd(8)} ${result.gpu.msPerFrame.toFixed(3)} ms GPU in draws, ${result.frames} frames` +
          `${check.stale ? `, ${check.stale} STALE binds` : ''}${clocks ? `, ${clocks.clockMHz} MHz (memory ${clocks.memClockMHz}) ${Object.keys(clocks.pstates).join('/')}` : ''}`);
      }
    }
    await worker.evaluate(useStandInsInWorker, { spec: {}, checkMs: 0 });
    await rememberBenchWindow(page);
    const memory = {};
    for (const [kind, info] of Object.entries(built.info)) {
      memory[kind] = {
        size: `${info.width}x${info.height}`, levels: info.levelsToday,
        rgba8: textureBytes(info.width, info.height, info.levelsToday),
        bc7: textureBytes(info.width, info.height, info.levelsToday, 16),
        bc1: textureBytes(info.width, info.height, info.levelsToday, 8),
      };
    }
    return { scene: opts.scene, query: opts.query, channel: opts.channel, gpu: built.renderer, built, memory, control, variants,
      windows, summary: summarise(windows, variants, control) };
  } finally {
    await browser.close();
    await server.close?.();
  }
}

const mb = (b) => `${(b / 1048576).toFixed(1)} MB`;

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export']) {
    console.error('usage: atlasFormatProbe.mjs --scene <module> --scene-export <Class> [--query k=v] [--variants a,b] [--rounds N] [--output f.json]');
    process.exit(2);
  }
  const r = await probeAtlasFormats({
    scene: String(args.scene),
    sceneExport: String(args['scene-export']),
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
    warmupMs: Number(args['warmup-ms'] ?? 15000),
    recordMs: Number(args['record-ms'] ?? 3000),
    settleMs: Number(args['settle-ms'] ?? 500),
    rounds: Number(args.rounds ?? 4),
    variants: typeof args.variants === 'string' ? args.variants.split(',') : ['orig', 'rgba8', 'bc7', 'half'],
    variantsGiven: typeof args.variants === 'string',
    shots: typeof args.shots === 'string' ? args.shots : null,
  });
  if (r.error) {
    console.error(r.error);
    process.exit(1);
  }
  console.log(`${r.scene} ?${r.query} on ${r.gpu} (${r.channel}); stand-ins built in ${r.built.totalMs} ms` +
    `${r.built.errors.length ? ` (${r.built.errors.join('; ')})` : ''}`);
  for (const [kind, info] of Object.entries(r.built.info)) {
    const m = r.memory[kind];
    console.log(`  ${kind} ${m.size}, ${info.mipmapped ? `${m.levels} mip levels` : 'no mip levels'} (min filter 0x${info.minFilter.toString(16)}, ` +
      `mag 0x${info.magFilter.toString(16)}): today ${mb(m.rgba8)}; BC7 / ASTC 4x4 ${mb(m.bc7)}; BC1 ${mb(m.bc1)}` +
      `${info.standInSize ? `; stand-ins ${info.standInSize}, ${info.standInLevels} levels, read back in ${info.readbackMs} ms` : ''}`);
    for (const [fmt, s] of Object.entries(info.standIns)) {
      console.log(`    ${fmt}: ${s.size}, ${s.levels} levels, ${mb(s.bytes)}, encoded ${s.encodeMs} ms, uploaded ${s.uploadMs} ms` +
        `${s.alphaFlips !== null ? `, alpha across 0.5 ${(s.alphaFlips * 100).toFixed(3)} %` : ''}${s.rgbRmse !== null ? `, RGB RMSE ${s.rgbRmse.toFixed(2)}` : ''}`);
    }
  }
  const stale = r.windows.reduce((s, w) => s + w.stale, 0);
  const clocks = r.windows.filter((w) => w.clocks).map((w) => w.clocks.clockMHz);
  const mem = r.windows.filter((w) => w.clocks).map((w) => w.clocks.memClockMHz);
  console.log(`${r.windows.length} windows, ${stale} stale binds${clocks.length ? `, GPU clock ${Math.min(...clocks)}-${Math.max(...clocks)} MHz, ` +
    `memory ${Math.min(...mem)}-${Math.max(...mem)} MHz (nvidia-smi)` : ''}; ` +
    `GPU ms a frame by draw (median of ${Math.max(...r.windows.map((w) => w.round)) + 1} rounds; change against ${r.control}, the median of the rounds' pairs):`);
  const pct = (x) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} %` : '-');
  console.log(`  ${r.variants.map((v) => v.padStart(17)).join('')}  instances  draw`);
  for (const row of r.summary.slice(0, Number(args.top ?? 14))) {
    const cells = r.variants.map((v) => {
      const x = row.variants[v];
      return `${x.median.toFixed(3)}${v === r.control ? '         ' : ` ${pct(x.change).padStart(8)}`}`.padStart(17);
    });
    console.log(`  ${cells.join('')}  ${String(Math.round(row.instances)).padStart(9)}  ${row.key}${row.tex ? ` {${row.tex}}` : ''}`);
  }
  console.log('the rounds\' changes against the control, all draws and the costliest:');
  for (const row of r.summary.slice(0, 3)) {
    console.log(`  ${row.key}: ${r.variants.filter((v) => v !== r.control).map((v) => `${v} ${row.variants[v].changes.map(pct).join(', ')}`).join('; ')}`);
  }
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(r, null, 1));
}

if (isCli(import.meta.url)) await main();
