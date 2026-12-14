/**
 * DX-ANDROID: read a phone's Perfetto trace (perfetto.mjs) without trace_processor: a small protobuf walk over the packets
 * the phone config asks for. It gives each thread's time on the CPU and how much of it was on the big cores, each core's
 * busy share and clock, the GPU's clock and how long its command batches ran, the frames SurfaceFlinger showed for each
 * layer (when each reached the screen and how late), and the battery's current.
 *
 * Field numbers are Perfetto's (protos/perfetto/trace/...): Trace.packet 1; TracePacket timestamp 8, ftrace_events 1,
 * process_tree 2, battery 38, frame_timeline_event 76 (an extension); FtraceEventBundle cpu 1, event 2, compact_sched 4;
 * FtraceEvent timestamp 1, pid 2, sched_switch 4, cpu_frequency 11, gpu_frequency 332, kgsl_gpu_frequency 509,
 * kgsl_adreno_cmdbatch_retired 537, task_newtask 235, task_rename 236.
 *
 * node tests/bench/android/perfettoRead.mjs <trace.pftrace> [--big-from 6] [--json out.json]
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TWO32 = 4294967296;

/** A protobuf reader over buf[start, end). */
class Pb {
  constructor(buf, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }

  /** A varint as a Number: exact below 2^53, two's complement for int64 negatives. */
  varint() {
    const buf = this.buf;
    let lo = 0;
    let hi = 0;
    let shift = 0;
    let b;
    do {
      b = buf[this.pos++];
      if (shift < 28) lo |= (b & 0x7f) << shift;
      else if (shift === 28) { lo |= (b & 0x0f) << 28; hi |= (b & 0x7f) >>> 4; }
      else hi |= (b & 0x7f) << (shift - 32 + 0);
      shift += 7;
    } while (b & 0x80);
    lo >>>= 0;
    if (hi & 0x80000000) return -((~hi >>> 0) * TWO32 + (~lo >>> 0) + 1);
    return (hi >>> 0) * TWO32 + lo;
  }

  /** Walk the fields: fn(field, wireType, value) where value is a Number (varint, fixed) or [start, end) of a length field. */
  fields(fn) {
    while (this.pos < this.end) {
      const key = this.varint();
      const field = Math.floor(key / 8);
      const wire = key & 7;
      if (wire === 0) fn(field, 0, this.varint());
      else if (wire === 2) {
        const len = this.varint();
        const s = this.pos;
        this.pos += len;
        fn(field, 2, s, this.pos);
      } else if (wire === 1) {
        const v = this.buf.readUInt32LE(this.pos) + this.buf.readUInt32LE(this.pos + 4) * TWO32;
        this.pos += 8;
        fn(field, 1, v);
      } else if (wire === 5) {
        const v = this.buf.readUInt32LE(this.pos);
        this.pos += 4;
        fn(field, 5, v);
      } else throw new Error(`wire type ${wire} at ${this.pos}`);
    }
  }
}

const sub = (buf, s, e, fn) => new Pb(buf, s, e).fields(fn);
const str = (buf, s, e) => buf.toString('utf8', s, e);
function packed(buf, s, e) {
  const out = [];
  const pb = new Pb(buf, s, e);
  while (pb.pos < pb.end) out.push(pb.varint());
  return out;
}
const f32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b.readFloatLE(0); };

/** Every event the summary needs, raw. */
export function parseTrace(buf) {
  const switches = []; // [ts, cpu, nextPid, nextComm]
  const freqs = []; // [ts, cpu, kHz]
  const gpuFreqs = []; // [ts, kHz or Hz as given]
  const batches = []; // [ts, start ticks, retire ticks]
  const submits = []; // [ts, ticks, secs, usecs]
  const threads = new Map(); // tid -> { name, tgid }
  const processes = new Map(); // pid -> cmdline
  const frames = []; // { kind, ts, cookie, layer, pid, present, jank, onTime }
  const frameEnds = new Map(); // cookie -> ts
  const battery = []; // [ts, current µA, charge µAh]
  let firstTs = Infinity;
  let lastTs = 0;

  // A time past 2^62 is SurfaceFlinger's "no time" (INT64_MAX moved to the boot clock): never a trace's edge.
  const valid = (ts) => ts > 0 && ts < 2 ** 62;
  const seenTs = (ts) => { if (!valid(ts)) return; if (ts < firstTs) firstTs = ts; if (ts > lastTs) lastTs = ts; };

  const readFtraceEvent = (s, e, cpu) => {
    let ts = 0;
    let pid = 0;
    sub(buf, s, e, (f, w, a, b) => {
      if (f === 1) ts = a;
      else if (f === 2) pid = a;
      else if (f === 4 && w === 2) { // sched_switch
        let nextPid = 0;
        let nextComm = '';
        sub(buf, a, b, (g, wg, x, y) => { if (g === 6) nextPid = x; else if (g === 5) nextComm = str(buf, x, y); });
        switches.push([ts, cpu, nextPid, nextComm]);
      } else if (f === 11 && w === 2) { // cpu_frequency
        let state = 0;
        let cpuId = 0;
        sub(buf, a, b, (g, wg, x) => { if (g === 1) state = x; else if (g === 2) cpuId = x; });
        freqs.push([ts, cpuId, state]);
      } else if ((f === 332 || f === 509) && w === 2) { // gpu_frequency (state) / kgsl_gpu_frequency (gpu_freq)
        let state = 0;
        sub(buf, a, b, (g, wg, x) => { if ((f === 332 && g === 2) || (f === 509 && g === 1)) state = x; });
        gpuFreqs.push([ts, state]);
      } else if (f === 537 && w === 2) { // kgsl_adreno_cmdbatch_retired
        let start = 0;
        let retire = 0;
        sub(buf, a, b, (g, wg, x) => { if (g === 6) start = x; else if (g === 7) retire = x; });
        batches.push([ts, start, retire]);
      } else if (f === 535 && w === 2) { // kgsl_adreno_cmdbatch_submitted
        let ticks = 0;
        let secs = 0;
        let usecs = 0;
        sub(buf, a, b, (g, wg, x) => { if (g === 5) ticks = x; else if (g === 6) secs = x; else if (g === 7) usecs = x; });
        submits.push([ts, ticks, secs, usecs]);
      } else if ((f === 235 || f === 236) && w === 2) { // task_newtask / task_rename
        let tid = 0;
        let name = '';
        sub(buf, a, b, (g, wg, x, y) => {
          if (g === 1) tid = x;
          else if ((f === 235 && g === 2) || (f === 236 && g === 3)) name = str(buf, x, y);
        });
        const t = threads.get(tid) || { name: '', tgid: f === 235 ? pid : 0 };
        t.name = name;
        threads.set(tid, t);
      }
    });
    if (ts) seenTs(ts);
  };

  const readCompactSched = (s, e, cpu) => {
    let ts = [];
    let pids = [];
    let comms = [];
    const intern = [];
    sub(buf, s, e, (f, w, a, b) => {
      if (f === 1) ts = w === 2 ? packed(buf, a, b) : ts.concat([a]);
      else if (f === 3) pids = w === 2 ? packed(buf, a, b) : pids.concat([a]);
      else if (f === 6) comms = w === 2 ? packed(buf, a, b) : comms.concat([a]);
      else if (f === 5) intern.push(str(buf, a, b));
    });
    let t = 0;
    for (let i = 0; i < ts.length; i++) {
      t += ts[i];
      switches.push([t, cpu, pids[i] | 0, intern[comms[i]] || '']);
      seenTs(t);
    }
  };

  new Pb(buf).fields((field, wire, ps, pe) => {
    if (field !== 1 || wire !== 2) return;
    let pTs = 0;
    const later = [];
    sub(buf, ps, pe, (f, w, a, b) => {
      if (f === 8) pTs = a;
      else if (f === 1 && w === 2) { // ftrace_events
        let cpu = 0;
        const events = [];
        let compact = null;
        sub(buf, a, b, (g, wg, x, y) => {
          if (g === 1) cpu = x;
          else if (g === 2) events.push([x, y]);
          else if (g === 4) compact = [x, y];
        });
        for (const [x, y] of events) readFtraceEvent(x, y, cpu);
        if (compact) readCompactSched(compact[0], compact[1], cpu);
      } else if (f === 2 && w === 2) { // process_tree
        sub(buf, a, b, (g, wg, x, y) => {
          if (g === 1) {
            let pid = 0;
            const cmd = [];
            sub(buf, x, y, (h, wh, u, v) => { if (h === 1) pid = u; else if (h === 3) cmd.push(str(buf, u, v)); });
            processes.set(pid, cmd.join(' '));
          } else if (g === 2) {
            let tid = 0;
            let name = '';
            let tgid = 0;
            sub(buf, x, y, (h, wh, u, v) => { if (h === 1) tid = u; else if (h === 2) name = str(buf, u, v); else if (h === 3) tgid = u; });
            const t = threads.get(tid) || { name: '', tgid: 0 };
            if (name) t.name = name;
            if (tgid) t.tgid = tgid;
            threads.set(tid, t);
          }
        });
      } else if (f === 38 && w === 2) later.push(['battery', a, b]);
      else if (f === 76 && w === 2) later.push(['frame', a, b]);
    });
    for (const [kind, a, b] of later) {
      if (kind === 'battery') {
        let cur = NaN;
        let charge = NaN;
        sub(buf, a, b, (g, wg, x) => { if (g === 3) cur = x; else if (g === 1) charge = x; });
        battery.push([pTs, cur, charge]);
      } else {
        sub(buf, a, b, (g, wg, x, y) => {
          if (g === 5) { let cookie = 0; sub(buf, x, y, (h, wh, u) => { if (h === 1) cookie = u; }); frameEnds.set(cookie, valid(pTs) ? pTs : NaN); return; }
          const kind2 = { 1: 'expectedDisplay', 2: 'actualDisplay', 3: 'expectedSurface', 4: 'actualSurface' }[g];
          if (!kind2) return;
          const fr = { kind: kind2, ts: pTs, cookie: 0, token: 0, displayToken: 0, layer: '', pid: 0, present: 0, jank: 0, onTime: true };
          const surface = g === 3 || g === 4;
          sub(buf, x, y, (h, wh, u, v) => {
            if (h === 1) fr.cookie = u;
            else if (h === 2) fr.token = u;
            else if (surface && h === 3) fr.displayToken = u;
            else if (surface && h === 4) fr.pid = u;
            else if (!surface && h === 3) fr.pid = u;
            else if (surface && h === 5) fr.layer = str(buf, u, v);
            else if ((surface && h === 6) || (!surface && h === 4)) fr.present = u;
            else if ((surface && h === 7) || (!surface && h === 5)) fr.onTime = u !== 0;
            else if ((surface && h === 9) || (!surface && h === 7)) fr.jank = u;
          });
          frames.push(fr);
        });
      }
      seenTs(pTs);
    }
  });
  for (const fr of frames) fr.end = frameEnds.get(fr.cookie) ?? NaN;
  // A layer's frame reaches the screen with the display frame it was latched in: that frame's end, when its own is missing.
  const displayEnd = new Map();
  for (const fr of frames) if (fr.kind === 'actualDisplay' && Number.isFinite(fr.end)) displayEnd.set(fr.token, fr.end);
  for (const fr of frames) fr.shownAt = fr.kind === 'actualSurface' ? displayEnd.get(fr.displayToken) ?? fr.end : fr.end;
  return { switches, freqs, gpuFreqs, batches, submits, threads, processes, frames, battery, firstTs, lastTs };
}

const PRESENT = ['unspecified', 'onTime', 'late', 'early', 'dropped', 'unknown'];
const JANK = ['none', 'sfScheduling', 'prediction', 'displayHal', 'sfCpu', 'sfGpu', 'app', 'bufferStuffing', 'unknown',
  'sfStuffing', 'dropped', 'nonAnimating', 'appResynced', 'displayNotOn', 'modeChange', 'powerChange', 'dequeueDelay'];
const jankNames = (j) => (j === 0 ? ['unspecified'] : JANK.filter((_, i) => j & (1 << i)));

function percentile(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN; }

/** The summary of a parsed trace. bigFrom: the first big core (6 on the Snapdragon 695). */
export function summarizeTrace(t, { bigFrom = 6, topThreads = 25 } = {}) {
  let swMin = Infinity;
  let swMax = 0;
  for (const s of t.switches) { if (s[0] < swMin) swMin = s[0]; if (s[0] > swMax) swMax = s[0]; }
  const spanNs = t.switches.length > 1 ? swMax - swMin : t.lastTs - t.firstTs;
  const spanS = spanNs / 1e9;
  // Threads on the CPU: per core, a switch starts its next thread until the core's next switch.
  const byCpu = new Map();
  for (const s of t.switches) { if (!byCpu.has(s[1])) byCpu.set(s[1], []); byCpu.get(s[1]).push(s); }
  const run = new Map(); // tid -> { ns, bigNs, comm, cpus:Set }
  const coreBusy = new Map();
  for (const [cpu, list] of byCpu) {
    list.sort((a, b) => a[0] - b[0]);
    let busy = 0;
    for (let i = 0; i < list.length - 1; i++) {
      const [ts, , pid, comm] = list[i];
      const dt = list[i + 1][0] - ts;
      if (pid === 0) continue;
      busy += dt;
      const r = run.get(pid) || { ns: 0, bigNs: 0, comm, switches: 0 };
      r.ns += dt;
      if (cpu >= bigFrom) r.bigNs += dt;
      r.switches++;
      if (!r.comm) r.comm = comm;
      run.set(pid, r);
    }
    const span = list.length > 1 ? list[list.length - 1][0] - list[0][0] : 0;
    coreBusy.set(cpu, { busyPct: span > 0 ? (100 * busy) / span : NaN, spanMs: span / 1e6 });
  }
  const procName = (tgid) => (t.processes.get(tgid) || '').split(' ')[0] || '?';
  const threadRows = [...run].map(([tid, r]) => {
    const th = t.threads.get(tid) || { name: '', tgid: 0 };
    return {
      tid, name: th.name || r.comm, process: procName(th.tgid), tgid: th.tgid,
      msPerS: r.ns / 1e6 / spanS, bigPct: r.ns > 0 ? (100 * r.bigNs) / r.ns : 0, runsPerS: r.switches / spanS,
    };
  }).sort((a, b) => b.msPerS - a.msPerS);
  const processRows = new Map();
  for (const r of threadRows) {
    const p = processRows.get(r.process) || { process: r.process, msPerS: 0, bigMsPerS: 0, threads: 0 };
    p.msPerS += r.msPerS;
    p.bigMsPerS += (r.msPerS * r.bigPct) / 100;
    p.threads++;
    processRows.set(r.process, p);
  }
  // Each core's clock, time-weighted.
  const freqByCpu = new Map();
  for (const f of t.freqs) { if (!freqByCpu.has(f[1])) freqByCpu.set(f[1], []); freqByCpu.get(f[1]).push(f); }
  const clocks = [...freqByCpu].sort((a, b) => a[0] - b[0]).map(([cpu, list]) => {
    list.sort((a, b) => a[0] - b[0]);
    let wsum = 0;
    let w = 0;
    let max = 0;
    let atMax = 0;
    for (let i = 0; i < list.length; i++) {
      const dt = (i + 1 < list.length ? list[i + 1][0] : t.lastTs) - list[i][0];
      wsum += list[i][2] * dt;
      w += dt;
      if (list[i][2] > max) max = list[i][2];
    }
    for (let i = 0; i < list.length; i++) if (list[i][2] === max) atMax += (i + 1 < list.length ? list[i + 1][0] : t.lastTs) - list[i][0];
    return { cpu, meanMHz: w > 0 ? wsum / w / 1000 : NaN, maxMHz: max / 1000, atMaxPct: w > 0 ? (100 * atMax) / w : NaN, changes: list.length };
  });
  // The GPU: its clock (time-weighted) and its command batches' time on the GPU (start..retire, in its 19.2 MHz ticks).
  const gf = t.gpuFreqs.slice().sort((a, b) => a[0] - b[0]);
  const gpuClock = new Map();
  for (let i = 0; i < gf.length; i++) {
    const dt = (i + 1 < gf.length ? gf[i + 1][0] : t.lastTs) - gf[i][0];
    gpuClock.set(gf[i][1], (gpuClock.get(gf[i][1]) || 0) + dt);
  }
  let tickHz = 19.2e6;
  if (t.submits.length > 2) {
    const a = t.submits[0];
    const b = t.submits[t.submits.length - 1];
    const dSec = (b[2] - a[2]) + (b[3] - a[3]) / 1e6;
    if (dSec > 0.5 && b[1] > a[1]) tickHz = (b[1] - a[1]) / dSec;
  }
  const iv = t.batches.filter((x) => x[2] > x[1] && x[1] > 0).map((x) => [x[1], x[2]]).sort((a, b) => a[0] - b[0]);
  let gpuBusyTicks = 0;
  let curS = -1;
  let curE = -1;
  for (const [s, e] of iv) {
    if (s > curE) { if (curE > curS) gpuBusyTicks += curE - curS; curS = s; curE = e; } else if (e > curE) curE = e;
  }
  if (curE > curS) gpuBusyTicks += curE - curS;
  const batchMs = iv.map(([s, e]) => ((e - s) / tickHz) * 1000).sort((a, b) => a - b);
  const gpuSpanS = iv.length > 1 ? (iv[iv.length - 1][1] - iv[0][0]) / tickHz : NaN;
  // The frames SurfaceFlinger showed, per layer: when each reached the screen (its end) and how.
  const layers = new Map();
  for (const fr of t.frames) {
    if (fr.kind !== 'actualSurface' && fr.kind !== 'actualDisplay') continue;
    const key = fr.kind === 'actualDisplay' ? '(display)' : fr.layer || `(pid ${fr.pid})`;
    if (!layers.has(key)) layers.set(key, []);
    layers.get(key).push(fr);
  }
  const frameRows = [...layers].map(([layer, list]) => {
    // One frame a screen refresh: frames latched in the same display frame count once (the newest shows).
    const shownTimes = [...new Set(list.filter((f) => f.present !== 4 && Number.isFinite(f.shownAt)).map((f) => f.shownAt))].sort((a, b) => a - b);
    const shown = shownTimes;
    const gaps = [];
    for (let i = 1; i < shown.length; i++) gaps.push((shown[i] - shown[i - 1]) / 1e6);
    const sorted = gaps.slice().sort((a, b) => a - b);
    const present = {};
    const jank = {};
    for (const f of list) {
      const p = PRESENT[f.present] || f.present;
      present[p] = (present[p] || 0) + 1;
      for (const j of jankNames(f.jank)) jank[j] = (jank[j] || 0) + 1;
    }
    const buckets = {};
    for (const g of gaps) { const k = Math.round(g); buckets[k] = (buckets[k] || 0) + 1; }
    return {
      layer, frames: list.length, fps: shown.length / spanS, present, jank,
      gapMs: { p10: percentile(sorted, 0.1), p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), p99: percentile(sorted, 0.99) },
      gapHistogram: Object.entries(buckets).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ms x${n}`),
    };
  }).sort((a, b) => b.frames - a.frames);
  const cur = t.battery.map((b) => b[1]).filter(Number.isFinite);
  return {
    spanS,
    threads: threadRows.slice(0, topThreads),
    processes: [...processRows.values()].sort((a, b) => b.msPerS - a.msPerS).slice(0, 12),
    cores: [...coreBusy].sort((a, b) => a[0] - b[0]).map(([cpu, c]) => ({ cpu, ...c })),
    clocks,
    gpu: {
      clockMHz: [...gpuClock].sort((a, b) => b[1] - a[1]).map(([f, ns]) => ({ MHz: f > 1e5 ? f / 1e6 : f / 1e3, pct: (100 * ns) / Math.max(1, spanNs) })),
      batches: iv.length, batchesPerS: iv.length / spanS, busyPct: gpuSpanS > 0 ? (100 * gpuBusyTicks) / tickHz / gpuSpanS : NaN,
      batchMs: { p50: percentile(batchMs, 0.5), p90: percentile(batchMs, 0.9), max: batchMs[batchMs.length - 1] }, tickHz,
    },
    frames: frameRows.slice(0, 6),
    batteryMeanMA: cur.length ? cur.reduce((a, b) => a + b, 0) / cur.length / 1000 : NaN,
  };
}

function printSummary(s) {
  const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
  console.log(`span ${f(s.spanS, 2)} s, battery ${f(s.batteryMeanMA, 0)} mA`);
  console.log('processes (ms on a CPU a second, of it on big cores):');
  for (const p of s.processes) console.log(`  ${p.process.padEnd(48)} ${f(p.msPerS, 0).padStart(5)}  big ${f(p.bigMsPerS, 0).padStart(4)}  ${p.threads} threads`);
  console.log('threads:');
  for (const r of s.threads) console.log(`  ${String(r.tid).padStart(6)} ${(r.name || '?').padEnd(18)} ${r.process.slice(-34).padEnd(34)} ${f(r.msPerS, 0).padStart(5)} ms/s  big ${f(r.bigPct, 0).padStart(3)} %  ${f(r.runsPerS, 0)} runs/s`);
  console.log('cores: ' + s.cores.map((c) => `${c.cpu}:${f(c.busyPct, 0)}%`).join(' '));
  console.log('clocks: ' + s.clocks.map((c) => `${c.cpu}:${f(c.meanMHz, 0)}/${f(c.maxMHz, 0)} MHz (${f(c.atMaxPct, 0)}% at max)`).join(' '));
  const g = s.gpu;
  console.log(`gpu: busy ${f(g.busyPct, 0)} %, ${g.batches} batches (${f(g.batchesPerS, 0)}/s), batch ms p50 ${f(g.batchMs.p50, 2)} p90 ${f(g.batchMs.p90, 2)} max ${f(g.batchMs.max, 1)}, ticks ${f(g.tickHz / 1e6, 2)} MHz`);
  console.log('gpu clock: ' + g.clockMHz.map((c) => `${f(c.MHz, 0)} MHz ${f(c.pct, 0)}%`).join(', '));
  for (const fr of s.frames) {
    console.log(`frames ${fr.layer.slice(0, 70)}: ${fr.frames} (${f(fr.fps)} shown/s), gaps p10/50/90/99 ${f(fr.gapMs.p10)}/${f(fr.gapMs.p50)}/${f(fr.gapMs.p90)}/${f(fr.gapMs.p99)} ms`);
    console.log(`    ${fr.gapHistogram.join(', ')}`);
    console.log(`    present ${JSON.stringify(fr.present)} jank ${JSON.stringify(fr.jank)}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const bigFrom = Number(args[args.indexOf('--big-from') + 1]) || 6;
  const parsed = parseTrace(fs.readFileSync(file));
  const summary = summarizeTrace(parsed, { bigFrom });
  printSummary(summary);
  const jsonAt = args.indexOf('--json');
  if (jsonAt >= 0) fs.writeFileSync(args[jsonAt + 1], JSON.stringify(summary, null, 1));
}
