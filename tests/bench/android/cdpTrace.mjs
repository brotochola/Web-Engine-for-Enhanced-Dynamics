/**
 * A Chrome trace over raw CDP (DX-ANDROID): V8's sampling profiler on every thread of the tab (the page, its workers,
 * Box2D's threads), streamed to a file one event a line, the layout tests/bench/cpuTraceLib.mjs reads. The phone has no
 * Playwright, so this is the phone's form of the desktop runner's --trace.
 */
import fs from 'node:fs';

export const CPU_CATEGORIES = ['__metadata', 'disabled-by-default-v8.cpu_profiler'];

/**
 * Start tracing on cdp's tab; events go to file as they come. Returns { stop }: stop() ends the trace, waits for its last
 * events and gives { events, ms }. Only the categories asked for are on (a trace config's included list disables the rest).
 */
export async function startTrace(cdp, file, categories = CPU_CATEGORIES) {
  const fd = fs.openSync(file, 'w');
  fs.writeSync(fd, '{"traceEvents":[\n');
  let events = 0;
  let complete = null;
  let closed = false;
  const done = new Promise((res) => { complete = res; });
  cdp.onEvent((msg) => {
    if (closed) return;
    if (msg.method === 'Tracing.dataCollected') {
      for (const ev of msg.params.value) fs.writeSync(fd, (events++ ? ',\n' : '') + JSON.stringify(ev));
    } else if (msg.method === 'Tracing.tracingComplete') complete();
  });
  const t0 = Date.now();
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents',
    traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: categories } });
  let stopped = null;
  const stop = () => stopped || (stopped = (async () => {
    try {
      await cdp.send('Tracing.end');
      await Promise.race([done, new Promise((res) => setTimeout(res, 60000))]);
    } finally {
      closed = true;
      fs.writeSync(fd, '\n]}\n');
      fs.closeSync(fd);
    }
    return { events, ms: Date.now() - t0 };
  })());
  return { stop };
}
