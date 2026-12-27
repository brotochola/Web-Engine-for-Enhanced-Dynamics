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
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  if (!flag('json')) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

/** Two sockets, one for each page to think the other is at; what comes in one leaves by the other, late or never. */
async function makeRelay() {
  const sockets = { host: dgram.createSocket('udp4'), client: dgram.createSocket('udp4') };
  /** Where each page really is. */
  const at = { host: null, client: null };
  const link = { delay: 0, loss: 0, dropped: 0, bytes: { host: 0, client: 0 } };
  for (const s of Object.values(sockets)) await new Promise((resolve) => s.bind(0, '127.0.0.1', resolve));
  // The host sends to the socket that stands for the client, and hears from it.
  const wire = (from, to) => {
    sockets[to].on('message', (message, sender) => {
      at[from] = sender;
      link.bytes[from] += message.length;
      if (Math.random() < link.loss) {
        link.dropped++;
        return;
      }
      const send = () => at[to] && sockets[from].send(message, at[to].port, at[to].address);
      if (link.delay > 0) setTimeout(send, link.delay);
      else send();
    });
  };
  wire('host', 'client');
  wire('client', 'host');
  return {
    link,
    /** An ICE candidate of the other page's, as this one must see it: the relay's. */
    candidate(whose, init) {
      const parts = String(init.candidate || '').split(' ');
      if (parts.length < 8 || parts[2].toLowerCase() !== 'udp' || !/^\d+\.\d+\.\d+\.\d+$/.test(parts[4])) return null;
      at[whose] ??= { address: parts[4], port: Number(parts[5]) };
      parts[4] = '127.0.0.1';
      parts[5] = String(sockets[whose].address().port);
      return { ...init, candidate: parts.join(' ') };
    },
    close: () => Object.values(sockets).forEach((s) => s.close()),
  };
}

const port = 8100 + (process.pid % 800);
const server = spawn(process.execPath, [path.join(root, 'server/node_server.js')], {
  env: { ...process.env, PORT: String(port), WEED_HOT_RELOAD: '0' },
  stdio: 'ignore',
});
const relay = await makeRelay();
const chromiumPath = arg('chromium', null);
const browser = await chromium.launch({
  ...(chromiumPath ? { executablePath: chromiumPath } : { channel: 'chrome' }),
  headless: !flag('headed'),
  args: [
    '--disable-features=WebRtcHideLocalIpsWithMdns',
    '--allow-loopback-in-peer-connection',
    '--enable-unsafe-swiftshader',
    '--mute-audio',
    // Both pages run, whichever is in front.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(arg('v8-log') ? ['--no-sandbox', `--js-flags=--log-deopt --logfile=${path.resolve(arg('v8-log'))}/v8-%p.log`] : []),
  ],
});
let result = null;
try {
  await sleep(800);
  const context = await browser.newContext({ viewport: { width: 500, height: 300 } });
  const open = async (whose) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => failures.push(`${whose}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('404')) failures.push(`${whose}: ${m.text().slice(0, 300)}`);
      else if (flag('log')) console.log(whose, m.text().slice(0, 200));
    });
    const other = whose === 'host' ? 'client' : 'host';
    await page.exposeFunction('relayCandidate', (init) => relay.candidate(other, init));
    await page.addInitScript(() => {
      const add = RTCPeerConnection.prototype.addIceCandidate;
      RTCPeerConnection.prototype.addIceCandidate = async function (init) {
        const c = init && (await window.relayCandidate(init.toJSON ? init.toJSON() : init));
        return c ? add.call(this, c) : undefined;
      };
    });
    await page.goto(`http://localhost:${port}/tests/bench/netScenes/index.html?${arg('scene') ? `scene=${arg('scene')}&` : ''}${query}`);
    await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
    return page;
  };
  const host = await open('host');
  const client = await open('client');
  const code = await host.evaluate(() => net.game.network.host());
  await client.evaluate((c) => net.game.network.join(c), code);
  check(await client.evaluate(() => net.game.network.connected), `the client joined ${code}`);
  await host.evaluate(() => net.load());
  await client.waitForFunction(() => net.up(), null, { timeout: 90000 });
  const [h, c] = [await host.evaluate(() => net.about()), await client.evaluate(() => net.about())];
  check(c.active > 0 && c.active === h.active, `both have ${h.active} units`);
  check(!c.physics && !c.isHost && h.isHost, `the client has no physics${h.physics ? ' (the host has)' : ''}`);
  await host.evaluate(() => net.record());
  await sleep(3000);
  Object.assign(relay.link, { delay: RTT / 2, loss: LOSS });
  await sleep(1500);
  const before = await host.evaluate(() => net.game.network.stats());
  const totals = [await host.evaluate(() => net.totals()), await client.evaluate(() => net.totals())];
  const wire = relay.link.bytes.host;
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
  const after = await host.evaluate(() => net.game.network.stats());
  const theirs = await client.evaluate(() => net.game.network.stats());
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
  if (ca.waits.length > 0) check(ca.waits.every((w) => w > 100), `clientTick ran for ${ca.waits.length} tanks, and tick for none`);
  const sent = Object.fromEntries(Object.keys(after.channel).map((k) => [k, after.channel[k] - before.channel[k]]));
  const mean = (f) => samples.reduce((sum, s) => sum + f(s), 0) / samples.length;
  const round = (v, d = 2) => Number(v.toFixed(d));
  result = {
    units: h.active,
    link: { rtt: RTT, loss: LOSS },
    mbit: round((sent.bytes * 8) / seconds / 1e6),
    wireMbit: round(((relay.link.bytes.host - wire) * 8) / seconds / 1e6),
    sendsPerSecond: round(sent.sends / seconds, 1),
    skipped: `${sent.skipped} of ${sent.skipped + sent.sends}`,
    unitsPerSend: Math.round(sent.units / sent.sends),
    leftPerSend: Math.round(sent.left / sent.sends),
    room: Math.round(after.channel.room),
    hostMsPerSend: round(sent.ms / (sent.sends + sent.skipped), 3),
    error: { mean: round(mean((s) => s.mean)), p95: round(mean((s) => s.p95)), p99: round(mean((s) => s.p99)), max: round(Math.max(...samples.map((s) => s.max))) },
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
  await browser.close();
  relay.close();
  server.kill();
}
console.log(JSON.stringify(result, null, flag('json') ? 0 : 1));
if (failures.length > 0) {
  console.error(failures.map((f) => `FAIL ${f}`).join('\n'));
  process.exitCode = 1;
}
process.exit();
