#!/usr/bin/env node
/**
 * Kernel (N-701): the logic frames' capture, logicCapture.js writeCapture, as the last logic worker to end a frame
 * runs it: Transform's x, y, rotC, rotS, z, life and active of every entity into the next of the three slots, on a
 * memory laid out as the test's (Transform's columns, then the header and the slots, on 8 bytes). The capture's whole
 * cost is its copy, which grows with the entity slots (Predator's 43 625), not with the live entities.
 *
 *   predator  Predator crowd 1's classes as a probe of logic0 read them 15 s into the battle (2026-12-19: pool sizes and
 *             live entities):
 *             each class's live entities at the top of its range (its free list hands out from there), a tenth of them
 *             more as holes (dead since), the rest of the range never spawned
 *   bunny     bunnyMark C: one class of 100 000 bunnies, every one live
 *
 *   node tests/bench/logicCaptureMicrobench.mjs [--case predator|bunny] [--entities N] [--moved F]
 *     [--layout scattered|clustered] [--motion move|turn|both] [--children N [--local-writes] [--child-marks]]
 *     [--sample-ms 3] [--reps 5] [--output path]
 *
 * --entities N: one class of N entities, every one live (bunny's shape at another count): a multiple of 1 024 puts
 * the columns and the slots a multiple of 4 KB apart.
 * --moved F (E-692): a fraction F (0..1) of the live entities of the classes without a body moves before every capture
 * (its mark set, as Transform's pose methods set it: a byte store each, in the timed loop); predator's classes with a
 * RigidBody (Barrel, Civilian, MySoldier) are copied whole, as logic gives them. --layout: the movers spread over the
 * live entities at random (scattered, the default) or one run at the top of each class's live ones (clustered).
 * --motion (E-699): what a mover writes, x and y with the moved mark (move, the default, as setPosition), rotC and rotS
 * with the turned mark (turn, as setRotationCS; the moved mark on a tree without it), or all four with both (both).
 *
 * When the module exports setCaptureRanges, the scene's class ranges are given to it, as logic gives its registered
 * classes; without it (before), writeCapture copies every column whole. With --moved, Transform's mark columns (E-692:
 * _poseMoved, _posePending) are handed to captureSources too: a tree whose sources take them (more than seven columns)
 * copies the marked entities, one without copies every live one.
 * E-697: on a tree with engine.wasm's capture_marked_span (wasm/captureMarks.c), the capture copies by marks with it,
 * on a shared WebAssembly.Memory (without it, every live pose).
 * --children N (N-714): N body-less children, entities 0..N-1, four under each parent with a body (the entities after
 * them), in the published child list with a local pose each (parentStressScene's links): a tree whose capture takes
 * them (bindCaptureChildren) copies each one's local pose into the slot; one without copies none. --local-writes: a local
 * pose is written before every capture (Transform's local setters' word, LINK_LOCAL_WRITES), so a tree that copies only
 * after such a write copies at every capture; without it, only in its first captures (the spawn's writes).
 * E-700: the mark columns lie where the engine lays them (Transform's link region, the block on a cache line); the report
 * gives each one's first byte past a line (marksAt: moved, pending, turned).
 * --child-marks (E-698): every child marked moved and turned before every capture (a byte each, in the timed loop), as
 * ChildLinks.compose marked them after its walk whether or not their pose changed; the marks are bound without --moved
 * too. Against the same command without it (and --moved 0, so the marks are bound): the children under still parents,
 * marked only when their pose changes.
 * No life ended between captures (life kept).
 * --sample-ms (E-700): each of the --reps samples lasts at least that long (3 ms, the kernels' floor): a still world's
 * capture takes microseconds, and a difference of a few per cent needs longer samples.
 */
import { CASES, LogicCapture, bindWasm, captureOnce, setupCapture } from './logicCaptureCases.mjs';
import { checksumFloats, isCli, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

async function main() {
  const args = parseArgs();
  const name = args.entities !== undefined ? 'entities' : String(args.case || 'predator');
  const classes = name === 'entities' ? [['Entity', Number(args.entities), Number(args.entities)]] : CASES[name];
  if (!classes) throw new Error(`--case ${name}: predator or bunny`);
  const opts = { moved: args.moved, layout: args.layout === 'clustered' ? 'clustered' : 'scattered', motion: args.motion,
    children: args.children, localWrites: args['local-writes'] === true, childMarks: args['child-marks'] === true };
  const s = setupCapture(classes, 0x0701, opts);
  const small = setupCapture([['Warm', 64, 48]], 0x0701, opts);
  const wasm = (await bindWasm(s)) && (await bindWasm(small));
  warmNormalCompile(() => captureOnce(small));
  // E-700: each mark column's first byte past a cache line (moved, pending, turned), as the engine lays them.
  const marksAt = s.marks ? [s.T._poseMoved, s.T._posePending, s.T._poseTurned].map((c) => c.byteOffset % 64) : null;
  const movedNote = opts.moved !== undefined
    ? `, ${s.movers.length} ${s.motion} ${opts.layout}${s.marks ? `, marks at line+${marksAt.join('/')}` : ', no marks in this tree'}${wasm ? ', wasm' : ''}` : '';
  const childNote = s.children > 0 ? `, ${s.children} children under bodies${s.childLocals ? '' : ', no child locals in this tree'}${s.localWrites !== null ? ', local writes' : ''}${s.childMarks.length > 0 ? ', marked every capture' : ''}` : '';
  const t = timeIt(`capture ${name} (${s.n} slots, ${s.live} live${movedNote}${childNote})`, () => captureOnce(s),
    { iterations: 50, warmup: 20, minMs: args['sample-ms'], reps: args.reps });
  // The checksum: every slot's pose columns as the last captures left them.
  let sum = 0;
  for (const slot of s.capture.slots) {
    for (const c of ['x', 'y', 'rotC', 'rotS', 'z']) sum += checksumFloats(slot[c]);
  }
  const report = {
    case: name, entities: s.n, live: s.live, ranges: typeof LogicCapture.setCaptureRanges === 'function',
    moved: opts.moved !== undefined ? Number(opts.moved) : null, layout: opts.moved !== undefined ? opts.layout : null,
    motion: opts.moved !== undefined ? s.motion : null,
    movers: s.movers.length, marks: s.marks, marksAt, wasm, children: s.children, childLocals: s.childLocals,
    localWrites: s.localWrites !== null, childMarks: s.childMarks.length,
    msPerCapture: t.ms / t.iterations, capturesPerSec: t.opsPerSec, checksum: sum,
  };
  console.log(`  ${(report.msPerCapture * 1000).toFixed(1)} µs a capture | checksum ${sum}`);
  if (args.output) writeReport(String(args.output), report);
}

if (isCli(import.meta.url)) await main();
