/**
 * The processor's clock beside a scene run, on Windows: a laptop at its thermal limit runs a whole window at half its
 * base clock and every worker looks slower (the ASUS on 2026-12-20 from 22:30: 97 °C within 4 s of load, 55 % of base,
 * Predator's crowd 0.75 failing on two revisions that held it at 20:43; R-3044). `startCpuClock()` starts
 * cpuClockSampler.ps1 (one sample a second: clock as % of base, the hottest ACPI thermal zone); `stop()` ends it and
 * returns the samples. Elsewhere, and where the counters are missing (a virtual machine), there are no samples.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cpuClockSampler.ps1');

/** A run whose clock averaged under this % of base was slowed by heat or power, not by the code. */
export const THROTTLED_BELOW_PCT = 70;

/**
 * Start sampling. `stop()` resolves to the samples (`{ t, clockPct, tempC }`, t in Unix ms), empty when nothing sampled.
 * @param {{ intervalMs?: number, platform?: string }} [opts]
 * @returns {{ stop: () => Promise<{ t: number, clockPct: number, tempC: number }[]> }}
 */
export function startCpuClock({ intervalMs = 1000, platform = process.platform } = {}) {
  if (platform !== 'win32') return { stop: async () => [] };
  let text = '';
  let child;
  try {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SAMPLER, '-IntervalMs', String(intervalMs)],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
  } catch {
    return { stop: async () => [] };
  }
  const closed = new Promise((resolve) => {
    child.on('close', resolve);
    child.on('error', resolve);
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (s) => {
    text += s;
  });
  return {
    // The run blocks the event loop (execFileSync), so the samples wait in the pipe: kill, then read to the end.
    async stop() {
      child.kill();
      await closed;
      return parseCpuClock(text);
    },
  };
}

/** The sampler's lines ("<unix ms> <clock %> <deg C or NaN>") as samples; a line that does not parse is dropped. Pure. */
export function parseCpuClock(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const [t, c, d] = line.trim().split(/\s+/);
    const sample = { t: Number(t), clockPct: Number(c), tempC: d === undefined ? NaN : Number(d) };
    if (Number.isFinite(sample.t) && Number.isFinite(sample.clockPct)) out.push(sample);
  }
  return out;
}

/**
 * The clock over a run's last `windowMs` before `endMs` (its measured window, about: the samples carry no phase):
 * mean and lowest clock in % of base, hottest zone in °C, and whether the mean is under THROTTLED_BELOW_PCT.
 * Null when no sample falls in the window. Pure.
 * @param {{ t: number, clockPct: number, tempC: number }[]} samples
 * @param {{ endMs: number, windowMs: number }} window
 */
export function summarizeCpuClock(samples, { endMs, windowMs }) {
  const from = endMs - windowMs;
  let n = 0;
  let sum = 0;
  let min = Infinity;
  let hot = -Infinity;
  for (const s of samples) {
    if (s.t < from || s.t > endMs) continue;
    n++;
    sum += s.clockPct;
    if (s.clockPct < min) min = s.clockPct;
    if (s.tempC > hot) hot = s.tempC;
  }
  if (n === 0) return null;
  const meanPct = Math.round((sum / n) * 10) / 10;
  return {
    samples: n,
    meanPct,
    minPct: Math.round(min * 10) / 10,
    maxTempC: Number.isFinite(hot) ? Math.round(hot) : null,
    throttled: meanPct < THROTTLED_BELOW_PCT,
  };
}

/** "clock 55 % of base (low 48), 97 °C, THROTTLED" for a run's line; '' without a summary. Pure. */
export function describeCpuClock(c) {
  if (!c) return '';
  let s = `clock ${Math.round(c.meanPct)} % of base (low ${Math.round(c.minPct)})`;
  if (c.maxTempC != null) s += `, ${c.maxTempC} °C`;
  if (c.throttled) s += ', THROTTLED';
  return s;
}
