/**
 * Kernel: logic's walk of the entity trees (N-711): wasm/childCompose.c (tests/fixtures/wasm/childCompose.wasm, the engine
 * module's twin) through childComposeClient.js connectChildKernel, as shipped, and the JavaScript walk it replaced
 * (tests/reference/childWalk.mjs). The cases are childComposeCases.mjs's (shapes, index orders, column layouts);
 * chrome/childCompose.mjs runs them in Chrome. One op = one frame. Checksum: FNV-1a over every child's x, y, rotation,
 * rotC, rotS and z after the last frame.
 *
 *   node tests/bench/childComposeMicrobench.mjs [--shape pairs|fan|chain|mixed] [--children 4096]
 *     [--order blocks|interleaved] [--layout packed|staggered|engine] [--turning] [--still] [--wasm | --both]
 *     [--frames 4000] [--reps 7] [--check] [--output path]
 *
 * --still (E-698): the root parents keep one pose, so every frame composes the same children (each side's line says how
 *   many children the last frame marked for logic's capture).
 * --wasm: the kernel alone; --both: the JavaScript and the kernel in one process, their reps in turn (A B A B).
 * --check: the kernel and its arithmetic in JavaScript (tests/reference/childWalk.mjs walkInFloats) on two copies, every
 *   pose compared (1 f32 ulp allowed: Math.cos against musl's cos).
 */
import { readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchWalks, checkWalks } from './childComposeCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/childCompose.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const opts = {
    shape: args.shape ?? 'pairs',
    children: args.children ?? 4096,
    order: args.order ?? 'blocks',
    layout: args.layout ?? 'packed',
    turning: Boolean(args.turning),
    still: Boolean(args.still),
  };
  const bytes = readFileSync(KERNEL_URL);
  const label = `${opts.shape}, ${opts.children} children, ${opts.order}, ${opts.layout}, localRotation ${opts.turning ? 'turning' : 'fixed'}${opts.still ? ', parents still' : ''}`;
  if (args.check) {
    const r = await checkWalks(bytes, { ...opts, frames: args.frames ?? 200 });
    console.log(`${label}: ${r.entries} entries, worst ${r.worstUlp} f32 ulp${r.where ? ` (${r.where})` : ''}`);
    console.log(`checksum ${r.checksumJs} (JavaScript)  ${r.checksumWasm} (wasm)`);
    if (r.worstUlp > 1) process.exitCode = 1;
  } else {
    const sides = args.both ? ['js', 'wasm'] : [args.wasm ? 'wasm' : 'js'];
    const r = await benchWalks(bytes, { ...opts, frames: args.frames ?? 4000, reps: args.reps ?? 7, sides });
    for (const side of sides) {
      const s = r[side];
      console.log(`${label} (${side === 'wasm' ? 'wasm' : 'JavaScript'}): ${s.usPerFrame.toFixed(2)} us a frame, ${s.nsPerChild.toFixed(2)} ns a child  checksum ${s.checksum}  marked ${s.marked}`);
    }
    if (args.output) writeReport(args.output, { kernel: 'childCompose', ...r });
  }
}
