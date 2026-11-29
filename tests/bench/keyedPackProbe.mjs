#!/usr/bin/env node
/**
 * E-193: where Pixi's keyed pack (gpuPack.c pack_keyed, every export the entity batch calls) spends its time in the
 * scene. Opens a scene (source tree, headed Chrome on the real GPU), wraps the keyed pack's exports on the entity
 * batch's gpuPack binding in Pixi's worker, and over the recorded window reports, a keyed frame:
 *   - the call's time (performance.now around it), and the rows it packed;
 *   - `--mode repeat`: the same call made again at once on the same frame (its results restored, so the frame is
 *     untouched: the held words already hold what the first call sent, so the second sends nothing and writes the same
 *     rows and slots), and its time: what the pack costs with the frame's lines in Pixi's cache, against the first
 *     call's, which reads them where pre-render left them; then once more with the key column's marks cleared for the
 *     call (and put back): the draw-order work alone, so the marked rows' share is the difference; E-566: and once more
 *     with only the marks of the particle rows the first call sent nothing for cleared: what those marks cost, warm;
 *   - `--mode touch`: before the call, the key column read at every 16th of the frame's queue rows (one word a cache
 *     line) and that walk's time, then the call's: the pack's time with the key lines brought over first;
 *   - E-566, `--mode alternate`: every other keyed frame, before the call, every keyed particle row's mark set (as E-492
 *     marked them all; put back after the call), so one battle times the frames as pre-render marked them against the
 *     same frames with every particle marked, each a first call where pre-render left the rows (the setting walk reads
 *     the type column and writes the particle rows' keys, which brings those key lines over for the marked side only);
 *     the two kinds of frame are reported apart;
 *   - E-361, `--mode texalternate`: of every three keyed frames, one as pre-render marked it, one with every texture-only
 *     sprite mark (an animation's frame) cleared for the call and its texture word sent after it as the pack sends it
 *     (the frame draws the same), one with those rows' keys written back unchanged (the clearing walk brings their key
 *     lines over: its share of the call); the marks' cost a call is the third's time less the second's;
 *   - the frame's drawn rows by what the pack does with each (after the timed calls, so the walk warms nothing they
 *     read): unmarked sprite rows (the key alone read), texture-only marks, full marks (every statics column read and
 *     compared with the held words), rows without a key (likewise), and the queue rows of each type among the marked;
 *     and how often a marked row's key is above the marked row's before it in the queue's order;
 *   - E-566: the marked particle rows (type 1, keyed: CPU particles and LiquidFun's) and how many of them the call sent
 *     (their key in its updates or texture updates: their statics changed) or left (the texture held them already);
 *   - E-361: the keyed sprite rows (type 0) unmarked, texture-only marks (sent as a texture update, or held already),
 *     full marks (sent whole, sent as their texture word alone, or held already), and the updates and texture updates a
 *     call. A row's pose never marks it: the pose goes up for every drawn row.
 *   - E-567: the whole keyed upload's time a call (the batch's _uploadKeyed: the pack, the copies out of the render-queue
 *     memory, the statics' scatter, a by-row frame's pose columns and their writes; not the streams Pixi writes when it
 *     binds them), and how many were drawn by queue row. In a mode other than time it holds the probe's own extra calls.
 * Each wrapped export takes the tree's arguments as they come (a tree whose exports take more passes them on too).
 *
 *   node tests/bench/keyedPackProbe.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene \
 *     --query crowd=2.5 --query zoom=1 --query hour=22 [--query backend=webgpu] [--mode time|repeat|touch|alternate|texalternate]
 *     [--skip-ms 10000] [--record-ms 8000] [--output path.json] [--channel chromium|chrome]
 * From Git Bash set MSYS_NO_PATHCONV=1. A probe, not a sitting: its times are the worker's own, for a split of the
 * pack's cost, not a STEP_MS. A scene that breaks (an uncaught page error, the engine's fatal overlay) stops the run at
 * once with what it said, exit 1. E-567: --channel chromium (the default) is Playwright's Chromium, chrome the installed
 * Chrome (on the owner's PC the Radeon and the GTX 1650: the report names the GPU).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** Runs in Pixi's worker: the hook, once its keyed batch exists. 'wait' until then. */
function installInWorker({ mode }) {
  const px = self.pixiRenderer;
  const b = px && px.entitiesBatch;
  if (!b || !b.keyed || !b._gpuPack) return 'wait';
  if (self.__e193Probe) return 'installed';
  const g = b._gpuPack;
  const u32 = g.u32;
  const KEY_NONE = 0xffffffff;
  const KEY_CHANGED = 0x80000000;
  const KEY_TEX_ONLY = 0x40000000;
  const KEY_MASK = 0x3fffffff;
  const P = {
    mode, recording: false, calls: 0, rows: 0, ms: 0, repeatMs: 0, unmarkedMs: 0, touchMs: 0, byExport: {},
    saved: new Uint32Array(0), markedRuns: 0, markedAscending: 0,
    unmarked: 0, texOnly: 0, full: 0, keyless: 0, none: 0, markedByType: {}, keylessByType: {}, q: null,
    // E-566: the marked particle rows, those the call sent, and the warm call with the others' marks cleared.
    particleMarked: 0, particleSent: 0, unchangedClearedMs: 0, sentStamp: new Int32Array(0), stamp: 0,
    // E-566 --mode alternate: [as marked, every particle marked]: calls, rows, ms, marked particle rows, marks the probe set.
    alt: { frame: 0, calls: [0, 0], rows: [0, 0], ms: [0, 0], particlesMarked: [0, 0], forced: [0, 0] },
    forcedRows: new Int32Array(0),
    // E-361: the keys the call sent as texture updates (the stamp of the call), and the sprite rows (type 0, keyed) by
    // their mark and what the call sent for them.
    texStamp: new Int32Array(0),
    spr: { unmarked: 0, texMarked: 0, texSent: 0, fullMarked: 0, fullSentFull: 0, fullSentTex: 0, updates: 0, texUpdates: 0 },
    // E-361 --mode texalternate: [as marked, texture-only marks cleared, the same rows' keys rewritten unchanged].
    tex: { frame: 0, calls: [0, 0, 0], rows: [0, 0, 0], ms: [0, 0, 0], marks: [0, 0, 0] },
    // E-567: the keyed uploads while recording (those that drew their frame keyed), their time, those drawn by queue row.
    uploads: 0, uploadMs: 0, uploadsByRow: 0,
  };
  const texBits = new Float32Array(1);
  const texBitsU = new Uint32Array(texBits.buffer);
  self.__e193Probe = P;
  const origUpload = b._uploadKeyed;
  b._uploadKeyed = function probeUploadKeyed(q, ctx) {
    P.q = q;
    if (!P.recording) return origUpload.call(this, q, ctx);
    const t0 = performance.now();
    const out = origUpload.call(this, q, ctx);
    const ms = performance.now() - t0;
    if (out >= 0) {
      P.uploads++;
      P.uploadMs += ms;
      if (this.mesh.shader === this._rowShader && this._rowShader) P.uploadsByRow++;
    }
    return out;
  };
  const wrap = (name) => {
    const fn = g[name];
    if (typeof fn !== 'function') return;
    // Every argument passed on as it came (a1..a4: what follows the held words, as many as the tree's exports take).
    g[name] = function probeKeyedPack(table, keyByte, indexByte, count, cap, invDepthDenom, at, slots, keyBase, updatesByte,
      resultsByte, texByte, heldByte, a1, a2, a3, a4) {
      const call = () => fn(table, keyByte, indexByte, count, cap, invDepthDenom, at, slots, keyBase, updatesByte,
        resultsByte, texByte, heldByte, a1, a2, a3, a4);
      const n = count < cap ? count : cap;
      const keyAt = keyByte >>> 2;
      const idxAt = indexByte >>> 2;
      let touch = 0;
      if (P.recording && mode === 'touch') {
        // The key column's lines for every queue row the frame can draw (one word a 64-byte line).
        const rows = P.q && P.q.count ? P.q.count | 0 : n;
        const t0 = performance.now();
        let x = 0;
        for (let i = 0; i < rows; i += 16) x ^= u32[keyAt + i];
        touch = performance.now() - t0;
        P.sink = x;
      }
      // E-566 --mode alternate: on every other keyed frame, every keyed particle row marked for the call.
      const side = P.recording && mode === 'alternate' ? (P.alt.frame++ & 1) : 0;
      let forced = 0;
      if (side === 1) {
        const rows = P.q && P.q.count ? P.q.count | 0 : n;
        const type = P.q && P.q.type ? P.q.type : null;
        if (P.forcedRows.length < rows) P.forcedRows = new Int32Array(rows);
        for (let i = 0; type !== null && i < rows; i++) {
          if (type[i] !== 1) continue;
          const w = u32[keyAt + i];
          if (w === KEY_NONE || (w & KEY_CHANGED) !== 0 || (w & KEY_MASK) >= keyBase >>> 0) continue;
          u32[keyAt + i] = (w | KEY_CHANGED) >>> 0;
          P.forcedRows[forced++] = i;
        }
      }
      // E-361 --mode texalternate: of every three keyed frames, the first as pre-render marked it; the second with every
      // texture-only sprite mark cleared for the call (their texture words sent after it, as the pack would have, so the
      // frame draws the same); the third with the same rows' keys written back unchanged (the clearing walk's own cost to
      // the call: the key lines it brings over), so the marks' cost is the third's time less the second's.
      const tside = P.recording && mode === 'texalternate' ? P.tex.frame++ % 3 : -1;
      let texCleared = 0;
      if (tside === 1 || tside === 2) {
        const rows = P.q && P.q.count ? P.q.count | 0 : n;
        const type = P.q && P.q.type ? P.q.type : null;
        if (P.forcedRows.length < rows) P.forcedRows = new Int32Array(rows);
        const both = (KEY_CHANGED | KEY_TEX_ONLY) >>> 0;
        for (let i = 0; type !== null && i < rows; i++) {
          if (type[i] !== 0) continue;
          const w = u32[keyAt + i];
          if (w === KEY_NONE || ((w & both) >>> 0) !== both || (w & KEY_MASK) >= keyBase >>> 0) continue;
          u32[keyAt + i] = tside === 1 ? (w & ~both) >>> 0 : w;
          P.forcedRows[texCleared++] = i;
        }
      }
      const t0 = performance.now();
      const out = call();
      const dt = performance.now() - t0;
      if (!P.recording) return out;
      if (mode === 'alternate') {
        const A = P.alt;
        A.calls[side]++;
        A.rows[side] += n;
        A.ms[side] += dt;
        A.forced[side] += forced;
        const rows = P.q && P.q.count ? P.q.count | 0 : n;
        const type = P.q && P.q.type ? P.q.type : null;
        let marked = 0;
        for (let i = 0; type !== null && i < rows; i++) {
          const w = u32[keyAt + i];
          if (type[i] === 1 && w !== KEY_NONE && (w & KEY_CHANGED) !== 0 && (w & KEY_MASK) < keyBase >>> 0) marked++;
        }
        A.particlesMarked[side] += marked;
        for (let j = 0; j < forced; j++) {
          const i = P.forcedRows[j];
          u32[keyAt + i] = (u32[keyAt + i] & ~KEY_CHANGED) >>> 0;
        }
      }
      if (tside >= 0) {
        const T = P.tex;
        T.calls[tside]++;
        T.rows[tside] += n;
        T.ms[tside] += dt;
        T.marks[tside] += texCleared;
        if (tside === 1 && texByte && heldByte) {
          // The cleared rows' marks back, and their texture words sent as keyed_send_marked sends them: a texture update
          // where the held word differs, the held word then taking it (as the pack does after its rows). E-361: where
          // the batch has the held texture words (one u32 a key), they hold the texture word, not the held words' 7th.
          const r = resultsByte >>> 2;
          const tuAt = texByte >>> 2;
          const texHeldByte = b._keyedPack && b._keyedPack.heldTexByte > 0 ? b._keyedPack.heldTexByte : 0;
          const texAt = texHeldByte > 0 ? texHeldByte >>> 2 : (heldByte >>> 2) + 6;
          const texStride = texHeldByte > 0 ? 1 : 12;
          const tex = P.q.textureId;
          let tu = u32[r + 2];
          for (let j = 0; j < texCleared; j++) {
            const i = P.forcedRows[j];
            const w = (u32[keyAt + i] | KEY_CHANGED | KEY_TEX_ONLY) >>> 0;
            u32[keyAt + i] = w;
            const s = w & KEY_MASK;
            texBits[0] = tex[i];
            const texW = texBitsU[0];
            if (u32[texAt + s * texStride] !== texW) {
              u32[tuAt + tu * 2] = s;
              u32[tuAt + tu * 2 + 1] = texW;
              tu++;
              u32[texAt + s * texStride] = texW;
            }
          }
          u32[r + 2] = tu;
        }
      }
      // E-566: the keys the call sent (its updates, KEYED_ROW_WORDS u32 with the key at word 12, then its texture updates,
      // KEYED_TEX_WORDS with the key first), stamped with this call's number.
      const keys = (keyBase >>> 0) + n;
      if (P.sentStamp.length < keys) P.sentStamp = new Int32Array(keys);
      if (P.texStamp.length < keys) P.texStamp = new Int32Array(keys);
      const stamp = ++P.stamp;
      {
        const r = resultsByte >>> 2;
        const ups = u32[r + 1];
        const upAt = updatesByte >>> 2;
        for (let j = 0; j < ups; j++) {
          const s = u32[upAt + j * 16 + 12];
          if (s < keys) P.sentStamp[s] = stamp;
        }
        const tus = texByte ? u32[r + 2] : 0;
        const tuAt = texByte >>> 2;
        for (let j = 0; j < tus; j++) {
          const s = u32[tuAt + j * 2];
          if (s < keys) {
            P.sentStamp[s] = stamp;
            P.texStamp[s] = stamp;
          }
        }
        P.spr.updates += ups;
        P.spr.texUpdates += tus;
      }
      const type0 = P.q && P.q.type ? P.q.type : null;
      // A marked particle row (keyed, type 1) the call sent nothing for: the texture held its statics already.
      const unchangedParticle = (raw, i) => raw !== KEY_NONE && (raw & KEY_CHANGED) !== 0
        && (raw & KEY_MASK) < keyBase >>> 0 && type0 !== null && type0[i] === 1
        && P.sentStamp[raw & KEY_MASK] !== stamp;
      if (mode === 'repeat') {
        const r = resultsByte >>> 2;
        const save0 = u32[r];
        const save1 = u32[r + 1];
        const save2 = u32[r + 2];
        const save3 = u32[r + 3];
        const t1 = performance.now();
        call();
        P.repeatMs += performance.now() - t1;
        if (u32[r + 1] !== 0 || u32[r + 2] !== 0) P.repeatSent = (P.repeatSent | 0) + 1;
        // Then once more with no row marked (the key column's marks cleared for the call, then put back): the draw-order
        // loop alone, warm, and the rows without a key (which the held words already hold).
        const rows = P.q && P.q.count ? P.q.count | 0 : n;
        if (P.saved.length < rows) P.saved = new Uint32Array(rows);
        const saved = P.saved;
        for (let i = 0; i < rows; i++) {
          const w = u32[keyAt + i];
          saved[i] = w;
          if (w !== KEY_NONE) u32[keyAt + i] = (w & ~(KEY_CHANGED | KEY_TEX_ONLY)) >>> 0;
        }
        const t2 = performance.now();
        call();
        P.unmarkedMs += performance.now() - t2;
        for (let i = 0; i < rows; i++) u32[keyAt + i] = saved[i];
        // E-566: once more with only the unchanged particle rows' marks cleared: their marks' cost is the difference with
        // the repeat above (both warm).
        for (let i = 0; i < rows; i++) {
          const w = saved[i];
          if (unchangedParticle(w, i)) u32[keyAt + i] = (w & ~(KEY_CHANGED | KEY_TEX_ONLY)) >>> 0;
        }
        const t3 = performance.now();
        call();
        P.unchangedClearedMs += performance.now() - t3;
        for (let i = 0; i < rows; i++) u32[keyAt + i] = saved[i];
        u32[r] = save0;
        u32[r + 1] = save1;
        u32[r + 2] = save2;
        u32[r + 3] = save3;
      }
      P.calls++;
      P.rows += n;
      P.ms += dt;
      P.touchMs += touch;
      const e = P.byExport[name] || (P.byExport[name] = { calls: 0, rows: 0, ms: 0 });
      e.calls++;
      e.rows += n;
      e.ms += dt;
      const type = P.q && P.q.type ? P.q.type : null;
      for (let k = 0; k < n; k++) {
        const i = indexByte ? u32[idxAt + k] : k;
        const raw = u32[keyAt + i] >>> 0;
        const t = type ? type[i] : -1;
        if (raw === KEY_NONE) {
          P.none++;
          P.keylessByType[t] = (P.keylessByType[t] | 0) + 1;
        } else if ((raw & KEY_MASK) >= keyBase >>> 0) {
          P.keyless++;
          P.keylessByType[t] = (P.keylessByType[t] | 0) + 1;
        } else if ((raw & KEY_CHANGED) === 0) {
          P.unmarked++;
          if (t === 0) P.spr.unmarked++;
        } else {
          if (raw & KEY_TEX_ONLY) P.texOnly++;
          else P.full++;
          P.markedByType[t] = (P.markedByType[t] | 0) + 1;
          if (t === 0) {
            // E-361: a sprite's mark by kind, and what the call sent for its key.
            const s = raw & KEY_MASK;
            const sentTex = P.texStamp[s] === stamp;
            if (raw & KEY_TEX_ONLY) {
              P.spr.texMarked++;
              if (sentTex) P.spr.texSent++;
            } else {
              P.spr.fullMarked++;
              if (sentTex) P.spr.fullSentTex++;
              else if (P.sentStamp[s] === stamp) P.spr.fullSentFull++;
            }
          }
          if (t === 1) {
            P.particleMarked++;
            if (P.sentStamp[raw & KEY_MASK] === stamp) P.particleSent++;
          }
        }
      }
      // The marked rows' keys in the queue's order: how often one is above the one before (the held words read ahead).
      const rows = P.q && P.q.count ? P.q.count | 0 : n;
      let last = -1;
      for (let i = 0; i < rows; i++) {
        const raw = u32[keyAt + i] >>> 0;
        if (raw === KEY_NONE || (raw & KEY_CHANGED) === 0 || (raw & KEY_MASK) >= keyBase >>> 0) continue;
        const key = raw & KEY_MASK;
        if (last >= 0) {
          P.markedRuns++;
          if (key > last) P.markedAscending++;
        }
        last = key;
      }
      return out;
    };
  };
  for (const name of ['spritesKeyed', 'spritesKeyedRows', 'spritesKeyedGbuf', 'spritesKeyedRowsGbuf',
    'spritesKeyedGbufStatics', 'spritesKeyedRowsGbufStatics']) wrap(name);
  return 'installed';
}

function setRecording({ on }) {
  const P = self.__e193Probe;
  if (!P) return false;
  P.recording = on;
  return true;
}

function readInWorker() {
  const P = self.__e193Probe;
  if (!P) return null;
  const px = self.pixiRenderer;
  const c = P.calls > 0 ? P.calls : 1;
  const per = (v) => +(v / c).toFixed(4);
  const perRow = (ms) => (P.rows > 0 ? +((ms * 1e6) / P.rows).toFixed(1) : null);
  const types = (o) => Object.fromEntries(Object.entries(o).map(([t, v]) => [t, +(v / c).toFixed(1)]));
  return {
    mode: P.mode,
    backend: px && px._useWebGpu ? 'webgpu' : 'webgl',
    calls: P.calls,
    rowsPerCall: per(P.rows),
    msPerCall: per(P.ms),
    nsPerRow: perRow(P.ms),
    repeatMsPerCall: P.mode === 'repeat' ? per(P.repeatMs) : null,
    repeatNsPerRow: P.mode === 'repeat' ? perRow(P.repeatMs) : null,
    repeatCallsThatSent: P.repeatSent | 0,
    unmarkedMsPerCall: P.mode === 'repeat' ? per(P.unmarkedMs) : null,
    unchangedParticlesClearedMsPerCall: P.mode === 'repeat' ? per(P.unchangedClearedMs) : null,
    particleRowsPerCall: { marked: per(P.particleMarked), sent: per(P.particleSent), unchanged: per(P.particleMarked - P.particleSent) },
    markedKeysAscending: P.markedRuns > 0 ? +(P.markedAscending / P.markedRuns).toFixed(3) : null,
    touchMsPerCall: P.mode === 'touch' ? per(P.touchMs) : null,
    // E-567: the whole keyed upload a keyed frame, and the keyed frames drawn by queue row.
    uploads: P.uploads,
    uploadMsPerFrame: P.uploads > 0 ? +(P.uploadMs / P.uploads).toFixed(4) : null,
    uploadsByRow: P.uploadsByRow,
    // E-566 --mode alternate: the frames as pre-render marked them, and every other one with every particle marked.
    alternate: P.mode === 'alternate'
      ? Object.fromEntries(['asMarked', 'allParticlesMarked'].map((k, s) => {
        const c2 = P.alt.calls[s] > 0 ? P.alt.calls[s] : 1;
        return [k, {
          calls: P.alt.calls[s],
          msPerCall: +(P.alt.ms[s] / c2).toFixed(4),
          rowsPerCall: +(P.alt.rows[s] / c2).toFixed(1),
          particlesMarkedPerCall: +(P.alt.particlesMarked[s] / c2).toFixed(1),
          marksSetPerCall: +(P.alt.forced[s] / c2).toFixed(1),
        }];
      }))
      : null,
    // E-361: the keyed sprite rows by mark and by what the call sent for them, and the call's updates.
    spriteRowsPerCall: Object.fromEntries(Object.entries(P.spr).map(([k, v]) => [k, per(v)])),
    // E-361 --mode texalternate: as marked, texture-only marks cleared, their keys rewritten unchanged.
    texAlternate: P.mode === 'texalternate'
      ? Object.fromEntries(['asMarked', 'texMarksCleared', 'texKeysTouched'].map((k, s) => {
        const c2 = P.tex.calls[s] > 0 ? P.tex.calls[s] : 1;
        return [k, {
          calls: P.tex.calls[s],
          msPerCall: +(P.tex.ms[s] / c2).toFixed(4),
          rowsPerCall: +(P.tex.rows[s] / c2).toFixed(1),
          texMarksPerCall: +(P.tex.marks[s] / c2).toFixed(1),
        }];
      }))
      : null,
    byExport: P.byExport,
    rowsPerCallByKind: {
      unmarked: per(P.unmarked), texOnly: per(P.texOnly), full: per(P.full), keyless: per(P.keyless), none: per(P.none),
    },
    markedByType: types(P.markedByType),
    keylessByType: types(P.keylessByType),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { query: [], mode: 'time', skipMs: 10000, recordMs: 8000, output: null, headless: false, channel: 'chromium' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scene') opts.scene = argv[++i];
    else if (a === '--scene-export') opts.sceneExport = argv[++i];
    else if (a === '--query') opts.query.push(argv[++i]);
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--skip-ms') opts.skipMs = Number(argv[++i]);
    else if (a === '--record-ms') opts.recordMs = Number(argv[++i]);
    else if (a === '--output') opts.output = argv[++i];
    else if (a === '--headless') opts.headless = true;
    else if (a === '--channel') opts.channel = argv[++i];
  }
  if (!opts.scene || !opts.sceneExport) throw new Error('usage: --scene <path> --scene-export <Class> [--query k=v]');
  if (!['time', 'repeat', 'touch', 'alternate', 'texalternate'].includes(opts.mode)) throw new Error(`--mode ${opts.mode}: time, repeat, touch, alternate or texalternate`);
  if (!['chromium', 'chrome'].includes(opts.channel)) throw new Error(`--channel ${opts.channel}: chromium or chrome`);
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({
    headless: opts.headless, args: ['--mute-audio'], ...(opts.channel === 'chrome' ? { channel: 'chrome' } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    // An uncaught page error, kept apart: it stops the run (broken()).
    const pageErrors = [];
    page.on('pageerror', (err) => {
      errors.push(String(err));
      pageErrors.push(String(err));
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    // A scene that did not load stops the run at once, instead of a window on the error until a timeout: an uncaught
    // page error, or the engine's fatal overlay (scene.js _showFatalErrorMessage: a worker that failed its init, say).
    const broken = async () => {
      if (pageErrors.length > 0) return `page error: ${pageErrors[0]}`;
      const overlay = await page.evaluate(() => {
        const el = document.getElementById('fatal-error-overlay');
        return el ? el.textContent.replace(/\s+/g, ' ').trim() : null;
      }).catch(() => null);
      return overlay ? `engine error: ${overlay}` : null;
    };
    const waitChecked = async (ms) => {
      const end = Date.now() + ms;
      for (;;) {
        const why = await broken();
        if (why) throw new Error(`keyedPackProbe: the scene broke (${why})`);
        const left = end - Date.now();
        if (left <= 0) return;
        await page.waitForTimeout(Math.min(250, left));
      }
    };
    const params = new URLSearchParams('src=1');
    for (const pair of opts.query) {
      for (const part of pair.split('&')) {
        const [k, v = ''] = part.split('=');
        params.set(k, v);
      }
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    // E-566: the GPU the browser draws on (WebGL's unmasked renderer, WebGPU's adapter), for the report.
    const gpu = await page.evaluate(async () => {
      const out = { webgl: null, webgpu: null };
      try {
        const gl = document.createElement('canvas').getContext('webgl2');
        const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
        out.webgl = gl ? gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : null;
      } catch { /* none */ }
      try {
        const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
        const info = adapter && adapter.info;
        out.webgpu = info ? `${info.vendor} ${info.architecture} ${info.description}`.trim() : null;
      } catch { /* none */ }
      return out;
    }).catch(() => null);
    const total = opts.skipMs + opts.recordMs + 5000;
    const prepared = page.evaluate(({ scene, sceneExport, total }) => window.__WEED_BENCHMARK__.prepare({
      warmupMs: total, durationMs: 1000, sampleIntervalMs: 100, sceneModule: scene, sceneExport, canvasWidth: 1280, canvasHeight: 720,
    }), { scene: opts.scene, sceneExport: opts.sceneExport, total });
    prepared.catch((err) => errors.push(String(err)));
    // A worker blocked in Atomics.wait for good (the physics pthread pool's) never answers: a timeout a worker.
    const ask = async (w, fn, arg) => Promise.race([
      w.evaluate(fn, arg).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    let pixi = null;
    const t0 = Date.now();
    while (pixi === null && Date.now() - t0 < 90000) {
      for (const w of page.workers()) {
        const r = await ask(w, installInWorker, { mode: opts.mode });
        if (r === 'installed') {
          pixi = w;
          break;
        }
      }
      if (pixi === null) await waitChecked(100);
    }
    if (pixi === null) throw new Error('no keyed entity batch in any worker after 90 s');
    await waitChecked(opts.skipMs);
    await ask(pixi, setRecording, { on: true });
    await waitChecked(opts.recordMs);
    await ask(pixi, setRecording, { on: false });
    const result = await ask(pixi, readInWorker);
    const report = {
      scene: opts.sceneExport, query: opts.query, mode: opts.mode, skipMs: opts.skipMs, recordMs: opts.recordMs, channel: opts.channel, gpu,
      result, errors: errors.slice(0, 10),
    };
    const text = JSON.stringify(report, null, 1);
    if (opts.output) fs.writeFileSync(opts.output, text);
    console.log(text);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
