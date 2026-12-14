/**
 * DX-ANDROID: a system trace of the phone with Android's own Perfetto (no root): each thread's core and that core's clock,
 * the frames SurfaceFlinger shows and how late each was (frame timeline), and the battery's current and charge. The
 * config also asks for the GPU's clock and jobs (Adreno's kgsl events) and Chrome's own events. A user build refuses the
 * first without root (the Moto g84: they are in the trace's list of events it could not enable), and Chrome gives the
 * second only with its "Enable Perfetto system tracing" flag. Read the trace with perfettoRead.mjs. The trace is written on the phone and pulled to the PC: open it in
 * ui.perfetto.dev, or read it with trace_processor. An event the build does not allow is left out by Perfetto, not fatal.
 */
import fs from 'node:fs';

import { adb } from './adb.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHONE_CONFIG = '/data/local/tmp/weed-perfetto.pbtxt';
const PHONE_TRACE = '/data/misc/perfetto-traces/weed.pftrace';

const FTRACE_EVENTS = [
  'sched/sched_switch', 'sched/sched_waking', 'task/task_newtask', 'task/task_rename',
  'power/cpu_frequency', 'power/cpu_idle', 'power/gpu_frequency',
  'kgsl/kgsl_pwrlevel', 'kgsl/kgsl_gpubusy', 'kgsl/adreno_cmdbatch_queued', 'kgsl/adreno_cmdbatch_submitted',
  'kgsl/adreno_cmdbatch_retired', 'gpu_mem/gpu_mem_total', 'thermal/thermal_temperature',
];
/** Chrome's categories, where Chrome gives its events to the system tracer: frames, the GPU process, input. */
const CHROME_CATEGORIES = ['toplevel', 'benchmark', 'viz', 'gpu', 'cc', 'input', 'latencyInfo', 'v8.execute'];

/** Perfetto's text config for durationMs of tracing. */
export function perfettoConfig(durationMs) {
  const chrome = JSON.stringify({ record_mode: 'record-continuously', included_categories: CHROME_CATEGORIES });
  return [
    'buffers { size_kb: 98304 fill_policy: RING_BUFFER }',
    'buffers { size_kb: 8192 fill_policy: RING_BUFFER }',
    'data_sources { config { name: "linux.ftrace" target_buffer: 0 ftrace_config {',
    ...FTRACE_EVENTS.map((e) => `  ftrace_events: "${e}"`),
    '  atrace_categories: "gfx"', '  atrace_categories: "view"', '  atrace_categories: "input"',
    '  atrace_apps: "com.android.chrome"',
    '  compact_sched { enabled: true }', '  buffer_size_kb: 16384', '  drain_period_ms: 250',
    '} } }',
    'data_sources { config { name: "android.surfaceflinger.frametimeline" target_buffer: 0 } }',
    'data_sources { config { name: "linux.process_stats" target_buffer: 1 process_stats_config {',
    '  scan_all_processes_on_start: true proc_stats_poll_ms: 1000 } } }',
    'data_sources { config { name: "android.power" target_buffer: 1 android_power_config {',
    // Perfetto v34 (Android 14) knows no BATTERY_COUNTER_VOLTAGE: the current and the charge only.
    '  battery_poll_ms: 250 battery_counters: BATTERY_COUNTER_CURRENT battery_counters: BATTERY_COUNTER_CHARGE',
    '  battery_counters: BATTERY_COUNTER_CAPACITY_PERCENT collect_power_rails: true } } }',
    `data_sources { config { name: "org.chromium.trace_event" target_buffer: 0 chrome_config { trace_config: ${JSON.stringify(chrome)} } } }`,
    `data_sources { config { name: "track_event" target_buffer: 0 chrome_config { trace_config: ${JSON.stringify(chrome)} } } }`,
    `duration_ms: ${Math.round(durationMs)}`,
    'write_into_file: true',
    'file_write_period_ms: 1000',
  ].join('\n') + '\n';
}

/**
 * Start a trace of durationMs on the phone, to be pulled to file (a .pftrace; its config is kept beside it as .pbtxt).
 * Returns { pid, pull() }: pull waits for Perfetto to end, copies the trace to file, deletes it on the phone, and gives its
 * size in bytes.
 */
export function startSystemTrace(serial, durationMs, file) {
  const configFile = file.replace(/\.pftrace$/, '') + '.pbtxt';
  fs.writeFileSync(configFile, perfettoConfig(durationMs));
  adb(['push', configFile, PHONE_CONFIG], { serial });
  const out = adb(['shell', `rm -f ${PHONE_TRACE}; cat ${PHONE_CONFIG} | perfetto --background --txt -c - -o ${PHONE_TRACE}`],
    { serial });
  const pid = Number(out.trim().split(/\s+/).pop());
  if (!(pid > 0)) throw new Error(`perfetto did not start: ${out.slice(0, 300)}`);
  const pull = async () => {
    for (const t0 = Date.now(); Date.now() - t0 < durationMs + 60000;) {
      // `|| true`: adb fails on a non-zero exit, and kill -0 exits 1 once Perfetto has ended.
      if (!adb(['shell', `kill -0 ${pid} 2>/dev/null && echo running || true`], { serial }).includes('running')) break;
      await sleep(1000);
    }
    adb(['pull', PHONE_TRACE, file], { serial, timeoutMs: 120000 });
    adb(['shell', `rm -f ${PHONE_TRACE}`], { serial });
    return fs.statSync(file).size;
  };
  return { pid, pull };
}
