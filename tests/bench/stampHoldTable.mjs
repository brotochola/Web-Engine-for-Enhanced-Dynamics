// R-2819's table of the landed-drop blink, in one command: stampHoldProbe.mjs over the cases the register names, each in a
// process of its own (the probe loads a worker and resets the engine's statics, so one case a process), on whatever code
// the working tree holds. No browser: Node only, about a minute.
//
//   node tests/bench/stampHoldTable.mjs [--sample 8] [--frames 150] [--json]
//
// A row is: the drops in one tick, the particle worker's and the renderer's rates, the followed drops that blink (a frame
// after landing that shows neither the particle nor its stain), how long the worst one blinks, and how many frames a drop is
// drawn after it lands (the hold: 16 on today's main, 0 or 1 once the landing is stamped on the frame it lands).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROBE = fileURLToPath(new URL('./stampHoldProbe.mjs', import.meta.url));

/** The cases of R-2819 and the two the plan adds (the worker at 7.5 Hz, 500 000 drops at 30/30). Every = frames of 60 Hz. */
export const CASES = [
  { drops: 200000, workerEvery: 1, rendererEvery: 1 },
  { drops: 200000, workerEvery: 2, rendererEvery: 2 },
  { drops: 400000, workerEvery: 1, rendererEvery: 1 },
  { drops: 400000, workerEvery: 2, rendererEvery: 2 },
  { drops: 200000, workerEvery: 3, rendererEvery: 1 },
  { drops: 200000, workerEvery: 8, rendererEvery: 1 },
  { drops: 500000, workerEvery: 2, rendererEvery: 2 },
];

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};

const rows = [];
for (const c of CASES) {
  const args = [
    PROBE, '--json', '--drops', c.drops, '--worker-every', c.workerEvery, '--renderer-every', c.rendererEvery,
    '--sample', arg('sample', 8), '--frames', arg('frames', 150),
  ];
  const run = spawnSync(process.execPath, args.map(String), { encoding: 'utf8', maxBuffer: 1 << 26 });
  const line = (run.stdout ?? '').trim().split('\n').pop();
  let result;
  try {
    result = JSON.parse(line);
  } catch {
    console.error(`case ${JSON.stringify(c)} failed (exit ${run.status}):\n${run.stderr ?? ''}${run.stdout ?? ''}`);
    process.exitCode = 1;
    continue;
  }
  rows.push(result);
  if (!process.argv.includes('--json')) {
    const pct = (result.blinkedShare * 100).toFixed(result.blinkedShare > 0 && result.blinkedShare < 0.01 ? 2 : 1);
    console.log(
      `${String(result.drops).padStart(7)} drops  worker ${String(result.workerHz).padStart(4)} Hz  renderer ${String(result.rendererHz).padStart(2)} Hz`
        + `  blink ${String(result.blinked).padStart(6)} of ${String(result.followed).padStart(5)} (${pct.padStart(5)} %)`
        + `  worst ${String(result.blinkFramesMost).padStart(3)} frames  hold ${Number(result.holdFramesMean).toFixed(1)} frames`
        + `  never shown ${result.neverShown}  never hidden ${result.neverHidden}`,
    );
  }
}
if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
