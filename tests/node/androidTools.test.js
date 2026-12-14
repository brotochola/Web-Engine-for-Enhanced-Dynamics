// DX-ANDROID's phone tools without a phone: what they read from adb's output, the heat gate, and the run's summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseConnectService, parseConnectedSerial, parseState } from '../bench/android/adb.mjs';
import { summarize } from '../bench/android/phoneBench.mjs';
import { pageKernels } from '../bench/android/phoneKernels.mjs';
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
