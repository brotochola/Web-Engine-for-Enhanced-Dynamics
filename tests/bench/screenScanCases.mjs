/**
 * WS-5: the screen pass's bench cases (onScreenEnter / onScreenExit), browser-safe: screenScanMicrobench.mjs runs them
 * in Node, chrome/screenScan.mjs in Chrome (chromeKernel.mjs). N listeners of one type standing in a world `1 / view`
 * views large, in a shared wasm memory as the engine block holds them (Transform, its pose, the seen bytes); the camera
 * pans `pan` px a frame along an ellipse through the world (a frame's move is not timed), then the pass (timed):
 *   js      the logic worker's loop as it is without the kernel (logicWorker.js _runScreenTypes, checkScreenVisibility)
 *   simd    the scan kernel (wasm/screenScan.c) finds each listener that crossed and whether it is on screen,
 *           _tellScreenChange tells it (logicWorker.js _scanScreenList, its back-off where a chunk tells more than half
 *           its ids)
 * view: the share of the world in view (0.1: about a tenth of the listeners on screen). pan: px a frame (32: 1 920 px/s at
 * 60 frames a second, the owner scene's). jump: the camera leaps every frame, 'halves' between the world's left and right
 * halves (view 0.5: about 45 % of the listeners cross a frame, by the back-off's bar), 'away' between the world's
 * centre and far outside it (view 1: every listener crosses, every frame). gaps: the share of the pool not alive (the type's sorted list has
 * holes: no runs of four ids). cold: a 32 MB sweep between the move and the pass (the columns out of cache, as the logic
 * worker finds them after its ticks). The hooks are the static form and count; the checksum is the seen bytes and the
 * counts after the run: every side's must be equal.
 */
import { mulberry32 } from './benchMath.js';
import { Transform } from '../../src/components/transform.js';
import { Camera } from '../../src/core/camera.js';
import { logicScanBytes, SCAN_CHUNK } from '../../src/core/logicScanLayout.js';
import { screenScanKernelOf, writeScreenScanTable } from '../../src/core/screenScanClient.js';

const CANVAS_W = 1920;
const CANVAS_H = 1080;

/** The listeners in a fresh shared memory: n slots, `gaps` of them not alive; the type's list (sorted, as the engine's). */
function world(n, view, gaps, seed) {
  const transformBytes = Transform.getBufferSize(n);
  const total = transformBytes + n * 9 + logicScanBytes(1) + 64 * 16;
  const pages = Math.ceil(total / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let at = 64;
  const place = (bytes) => {
    const byte = at;
    at = (at + bytes + 63) & ~63;
    return byte;
  };
  Transform.initializeArrays(memory.buffer, n, place(transformBytes));
  Transform.x = new Float32Array(memory.buffer, place(n * 4), n);
  Transform.y = new Float32Array(memory.buffer, place(n * 4), n);
  const seen = new Uint8Array(memory.buffer, place(n), n);
  const scanByte = place(logicScanBytes(1));
  const worldW = CANVAS_W / Math.sqrt(view);
  const worldH = CANVAS_H / Math.sqrt(view);
  const rand = mulberry32(seed);
  const alive = [];
  for (let i = 0; i < n; i++) {
    Transform.x[i] = rand() * worldW;
    Transform.y[i] = rand() * worldH;
    Transform.entityType[i] = 1;
    Transform.active[i] = rand() < gaps ? 0 : 1;
    if (Transform.active[i]) alive.push(i);
  }
  const list = new Uint32Array(alive.length + 1);
  list[0] = alive.length;
  list.set(alive, 1);
  const camera = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  camera[Camera.IDX_ZOOM] = 1;
  Camera.initialize(camera, CANVAS_W, CANVAS_H);
  return { memory, scanByte, seen, list, worldW, worldH };
}

/** Frame f's camera: along an ellipse `pan` px a frame, or a leap (`jump`: 'halves', 'away'). */
function moveCamera(w, f, pan, jump) {
  if (jump === 'halves') {
    Camera.centerOn(f & 1 ? w.worldW * 0.75 : w.worldW * 0.25, w.worldH / 2);
    return;
  }
  if (jump === 'away') {
    Camera.centerOn(f & 1 ? w.worldW / 2 : 1e6, w.worldH / 2);
    return;
  }
  const rx = Math.max(0, (w.worldW - CANVAS_W) / 2);
  const ry = Math.max(0, (w.worldH - CANVAS_H) / 2);
  const lap = 2 * Math.PI * Math.sqrt((rx * rx + ry * ry) / 2) || 1;
  const a = ((f * pan) / lap) * 2 * Math.PI;
  Camera.centerOn(w.worldW / 2 + rx * Math.cos(a), w.worldH / 2 + ry * Math.sin(a));
}

/** The hooks heard: [entered, exited]. */
const HEARD = new Float64Array(2);
class Listener {
  static onScreenEnter() {
    HEARD[0]++;
  }

  static onScreenExit() {
    HEARD[1]++;
  }
}
const ENTER = [null, Listener.onScreenEnter];
const EXIT = [null, Listener.onScreenExit];
const CLASSES = [null, Listener];

/** logicWorker.js _tellScreenChange (the static form). */
function tellScreenChange(seen, entityIndex, currentlyVisible) {
  const wasVisible = seen[entityIndex];
  if (currentlyVisible !== wasVisible && Atomics.compareExchange(seen, entityIndex, wasVisible, currentlyVisible) === wasVisible) {
    const type = Transform.entityType[entityIndex];
    const onScreen = (currentlyVisible === 1 ? ENTER : EXIT)[type];
    onScreen.call(CLASSES[type], entityIndex);
  }
}

/** logicWorker.js checkScreenVisibility (the static form, from the screen pass: obj null). */
function checkScreenVisibility(seen, entityIndex) {
  if (Transform.active[entityIndex] !== 1) return;
  const currentlyVisible = Camera.isOnScreen(Transform.x[entityIndex], Transform.y[entityIndex]) ? 1 : 0;
  const wasVisible = seen[entityIndex];
  if (currentlyVisible !== wasVisible && Atomics.compareExchange(seen, entityIndex, wasVisible, currentlyVisible) === wasVisible) {
    const type = Transform.entityType[entityIndex];
    const onScreen = (currentlyVisible === 1 ? ENTER : EXIT)[type];
    onScreen.call(CLASSES[type], entityIndex);
  }
}

/** logicWorker.js _screenListLoop: ids from..to of the list, the entities visited. */
function loopPass(seen, list, from, to) {
  const transformActive = Transform.active;
  let visited = 0;
  let idx = from;
  for (;;) {
    try {
      for (; idx < to; idx++) {
        const e = list[1 + idx];
        if (transformActive[e] === 0) continue;
        checkScreenVisibility(seen, e);
        visited++;
      }
      break;
    } catch {
      idx++;
    }
  }
  return visited;
}

/** logicWorker.js _runScreenTypes, one type, one worker, without the kernel: the entities visited. */
function jsPass(seen, list) {
  return loopPass(seen, list, 0, Math.min(list[0], list.length - 1));
}

/** The type's list version (GameObject.typeListVersions): nothing changes it here. */
const VERSIONS = new Int32Array(2);

/** logicWorker.js _scanScreenList, its back-off in `type` (scanSkip, scanWait). */
function scanPass(k, table, seen, list, type) {
  const to = Math.min(list[0], list.length - 1);
  const chunk = k.ids;
  const words = k.table;
  const visitedWord = k.visited;
  const onWord = k.on;
  const versions = VERSIONS;
  const entityType = 1;
  let visited = 0;
  let pos = 0;
  while (pos < to) {
    const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
    if (type.scanSkip > 0) {
      type.scanSkip--;
      visited += loopPass(seen, list, pos, end);
      pos = end;
      continue;
    }
    const n = end - pos;
    chunk.set(list.subarray(1 + pos, 1 + end));
    let version = versions[entityType];
    let at = 0;
    let told = 0;
    for (;;) {
      const view = Camera._drawnView();
      if (view.rotation) return visited + loopPass(seen, list, pos + at, to);
      const hit = k.scan(table, at, n, view.zoom, view.x, view.y, Camera._canvasWidth, Camera._canvasHeight);
      visited += words[visitedWord];
      if (hit >= n) break;
      told++;
      try {
        tellScreenChange(seen, chunk[hit], words[onWord]);
      } catch {
        visited--;
      }
      at = hit + 1;
      if (versions[entityType] !== version) {
        chunk.set(list.subarray(1 + pos + at, 1 + end), at);
        version = versions[entityType];
      }
    }
    if (told * 2 > n) {
      type.scanSkip = type.scanWait;
      type.scanWait = type.scanWait < 32 ? type.scanWait * 2 : 32;
    } else {
      type.scanWait = 1;
    }
    pos = end;
  }
  return visited;
}

const EVICT = new Int32Array((32 << 20) >> 2);
function evict() {
  for (let i = 0; i < EVICT.length; i += 16) EVICT[i] += 1;
}

function checksum(seen, n) {
  let h = 0x811c9dc5;
  for (let i = 0; i < n; i++) h = Math.imul(h ^ seen[i], 0x01000193);
  h = Math.imul(h ^ HEARD[0], 0x01000193);
  return Math.imul(h ^ HEARD[1], 0x01000193) >>> 0;
}

/**
 * One case: per side, the median ms a frame of the pass over `reps` reps of `frames` frames (after two warm-up reps),
 * ns a listener, the hooks a frame, and the checksum.
 */
export async function benchScreen(wasmBytes, {
  n = 200000, view = 0.1, pan = 32, jump = '', gaps = 0, cold = true, frames = 60, reps = 7,
  sides = ['js', 'simd'], seed = 0x5c5e,
} = {}) {
  const module = wasmBytes ? await WebAssembly.compile(wasmBytes) : null;
  const result = { n, view, pan, jump, gaps, cold, frames, reps };
  for (const side of sides) {
    const w = world(n, view, gaps, seed);
    HEARD.fill(0);
    let pass;
    if (side === 'js') {
      pass = () => jsPass(w.seen, w.list);
    } else if (side === 'simd' && module) {
      const instance = await WebAssembly.instantiate(module, { env: { memory: w.memory } });
      const k = screenScanKernelOf(instance.exports, w.memory, { logicScanByte: w.scanByte, entities: n }, 0);
      const table = writeScreenScanTable(k, Transform.active, Transform.x, Transform.y, w.seen);
      if (table < 0) throw new Error('screenScanCases: a column outside the memory');
      const type = { scanSkip: 0, scanWait: 1 };
      pass = () => scanPass(k, table, w.seen, w.list, type);
    } else {
      throw new Error(`screenScanCases: no side ${side}${module ? '' : ' (no kernel)'}`);
    }
    let visited = 0;
    const perRep = [];
    for (let r = 0; r < reps + 2; r++) {
      let ms = 0;
      for (let f = 0; f < frames; f++) {
        moveCamera(w, r * frames + f, pan, jump);
        if (cold) evict();
        const t0 = performance.now();
        visited = pass();
        ms += performance.now() - t0;
      }
      if (r >= 2) perRep.push(ms / frames);
    }
    const sorted = perRep.slice().sort((a, b) => a - b);
    const ms = sorted[reps >> 1];
    result[side] = {
      msPerFrame: ms, nsPerEntity: (ms * 1e6) / n, min: sorted[0], max: sorted[reps - 1], visited,
      hooksPerFrame: (HEARD[0] + HEARD[1]) / ((reps + 2) * frames), checksum: checksum(w.seen, n),
    };
  }
  const sums = sides.map((s) => result[s].checksum);
  result.same = sums.every((c) => c === sums[0]);
  return result;
}

/**
 * The plan's cases: the owner scene's (200 000, a tenth in view, panning: the main one), with holes, 45 % crossing a
 * frame, every listener crossing, 800 000.
 */
export const SCREEN_CASES = [
  { n: 200000, view: 0.1, pan: 32 },
  { n: 200000, view: 0.1, pan: 32, gaps: 0.3 },
  { n: 200000, view: 0.5, jump: 'halves' },
  { n: 200000, view: 1, jump: 'away' },
  { n: 800000, view: 0.1, pan: 32 },
];
