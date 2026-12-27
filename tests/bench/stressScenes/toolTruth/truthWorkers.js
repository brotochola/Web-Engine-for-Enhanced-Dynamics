// Who does the known work: one entity on the logic worker, and a worker of the game's own that mostly waits.
import { troubleOnAWorker } from './knownTrouble.js';
import {
  boxesDoubles, callsBoth, makesObjects, readsAnyShape, spinsAtBoot, spinsOnTwoLines, spinsTwoMs, wakes, warms,
} from './knownWork.js';

const { CustomWorker, GameObject, SharedResource } = WEED;

/**
 * ticks[0]: the logic ticks so far. deopts[0]: the halves given to a copy of addsIntegers.js. tickedMs[0]: all that the ticks
 * took once the boot's own work was over, in ticked[0] ticks. waitedMs[0]: all that TruthWaiter waited, in waits[0] waits.
 */
export class TruthCounts extends SharedResource {}

/** Until when the boot's own work runs, ms from the first tick: half a second before the warm-up ends (?bootMs=). */
const BOOT_MS = Math.max(0, Number(WEED.params?.get('bootMs') ?? 5500));
const COPIES = 40;
const TICKS_A_COPY = 60;

async function importCopies(file, count) {
  const modules = await Promise.all(Array.from({ length: count }, (_, k) => import(`/tests/bench/stressScenes/toolTruth/${file}?copy=${k}`)));
  return modules.map((m) => m.add);
}

/**
 * ?leak=1: memory that nobody lets go, which soak.mjs must find: 60 buffers of 1 024 bytes a second and 4 shared ones of 4 096,
 * by the clock (a machine that draws half the frames leaks as much a minute).
 */
const LEAKS = WEED.params?.get('leak') === '1';
const leaked = [];
let leakedBuffers = 0;
let leakedShared = 0;

function leakUntil(seconds) {
  for (; leakedBuffers < seconds * 60; leakedBuffers++) leaked.push(new Uint8Array(1024));
  for (; leakedShared < seconds * 4; leakedShared++) leaked.push(new SharedArrayBuffer(4096));
}

let copies = null;
let asked = false;
let firstTickAt = NaN;
let ticks = 0;
let sink = 0;

export class TruthEntity extends GameObject {
  static components = [];

  static tickAll() {
    const now = performance.now();
    if (!asked) {
      asked = true;
      firstTickAt = now;
      importCopies('addsIntegers.js', COPIES).then((adds) => { copies = adds; });
    }
    sink += wakes() + spinsTwoMs() + spinsOnTwoLines() + callsBoth() + readsAnyShape();
    makesObjects();
    boxesDoubles(ticks);
    if (now - firstTickAt < BOOT_MS) sink += spinsAtBoot();
    if (copies !== null) giveAHalf();
    if (LEAKS) leakUntil((now - firstTickAt) / 1000);
    ticks++;
    TruthCounts.ticks[0] = ticks;
    if (now - firstTickAt >= BOOT_MS) {
      TruthCounts.tickedMs[0] += performance.now() - now;
      TruthCounts.ticked[0]++;
    }
  }
}

/** Every TICKS_A_COPY ticks, a half to a copy that V8 has compiled for integers. */
function giveAHalf() {
  const add = copies[((ticks / TICKS_A_COPY) | 0) % COPIES];
  sink += warms(add);
  if (ticks % TICKS_A_COPY === TICKS_A_COPY - 1) {
    sink += add(0.5, 1);
    TruthCounts.deopts[0]++;
  }
}

const WAIT_MS = 6;
/** ?workerMs=2000: this worker takes so much longer to be ready (loadWaterfall.mjs must name it). */
const LATE_MS = Number(WEED.params?.get('workerMs') ?? 0);
const parked = new Int32Array(new SharedArrayBuffer(4));

/** ?trouble=1: at this update. A worker that throws before it is ready stops the whole load, and rightly so. */
const TROUBLE_AT = WEED.params?.get('trouble') === '1' ? 10 : -1;
let updates = 0;

/** Waits 6 ms of every frame on a word nobody writes. Its deopts all come before the scene starts. */
export class TruthWaiter extends CustomWorker {
  async create() {
    if (LATE_MS > 0) await new Promise((resolve) => setTimeout(resolve, LATE_MS));
    for (const add of await importCopies('addsIntegersAtBoot.js', 6)) {
      for (let k = 0; k < 60; k++) sink += warms(add);
      // The compiler's thread is given time to finish before the half.
      await new Promise((resolve) => setTimeout(resolve, 20));
      sink += warms(add) + add(0.5, 1);
    }
  }

  update() {
    if (updates++ === TROUBLE_AT) troubleOnAWorker();
    const from = performance.now();
    Atomics.wait(parked, 0, 0, WAIT_MS);
    TruthCounts.waitedMs[0] += performance.now() - from;
    TruthCounts.waits[0]++;
  }
}
