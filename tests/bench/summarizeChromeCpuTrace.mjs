#!/usr/bin/env node
/**
 * Summarize a Chrome/Playwright CPU trace (engine_trace.json) per thread, in ms.
 *
 *   node tests/bench/summarizeChromeCpuTrace.mjs tests/results/v8-deopt/after-h9/engine_trace.json
 *   node tests/bench/summarizeChromeCpuTrace.mjs <trace> --from-ms 10000 --duration-ms 10000
 *   node tests/bench/summarizeChromeCpuTrace.mjs <trace> --vs tests/results/v8-deopt/after/cpu-summary.json
 *
 * The window is the one the benchmark page marked. --from-ms and --duration-ms ask for another, from the trace's start;
 * --warmup-ms says where to begin in a trace without the marks (an older revision's page). --limit: how many functions of each
 * worker are printed (12); cpu-summary.json has them all. --root <dir>: the tree the page was served from, when it is not this one
 * as it stands (runIntegratedWorkerBenchmark's --root, or a trace from before an edit): in another tree's text a wait counts as work.
 *
 * Writes cpu-summary.json and hot-lines.md next to the trace (or --out dir).
 * CPU samples are not STEP_MS: this says where a worker spends its busy time,
 * the worker's STEP_MS says whether a change paid.
 */
import fs from 'node:fs';
import path from 'node:path';

import { diffSummaries, otherFilesText, readCpuTrace, summarizeCpuTrace } from './cpuTraceLib.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

function parseArgs(argv) {
  const out = { file: null, limit: 12, fromMs: undefined, durationMs: undefined, warmupMs: undefined, vs: null, out: null, root: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit' && argv[i + 1]) out.limit = Math.max(1, parseInt(argv[++i], 10) || 12);
    else if (a === '--from-ms' && argv[i + 1]) out.fromMs = Number(argv[++i]);
    else if (a === '--duration-ms' && argv[i + 1]) out.durationMs = Number(argv[++i]);
    else if (a === '--warmup-ms' && argv[i + 1]) out.warmupMs = Number(argv[++i]);
    else if (a === '--vs' && argv[i + 1]) out.vs = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) out.out = path.resolve(argv[++i]);
    else if (a === '--root' && argv[i + 1]) out.root = path.resolve(argv[++i]);
    else if (!a.startsWith('--') && !out.file) out.file = path.resolve(a);
    else refuseOption(a);
  }
  return out;
}

const windowText = (w) => `from ${w.fromMs.toFixed(0)} ms${w.durationMs ? `, ${w.durationMs.toFixed(0)} ms` : ' to the end'}${w.marked ? ' (the measured one)' : ', not marked in the trace: some of the load may be in it'}`;
const waitText = (t) => (t.waitMsPerS >= 0.5 ? `, waits ${t.waitMsPerS.toFixed(0)} ms/s (${t.waits.slice(0, 2).map((w) => w.key).join('; ')})` : '');
const fmtMs = (v) => v.toFixed(1).padStart(9);
const fmtPct = (v) => `${v.toFixed(1)}%`.padStart(7);

function hotLinesMarkdown(summary) {
  const lines = [
    '# Hot lines per thread',
    '',
    `Trace: \`${summary.file}\`. Window ${windowText(summary.window)}. Median interval between samples: ${summary.medianDeltaUs.toFixed(0)} µs.`,
    '',
    'Self time. Each line\'s percentage is of its function\'s self time.',
    '',
  ];
  for (const t of summary.threads) {
    if (t.kind === 'other' || !t.hotLines.length) continue;
    lines.push(`## ${t.label} (${t.threadName})`);
    lines.push('');
    lines.push(`Busy ${t.busyMsPerS.toFixed(0)} ms/s${waitText(t)}, GC ${t.gcMs.toFixed(0)} ms in the window.`);
    lines.push('');
    for (const h of t.hotLines) {
      lines.push(`### ${h.fn} (${h.fnMs.toFixed(1)} ms)`);
      lines.push('');
      const callers = t.callers[h.fn];
      if (callers?.length) {
        lines.push(`Callers: ${callers.map((c) => `${c.key} ${c.pct.toFixed(0)}%`).join('; ')}`);
        lines.push('');
      }
      if (!h.lines.length) {
        lines.push('(no samples with a line)');
        lines.push('');
        continue;
      }
      lines.push('```text');
      for (const l of h.lines) {
        lines.push(`${String(l.line).padStart(5)} ${l.pctOfFn.toFixed(0).padStart(3)}%  ${l.text ?? ''}`);
      }
      lines.push('```');
      lines.push('');
    }
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = args.file || path.resolve('tests/results/v8-deopt/engine_trace.json');
  if (!fs.existsSync(file)) {
    console.error(`missing ${file}`);
    process.exitCode = 1;
    return;
  }
  const trace = await readCpuTrace(file, { fromMs: args.fromMs, durationMs: args.durationMs, warmupMs: args.warmupMs, root: args.root });
  const summary = summarizeCpuTrace(trace);
  const warning = otherFilesText(summary.otherFiles, trace.root);
  if (args.vs) {
    summary.vs = { file: args.vs, kinds: diffSummaries(JSON.parse(fs.readFileSync(args.vs, 'utf8')), summary) };
  }

  const outDir = args.out || path.dirname(file);
  fs.mkdirSync(outDir, { recursive: true });
  const outJson = path.join(outDir, 'cpu-summary.json');
  const outMd = path.join(outDir, 'hot-lines.md');
  fs.writeFileSync(outJson, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  fs.writeFileSync(outMd, `${warning && `${warning}\n\n`}${hotLinesMarkdown(summary)}`, 'utf8');

  if (warning) console.log(warning);
  console.log(
    `Events ${summary.events} | window ${windowText(summary.window)} | median sample interval ${summary.medianDeltaUs.toFixed(0)} µs`
  );
  console.log('\n## Threads (busy ms per second of window; what they wait for another thread is apart)');
  // The browser's own threads (its address bar is a page): no function of theirs is told, so nothing is known of their time.
  for (const t of summary.threads.filter((x) => x.kind !== 'other')) {
    console.log(
      `${t.label.padEnd(22)} busy ${t.busyMsPerS.toFixed(0).padStart(4)} ms/s  gc ${t.gcMs.toFixed(0).padStart(4)} ms  samples ${t.samples}  (${t.threadName})${waitText(t)}`
    );
  }
  for (const [kind, k] of Object.entries(summary.kinds)) {
    if (kind === 'other') continue;
    console.log(`\n## ${kind} (${k.threads.length} thread${k.threads.length > 1 ? 's' : ''}, max ${k.maxThreadBusyMsPerS.toFixed(0)} ms/s busy)`);
    console.log('   self ms   %busy   function');
    for (const r of k.self.slice(0, args.limit)) console.log(`${fmtMs(r.ms)} ${fmtPct(r.pct)}   ${r.key}`);
    const rest = k.self.slice(args.limit);
    const restMs = rest.reduce((sum, r) => sum + r.ms, 0);
    if (rest.length) console.log(`${fmtMs(restMs)} ${fmtPct((100 * restMs) / k.busyMs)}   in ${rest.length} more functions`);
    console.log(`${fmtMs(k.programMs)} ${fmtPct((100 * k.programMs) / k.busyMs)}   the browser's own code, in no function`);
  }
  if (summary.vs) {
    console.log(`\n## vs ${summary.vs.file} (ms a second of the window)`);
    for (const [kind, d] of Object.entries(summary.vs.kinds)) {
      if (kind === 'other') continue;
      console.log(`\n${kind}: max busy ${d.busyMsPerSBase.toFixed(0)} → ${d.busyMsPerSCur.toFixed(0)} ms/s`);
      for (const r of d.rows.slice(0, 8)) {
        console.log(`  ${((r.delta >= 0 ? '+' : '') + r.delta.toFixed(1)).padStart(7)}  ${r.base.toFixed(1)} → ${r.cur.toFixed(1)}  ${r.key}`);
      }
    }
  }
  console.log(`\nWrote ${outJson}`);
  console.log(`Wrote ${outMd}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
