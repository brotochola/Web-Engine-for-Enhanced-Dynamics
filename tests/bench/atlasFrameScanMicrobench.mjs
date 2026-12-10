/**
 * Kernel: the atlas's frame scan (wasm/atlasFrameScan.c through src/core/atlas/frameScan.js scanFrames, the shipped
 * client: the sheet's copy into the kernel's memory is in the time) on one character's sheet of 64 px frames. One op = one
 * sheet. Checksum: FNV-1a over every frame's trim, kinds, solid texels, largest solid rectangle and hash.
 *
 *   node tests/bench/atlasFrameScanMicrobench.mjs [--rows 54] [--js] [--reps 5] [--output path]
 *
 * --js: the JavaScript the kernel replaced (tests/reference/frameScan.mjs). In Chrome: chrome/atlasKernels.mjs.
 */
import '../helpers/atlasKernels.mjs';
import { characterSheet } from './atlasKernelCases.mjs';
import { checksumInts, isCli, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';
import { scanFrames } from '../../src/core/atlas/frameScan.js';
import { scanFramesReference } from '../reference/frameScan.mjs';

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const { pixels, frames } = characterSheet(args.rows ?? 54);
  const scan = args.js ? scanFramesReference : scanFrames;
  let last = null;
  const result = timeIt(`frame scan (${frames.length} frames${args.js ? ', JavaScript' : ''})`, () => {
    last = scan(pixels, frames, 0);
  }, { reps: args.reps ?? 5, warmup: args.warmup ?? 3 });
  const checksum = checksumInts(Int32Array.from(last.flatMap((s) => [
    s.trim?.x ?? -1, s.trim?.y ?? -1, s.trim?.width ?? -1, s.trim?.height ?? -1, s.kinds, s.solidTexels, ...(s.solidRect ?? []), s.hash | 0,
  ])));
  console.log(`checksum ${checksum}  ${result.ms.toFixed(2)} ms a sheet`);
  if (args.output) writeReport(args.output, { kernel: 'atlasFrameScan', frames: frames.length, msPerSheet: result.ms, sheetsPerSec: result.opsPerSec, checksum });
}
