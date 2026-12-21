/**
 * Kernel: WS-6, the .lpc step-event pass through the scan kernel (wasm/animScan.c lpc_event_scan,
 * tests/fixtures/wasm/animScan.wasm, the engine module's twin) against the logic worker's JavaScript loop. The cases
 * are lpcEventScanCases.mjs's; chrome/lpcEventScan.mjs runs them in Chrome. One op = one frame's pass. Each side's
 * checksum (the events heard in order, eventStart and eventUnits after the run) must be the same.
 *
 *   node tests/bench/lpcEventScanMicrobench.mjs [--n 100000] [--mix walk|quiet|shoot|replay]
 *     [--order ordered|gaps|stride4|shuffled] [--warm] [--sides js,simd,shared] [--frames 60] [--reps 7] [--all]
 *     [--wasm path] [--output path]
 *
 * --all: the plan's cases (EVENT_CASES); --warm: no 32 MB sweep before each pass (the columns in cache); --wasm: another
 * build of the kernel's module (a variant's).
 */
import { readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchEvents, EVENT_CASES } from './lpcEventScanCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/animScan.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const bytes = readFileSync(args.wasm ? String(args.wasm) : KERNEL_URL);
  const sides = args.sides ? String(args.sides).split(',') : ['js', 'simd'];
  const base = { cold: !args.warm, frames: args.frames ?? 60, reps: args.reps ?? 7, sides };
  const cases = args.all
    ? EVENT_CASES
    : [{ n: args.n ?? 100000, mix: args.mix ?? 'walk', order: args.order ?? 'ordered' }];
  const results = [];
  for (const c of cases) {
    const r = await benchEvents(bytes, { ...base, ...c });
    results.push(r);
    const s = c.sides ?? sides;
    const line = s.map((k) => `${k} ${r[k].msPerFrame.toFixed(3)} ms (${r[k].nsPerCharacter.toFixed(2)} ns)`).join('  ');
    const calls = s.filter((k) => k !== 'js').map((k) => `${k} ${r[k].callsPerFrame.toFixed(0)} calls`).join(', ');
    console.log(`n ${r.n} ${r.mix} ${r.order}${r.cold ? ' cold' : ' warm'}: ${line}  events/frame ${r[s[0]].eventsPerFrame.toFixed(0)}${calls ? `, ${calls}` : ''}  same ${r.same}`);
    if (!r.same) process.exitCode = 1;
  }
  if (args.output) writeReport(args.output, { kernel: 'lpcEventScan', results });
}
