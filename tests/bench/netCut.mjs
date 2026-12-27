#!/usr/bin/env node
/**
 * A link that is cut between two pages that play (docs/internal/MULTIPLAYER_PLAN.md, stage 7): nothing through it for some
 * seconds; the way it went gone for good and another there; and one that never comes back.
 *
 *   node tests/bench/netCut.mjs [--short 8] [--chromium path] [--headed] [--log]
 *
 * It fails (exit code 1) on the first thing that is not so.
 */
import { makePages, sleep } from './netPages.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const pages = await makePages({ chromiumPath: arg('chromium', null), headed: argv.includes('--headed'), log: argv.includes('--log'), problem: (text) => failures.push(text) });
const until = async (page, fn, what, timeout, value) => {
  const from = performance.now();
  const ok = await page.waitForFunction(fn, value, { timeout, polling: 50 }).then(() => true, () => false);
  check(ok, `${what} (${((performance.now() - from) / 1000).toFixed(1)} s)`);
};

try {
  const url = `/tests/bench/netScenes/index.html?scene=roomNetScene&players=3${argv.includes('--log') ? '&log' : ''}`;
  const host = await pages.host(url);
  await host.waitForFunction(() => window.ready === true);
  const code = await host.evaluate(() => net.Network.createRoom());
  await host.evaluate(() => net.load());
  const { page: client, link } = await pages.client(url);
  await client.waitForFunction(() => window.ready === true);
  await client.evaluate((c) => net.Network.joinRoom(c), code);
  await client.waitForFunction(() => net.up(), null, { timeout: 60000 });
  await host.waitForFunction(() => net.scene().sheep.size === 2, null, { timeout: 20000 });
  await client.evaluate(() => {
    window.states = [];
    net.Network.onConnectionStateChanged((state) => states.push(state));
  });
  link.delay = 25;
  await sleep(1500);
  const places = async (page) => page.evaluate((list) => list.map((i) => WEEDOf().Transform.x[i]), await host.evaluate(() => [...net.scene().sheep.values()].map((s) => s.index)));
  const same = async (what) => {
    await sleep(1500);
    const [a, b] = [await places(host), await places(client)];
    check(a.every((x, k) => Math.abs(x - b[k]) < 1.1), `${what} (${a.map((x) => x.toFixed(0))} and ${b.map((x) => x.toFixed(0))})`);
  };

  for (const [what, seconds, moves] of [[`nothing goes through for ${arg('short', 8)} s`, Number(arg('short', 8)), false], ['the way it went is gone and there is another', 1, true]]) {
    console.log(`     ${what}`);
    await client.keyboard.down('d');
    await sleep(300);
    link.loss = 1;
    await until(host, () => net.Network.isPlayerAway(1), 'the host sees that its player is out of reach', 4000);
    const x = (await places(host))[1];
    await sleep(500);
    check(Math.abs((await places(host))[1] - x) < 0.01, 'and lets go of its keys');
    await until(client, () => net.Network.connectionState === 'waiting', 'the client waits', 4000);
    await host.evaluate(() => { net.scene().sheep.get(0).x = 100 + Math.random() * 600; });
    await host.evaluate(() => net.scene().sheep.get(1).send?.('nothing'));
    await client.evaluate(() => net.Network.sendToHost('build', { what: 'during the cut', at: new Float32Array(3) }));
    await sleep(seconds * 1000);
    if (moves) await link.move();
    link.loss = 0;
    await until(client, () => net.Network.connectionState === 'connected', 'it is back', 28000);
    await until(host, () => !net.Network.isPlayerAway(1), 'and the host has it again', 5000);
    await client.keyboard.up('d');
    await same('both have the same');
    check(await host.evaluate(() => net.scene().heard.filter(([w, data]) => w === 'build' && data === 'during the cut').length) === 1, 'what it said meanwhile was heard, once');
    await host.evaluate(() => { net.scene().heard.length = 0; });
    check(await client.evaluate(() => states.splice(0).join()) === 'waiting,connected', 'its page was told: waiting, connected');
  }

  console.log('     it never comes back');
  link.loss = 1;
  await until(host, () => net.scene().heard.some(([w, id]) => w === 'leave' && id === 1), 'the host gives it up, and its player leaves', 60000);
  await until(client, () => net.Network.connectionState === 'disconnected', 'the client is told that the host is gone', 20000);
  link.loss = 0;
  await client.evaluate(async (c) => {
    await net.Network.leaveRoom();
    await net.Network.joinRoom(c);
  }, code);
  await until(host, () => net.scene().sheep.size === 2, 'it joins again', 20000);
  await until(client, () => net.up() && net.Network.playerIds.length === 2 && !net.Network.isCatchingUp, 'and plays', 20000);
  await same('with everything as it is');
} catch (error) {
  failures.push(String(error?.stack || error).slice(0, 600));
} finally {
  await pages.close();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} not so:\n${failures.join('\n')}`);
  process.exitCode = 1;
}
process.exit();
