/**
 * V8's sampling profiler over raw CDP (DX-ANDROID), on the page and on each worker the run attached: each thread's own
 * profile, the worker named by its script, and each function's deoptReason (why V8 did not optimize it, or threw its
 * optimized code away), which the phone's Chrome gives without a command-line flag. The profiles are DevTools'
 * .cpuprofile files; the summary weighs each function by its samples.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Start the profiler on the page (sessionId undefined) and on each worker session; intervalUs between samples. A worker
 * that has ended by then (one that only lives while the scene loads) is left out; returns the targets that started.
 */
export async function startProfiles(cdp, workers, intervalUs = 500) {
  const targets = [{ sessionId: undefined, name: 'page' }, ...workers];
  const started = await Promise.all(targets.map(async (t) => {
    try {
      await cdp.send('Profiler.enable', {}, t.sessionId);
      await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs }, t.sessionId);
      await cdp.send('Profiler.start', {}, t.sessionId);
      return t;
    } catch {
      return null;
    }
  }));
  return started.filter(Boolean);
}

/** Stop them; each target's profile, or its error. */
export async function stopProfiles(cdp, targets) {
  return Promise.all(targets.map(async (t) => {
    try {
      const { profile } = await cdp.send('Profiler.stop', {}, t.sessionId);
      return { name: t.name, profile };
    } catch (e) {
      return { name: t.name, error: e.message };
    }
  }));
}

/** A worker's name from its script's URL (a blob's: the target's title, or 'worker'). */
export function workerName(url, title) {
  const m = String(url || '').match(/\/([^/?#]+?)(?:\.m?js)?(?:[?#].*)?$/);
  return url && !url.startsWith('blob:') && m ? m[1] : (title || 'worker');
}

const PSEUDO = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);

/**
 * One profile in short: its samples and busy share, the functions with the most samples of their own, and every function
 * with a deoptReason that has samples (the share of busy samples spent in it).
 */
export function summarizeProfile(profile, top = 15) {
  const total = profile.samples?.length || profile.nodes.reduce((s, n) => s + (n.hitCount || 0), 0);
  const byFn = new Map();
  let idle = 0;
  for (const n of profile.nodes) {
    const hits = n.hitCount || 0;
    const name = n.callFrame.functionName || '(anonymous)';
    if (name === '(idle)') { idle += hits; continue; }
    const url = String(n.callFrame.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '');
    const key = `${name} ${url}:${n.callFrame.lineNumber + 1}`;
    let f = byFn.get(key);
    if (!f) byFn.set(key, (f = { fn: name, url, line: n.callFrame.lineNumber + 1, hits: 0, deoptReason: '' }));
    f.hits += hits;
    if (n.deoptReason) f.deoptReason = n.deoptReason;
  }
  const busy = Math.max(1, total - idle);
  const share = (f) => ({ ...f, pct: (100 * f.hits) / busy });
  const fns = [...byFn.values()].sort((a, b) => b.hits - a.hits);
  return {
    samples: total,
    busyPct: total > 0 ? (100 * (total - idle)) / total : 0,
    spanMs: (profile.endTime - profile.startTime) / 1000,
    self: fns.filter((f) => !PSEUDO.has(f.fn)).slice(0, top).map(share),
    gcPct: (100 * (byFn.get('(garbage collector) :0')?.hits || 0)) / busy,
    deopts: fns.filter((f) => f.deoptReason && f.hits > 0 && !PSEUDO.has(f.fn)).map(share),
  };
}

/** Write each profile as dir/NN-name.cpuprofile; returns { name: summary } (the same name twice gets a number). */
export function writeProfiles(results, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  results.forEach((r, i) => {
    let name = r.name;
    for (let k = 2; out[name]; k++) name = `${r.name}-${k}`;
    if (r.error) { out[name] = { error: r.error }; return; }
    fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}-${name}.cpuprofile`), JSON.stringify(r.profile));
    out[name] = summarizeProfile(r.profile);
  });
  return out;
}
