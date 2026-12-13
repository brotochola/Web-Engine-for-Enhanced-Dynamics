#!/usr/bin/env node
/**
 * Scenes in a row on the phone (DX-ANDROID, ANDROID_MEASURE_ALL_PLAN.md AND-1 and AND-2), each on the backends asked for,
 * with a gate on the phone's heat before every run and one sitting at a time (tests/results/PHONE.lock).
 *
 *   node tests/bench/android/phoneSweep.mjs --list all --backends webgl,webgpu --name health-2026-12-13
 *     [--warmup-ms 5000] [--duration-ms 5000] [--pause-ms 10000] [--only balls,boids] [--shot] [--bundle] [--resume]
 *
 * --list all: the 97 scenes measure:all can time (ALL_SCENE_PATHS, demos first); ci: sceneAb.mjs's nine.
 * Each run goes to tests/results/android/<name>/<scene>.<backend>.json, one line per run to the console and to
 * progress.log beside them (a window can tail it), and the table to summary.md at the end. --resume skips runs whose
 * JSON exists.
 *
 * The gate: a run starts at thermal status 0 with the battery under MAX_BATTERY_C; otherwise it waits (up to 10 min,
 * then runs and marks the row "hot").
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectPhone, phoneState, setTunnels } from './adb.mjs';
import { runOnPhone } from './phoneBench.mjs';
import { ALL_SCENE_PATHS, scenesOfBoth } from '../ci/sceneList.mjs';
import { SCENES as CI_SCENES } from '../ci/sceneAb.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LOCK = path.join(repoRoot, 'tests/results/PHONE.lock');
export const MAX_BATTERY_C = 36;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function heatOk(s) {
  return s.thermalStatus === 0 && s.batteryC < MAX_BATTERY_C;
}

/** One summary.md row from a run's record. */
export function summaryRow(scene, backend, record, hot) {
  const r = record.result;
  if (!r) return `| ${scene} | ${backend} | **failed** | | | | ${(record.error || '').replace(/\|/g, '/').slice(0, 160)} |`;
  const sec = r.measurementDurationMs / 1000;
  const own = (kind) => {
    const w = (r.workersByType?.[kind] || []).filter((x) => x.exact?.frames > 0);
    return w.length ? (w.reduce((s, x) => s + x.exact.stepMs - x.exact.waitMs, 0) / w.length).toFixed(2) : '';
  };
  const drawn = r.workersByType?.renderer?.[0]?.exact ? (r.workersByType.renderer[0].exact.frames / sec).toFixed(1) : '';
  const notes = [hot ? 'hot' : '', record.console.length ? `${record.console.length} console` : '',
    record.levels.some((l) => l && l[1] !== 'v') ? 'hidden' : ''].filter(Boolean).join(', ');
  return `| ${scene} | ${backend} | ok | ${drawn} | ${own('renderer')} | ${own('logic')} | ${notes} |`;
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[argv[i].slice(2)] = true;
    else { a[argv[i].slice(2)] = next; i++; }
  }
  return a;
}

async function waitForCool(serial, log) {
  const t0 = Date.now();
  let s = phoneState(serial);
  while (!heatOk(s) && Date.now() - t0 < 600000) {
    log(`  waiting: thermal ${s.thermalStatus}, battery ${s.batteryC} C`);
    await sleep(15000);
    s = phoneState(serial);
  }
  return { state: s, hot: !heatOk(s) };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const name = a.name || `sweep-${new Date().toISOString().slice(0, 10)}`;
  const outDir = path.join(repoRoot, 'tests/results/android', name);
  fs.mkdirSync(outDir, { recursive: true });
  const progress = path.join(outDir, 'progress.log');
  const log = (line) => { console.log(line); fs.appendFileSync(progress, line + '\n'); };

  const scenes = a.list === 'ci'
    ? CI_SCENES.map((s) => ({ key: s.key, path: s.path, exportName: s.exportName, query: s.query }))
    : scenesOfBoth(repoRoot, repoRoot, ALL_SCENE_PATHS);
  const only = a.only ? String(a.only).split(',') : null;
  const list = only ? scenes.filter((s) => only.some((o) => s.key.includes(o))) : scenes;
  const backends = String(a.backends || 'webgl,webgpu').split(',');
  const warmupMs = Number(a['warmup-ms'] || 5000);
  const durationMs = Number(a['duration-ms'] || 5000);
  const pauseMs = Number(a['pause-ms'] ?? 10000);

  try {
    fs.writeFileSync(LOCK, `${process.pid} ${new Date().toISOString()} ${name}\n`, { flag: 'wx' });
  } catch {
    throw new Error(`the phone is busy: ${LOCK} holds ${fs.readFileSync(LOCK, 'utf8').trim()}`);
  }
  try {
    const serial = connectPhone();
    setTunnels(serial);
    log(`# ${name}: ${list.length} scenes x ${backends.join(',')}, warm-up ${warmupMs} ms, window ${durationMs} ms (${new Date().toISOString()})`);
    const rows = [];
    for (const scene of list) {
      for (const backend of backends) {
        const output = path.join(outDir, `${scene.key}.${backend}.json`);
        if (a.resume && fs.existsSync(output)) {
          const rec = JSON.parse(fs.readFileSync(output, 'utf8'));
          rows.push(summaryRow(scene.key, backend, rec, false));
          continue;
        }
        const { state, hot } = await waitForCool(serial, log);
        let r;
        try {
          r = await runOnPhone({ serial, scene: scene.path, sceneExport: scene.exportName, query: scene.query, backend,
            warmupMs, durationMs, bundle: Boolean(a.bundle), shot: Boolean(a.shot), output });
        } catch (e) {
          // The phone itself went away (screen locked, Chrome closed, adb dropped): stop, --resume goes on from here.
          log(`STOPPED at ${scene.key} ${backend}: ${e.message}`);
          throw e;
        }
        rows.push(summaryRow(scene.key, backend, r.record, hot));
        const s = r.ok ? r.summary : null;
        log(`${scene.key.padEnd(34)} ${backend.padEnd(6)} ${r.ok ? `drawn ${s.drawnFps.toFixed(1).padStart(5)} fps` : `FAILED ${r.error.slice(0, 90)}`}` +
          `  battery ${state.batteryPct} % ${state.batteryC} C${hot ? ' HOT' : ''}${r.record.console.length ? `  console ${r.record.console.length}` : ''}`);
        await sleep(pauseMs);
      }
    }
    const header = '| Scene | Backend | Boot | Drawn fps | Renderer own ms | Logic own ms | Notes |\n| --- | --- | --- | --- | --- | --- | --- |';
    fs.writeFileSync(path.join(outDir, 'summary.md'), `# ${name}\n\n${header}\n${rows.join('\n')}\n`);
    log(`# done: ${path.join(outDir, 'summary.md')}`);
  } finally {
    fs.rmSync(LOCK, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
