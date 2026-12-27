#!/usr/bin/env node
/**
 * Rank V8's deopts and megamorphic ICs, from the logs of a run of runIntegratedWorkerBenchmark.mjs with
 * `--js-flags "--log-deopt --log-ic" --v8-log-dir <dir>`.
 *
 *   node tests/bench/summarizeV8Deopt.mjs <dir> [--cpu cpu-summary.json] [--limit 40]
 *
 * Steady state is the run's measured window. The runner leaves it beside the logs (window.json, epoch ms), and a log's times
 * count from the moment its file was made, when its worker started. Logs without it: what came after --warmup-ms of each.
 *
 * Frequency is the signal, and ranks the steady ones: warmup-only deopts show up a handful of times, one that every frame
 * repeats hundreds. A deopt in a cold function matters less, so with --cpu (summarizeChromeCpuTrace's summary of another run
 * of the scene: V8 stops its log once the CPU profiler starts) each row says its function's self ms too.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import { DEFAULT_WARMUP_MS } from './benchmarkDefaults.mjs';
import { normalizeUrl } from './cpuTraceLib.mjs';
import { isCli, refuseOption } from './microbenchHelpers.mjs';
import { kindOfUrls } from './workerKinds.mjs';

const NOISE_URL = /(?:chrome-extension:|chrome:\/\/|devtools:\/\/|node:internal)/i;
const IC_KINDS = /^(LoadIC|StoreIC|KeyedLoadIC|KeyedStoreIC|LoadGlobalIC|StoreGlobalIC|StoreInArrayLiteralIC|DefineKeyedOwnIC|DefineNamedOwnIC),/;
const IC_STATE_RE = /uninitialized|premonomorphic|monomorphic|polymorphic|megamorphic|recompute/i;
// Current V8 logs `kind,pc,time,line,column,old,new,map,key,modifier,slowReason`
// with one-letter states (ic.cc TransitionMarkFromState). Matching the words
// alone found none of them, so every summary said "no megamorphic IC lines" (N-33).
const IC_STATE_CODES = {
  X: 'no-feedback',
  0: 'uninitialized',
  1: 'monomorphic',
  '^': 'recompute',
  P: 'polymorphic',
  H: 'homomorphic', // V8 15.9: between polymorphic and megamorphic
  N: 'megamorphic',
  D: 'megadom',
  G: 'generic',
};

function parseArgs(argv) {
  const out = { dir: null, cpu: null, limit: 40, warmupMs: DEFAULT_WARMUP_MS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cpu' && argv[i + 1]) out.cpu = path.resolve(argv[++i]);
    else if (a === '--limit' && argv[i + 1]) out.limit = Math.max(1, parseInt(argv[++i], 10) || 40);
    else if (a === '--warmup-ms' && argv[i + 1]) out.warmupMs = Number(argv[++i]);
    else if (!a.startsWith('--') && !out.dir) out.dir = path.resolve(a);
    else refuseOption(a);
  }
  return out;
}

function bump(map, key, n = 1) {
  map.set(key, (map.get(key) || 0) + n);
}

const byCount = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);

function walkFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  const st = fs.statSync(dir);
  if (st.isFile()) {
    acc.push(dir);
    return acc;
  }
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    try {
      const s = fs.statSync(p);
      if (s.isDirectory()) walkFiles(p, acc);
      else acc.push(p);
    } catch {
      /* ignore */
    }
  }
  return acc;
}

function looksLikeLog(file) {
  const base = path.basename(file).toLowerCase();
  return (
    base.includes('v8') ||
    base.endsWith('.log') ||
    base.includes('dumpio') ||
    base.includes('chrome_debug') ||
    base.includes('stderr')
  );
}

function stripHost(url) {
  return String(url || '').replace(/^https?:\/\/127\.0\.0\.1:\d+/, '').replace(/^https?:\/\/[^/]+/, '');
}

/**
 * One IC line. `state` is the state it moved to; `pc` locates the code that
 * owns the IC (see codeAt).
 * @returns {{ kind: string, pc: number, tsUs: number, line: string, col: string, state: string, key: string } | null}
 */
export function parseIcLine(line) {
  const kind = line.match(IC_KINDS);
  if (!kind) return null;
  const cols = line.split(',');
  const coded = IC_STATE_CODES[cols[6]];
  const worded = coded ? null : (IC_STATE_RE.test(cols[6] || '') ? [cols[6]] : line.match(IC_STATE_RE));
  return {
    kind: kind[1],
    pc: parseInt(cols[1], 16),
    tsUs: Number(cols[2]) || 0,
    line: cols[3],
    col: cols[4],
    state: coded || (worded ? worded[0].toLowerCase() : '?'),
    key: cols[8] ?? '',
  };
}

/** `code-creation,<tag>,<kind>,<ts>,<addr>,<size>,<name...>,<sfi>,<tier>` → a code range. */
export function parseCodeCreation(line) {
  if (!line.startsWith('code-creation,')) return null;
  const cols = line.split(',');
  const start = parseInt(cols[4], 16);
  const size = Number(cols[5]);
  if (!Number.isFinite(start) || !(size > 0)) return null;
  const name = cols.slice(6, -2).join(',');
  return { start, end: start + size, name: normalizeUrl(stripHost(name.replace(/ https?:\/\/[^/]+/, ' '))) };
}

/** The code range containing pc, from ranges sorted by start. */
export function codeAt(ranges, pc) {
  let lo = 0;
  let hi = ranges.length - 1;
  let hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].start <= pc) {
      hit = ranges[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hit && pc < hit.end ? hit : null;
}

/** A `code-deopt` line: where the source is (the innermost inlined function's), why, and when. Null for any other line. */
export function parseCodeDeopt(line) {
  if (!line.startsWith('code-deopt,')) return null;
  const locMatch = line.match(/<([^>]+)>/);
  const loc = locMatch ? locMatch[1] : '';
  if (NOISE_URL.test(loc)) return null;
  const after = line.includes('>,') ? line.slice(line.lastIndexOf('>,') + 2) : '';
  const kindMatch = line.match(/,(deopt-eager|deopt-lazy|dependency-change),/);
  const tsUs = Number(line.split(',')[1]);
  return {
    loc: normalizeUrl(stripHost(loc).replace(/:(\d+):(\d+)$/, '')) + (loc.match(/:(\d+):(\d+)$/)?.[0] ?? ''),
    reason: (after || 'unknown').trim(),
    kind: kindMatch ? kindMatch[1] : 'deopt',
    tsUs: Number.isFinite(tsUs) ? tsUs : 0,
  };
}

/**
 * The measured window, µs on the clock of a log made at `bornMs` (epoch ms). Not the end of the log less the window's length:
 * a worker with nothing left to log ends it seconds before the run does, and its start-up would count as steady.
 * @param {number} bornMs
 * @param {{ begin: number, end: number } | null} window epoch ms; null: everything after warmupMs
 */
export function windowOfLog(bornMs, window, warmupMs) {
  if (!window) return { from: warmupMs * 1000, to: Infinity };
  if (!(bornMs > 0 && bornMs < window.end)) throw new Error(`a log made at ${bornMs}, after the window ${window.begin} to ${window.end}: its file has no birth time?`);
  return { from: (window.begin - bornMs) * 1000, to: (window.end - bornMs) * 1000 };
}

/** The window the runner left beside the logs, or null. */
export function readLogWindow(dir) {
  const file = path.join(dir, 'window.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** "add /src/x.js:4:12", a code-creation's name → where its function starts; null for code without a file. */
function functionStart(name) {
  const m = /^(.*?)\s*(\/\S+):(\d+):(\d+)$/.exec(name);
  return m ? { name: m[1] || '(anonymous)', url: m[2], line: Number(m[3]), col: Number(m[4]) } : null;
}

async function parseTextLogs(files, warmupMs, window) {
  const deoptByFn = new Map();
  const deoptByReason = new Map();
  const deoptByPair = new Map();
  const steadyByPair = new Map();
  const icState = new Map();
  const megaIc = new Map();
  const sourceHits = new Map();
  // Which workers a place's steady deopts were of, and where every function of a file starts.
  const steadyKinds = new Map();
  const starts = new Map();
  let deoptLines = 0;
  let megaLines = 0;
  let icLines = 0;

  for (const file of files) {
    const rl = readline.createInterface({
      input: fs.createReadStream(file, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    // Code addresses are per isolate, so each log resolves its own ICs.
    const ranges = [];
    const megaEvents = [];
    const steadyDeopts = [];
    const urls = new Set();
    const { from, to } = windowOfLog(fs.statSync(file).birthtimeMs, window, warmupMs);
    const isSteady = (tsUs) => tsUs >= from && tsUs <= to;
    for await (const line of rl) {
      const code = parseCodeCreation(line);
      if (code) {
        ranges.push(code);
        const start = functionStart(code.name);
        if (start) {
          urls.add(start.url);
          if (!starts.has(start.url)) starts.set(start.url, new Map());
          starts.get(start.url).set(`${start.line}:${start.col}`, start);
        }
        continue;
      }
      const deopt = parseCodeDeopt(line);
      if (deopt) {
        deoptLines++;
        const fn = deopt.loc || 'unknown';
        bump(deoptByFn, fn);
        bump(deoptByReason, `${deopt.kind}: ${deopt.reason}`);
        bump(deoptByPair, `${fn} | ${deopt.kind} | ${deopt.reason}`);
        if (isSteady(deopt.tsUs)) steadyDeopts.push(`${fn} | ${deopt.kind} | ${deopt.reason}`);
        const src = fn.match(/(\/(?:src|demos|tests)\/[^:]+\.js)(?::(\d+))?/);
        if (src) bump(sourceHits, `${src[1]}${src[2] ? ':' + src[2] : ''}`);
        continue;
      }
      if (line.length > 500) continue;
      const ic = parseIcLine(line);
      if (ic) {
        icLines++;
        bump(icState, `${ic.kind} ${ic.state}`);
        if (ic.state === 'megamorphic' || ic.state === 'generic') {
          megaLines++;
          megaEvents.push(ic);
        }
      }
    }
    const kind = kindOfUrls(urls) ?? 'main';
    for (const pair of steadyDeopts) {
      bump(steadyByPair, pair);
      if (!steadyKinds.has(pair)) steadyKinds.set(pair, new Map());
      bump(steadyKinds.get(pair), kind);
    }
    ranges.sort((a, b) => a.start - b.start);
    for (const ic of megaEvents) {
      const fn = codeAt(ranges, ic.pc);
      if (fn && NOISE_URL.test(fn.name)) continue;
      const phase = isSteady(ic.tsUs) ? 'steady' : 'warm-up';
      bump(megaIc, `${phase} ${ic.state} ${ic.kind} ${fn ? fn.name : '(no code)'} @${ic.line}:${ic.col} key=${ic.key}`);
    }
  }

  return {
    deoptByFn,
    deoptByReason,
    deoptByPair,
    steadyByPair,
    steadyKinds,
    starts,
    icState,
    megaIc,
    sourceHits,
    deoptLines,
    megaLines,
    icLines,
  };
}

/** Self ms per function ("/url:startLine"), every worker's, of a cpu-summary.json: the 30 hottest of each kind of worker. */
function cpuSelfByFunction(file) {
  const selfMs = new Map();
  if (!file) return selfMs;
  for (const k of Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).kinds)) {
    for (const r of k.self) {
      const m = /(\/\S+:\d+)$/.exec(r.key);
      if (m) bump(selfMs, m[1], r.ms);
    }
  }
  return selfMs;
}

/** The function a position "/url:line:col" is in: of all V8 compiled in that file, the last that starts before it. */
export function functionAt(loc, starts) {
  const m = /^(.*):(\d+):(\d+)$/.exec(loc);
  let best = null;
  for (const f of m ? (starts.get(m[1])?.values() ?? []) : []) {
    const before = f.line < Number(m[2]) || (f.line === Number(m[2]) && f.col <= Number(m[3]));
    if (before && (!best || f.line > best.line || (f.line === best.line && f.col > best.col))) best = f;
  }
  return best;
}

function rankDeopts({ steadyByPair, steadyKinds, starts }, selfMs) {
  const rows = [];
  for (const [pair, count] of steadyByPair) {
    const fn = functionAt(pair.split(' | ')[0], starts);
    const ms = fn ? selfMs.get(`${fn.url}:${fn.line}`) ?? 0 : 0;
    const workers = [...steadyKinds.get(pair)].map(([kind, n]) => `${kind} ${n}`).join(', ');
    rows.push({ pair, steadyCount: count, workers, fn: fn ? `${fn.name} ${fn.url}:${fn.line}` : null, selfMs: ms });
  }
  return rows.sort((a, b) => b.steadyCount - a.steadyCount || b.selfMs - a.selfMs);
}

function printSection(title, map, limit, empty) {
  console.log(`\n## ${title}`);
  if (map.size === 0) {
    console.log(empty || '(none)');
    return;
  }
  for (const [k, n] of byCount(map).slice(0, limit)) console.log(`${String(n).padStart(8)}  ${k}`);
  printLeftOut(map.size - limit);
}

function printLeftOut(n) {
  if (n > 0) console.log(`          and ${n} more (all of them are in summary.json; --limit)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir || path.resolve('tests/results/v8-deopt');
  const files = walkFiles(dir).filter(looksLikeLog);
  const window = readLogWindow(dir);
  const parsed = await parseTextLogs(files, args.warmupMs, window);
  const ranked = rankDeopts(parsed, cpuSelfByFunction(args.cpu));

  const report = {
    dir,
    window,
    files: files.map((f) => path.relative(dir, f)),
    deoptLines: parsed.deoptLines,
    megaLines: parsed.megaLines,
    icLines: parsed.icLines,
    deoptByFn: Object.fromEntries(byCount(parsed.deoptByFn)),
    deoptByReason: Object.fromEntries(byCount(parsed.deoptByReason)),
    deoptByPair: Object.fromEntries(byCount(parsed.deoptByPair)),
    icState: Object.fromEntries(byCount(parsed.icState)),
    megaIc: Object.fromEntries(byCount(parsed.megaIc)),
    sourceHits: Object.fromEntries(byCount(parsed.sourceHits)),
    steadyByPair: Object.fromEntries(byCount(parsed.steadyByPair)),
    rankedSteadyDeopts: ranked,
  };

  const outJson = path.join(dir, 'summary.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`Logs scanned: ${files.length} under ${dir}`);
  console.log(
    `Deopt-like lines: ${parsed.deoptLines} | IC lines: ${parsed.icLines} | megamorphic IC lines: ${parsed.megaLines}`
  );
  printSection('Deopts by location', parsed.deoptByFn, args.limit, '(no deopt lines found)');
  printSection('Deopts by reason', parsed.deoptByReason, 20);
  printSection('Deopt location + reason', parsed.deoptByPair, args.limit);
  printSection('IC state histogram', parsed.icState, 20);
  printSection('Megamorphic ICs', parsed.megaIc, args.limit, '(no megamorphic IC lines)');
  printSection('Source path hits in deopts', parsed.sourceHits, args.limit);
  const steadyText = window ? `the measured window, ${(window.end - window.begin).toFixed(0)} ms` : `after ${args.warmupMs} ms of each log`;
  console.log(`\n## Steady deopts (${steadyText}), and the self ms of the function${args.cpu ? '' : ' (no --cpu: not known)'}`);
  if (!ranked.length) console.log('(none)');
  for (const r of ranked.slice(0, args.limit)) {
    console.log(`${String(r.steadyCount).padStart(8)}  ${r.selfMs.toFixed(1).padStart(8)} ms  ${r.pair}  [${r.fn ?? 'no function'}; ${r.workers}]`);
  }
  printLeftOut(ranked.length - args.limit);
  console.log(`\nWrote ${outJson}`);
}

if (isCli(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
