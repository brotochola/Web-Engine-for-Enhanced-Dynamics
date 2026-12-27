/**
 * Stream-parse a Chrome/Playwright trace (engine_trace.json, one event per
 * line) into per-thread CPU time. No JSON.parse of the whole file.
 *
 * Each sample weighs the time until the next sample on that thread
 * (`timeDeltas`, µs). `lines` gives the source line of each sample, so hot
 * lines inside a big function are visible. Only samples inside the window
 * count: the one the benchmark page marked (WINDOW_MARKS), so neither the
 * scene's load nor its end is in it.
 *
 * V8 counts a thread that waits for another as one that works. Here its time
 * is apart, in no function's: the samples on a line that calls Atomics.wait,
 * and those in a wasm function that holds the instruction (Box2D's pool
 * threads between two steps). A trace names files and lines and holds no text:
 * it is read in the tree the page was served from (`root`), and a summary
 * lists the files that are not the ones that ran (`otherFiles`). A bundle has
 * no lines to tell a wait by: there it counts as work.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { readWasmStructure } from '../../scripts/wasmKernelRules.mjs';
import { DEFAULT_WARMUP_MS } from './benchmarkDefaults.mjs';
import { upperMedian } from './benchMath.js';
import { kindOfUrls } from './workerKinds.mjs';

export const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** V8's own rows in a profile. Their key is their name: they have no file. */
const PSEUDO = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);

/** What integratedWorkerBenchmark.html marks at the measured window's two ends (performance.mark). */
const WINDOW_MARKS = ['weed:window-begin', 'weed:window-end'];

/** A served file's path, without its host and query; a line and column after it stay. */
export function normalizeUrl(url) {
  return String(url || '')
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/\?[^:]*(?=(?::\d+)*$)/, '');
}

export function urlCategory(url) {
  if (!url) return 'native';
  if (url.includes('/vendor/') || url.includes('pixi.min.js')) return 'vendor';
  if (url.endsWith('.wasm') || url.includes('wasm-function')) return 'wasm';
  if (url.startsWith('/src/')) return 'engine';
  if (url.startsWith('/demos/')) return 'demo';
  if (url.startsWith('/tests/')) return 'bench';
  return 'other';
}

/** A trace line's event, or null (the file's first and last lines hold more than one). */
export function parseLine(raw) {
  let s = raw.trim();
  if (!s || s[0] !== '{' || s.startsWith('{"traceEvents"')) return null;
  if (s.endsWith(',')) s = s.slice(0, -1);
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function bump(map, key, n) {
  map.set(key, (map.get(key) || 0) + n);
}

function median(arr) {
  return arr.length ? upperMedian(arr) : 0;
}

function newProfile(id, pid, tid, root) {
  return {
    id,
    pid,
    tid,
    root,
    startTime: null,
    t: null,
    nodes: new Map(),
    pending: null,
    deltas: [],
    samples: 0,
    windowSamples: 0,
    totalUs: 0,
    idleUs: 0,
    programUs: 0,
    gcUs: 0,
    waitUs: 0,
    waits: new Map(),
    self: new Map(),
    inclusive: new Map(),
    lines: new Map(),
    callers: new Map(),
    fileSelf: new Map(),
    stamp: new Map(),
    sampleSeq: 0,
  };
}

function frameKey(node) {
  if (node.key) return node.key;
  const line = node.line != null && node.line >= 0 ? `:${node.line + 1}` : '';
  node.key = `${node.name} ${node.url}${line}`.trim();
  return node.key;
}

const isSource = (url) => /^\/(src|demos|tests)\/.*\.m?js$/.test(url);

const _fileLines = new Map();
/** The lines of a source file in the tree `root`, or null. */
function linesOfFile(root, url) {
  if (!isSource(url)) return null;
  const file = path.join(root, url);
  let lines = _fileLines.get(file);
  if (lines === undefined) {
    try {
      lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    } catch {
      lines = null;
    }
    _fileLines.set(file, lines);
  }
  return lines;
}

/** The text of a line of a source file in the tree `root`, or null. */
function textOf(root, url, line) {
  const lines = linesOfFile(root, url);
  return lines ? (lines[line - 1] ?? '') : null;
}

/** Of a file's functions, how many may miss their line before it is another version's: V8 makes up a name now and then. */
const MISSED_SHARE = 0.1;

/**
 * The source files of a trace that are not in `root` as they ran: missing, or with functions that are not on the line the
 * trace gives them. A wait of theirs counts as work, and their hot lines show another text.
 */
function otherFiles(root, profiles) {
  const files = new Map();
  for (const prof of profiles) {
    for (const node of prof.nodes.values()) {
      if (!isSource(node.url)) continue;
      let functions = files.get(node.url);
      if (!functions) files.set(node.url, (functions = new Map()));
      functions.set(`${node.name}:${node.line}`, node);
    }
  }
  const other = [];
  for (const [url, functions] of files) {
    const lines = linesOfFile(root, url);
    let there = 0;
    let missed = 0;
    for (const { name, line } of functions.values()) {
      // "get zoom" is on its line as zoom; a class's constructor and its static fields go by the class's name. "(anonymous)" and
      // "<static_initializer>" are no names.
      const word = /^[(<]/.test(name) ? null : /[\w$]+$/.exec(name)?.[0];
      const text = lines?.[line];
      // Past the end: what the runner adds to a file it serves.
      if (!word || text === undefined) continue;
      if (text.includes(word) || /\b(constructor|class|static)\b/.test(text)) there++;
      else missed++;
    }
    if (lines === null || missed > (there + missed) * MISSED_SHARE) other.push(url);
  }
  return other.sort();
}

/** What a report says of a summary's otherFiles, '' when it has none. */
export function otherFilesText(files, root) {
  return files.length === 0 ? '' : `NOT the code that ran, in ${root}: ${files.join(', ')}. Their waits count as work and their lines show another text: --root <the tree the page was served from>`;
}

/**
 * The functions of a wasm file that hold a memory.atomic.wait32 or wait64, by the number Chrome gives them
 * (`wasm-function[N]`, the imports first).
 * @param {Uint8Array} bytes
 */
export function waitingFunctions(bytes) {
  const s = readWasmStructure(bytes);
  const imported = s.imports.filter((i) => i.kind === 'function').length;
  const found = new Set();
  s.codeStarts.forEach((start, k) => {
    const end = start + s.codeSizes[k] - 2;
    for (let i = start; i < end; i++) {
      // The instruction and the one alignment it may have: fe 01 02, fe 02 03.
      const op = bytes[i + 1];
      if (bytes[i] === 0xfe && (op === 1 || op === 2) && bytes[i + 2] === op + 1) {
        found.add(imported + k);
        break;
      }
    }
  });
  return found;
}

const _waitingIn = new Map();
/** Whether a sample's innermost frame waits for another thread. */
function isWait(root, node, line) {
  if (!node.url.endsWith('.wasm')) return line > 0 && (textOf(root, node.url, line)?.includes('Atomics.wait(') ?? false);
  const file = path.join(root, node.url);
  let waiting = _waitingIn.get(file);
  if (waiting === undefined) {
    waiting = fs.existsSync(file) ? waitingFunctions(fs.readFileSync(file)) : new Set();
    _waitingIn.set(file, waiting);
  }
  return waiting.has(Number(/^wasm-function\[(\d+)\]$/.exec(node.name)?.[1] ?? -1));
}

function account(prof, nodeId, line, us) {
  const node = prof.nodes.get(nodeId);
  if (!node) return;
  prof.totalUs += us;
  if (node.name === '(idle)') {
    prof.idleUs += us;
    return;
  }
  if (node.url && isWait(prof.root, node, line)) {
    prof.waitUs += us;
    bump(prof.waits, frameKey(node), us);
    return;
  }
  if (node.name === '(program)') prof.programUs += us;
  if (node.name === '(garbage collector)') prof.gcUs += us;
  const key = frameKey(node);
  bump(prof.self, key, us);
  if (node.url) bump(prof.fileSelf, node.url, us);
  if (line > 0 && !PSEUDO.has(node.name)) bump(prof.lines, `${key}\u0000${line}`, us);
  const parent = prof.nodes.get(node.parent);
  if (parent && !PSEUDO.has(node.name)) {
    let m = prof.callers.get(key);
    if (!m) prof.callers.set(key, (m = new Map()));
    bump(m, frameKey(parent), us);
  }
  const seq = ++prof.sampleSeq;
  for (let cur = node; cur; cur = prof.nodes.get(cur.parent)) {
    if (PSEUDO.has(cur.name)) continue;
    const k = frameKey(cur);
    if (prof.stamp.get(k) === seq) continue;
    prof.stamp.set(k, seq);
    bump(prof.inclusive, k, us);
  }
}

const linesOf = (file) => readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });

/** The window the page marked, µs on the trace's clock; null in a trace without both marks. */
async function markedWindow(file) {
  const at = new Map();
  for await (const raw of linesOf(file)) {
    if (!raw.includes('"weed:window-')) continue;
    const ev = parseLine(raw);
    if (ev && ev.ts > 0) at.set(ev.name, ev.ts);
  }
  const [from, to] = WINDOW_MARKS.map((name) => at.get(name));
  return from > 0 && to > from ? { from, to } : null;
}

/**
 * The window is the one the page marked. fromMs and durationMs ask for another, from the trace's start; warmupMs is where a
 * trace without marks begins (an older revision's page), counted from the trace's start too, so the end of its load is in it.
 * @param {string} file
 * @param {{ fromMs?: number, durationMs?: number, warmupMs?: number, root?: string }} [opts] root: the tree the page was served
 *   from (this one)
 */
export async function readCpuTrace(file, opts = {}) {
  const root = opts.root ?? repoRoot;
  const marked = opts.fromMs === undefined && opts.durationMs === undefined ? await markedWindow(file) : null;
  let fromMs = opts.fromMs ?? opts.warmupMs ?? DEFAULT_WARMUP_MS;
  let durationMs = opts.durationMs ?? Infinity;
  const threadName = new Map();
  const profiles = new Map();
  let events = 0;
  // The main thread's Profile event comes first (tracing starts before the
  // workers), so the first startTime seen is the trace start.
  let traceStartUs = null;
  let winFrom = 0;
  let winTo = 0;

  for await (const raw of linesOf(file)) {
    const ev = parseLine(raw);
    if (!ev) continue;
    events++;
    if (ev.name === 'thread_name' && ev.args?.name != null) {
      threadName.set(`${ev.pid}:${ev.tid}`, ev.args.name);
      continue;
    }
    if (ev.name !== 'Profile' && ev.name !== 'ProfileChunk') continue;
    const key = `${ev.pid}:${ev.id ?? ev.tid}`;
    let prof = profiles.get(key);
    if (!prof) profiles.set(key, (prof = newProfile(key, ev.pid, ev.tid, root)));
    const data = ev.args?.data || {};
    if (ev.name === 'Profile') {
      if (data.startTime != null) {
        prof.startTime = data.startTime;
        if (traceStartUs == null) {
          traceStartUs = data.startTime;
          if (marked) {
            fromMs = (marked.from - traceStartUs) / 1000;
            durationMs = (marked.to - marked.from) / 1000;
          }
          winFrom = traceStartUs + fromMs * 1000;
          winTo = winFrom + durationMs * 1000;
        }
      }
      continue;
    }
    if (traceStartUs == null) continue;
    const cpu = data.cpuProfile || {};
    for (const n of cpu.nodes || []) {
      const cf = n.callFrame || {};
      prof.nodes.set(n.id, {
        parent: n.parent,
        name: cf.functionName || '(anonymous)',
        url: normalizeUrl(cf.url),
        line: cf.lineNumber,
        key: null,
      });
    }
    const samples = cpu.samples || [];
    const deltas = data.timeDeltas || [];
    const lines = data.lines || [];
    if (prof.t == null) prof.t = prof.startTime ?? traceStartUs;
    for (let i = 0; i < samples.length; i++) {
      const d = deltas[i] ?? 0;
      prof.t += d;
      prof.deltas.push(d);
      prof.samples++;
      const p = prof.pending;
      if (p && p.t >= winFrom && p.t < winTo) {
        prof.windowSamples++;
        account(prof, p.node, p.line, prof.t - p.t);
      }
      prof.pending = { node: samples[i], line: lines[i] || 0, t: prof.t };
    }
  }
  for (const prof of profiles.values()) {
    const p = prof.pending;
    if (p && p.t >= winFrom && p.t < winTo) account(prof, p.node, p.line, median(prof.deltas));
    prof.pending = null;
    prof.stamp = null;
  }

  return { file, root, events, traceStartUs, fromMs, durationMs, marked: marked !== null, threadName, profiles };
}

/**
 * The worker a thread is: by the entry file among its frames, not by the file it was busiest in, which may be a helper's.
 * `main` is the page's own thread; a page of the browser's (its address bar is one) is `other`.
 */
function kindOf(prof, tname) {
  const urls = new Set([...prof.nodes.values()].map((node) => node.url));
  if (/CrRendererMain/.test(tname || '')) return [...urls].some((url) => url.startsWith('/')) ? 'main' : 'other';
  return kindOfUrls(urls) ?? 'other';
}

function sorted(map, denomUs) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, us]) => ({ key, ms: us / 1000, pct: denomUs > 0 ? (100 * us) / denomUs : 0 }));
}

/** A line's text for a report, cut short. Vendored files hold thousands of characters a line. */
function sourceLine(root, url, line) {
  return urlCategory(url) === 'vendor' ? null : (textOf(root, url, line)?.trim().slice(0, 160) ?? null);
}

/**
 * Per-thread and per-kind summary. Percentages are of busy time (the window without what the thread idled or waited). The lists
 * hold every function sampled: a report that shows the first few says how much it leaves out.
 * @param {Awaited<ReturnType<typeof readCpuTrace>>} trace
 * @param {{ hotFunctions?: number, hotLinesPer?: number }} [opts]
 */
export function summarizeCpuTrace(trace, opts = {}) {
  const hotFunctions = opts.hotFunctions ?? 8;
  const hotLinesPer = opts.hotLinesPer ?? 6;
  const threads = [];
  const byKind = new Map();

  for (const prof of trace.profiles.values()) {
    if (!prof.totalUs) continue;
    const tname = trace.threadName.get(`${prof.pid}:${prof.tid}`) || `tid ${prof.tid}`;
    const kind = kindOf(prof, tname);
    const busyUs = prof.totalUs - prof.idleUs - prof.waitUs;
    const windowS = prof.totalUs / 1e6;
    const self = sorted(prof.self, busyUs);
    const hot = self.filter((r) => !PSEUDO.has(r.key)).slice(0, hotFunctions);
    const hotLines = [];
    const callers = {};
    for (const fn of hot) {
      const rows = [];
      for (const [k, us] of prof.lines) {
        const sep = k.indexOf('\u0000');
        if (k.slice(0, sep) !== fn.key) continue;
        rows.push({ line: Number(k.slice(sep + 1)), us });
      }
      rows.sort((a, b) => b.us - a.us);
      const url = fn.key.split(' ')[1]?.replace(/:\d+$/, '') || '';
      hotLines.push({
        fn: fn.key,
        fnMs: fn.ms,
        lines: rows.slice(0, hotLinesPer).map((r) => ({
          line: r.line,
          ms: r.us / 1000,
          pctOfFn: fn.ms > 0 ? (100 * r.us) / 1000 / fn.ms : 0,
          text: sourceLine(trace.root, url, r.line),
        })),
      });
      const cm = prof.callers.get(fn.key);
      if (cm) callers[fn.key] = sorted(cm, prof.self.get(fn.key) || 0).slice(0, 5);
    }
    const t = {
      label: `${kind}@${prof.tid}`,
      kind,
      threadName: tname,
      pid: prof.pid,
      tid: prof.tid,
      samples: prof.windowSamples,
      medianDeltaUs: median(prof.deltas),
      windowMs: prof.totalUs / 1000,
      busyMs: busyUs / 1000,
      busyMsPerS: windowS > 0 ? busyUs / 1000 / windowS : 0,
      waitMsPerS: windowS > 0 ? prof.waitUs / 1000 / windowS : 0,
      waits: sorted(prof.waits, prof.waitUs),
      gcMs: prof.gcUs / 1000,
      programMs: prof.programUs / 1000,
      self,
      inclusive: sorted(prof.inclusive, busyUs),
      hotLines,
      callers,
    };
    threads.push(t);
    let k = byKind.get(kind);
    if (!k) byKind.set(kind, (k = { kind, threads: [], busyUs: 0, programUs: 0, self: new Map(), inclusive: new Map() }));
    k.threads.push(t.label);
    k.busyUs += busyUs;
    k.programUs += prof.programUs;
    for (const [key, us] of prof.self) if (!PSEUDO.has(key) || key === '(garbage collector)') bump(k.self, key, us);
    for (const [key, us] of prof.inclusive) bump(k.inclusive, key, us);
  }

  threads.sort((a, b) => a.kind.localeCompare(b.kind) || b.busyMs - a.busyMs);
  const kinds = {};
  for (const k of byKind.values()) {
    const kt = threads.filter((t) => t.kind === k.kind);
    kinds[k.kind] = {
      threads: k.threads,
      windowMs: Math.max(...kt.map((t) => t.windowMs)),
      busyMs: k.busyUs / 1000,
      programMs: k.programUs / 1000,
      maxThreadBusyMsPerS: Math.max(...kt.map((t) => t.busyMsPerS)),
      self: sorted(k.self, k.busyUs),
      inclusive: sorted(k.inclusive, k.busyUs),
    };
  }
  return {
    file: trace.file,
    otherFiles: otherFiles(trace.root, trace.profiles.values()),
    events: trace.events,
    window: { fromMs: trace.fromMs, durationMs: Number.isFinite(trace.durationMs) ? trace.durationMs : null, marked: trace.marked },
    medianDeltaUs: median(threads.map((t) => t.medianDeltaUs)),
    kinds,
    threads,
  };
}

/**
 * What each function takes in two summaries, in ms a second of the window, by kind; the most changed first. Not in shares of the
 * busy time: when one function gets cheaper every other's share grows. A function that only moved to another line is the same one.
 */
export function diffSummaries(base, cur, limit = 15) {
  const out = {};
  const noLine = (key) => key.replace(/:\d+$/, '');
  const perSecond = (k) => {
    if (!(k.windowMs > 0)) throw new Error('a summary without its window: an older tool made it, read its trace again');
    const map = new Map();
    for (const r of k.self) bump(map, noLine(r.key), r.ms / (k.windowMs / 1000));
    return map;
  };
  for (const [kind, c] of Object.entries(cur.kinds || {})) {
    const b = base.kinds?.[kind];
    if (!b) continue;
    const bm = perSecond(b);
    const cm = perSecond(c);
    const keys = new Set([...bm.keys(), ...cm.keys()]);
    const rows = [...keys].map((key) => ({ key, base: bm.get(key) ?? 0, cur: cm.get(key) ?? 0 }));
    for (const r of rows) r.delta = r.cur - r.base;
    rows.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
    out[kind] = {
      busyMsPerSBase: b.maxThreadBusyMsPerS,
      busyMsPerSCur: c.maxThreadBusyMsPerS,
      rows: rows.slice(0, limit),
    };
  }
  return out;
}
