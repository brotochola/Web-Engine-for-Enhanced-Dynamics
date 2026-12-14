// DX-ANDROID's phone tools without a phone: what they read from adb's output, the heat gate, and the run's summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseConnectService, parseConnectedSerial, parseState } from '../bench/android/adb.mjs';
import { summarize } from '../bench/android/phoneBench.mjs';
import { summarizeProfile, workerName } from '../bench/android/cdpProfiles.mjs';
import { pageKernels } from '../bench/android/phoneKernels.mjs';
import { parseTrace, summarizeTrace } from '../bench/android/perfettoRead.mjs';
import { heatOk, summaryRow } from '../bench/android/phoneSweep.mjs';

const STATE = [
  '  AC powered: false', '  USB powered: false', '  Wireless powered: false', '  level: 40', '  temperature: 322',
  'Thermal Status: 0', '  mWakefulness=Awake',
  '    topResumedActivity=ActivityRecord{b237e19 u0 com.android.chrome/com.google.android.apps.chrome.Main t8868}',
  'cpufreq 6 2208000', 'cpufreq 0 1804800', '    activeMode=45.00 Hz (90.00 Hz)',
].join('\n');

test('the phone state reads battery, heat, clocks and the app in front', () => {
  const s = parseState(STATE);
  assert.deepEqual(s, { batteryPct: 40, batteryC: 32.2, charging: false, thermalStatus: 0, awake: true,
    front: 'com.android.chrome', cpuMHz: [1805, 2208], renderHz: 45, panelHz: 90 });
  assert.equal(parseState(STATE.replace('AC powered: false', 'AC powered: true')).charging, true);
});

test('the heat gate opens at thermal status 0 under 39 C only', () => {
  assert.equal(heatOk({ thermalStatus: 0, batteryC: 32.2 }), true);
  assert.equal(heatOk({ thermalStatus: 1, batteryC: 32.2 }), false);
  assert.equal(heatOk({ thermalStatus: 0, batteryC: 36.6 }), true, 'a charging phone, idle');
  assert.equal(heatOk({ thermalStatus: 0, batteryC: 39 }), false);
  assert.equal(heatOk({ thermalStatus: NaN, batteryC: 30 }), false);
});

test('mdns and devices output give the phone, not the TV stick', () => {
  const mdns = 'List of discovered mdns services\nadb-ZT322QPTXJ-1fzuXY\t_adb-tls-connect._tcp\t192.168.1.3:42257\n' +
    'adb-FUSA2418010058\t_adb._tcp\t192.168.1.46:5555\n';
  assert.equal(parseConnectService(mdns), '192.168.1.3:42257');
  assert.equal(parseConnectService('List of discovered mdns services\nadb-X\t_adb._tcp\t192.168.1.46:5555\n'), null);
  assert.equal(parseConnectedSerial('List of devices attached\n192.168.1.3:42257\tdevice\nadb-Z._adb-tls-connect._tcp\tdevice\n'),
    '192.168.1.3:42257');
  assert.equal(parseConnectedSerial('List of devices attached\n192.168.1.3:42257\toffline\n'), null);
});

const RESULT = {
  measurementDurationMs: 10000,
  mainThread: { exact: { frames: 400 } },
  workersByType: {
    renderer: [{ exact: { frames: 90, stepMs: 9, waitMs: 1 } }],
    logic: [{ exact: { frames: 600, stepMs: 2, waitMs: 0.5 } }, { exact: { frames: 600, stepMs: 3, waitMs: 0.5 } }],
    spatial: [{ exact: { frames: 0, stepMs: 0, waitMs: 0 } }],
  },
};

test('a run sums up as drawn fps and each kind of worker\'s own time', () => {
  const s = summarize(RESULT);
  assert.equal(s.drawnFps, 9);
  assert.equal(s.mainFps, 40);
  assert.deepEqual(s.kinds.renderer, { ownMs: 8, fps: 9 });
  assert.deepEqual(s.kinds.logic, { ownMs: 2, fps: 60 });
  assert.equal(s.kinds.spatial, undefined); // ran no frame
});

test('a sweep row says failed with the error, or the numbers with its notes', () => {
  const ok = summaryRow('ballsScene', 'webgl', { result: RESULT, console: ['warning: x'], levels: [[0, 'v'], [0, 'h']] }, true);
  assert.equal(ok, '| ballsScene | webgl | ok | 9.0 | 8.00 | 2.00 | hot, 1 console, hidden |');
  const failed = summaryRow('carScene', 'webgpu', { result: null, error: 'boot | died', console: [], levels: [] }, false);
  assert.equal(failed, '| carScene | webgpu | **failed** | | | | boot / died |');
  // A scene written for one backend, run on the other, did not fail: it is not for that backend.
  const glsl = summaryRow('planetScene', 'webgpu', { result: null, console: [], levels: [],
    error: 'Error: WeedJS: Layer "water" look shader "planetWater" is GLSL (/demos/shaders/planetWater.frag), but renderer.backend is "webgpu".' }, false);
  assert.equal(glsl, '| planetScene | webgpu | n/a | | | | needs WebGL (a GLSL look shader) |');
  const compute = summaryRow('landingScene', 'webgl', { result: null, console: [], levels: [],
    error: 'Error: WeedJS: Layer "fire" uses a compute shader, which requires WebGPU. This scene has renderer.backend "webgl".' }, false);
  assert.equal(compute, '| landingScene | webgl | n/a | | | | needs WebGPU (a compute shader) |');
});

test('the kernel page gets the kernels that need no Node module it lacks', () => {
  const all = pageKernels(null);
  assert.ok(all.length > 50, `${all.length} kernels`);
  assert.ok(all.every((k) => k.startsWith('/tests/bench/') && k.endsWith('Microbench.mjs')));
  assert.ok(all.includes('/tests/bench/angularSweepMicrobench.mjs'), 'node:fs and the engine only');
  assert.ok(!all.includes('/tests/bench/cacheLineTransferMicrobench.mjs'), 'worker_threads');
  assert.deepEqual(pageKernels(['angularSweep']), ['/tests/bench/angularSweepMicrobench.mjs']);
});

test('a thread\'s profile sums up by function, idle left out, with the reasons V8 left functions unoptimized', () => {
  assert.equal(workerName('http://localhost:8002/src/workers/pixiWorker.js?v=3', ''), 'pixiWorker');
  assert.equal(workerName('blob:http://localhost:8000/1f2e', 'logic'), 'logic');
  const frame = (functionName, url, lineNumber) => ({ functionName, url, lineNumber });
  const p = summarizeProfile({ startTime: 0, endTime: 2e6, samples: [1, 2, 2, 3, 3, 3, 4, 4, 4, 4], nodes: [
    { id: 1, callFrame: frame('(idle)', '', -1), hitCount: 2 },
    { id: 2, callFrame: frame('step', 'http://localhost:8002/src/a.js', 9), hitCount: 2, deoptReason: 'Insufficient type feedback' },
    { id: 3, callFrame: frame('(garbage collector)', '', -1), hitCount: 2 },
    { id: 4, callFrame: frame('draw', 'http://localhost:8002/src/b.js', 19), hitCount: 4 },
  ] });
  assert.equal(p.busyPct, 80);
  assert.equal(p.spanMs, 2000);
  assert.equal(p.gcPct, 25);
  assert.deepEqual(p.self.map((x) => [x.fn, x.url, x.line, x.pct]), [['draw', '/src/b.js', 20, 50], ['step', '/src/a.js', 10, 25]]);
  assert.deepEqual(p.deopts.map((x) => [x.fn, x.deoptReason]), [['step', 'Insufficient type feedback']]);
});

test('the battery reads as watts drawn, and dumpsys as Chrome\'s processes by kind', async () => {
  const { parseChromeMemory, parsePower } = await import('../bench/android/phoneProbes.mjs');
  const p = parsePower('-371704\n3862181\n');
  assert.equal(p.mA, 371.704);
  assert.ok(Math.abs(p.watts - 1.4356) < 1e-3);
  assert.ok(parsePower('250000 4100000').watts < 0, 'a charger feeding it');
  const mem = parseChromeMemory([
    '** MEMINFO in pid 31208 [com.android.chrome] **', '           Java Heap:    11624   32680',
    '            Graphics:    49016   49020', '           TOTAL PSS:   299971   TOTAL RSS:   387232',
    '** MEMINFO in pid 31292 [com.android.chrome:privileged_process0] **', '            Graphics:   149016   49020',
    '         Native Heap:    23804   15288', '           TOTAL PSS:   199971',
    '** MEMINFO in pid 32028 [com.android.chrome:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:21] **',
    '           TOTAL PSS:   512000',
    '** MEMINFO in pid 999 [com.google.android.gms] **', '           TOTAL PSS:   1',
  ].join('\n'));
  assert.deepEqual(mem.map((m) => [m.kind, m.pid, m.pssKB]), [['browser', 31208, 299971], ['gpu', 31292, 199971],
    ['renderer', 32028, 512000]]);
  assert.equal(mem[1].graphicsKB, 149016);
  assert.equal(mem[0].javaKB, 11624);
});

// A protobuf writer for the synthetic trace: varint fields and length-delimited ones.
function varint(n) {
  const out = [];
  let v = BigInt(n);
  if (v < 0n) v += 1n << 64n;
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
}
const vf = (field, n) => [...varint(field * 8), ...varint(n)];
const lf = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
const sf = (field, text) => lf(field, [...Buffer.from(text)]);
const packedF = (field, list) => lf(field, list.flatMap(varint));

test('a Perfetto trace reads as threads on cores, clocks and the frames shown', () => {
  const ms = 1e6;
  const t0 = 1000 * ms;
  // CPU 6 (big): thread 11 runs 0-30 ms, idle 30-40; CPU 0 (small): thread 12 runs 0-10 ms, thread 11 10-40 (compact).
  // Trace.packet (1) > TracePacket.ftrace_events (1) > the bundle.
  const bigBundle = lf(1, lf(1, [...vf(1, 6), ...lf(2, [...vf(1, t0), ...lf(4, [...vf(6, 11), ...sf(5, 'w')])]),
    ...lf(2, [...vf(1, t0 + 30 * ms), ...lf(4, [...vf(6, 0)])]),
    ...lf(2, [...vf(1, t0 + 40 * ms), ...lf(4, [...vf(6, 0)])]),
    ...lf(2, [...vf(1, t0), ...lf(11, [...vf(1, 2208000), ...vf(2, 6)])]),
    ...lf(2, [...vf(1, t0 + 20 * ms), ...lf(11, [...vf(1, 1100000), ...vf(2, 6)])])]));
  const smallBundle = lf(1, lf(1, [...vf(1, 0), ...lf(4, [...packedF(1, [t0, 10 * ms, 30 * ms]), ...packedF(3, [12, 11, 0]),
    ...packedF(6, [0, 1, 2]), ...sf(5, 'a'), ...sf(5, 'b'), ...sf(5, 'swapper')])]));
  const tree = lf(1, lf(2, [...lf(1, [...vf(1, 10), ...sf(3, 'com.android.chrome:sandboxed_process0')]),
    ...lf(2, [...vf(1, 11), ...sf(2, 'DedicatedWorker'), ...vf(3, 10)])]));
  // Two display frames (tokens 1, 2) shown at 20 and 53 ms; Chrome's frames latched in them, one with no end of its own.
  const frame = (ts, ev) => lf(1, [...vf(8, ts), ...lf(76, ev)]);
  const noTime = (1n << 63n) + 5n; // SurfaceFlinger's INT64_MAX moved to the boot clock
  const frames = [
    frame(t0, lf(2, [...vf(1, 100), ...vf(2, 1), ...vf(4, 1)])), frame(t0 + 20 * ms, lf(5, vf(1, 100))),
    frame(t0 + 30 * ms, lf(2, [...vf(1, 101), ...vf(2, 2), ...vf(4, 2), ...vf(7, 64)])), frame(t0 + 53 * ms, lf(5, vf(1, 101))),
    frame(t0, lf(4, [...vf(1, 200), ...vf(3, 1), ...sf(5, 'chrome'), ...vf(6, 1)])),
    frame(t0 + 20 * ms, lf(5, vf(1, 200))),
    frame(t0 + 25 * ms, lf(4, [...vf(1, 201), ...vf(3, 2), ...sf(5, 'chrome'), ...vf(6, 2), ...vf(9, 64)])),
    frame(noTime, lf(5, vf(1, 201))), // no end of its own: the display frame's end stands in
  ];
  const buf = Buffer.from([...bigBundle, ...smallBundle, ...tree, ...frames].flat());
  const s = summarizeTrace(parseTrace(buf), { bigFrom: 6 });
  assert.equal(Math.round(s.spanS * 1000), 40);
  const w = s.threads.find((r) => r.tid === 11);
  assert.equal(w.name, 'DedicatedWorker');
  assert.equal(w.process, 'com.android.chrome:sandboxed_process0');
  assert.equal(Math.round(w.msPerS), 1500); // 30 ms on CPU 6 and 30 on CPU 0, in 40 ms
  assert.equal(Math.round(w.bigPct), 50);
  assert.deepEqual(s.cores.map((c) => [c.cpu, Math.round(c.busyPct)]), [[0, 100], [6, 75]]);
  const big = s.clocks.find((c) => c.cpu === 6);
  assert.equal(big.maxMHz, 2208);
  const chrome = s.frames.find((fr) => fr.layer === 'chrome');
  assert.deepEqual(chrome.present, { onTime: 1, late: 1 });
  assert.deepEqual(chrome.jank, { unspecified: 1, app: 1 });
  assert.equal(chrome.gapMs.p50, 33);
});
