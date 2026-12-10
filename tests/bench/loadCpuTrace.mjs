#!/usr/bin/env node
/**
 * Where each thread's time goes while a scene loads, from loadWaterfall.mjs's --cpu-trace file: a thread's busy ms and
 * its functions by total time (a function and what it calls), self time beside it.
 *
 *   node tests/bench/loadCpuTrace.mjs trace.json [--limit 25] [--thread pixi] [--min-ms 20]
 *
 * A thread is named by the worker file it ran ('page' for the main thread). Structured clones, image decodes and garbage
 * collection show as (program) and (garbage collector) under the function that asked for them.
 */
import fs from 'node:fs';
import readline from 'node:readline';

import { parseLine } from './cpuTraceLib.mjs';
import { parseArgs } from './microbenchHelpers.mjs';

const args = parseArgs(process.argv.slice(2));
const file = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
if (!file) {
  console.error('usage: loadCpuTrace.mjs <trace.json> [--limit 25] [--thread name] [--min-ms 20]');
  process.exit(1);
}
const limit = Number(args.limit ?? 25);
const minMs = Number(args['min-ms'] ?? 20);

const profiles = new Map();
for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
  if (!line.includes('"ProfileChunk"')) continue;
  const event = parseLine(line);
  if (event === null) continue;
  const key = `${event.pid}:${event.id ?? event.tid}`;
  if (!profiles.has(key)) profiles.set(key, { nodes: new Map(), samples: [] });
  const profile = profiles.get(key);
  const { cpuProfile = {}, timeDeltas = [] } = event.args.data;
  for (const n of cpuProfile.nodes ?? []) profile.nodes.set(n.id, n);
  (cpuProfile.samples ?? []).forEach((node, i) => profile.samples.push(node, timeDeltas[i] ?? 0));
}

const nameOf = ({ functionName, url, lineNumber }) =>
  `${functionName || '(anonymous)'}${url ? ` ${url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*/, '')}:${lineNumber + 1}` : ''}`;

for (const { nodes, samples } of profiles.values()) {
  const total = new Map();
  const self = new Map();
  const workerFiles = new Map();
  let busy = 0;
  for (let i = 0; i < samples.length; i += 2) {
    const us = samples[i + 1];
    const leaf = nodes.get(samples[i]);
    if (!leaf || leaf.callFrame.functionName === '(idle)') continue;
    busy += us;
    self.set(nameOf(leaf.callFrame), (self.get(nameOf(leaf.callFrame)) ?? 0) + us);
    const seen = new Set();
    for (let n = leaf; n; n = nodes.get(n.parent)) {
      const name = nameOf(n.callFrame);
      if (seen.has(name)) continue;
      seen.add(name);
      total.set(name, (total.get(name) ?? 0) + us);
      const worker = /\/src\/workers\/(?!abstractWorker)([^/]+Worker)\.js/.exec(n.callFrame.url ?? '');
      if (worker) workerFiles.set(worker[1], (workerFiles.get(worker[1]) ?? 0) + us);
    }
  }
  const thread = [...workerFiles].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'page';
  if (busy / 1000 < minMs || (args.thread && !thread.includes(args.thread))) continue;
  console.log(`\n== ${thread}: ${(busy / 1000).toFixed(0)} ms busy ==   total    self`);
  for (const [name, us] of [...total].sort((a, b) => b[1] - a[1]).filter(([n, us]) => n !== '(root)' && us / 1000 >= minMs).slice(0, limit)) {
    console.log(`${(us / 1000).toFixed(0).padStart(8)} ${((self.get(name) ?? 0) / 1000).toFixed(0).padStart(7)}  ${name}`);
  }
}
