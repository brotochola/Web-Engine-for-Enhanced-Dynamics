#!/usr/bin/env node
/**
 * One against one between two pages of one Chromium: the engine from source, real WebRTC, and a UDP relay between the
 * two that delays and drops (docs/internal/MULTIPLAYER_PLAN.md, stage 1).
 *
 *   node tests/bench/netTwoPages.mjs [--rtt 60] [--loss 0.02] [--seconds 15] [--query units=4000 --query mix=steer] [--scene netStressScene]
 *                                    [--trace trace.json] [--v8-log dir (for summarizeV8Deopt.mjs)] [--chromium path] [--headed] [--json]
 *
 * It fails (exit code 1) when the two do not connect, a page errors, the client runs physics, or the client's units are
 * further from the host's than --most-mean (px) on average. It prints the traffic, what the link left out, and how far the
 * client's units are from the host's at the moment they are a picture of.
 */
import { makePages, sleep } from './netPages.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);
const RTT = Number(arg('rtt', 0));
const LOSS = Number(arg('loss', 0));
const SECONDS = Number(arg('seconds', 12));
/** Between two comparisons, ms: the pages compute them, so a scene at its limits asks for few. */
const EVERY = Number(arg('every', 150));
const MOST_MEAN = Number(arg('most-mean', 1.5));
const query = argv.flatMap((a, i) => (a === '--query' ? [argv[i + 1]] : [])).join('&');

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  if (!flag('json')) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

const pages = await makePages({
  chromiumPath: arg('chromium', null), headed: flag('headed'), v8Log: arg('v8-log', ''), log: flag('log'), problem: (text) => failures.push(text),
});
const { browser } = pages;
let result = null;
try {
  const url = `/tests/bench/netScenes/index.html?${arg('scene') ? `scene=${arg('scene')}&` : ''}${query}`;
  const host = await pages.host(url);
  const { page: client, link } = await pages.client(url, 'client');
  for (const page of [host, client]) await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const code = await host.evaluate(() => net.Network.createRoom());
  await client.evaluate((c) => net.Network.joinRoom(c), code);
  check(await client.evaluate(() => net.Network.connectionState === 'connected'), `the client joined ${code}`);
  await host.evaluate(() => net.load());
  await client.waitForFunction(() => net.up(), null, { timeout: 90000 });
  const [h, c] = [await host.evaluate(() => net.about()), await client.evaluate(() => net.about())];
  check(c.active > 0 && c.active === h.active, `both have ${h.active} units`);
  check(!c.physics && !c.isHost && h.isHost, `the client has no physics${h.physics ? ' (the host has)' : ''}`);
  await host.evaluate(() => net.record());
  await sleep(3000);
  Object.assign(link, { delay: RTT / 2, loss: LOSS });
  await sleep(1500);
  const before = await host.evaluate(() => net.Network.getStats());
  const totals = [await host.evaluate(() => net.totals()), await client.evaluate(() => net.totals())];
  const wire = link.bytes.host;
  // Both pages' threads are in it: NetSender is the host's misc worker, NetPuppets the client's logic0.
  if (arg('trace')) {
    await browser.startTracing(host, {
      path: arg('trace'),
      categories: ['disabled-by-default-v8.cpu_profiler', 'devtools.timeline', 'toplevel', 'v8.execute', 'disabled-by-default-v8.gc'],
    });
  }
  const start = performance.now();
  const samples = [];
  while (performance.now() - start < SECONDS * 1000) {
    const heard = host.evaluate(() => net.heard());
    await sleep(EVERY + Math.random() * 100);
    await client.evaluate(() => net.tell());
    samples.push(await heard);
  }
  const seconds = (performance.now() - start) / 1000;
  const after = await host.evaluate(() => net.Network.getStats());
  const theirs = await client.evaluate(() => net.Network.getStats());
  const ends = [await host.evaluate(() => net.totals()), await client.evaluate(() => net.totals())];
  // After the counts: it takes seconds, and the pages go on.
  if (arg('trace')) await browser.stopTracing();
  /** A worker's frames a second and ms a frame while the test ran. */
  const work = (page, role) => {
    const [a, b] = [totals[page], ends[page]];
    const frames = b[role].frames - a[role].frames;
    return `${((frames * 1000) / (b.at - a.at)).toFixed(0)} fps, ${((b[role].stepSum - a[role].stepSum) / frames).toFixed(2)} ms`;
  };
  const [ha, ca] = [await host.evaluate(() => net.about()), await client.evaluate(() => net.about())];
  if (ha.velocity.length > 1) {
    const near = ha.velocity.filter((v, i) => Math.abs(v - ca.velocity[i]) < 25).length;
    check(near > ha.velocity.length * 0.85, `the client reads the velocity of ${near} of ${ha.velocity.length} bodies as the host has it`);
  }
  if (ca.waits.length > 0) check(ca.waits.every((w) => w > 100), `tickOnAllScreens ran for ${ca.waits.length} tanks, and tick for none`);
  const sent = Object.fromEntries(Object.keys(after.channel).map((k) => [k, after.channel[k] - before.channel[k]]));
  const mean = (f) => samples.reduce((sum, s) => sum + f(s), 0) / samples.length;
  const round = (v, d = 2) => Number(v.toFixed(d));
  result = {
    units: h.active,
    link: { rtt: RTT, loss: LOSS },
    mbit: round((sent.bytes * 8) / seconds / 1e6),
    wireMbit: round(((link.bytes.host - wire) * 8) / seconds / 1e6),
    sendsPerSecond: round(sent.sends / seconds, 1),
    skipped: `${sent.skipped} of ${sent.skipped + sent.sends}`,
    unitsPerSend: Math.round(sent.units / sent.sends),
    leftPerSend: Math.round(sent.left / sent.sends),
    room: Math.round(after.channel.room),
    hostMsPerSend: round(sent.ms / (sent.sends + sent.skipped), 3),
    error: { mean: round(mean((s) => s.mean)), p95: round(mean((s) => s.p95)), p99: round(mean((s) => s.p99)), max: round(Math.max(...samples.map((s) => s.max))) },
    seen: { units: Math.round(mean((s) => s.seen.units)), mean: round(mean((s) => s.seen.mean)), max: round(Math.max(...samples.map((s) => s.seen.max))) },
    angle: round(Math.max(...samples.map((s) => s.angle)), 1),
    behindMs: Math.round(mean((s) => s.behind)),
    samples: samples.length,
    hostWorkers: { misc: work(0, 'misc'), logic: work(0, 'logic'), preRender: work(0, 'preRender') },
    clientWorkers: { misc: work(1, 'misc'), logic: work(1, 'logic'), preRender: work(1, 'preRender') },
    client: theirs,
  };
  check(theirs.channel.refused === 0 && theirs.puppets.refused === 0, 'no packet was refused');
  check(theirs.puppets.units > 0, `the client took ${theirs.puppets.units} units`);
  check(result.error.mean < MOST_MEAN, `the client's units are ${result.error.mean} px from the host's on average (most ${result.error.max})`);
} catch (error) {
  failures.push(String(error?.stack || error).slice(0, 600));
} finally {
  await pages.close();
}
console.log(JSON.stringify(result, null, flag('json') ? 0 : 1));
if (failures.length > 0) {
  console.error(failures.map((f) => `FAIL ${f}`).join('\n'));
  process.exitCode = 1;
}
process.exit();
