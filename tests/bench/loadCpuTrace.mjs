#!/usr/bin/env node
/**
 * Where each thread's time goes while a scene loads, from loadWaterfall.mjs's --cpu-trace file: a thread's busy ms and
 * its functions by total time (a function and what it calls), self time beside it.
 *
 *   node tests/bench/loadCpuTrace.mjs trace.json [--limit 25] [--thread pixi] [--min-ms 20]
 *
 * A thread is named by the worker it ran ('main' the page's own), and what it waits for another is apart from its busy ms:
 * cpuTraceLib.mjs reads it, as it does a running scene's. Structured clones, image decodes and garbage collection show as
 * (program) and (garbage collector) under the thread; the browser's own pages (its address bar) are left out.
 */
import { readCpuTrace, summarizeCpuTrace } from './cpuTraceLib.mjs';
import { parseArgs } from './microbenchHelpers.mjs';

const args = parseArgs(process.argv.slice(2));
const file = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
if (!file) {
  console.error('usage: loadCpuTrace.mjs <trace.json> [--limit 25] [--thread name] [--min-ms 20]');
  process.exit(1);
}
const limit = Number(args.limit ?? 25);
const minMs = Number(args['min-ms'] ?? 20);

const { threads } = summarizeCpuTrace(await readCpuTrace(file, { fromMs: 0 }), { hotFunctions: 0 });
for (const t of threads) {
  if (t.kind === 'other' || t.busyMs < minMs || (args.thread && !t.kind.includes(args.thread))) continue;
  const waitMs = t.waits.reduce((sum, w) => sum + w.ms, 0);
  console.log(`\n== ${t.kind}: ${t.busyMs.toFixed(0)} ms busy${waitMs >= 1 ? `, ${waitMs.toFixed(0)} ms waiting for another thread` : ''} ==   total    self`);
  const self = new Map(t.self.map((r) => [r.key, r.ms]));
  // The browser's own work and the collector's have no function of ours above them: only in self.
  const rows = [...t.inclusive, ...t.self.filter((r) => /^\((program|garbage collector)\)$/.test(r.key))].sort((a, b) => b.ms - a.ms);
  for (const { key, ms } of rows.filter((r) => r.ms >= minMs).slice(0, limit)) {
    console.log(`${ms.toFixed(0).padStart(8)} ${(self.get(key) ?? 0).toFixed(0).padStart(7)}  ${key}`);
  }
}
