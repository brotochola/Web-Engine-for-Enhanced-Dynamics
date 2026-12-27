#!/usr/bin/env node
/**
 * Do the tracing tools tell the truth? Each pass of profileSceneSweep.mjs runs on toolTruthScene.js, whose costs are known
 * beforehand (stressScenes/toolTruth/knownWork.js), and what it says is held against what the scene did. A tool that reads
 * V8's logs or a trace breaks in silence when Chrome changes their format, or the engine gains a worker the tool never heard
 * of: run this after a new Chrome, and after a change to a tool.
 *
 *   node tests/bench/toolTruthCheck.mjs [--pass cpu,deopt,code,heap,turbo,phase,soak,load,warnings,d8,node] [--out tests/results/tool-truth]
 *     [--headless] [--warmup-ms 8000] [--duration-ms 8000] [--keep-traces] [--read-only] [--output result.json]
 *
 * --out: beside --output when only that is given. --headless: Chromium without a window, nothing drawn (a machine without a
 * screen or a GPU). --keep-traces: the traces and V8's logs stay in --out. --read-only: the passes that are in --out already,
 * read again. Exits with 1 when an answer is wrong.
 * Seven are no pass of the sweep: turbo, TurboFan's own trace of the scene (summarizeTurboSites.mjs); phase, which worker ends the
 * frame (runFramePhase.mjs; it needs a screen, as warnings does); soak, the scene with two leaks in it (soak.mjs); load, its start
 * with a page and a worker that take longer (loadWaterfall.mjs); warnings, five things that go wrong (demoWarnings.mjs); d8, the
 * machine code of stressScenes/toolTruth/knownCode.mjs, as d8/runD8.mjs summarizes it; node, the garbage of knownGarbage.mjs
 * (heapSampleNode.mjs).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { repoRoot } from './measureLib.mjs';
import { boxedAtTheCall, DOUBLES, OBJECTS } from './stressScenes/toolTruth/knownWork.js';

const SCENE = 'toolTruthScene';
const CODE = 'tests/bench/stressScenes/toolTruth/knownCode.mjs';
const GARBAGE = 'tests/bench/stressScenes/toolTruth/knownGarbage.mjs';
const WORK = '/tests/bench/stressScenes/toolTruth/knownWork.js';
const KNOWN_CODE = ['onlyAdds', 'checksOverflow', 'callsInLoop', 'readsManyShapes', 'allocatesInLoop', 'asksMap', 'loopsOnce'];
const PASSES = ['cpu', 'deopt', 'code', 'heap', 'turbo', 'phase', 'soak', 'load', 'warnings', 'd8', 'node'];
/** Those that want a window. */
const HEADED = ['phase', 'warnings'];
/** Chrome's sizes, pointers compressed to 4 bytes. */
const OBJECT_BYTES = 28;
const DOUBLE_BYTES = 12;
/** What knownGarbage.mjs makes, and Node's sizes: pointers of 8 bytes. */
const NODE_GARBAGE = { objects: 2_000_000, objectBytes: 56, doubles: 4_000_000, doubleBytes: 16 };
const TICKS_A_DEOPT = 60;

/** One question: what was asked, the truth, what the tool said, and how far it may be. */
const near = (asked, truth, said, within, unit = '') => ({
  asked, truth: `${+truth.toFixed(3)}${unit}`, said: said == null ? 'nothing' : `${+said.toFixed(3)}${unit}`,
  ok: said != null && Math.abs(said - truth) <= within,
});
const yes = (asked, truth, said, ok) => ({ asked, truth: String(truth), said: String(said), ok: Boolean(ok) });

const lineOf = (file, text) => fs.readFileSync(path.join(repoRoot, file), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;
const workOf = (stress, id) => stress.workers.find((w) => w.id === id)?.exact ?? null;
const msAFrame = (thread, name, frames) => (thread?.self.find((f) => f.key.startsWith(`${name} `))?.ms ?? 0) / frames;
const KINDS = ['custom', 'lighting', 'logic', 'main', 'misc', 'pixi', 'preRender', 'spatial'];
/** The misc worker has 6 µs a frame here: the CPU profile may never have looked at it while it worked. */
const SAMPLED_KINDS = KINDS.filter((k) => k !== 'misc');
/** How far a function's self time may be: V8 looks every half millisecond on Windows, so 2 ms are three looks or four. */
const SELF_ERROR = 0.12;
/** What a thread loses at the start of its frame, ms (knownWork.js, wakes). */
const WAKE_ERROR_MS = 0.3;
/** How far a sum of thousands of samples may be: the bytes a function makes. */
const SAMPLED_ERROR = 0.05;
/** A leak's rate over 12 s of play. */
const LEAK_ERROR = 0.05;
/** The heap's classes that V8 makes for itself: compiled code and what hangs from it, still growing in so short a soak. */
const V8S_OWN = /^\(|^native system \//;
/**
 * What the scene's load is given to do, ms: the page in create(), and the game's own worker before it is ready (the renderer
 * takes a second by itself, linking its programs for a new profile).
 */
const CREATE_MS = 2000;
const WORKER_MS = 2000;
/** Of Linux on ARM V8 publishes the release build alone, which shows no machine code (d8/runD8.mjs). */
const NO_D8 = process.platform === 'linux' && process.arch === 'arm64' && !process.env.WEED_D8_DEBUG;

export function cpuRows(stress, cpu) {
  const logic = cpu.threads.find((t) => t.kind === 'logic');
  const exact = workOf(stress, 'logic0');
  const windowMs = stress.measurementDurationMs;
  // The frames of the thread's own window, at the window's frame rate.
  const frames = logic ? (exact.frames * logic.windowMs) / windowMs : 1;
  const hot = cpu.threads.flatMap((t) => t.hotLines).find((h) => h.fn.startsWith('spinsOnTwoLines '));
  const waiter = cpu.threads.find((t) => t.kind === 'custom');
  const waited = (stress.metadata.sceneProbe.waitMs * exact.frames) / (windowMs / 1000);
  const mains = cpu.threads.filter((t) => t.kind === 'main').length;
  return [
    yes('the kinds of the threads', SAMPLED_KINDS.join(' '), [...new Set(cpu.threads.map((t) => t.kind))].filter((k) => k !== 'other').sort().join(' '),
      SAMPLED_KINDS.every((k) => cpu.threads.some((t) => t.kind === k))),
    yes('threads called main (the browser\'s own pages have theirs)', 1, mains, mains === 1),
    near('the window', windowMs, logic?.windowMs, windowMs * 0.02, ' ms'),
    near('spinsTwoMs, self ms a frame', 2, msAFrame(logic, 'spinsTwoMs', frames), 2 * SELF_ERROR),
    near('spinsOnTwoLines, self ms a frame', 1.5, msAFrame(logic, 'spinsOnTwoLines', frames), 1.5 * SELF_ERROR),
    near('all of logic\'s work, ms a frame, against its STEP_MS', exact.stepMs, (logic?.busyMs + logic?.waitMsPerS * (logic?.windowMs / 1000)) / frames, WAKE_ERROR_MS),
    near('its first loop\'s line, share', 66.7, hot?.lines[0]?.pctOfFn, 5, ' %'),
    near('spinsAtBoot, which stops before the window: ms', 0, msAFrame(logic, 'spinsAtBoot', 1), 0.5),
    near('logic\'s STEP_MS less WAIT_MS against the tick\'s own clock', stress.metadata.sceneProbe.tickMs, exact.workMs, 0.35, ' ms'),
    near('a worker that only waits: ms a second it waits', waited, waiter?.waitMsPerS, waited * SELF_ERROR),
    yes('a worker that only waits: busy ms a second', 'under 60', waiter?.busyMsPerS.toFixed(0), waiter && waiter.busyMsPerS < 60),
  ];
}

export function deoptRowsOf(stress, deopt) {
  const count = (rows, file) => rows.filter(([pair]) => pair.includes(`/${file}:`)).reduce((n, [, c]) => n + c, 0);
  const steady = Object.entries(deopt.steadyByPair);
  const all = Object.entries(deopt.deoptByPair);
  const line = lineOf(WORK, 'sum += o.x;');
  const mega = Object.keys(deopt.megaIc).filter((k) => k.includes('readsAnyShape'));
  const inWindow = workOf(stress, 'logic0').frames / TICKS_A_DEOPT;
  return [
    near('one deopt every 60 frames: in the window', inWindow, count(steady, 'addsIntegers.js'), 1),
    yes('where', '/tests/bench/stressScenes/toolTruth/addsIntegers.js:4', steady.find(([p]) => p.includes('/addsIntegers.js:'))?.[0],
      steady.some(([p]) => p.startsWith('/tests/bench/stressScenes/toolTruth/addsIntegers.js:4:'))),
    near('six deopts of a worker while it starts: in the run', 6, count(all, 'addsIntegersAtBoot.js'), 0),
    near('those six: in the window', 0, count(steady, 'addsIntegersAtBoot.js'), 0),
    yes('the read of eight shapes', `megamorphic, line ${line}, key x`, mega[0] ?? 'nothing', mega.some((k) => k.includes(`@${line}:`) && k.endsWith('key=x'))),
  ];
}

export function codeRowsOf(code) {
  const kinds = code.kinds.map((k) => k.kind).sort();
  const logic = code.kinds.find((k) => k.kind === 'logic');
  const caller = logic?.functions.find((f) => f.key.startsWith('callsBoth '));
  const left = logic?.calls.filter((c) => c.caller.startsWith('callsBoth ')) ?? [];
  // `warms` may be: the function it calls deopts, and V8 may have put it inside.
  const again = logic?.reopt.filter((r) => r.key.includes('knownWork.js') && !r.key.startsWith('warms ')).map((r) => `${r.key.split(' ')[0]} x${r.compiles}`) ?? [];
  const literal = lineOf(WORK, 'lastSpin = { by');
  const objects = logic?.allocs.find((a) => a.key.startsWith('spinsTwoMs '))?.sites.map((s) => `${s.op}, line ${s.line}`).join('; ');
  return [
    yes('the kinds of the workers', KINDS.join(' '), kinds.join(' '), KINDS.every((k) => kinds.includes(k))),
    yes('callsBoth: its tier', 'turbofan', caller?.top, caller?.top.startsWith('turbofan')),
    yes('callsBoth: the call left out', 'tooBigToInline, too big', left.map((c) => `${c.callee}, ${c.reason}`).join('; '),
      left.length === 1 && left[0].callee === 'tooBigToInline' && left[0].reason.startsWith('too big')),
    yes('callsBoth: the call inlined', 1, caller?.inlined, caller?.inlined === 1),
    yes('functions of this file compiled again after a deopt', 'none', again.join(', ') || 'none', logic && again.length === 0),
    yes('spinsTwoMs: the bytecode that allocates', `CreateObjectLiteral, line ${literal}`, objects, objects === `CreateObjectLiteral, line ${literal}`),
  ];
}

export function heapRowsOf(heap) {
  const logic = Object.values(heap).find((w) => w.worker === 'logic0');
  const site = (name) => logic?.top.find((s) => s.site.startsWith(`${name} `))?.bytesPerFrame ?? 0;
  const made = OBJECTS * OBJECT_BYTES + DOUBLES * DOUBLE_BYTES;
  const { given, returned } = boxedAtTheCall();
  return [
    near('the numbers past 31 bits callsBoth gives, bytes a frame', given * DOUBLE_BYTES, site('callsBoth'), given * DOUBLE_BYTES * SAMPLED_ERROR),
    near('and those tooBigToInline returns', returned * DOUBLE_BYTES, site('tooBigToInline'), returned * DOUBLE_BYTES * SAMPLED_ERROR),
    // The profile knows no inlined function: what makesObjects makes counts as tickAll's from the day V8 puts it inside.
    near('makesObjects and boxesDoubles, with the caller they go into', made, site('makesObjects') + site('boxesDoubles') + site('tickAll'), made * SAMPLED_ERROR),
    near('the whole worker', made + (given + returned) * DOUBLE_BYTES, logic?.bytesPerFrame, (made + (given + returned) * DOUBLE_BYTES) * SAMPLED_ERROR),
  ];
}

export function turboRowsOf(sites) {
  const of = (name) => sites.rows.find((r) => r.name === name)?.sites ?? [];
  const said = (name) => [...new Set(of(name).map((s) => `${s.kind} at ${s.line}`))].join(', ') || 'nothing';
  const site = (name, kind, text) => {
    const line = lineOf(WORK, text);
    return yes(`${name}`, `${kind} at ${line}`, said(name), of(name).some((s) => s.kind === kind && s.line === line));
  };
  const inlined = lineOf(WORK, 'x = smallEnough(x);');
  return [
    yes('traces it cannot read', `0 of ${sites.traces}`, sites.broken, sites.traces > 0 && sites.broken === 0),
    site('makesObjects', 'alloc', 'kept[i & 255] = {'),
    site('boxesDoubles', 'alloc', 'boxes[i & 255] = '),
    site('spinsTwoMs', 'alloc', 'lastSpin = { by'),
    site('readsAnyShape', 'ic', 'sum += o.x'),
    site('callsBoth', 'call', 'x = tooBigToInline(x + i)'),
    yes('callsBoth: a call of the function that went inside', 'none', of('callsBoth').some((s) => s.kind === 'call' && s.line === inlined) ? `call at ${inlined}` : 'none',
      of('callsBoth').length > 0 && !of('callsBoth').some((s) => s.kind === 'call' && s.line === inlined)),
  ];
}

/** The truth scene's workers in runFramePhase.mjs's summary: the one that waits 6 ms ends each frame, logic is next, nobody is late for one. */
export function phaseRowsOf({ summary, workers, criticalPath }) {
  const by = (name) => criticalPath.workers.find((w) => w.worker === name);
  const skipped = criticalPath.workers.reduce((n, w) => n + w.skipped, 0);
  return [
    yes('who ends the frame', 'custom0, in 9 of 10 or more', criticalPath.workers[0]?.worker, by('custom0')?.gateShare >= 0.9),
    yes('when it does: ms, half the frames', '6 to 8', by('custom0')?.finishP50Ms?.toFixed(2), by('custom0')?.finishP50Ms >= 6 && by('custom0').finishP50Ms < 8),
    yes('logic0\'s step, ms', '4 of known loops and 0.2 to 2.5 more', workers.logic0?.durationMs?.toFixed(2), workers.logic0?.durationMs > 4.2 && workers.logic0.durationMs < 6.5),
    yes('frames skipped, all the workers', 0, skipped, skipped === 0),
    yes('all wake with the frame: the verdict', 'wake-together', summary.verdict, summary.verdict === 'wake-together'),
    yes('the worker the scene has not', 'physics', summary.absent?.join(' '), summary.absent?.join(' ') === 'physics'),
  ];
}

export function soakRowsOf(play) {
  const rows = play?.grown ?? [];
  const inLogic = (what) => rows.find((r) => r.where === 'logicWorker.js' && r.what === what)?.perStep ?? 0;
  const compiledOnly = (r) => r.what === 'heapBytes' && (play.classes?.[r.where] ?? []).every((c) => V8S_OWN.test(c.name));
  const elsewhere = rows.filter((r) => r.where !== 'logicWorker.js' && !compiledOnly(r)).map((r) => `${r.where} ${r.what}`);
  const classes = play?.classes?.['logicWorker.js']?.map((c) => c.name) ?? [];
  const leaked = ['ArrayBuffer', 'Uint8Array', 'SharedArrayBuffer'];
  return [
    near('the leak in the logic worker: buffers a minute', 3600, inLogic('ArrayBuffer'), 3600 * LEAK_ERROR),
    near('their KB a minute', 3600, inLogic('bufferBytes') / 1024, 3600 * LEAK_ERROR),
    near('shared buffers a minute', 240, inLogic('SharedArrayBuffer'), 240 * LEAK_ERROR),
    near('their KB a minute', 960, inLogic('sharedBytes') / 1024, 960 * LEAK_ERROR),
    yes('the classes that grew there', `${leaked.join(', ')} among them`, classes.slice(0, 6).join(', '), leaked.every((c) => classes.includes(c))),
    yes('what grew elsewhere, V8\'s own code left out', 'nothing', elsewhere.join(', ') || 'nothing', play && elsewhere.length === 0),
  ];
}

/** Three loads as loadWaterfall.mjs tells them: { plain, page, worker }, each its runs' waterfalls. */
export function loadRowsOf(loads) {
  const middle = (name, of) => loads[name].map((r) => of(r.waterfall)).sort((a, b) => a - b)[loads[name].length >> 1];
  const create = ({ main }) => {
    const at = main.findIndex((m) => m.name === 'create');
    return main[at].ms - main[at - 1].ms;
  };
  // The assets come before both ends: their time, which moves by 100 ms from run to run, is not in it.
  const toFirstDraw = (w) => w.firstDraw - w.workersReady;
  const phaseOf = (worker) => (w) => {
    const marks = w.workers[worker];
    const at = marks.findIndex((m) => m.name === 'initialized');
    return marks[at].ms - marks[at - 1].ms;
  };
  const last = [...new Set(loads.worker.map((r) => r.waterfall.lastWorker?.name))].join(', ');
  // Its first frame with light links two programs, 250 ms, and counts before them or after: by chance, in every load.
  const drawn = middle('page', toFirstDraw);
  return [
    near('create() with 2 s more: ms to its mark', CREATE_MS, middle('page', create) - middle('plain', create), 20),
    yes('and from the workers ready to the first frame drawn: ms', `${CREATE_MS} and 0 to 600 more`, drawn.toFixed(0),
      drawn >= CREATE_MS && drawn <= CREATE_MS + 600),
    yes('a worker 2 s late: the last one ready', 'TruthWaiter0', last, last === 'TruthWaiter0'),
    near('ms more it took to get ready', WORKER_MS, middle('worker', phaseOf('TruthWaiter0')) - middle('plain', phaseOf('TruthWaiter0')), 60),
    near('ms more until all were', WORKER_MS, middle('worker', (w) => w.workersReady - w.initSent) - middle('plain', (w) => w.workers.TruthWaiter0.at(-1).ms - w.initSent), 100),
  ];
}

/** demoWarnings.mjs's lines for toolTruth/knownTrouble.js. */
export function warningRowsOf(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('['));
  const rest = lines.filter((l) => !/truth: |GL_INVALID_OPERATION|CopyDst|ERROR in TruthWaiter0 worker/.test(l));
  const found = (asked, start, part) => {
    const line = lines.find((l) => l.startsWith(start) && l.includes(part));
    return yes(asked, `${start} … ${part}`, line ?? 'nothing', line);
  };
  return [
    found('a worker\'s warning', '[warning]', 'truth: a warning of a worker'),
    found('a worker\'s exception', '[page error]', 'truth: an exception of a worker'),
    found('the page\'s error', '[error]', 'truth: an error of the page'),
    found('a WebGL call that the GPU refuses a worker', '[gpu]', 'GL_INVALID_OPERATION'),
    found('a WebGPU command that it refuses', '[gpu]', 'CopyDst'),
    // The engine reports a worker's exception too.
    yes('lines beside those and the engine\'s report', 'none', rest.length, rest.length === 0),
  ];
}

/** heapSampleNode.mjs prints a table: `  108.3 MB  makesObjects tests/…`. A row of 0.0 MB is what running a function costs once. */
export function nodeRowsOf(text) {
  const mb = (name) => Number(new RegExp(`([\\d.]+) MB  ${name} `).exec(text)?.[1] ?? NaN);
  const made = (count, bytes) => (count * bytes) / 1048576;
  return [
    near('makesObjects', made(NODE_GARBAGE.objects, NODE_GARBAGE.objectBytes), mb('makesObjects'), made(NODE_GARBAGE.objects, NODE_GARBAGE.objectBytes) * SAMPLED_ERROR, ' MB'),
    near('boxesDoubles', made(NODE_GARBAGE.doubles, NODE_GARBAGE.doubleBytes), mb('boxesDoubles'), made(NODE_GARBAGE.doubles, NODE_GARBAGE.doubleBytes) * SAMPLED_ERROR, ' MB'),
    yes('makesNothing', 'under 0.1 MB', `${mb('makesNothing') || 0} MB`, / MB sampled /.test(text) && !(mb('makesNothing') >= 0.1)),
  ];
}

export function d8RowsOf(codes) {
  // Each is compiled whole in the end; from inside its loop first (OSR), where the machine is slow enough to be asked for it.
  const whole = (name) => codes.findLast((c) => c.name === name && !c.osr);
  const once = codes.filter((c) => c.name === 'loopsOnce');
  const said = (o) => Object.entries(o ?? {}).map(([k, n]) => `${k} x${n}`).join(', ') || 'nothing';
  const only = (o, text) => Object.keys(o ?? {}).length > 0 && Object.keys(o).every((k) => k.startsWith(text));
  const [adds, checks, calls, shapes, makes, map] = KNOWN_CODE.map(whole);
  const turns = adds?.overflow.loop;
  // Before its loop and after it V8 may do as it likes: the newest d8 puts even a small number it returns in a box.
  const inLoop = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k.includes('[loop]')));
  const nothing = adds && inLoop({ ...adds.builtins, ...adds.calls, ...adds.mega, ...adds.allocs });
  return [
    yes('loopsOnce: its code', 'its loop\'s alone (OSR)', once.map((c) => (c.osr ? 'OSR' : 'whole')).join(', ') || 'nothing', once.length > 0 && once.every((c) => c.osr)),
    yes('onlyAdds: calls, objects, in its loop', 'nothing', said(nothing), nothing && Object.keys(nothing).length === 0),
    yes('checksOverflow: twice onlyAdds\' checks in the loop, or more', `${2 * turns}, or ${3 * turns}`, checks?.overflow.loop, turns > 0 && checks?.overflow.loop >= 2 * turns),
    yes('callsInLoop: the call left out', 'neverInlined, in the loop', said(calls?.calls), only(calls?.calls, 'neverInlined ') && calls.calls['neverInlined [loop]'] > 0),
    yes('readsManyShapes: the property read', 'megamorphic, far, in the loop', said({ ...shapes?.builtins, ...shapes?.mega }),
      Object.keys({ ...shapes?.builtins, ...shapes?.mega }).some((k) => /far \[loop\]/.test(k))),
    yes('allocatesInLoop: what it makes', '20 B, in the loop', said(makes?.allocs), makes?.allocs['20 B [loop]'] > 0),
    yes('asksMap: V8\'s own search', 'FindOrderedHashMapEntry, in the loop', said(map?.builtins), map?.builtins['FindOrderedHashMapEntry [loop]'] > 0),
  ];
}

/** Why a run failed: its lines that name an error, else its last ones. */
function whyOf(r) {
  const lines = `${r.stdout}\n${r.stderr}\n${r.error ?? ''}`.trim().split('\n');
  const named = lines.filter((l) => /error|FAILED/i.test(l));
  return (named.length ? named.slice(0, 3) : lines.slice(-3)).join(' | ').slice(0, 600);
}

function runD8(out) {
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/d8/runD8.mjs'), '--kernels', CODE, '--out', path.join(out, 'd8'),
    '--filter', KNOWN_CODE.join('|')], { cwd: repoRoot, encoding: 'utf8', timeout: 240000 });
  return r.status === 0 && / exit 0/.test(r.stdout) ? '' : whyOf(r);
}

/** The scene with TurboFan's trace (about 150 MB), read by summarizeTurboSites.mjs into <out>/turbo.json. */
function runTurbo(out, o) {
  const dir = path.join(out, 'turbo');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'log'), { recursive: true });
  const bench = (file, args) => spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench', file), ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20 });
  const run = bench('runIntegratedWorkerBenchmark.mjs', ['--src', ...(o.headless ? ['--no-draw', '--channel', 'chromium'] : ['--headed', '--channel', 'chrome']),
    '--no-collect-detailed-stats', '--scene', `/tests/bench/stressScenes/${SCENE}.js`, '--scene-export', 'ToolTruthScene',
    '--warmup-ms', String(o.warmupMs), '--duration-ms', '2000', '--query', `bootMs=${o.warmupMs - 500}`,
    '--js-flags', `--trace-turbo --trace-turbo-path=${dir.replaceAll('\\', '/')} --no-concurrent-recompilation --log-code`, '--v8-log-dir', path.join(dir, 'log')]);
  const read = run.status === 0 ? bench('summarizeTurboSites.mjs', [dir, '--log', path.join(dir, 'log'), '--files', 'toolTruth/', '--output', path.join(out, 'turbo.json')]) : run;
  if (!o.keepTraces) fs.rmSync(dir, { recursive: true, force: true });
  return read.status === 0 ? '' : whyOf(read);
}

/** 5 s of the scene in a window: the frames' critical path. */
function runPhase(out, o) {
  if (o.headless) return 'it needs a window';
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/runFramePhase.mjs'), '--scene', `/tests/bench/stressScenes/${SCENE}.js`,
    '--scene-export', 'ToolTruthScene', '--query', `bootMs=${o.warmupMs - 1500}`, '--warmup-ms', String(o.warmupMs), '--output', path.join(out, 'phase')],
  { cwd: repoRoot, encoding: 'utf8', timeout: 240000 });
  return r.status === 0 ? '' : whyOf(r);
}

/** 12 s of the scene with its leaks; soak.mjs ends with 1 when it finds one. */
function runSoak(out, o) {
  const file = path.join(out, 'soak.json');
  fs.mkdirSync(out, { recursive: true });
  fs.rmSync(file, { force: true });
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/soak.mjs'), ...(o.headless ? ['--headless', '--channel', 'chromium'] : []),
    '--scene', `/tests/bench/stressScenes/${SCENE}.js`, '--scene-export', 'ToolTruthScene', '--query', 'leak=1&bootMs=1000',
    '--warmup-ms', String(o.warmupMs), '--play-ms', '12000', '--resizes', '0', '--switches', '0', '--output', file],
  { cwd: repoRoot, encoding: 'utf8', timeout: 240000 });
  return fs.existsSync(file) ? '' : whyOf(r);
}

function runLoad(out, o) {
  for (const [name, more] of Object.entries({ plain: '', page: `&createMs=${CREATE_MS}`, worker: `&workerMs=${WORKER_MS}` })) {
    const file = path.join(out, `load-${name}.json`);
    fs.mkdirSync(out, { recursive: true });
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/loadWaterfall.mjs'), ...(o.headless ? ['--headless', '--channel', 'chromium'] : []),
      '--scene', `/tests/bench/stressScenes/${SCENE}.js`, '--scene-export', 'ToolTruthScene', '--query', `bootMs=0${more}`, '--runs', '3',
      '--settle-ms', '500', '--output', file], { cwd: repoRoot, encoding: 'utf8', timeout: 240000 });
    if (r.status !== 0) return whyOf(r);
  }
  return '';
}

/** demoWarnings.mjs ends with 1 when it lists something. */
function runWarnings(out) {
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/demoWarnings.mjs'), '--scene', `/tests/bench/stressScenes/${SCENE}.js`,
    '--export', 'ToolTruthScene', '--seconds', '3', '--query', 'bootMs=0&trouble=1'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'warnings.txt'), r.stdout || '');
  return / of 1 demos /.test(r.stdout) ? '' : whyOf(r);
}

function runNode(out) {
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'tests/bench/heapSampleNode.mjs'), '--interval', '8192', '--', GARBAGE], { cwd: repoRoot, encoding: 'utf8', timeout: 60000 });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'node.txt'), r.stdout || '');
  return r.status === 0 ? '' : whyOf(r);
}

function runPass(pass, out, o) {
  if (pass === 'd8') return runD8(out);
  if (pass === 'turbo') return runTurbo(out, o);
  if (pass === 'phase') return runPhase(out, o);
  if (pass === 'soak') return runSoak(out, o);
  if (pass === 'load') return runLoad(out, o);
  if (pass === 'warnings') return runWarnings(out);
  if (pass === 'node') return runNode(out);
  const args = [path.join(repoRoot, 'tests/bench/profileSceneSweep.mjs'), '--pass', pass, '--only', SCENE, '--game', '--out', out,
    '--warmup-ms', String(o.warmupMs), '--duration-ms', String(o.durationMs), '--query', `bootMs=${o.warmupMs - 500}`,
    ...(o.headless ? ['--headless'] : []), ...(o.keepTraces ? ['--keep-traces'] : [])];
  const r = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20 });
  return r.status === 0 && !/FAILED/.test(r.stdout) ? '' : whyOf(r);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = path.resolve(repoRoot, String(args.out ?? (args.output ? path.join(path.dirname(String(args.output)), 'tool-truth') : 'tests/results/tool-truth')));
  const o = {
    warmupMs: Number(args['warmup-ms'] ?? 8000), durationMs: Number(args['duration-ms'] ?? 8000),
    headless: Boolean(args.headless), keepTraces: Boolean(args['keep-traces']),
  };
  const read = (...p) => JSON.parse(fs.readFileSync(path.join(out, SCENE, ...p), 'utf8'));
  const answers = {
    cpu: () => cpuRows(read('stress.json'), read('cpu-summary.json')),
    deopt: () => deoptRowsOf(read('deopt', 'stress.json'), read('deopt', 'deopt.json')),
    code: () => codeRowsOf(read('code', 'code.json')),
    heap: () => heapRowsOf(read('heap', 'heap.json')),
    turbo: () => turboRowsOf(JSON.parse(fs.readFileSync(path.join(out, 'turbo.json'), 'utf8'))),
    phase: () => phaseRowsOf(JSON.parse(fs.readFileSync(path.join(out, 'phase', 'summary.json'), 'utf8'))),
    soak: () => soakRowsOf(JSON.parse(fs.readFileSync(path.join(out, 'soak.json'), 'utf8')).phases.play),
    load: () => loadRowsOf(Object.fromEntries(['plain', 'page', 'worker'].map((name) => [name, JSON.parse(fs.readFileSync(path.join(out, `load-${name}.json`), 'utf8')).results]))),
    warnings: () => warningRowsOf(fs.readFileSync(path.join(out, 'warnings.txt'), 'utf8')),
    d8: () => d8RowsOf(JSON.parse(fs.readFileSync(path.join(out, 'd8', 'knownCode', 'summary.json'), 'utf8'))),
    node: () => nodeRowsOf(fs.readFileSync(path.join(out, 'node.txt'), 'utf8')),
  };
  const result = { kind: 'toolTruth', rows: [] };
  const here = (p) => (!HEADED.includes(p) || !o.headless) && (p !== 'd8' || !NO_D8);
  if (typeof args.pass !== 'string') console.log(`left out on this machine: ${PASSES.filter((p) => !here(p)).join(', ') || 'nothing'}`);
  for (const pass of typeof args.pass === 'string' ? args.pass.split(',') : PASSES.filter(here)) {
    const failed = args['read-only'] ? '' : runPass(pass, out, o);
    let rows;
    try {
      rows = failed ? [yes('the pass runs', 'yes', failed, false)] : answers[pass]();
    } catch (err) {
      rows = [yes('its report can be read', 'yes', err.message, false)];
    }
    for (const r of rows) {
      result.rows.push({ pass, ...r });
      console.log(`${r.ok ? 'ok   ' : 'WRONG'} ${pass.padEnd(6)} ${r.asked}: ${r.said} (truth: ${r.truth})`);
    }
  }
  const wrong = result.rows.filter((r) => !r.ok).length;
  console.log(wrong ? `${wrong} of ${result.rows.length} answers are wrong` : `all ${result.rows.length} answers are right`);
  if (args.output) fs.writeFileSync(path.resolve(String(args.output)), `${JSON.stringify(result, null, 1)}\n`);
  if (wrong) process.exitCode = 1;
}

if (isCli(import.meta.url)) main();
