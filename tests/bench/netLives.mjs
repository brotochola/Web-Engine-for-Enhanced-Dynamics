#!/usr/bin/env node
/**
 * Units that come and go on the host, over a link that loses (docs/internal/MULTIPLAYER_PLAN.md, stage 2): once it is quiet, every
 * page has the same units, each as it was spawned and where it stands; one that comes late too.
 *
 *   node tests/bench/netLives.mjs [--units 2000] [--births 300] [--seconds 8] [--rtt 60] [--loss 0.02] [--settle 3] [--log] [--query k=v…]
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
const pages = await makePages({ log: argv.includes('--log'), problem: (text) => check(false, text) });
const params = `units=${arg('units', 2000)}&births=${arg('births', 300)}${argv.flatMap((a, i) => (a === '--query' ? [`&${argv[i + 1]}`] : [])).join('')}`;
const url = `/tests/bench/netScenes/index.html?scene=livesNetScene&players=4&${params}`;

/** Who is alive on a page: each place's number, tint, x and y. */
const census = (page) => page.evaluate(() => {
  const { Transform } = WEEDOf();
  const { Born, Mood, Gnat, Moth } = net.module;
  const out = [];
  for (let i = Gnat.startIndex; i < Moth.endIndex; i++) {
    if (Transform.active[i] === 1) out.push([i, Born.number[i], Born.tint[i], Transform.x[i], Transform.y[i], Mood.hunger[i], Mood.aim[i]]);
  }
  return out;
});
const quiet = (page, on) => page.evaluate((v) => { net.module.Quiet.on[net.module.Switch.startIndex] = v; }, on ? 1 : 0);

/** A position is told up to an eighth of the world outside it, and past that at that edge. */
const inside = (v) => Math.min(4500, Math.max(-500, v));

async function same(host, page, who) {
  const [a, b] = [await census(host), new Map((await census(page)).map((row) => [row[0], row]))];
  let missing = 0;
  let other = 0;
  let far = 0;
  let felt = 0;
  for (const [i, number, tint, x, y, hunger, aim] of a) {
    const theirs = b.get(i);
    b.delete(i);
    if (theirs && (theirs[5] !== hunger || Math.abs(Math.sin((theirs[6] - aim) / 2)) > 0.0051)) felt++;
    if (!theirs) missing++;
    else if (theirs[1] !== number || theirs[2] !== tint) other++;
    else if ((theirs[3] - inside(x)) ** 2 + (theirs[4] - inside(y)) ** 2 > 1.5 ** 2) {
      far++;
      console.log('     host', x.toFixed(1), y.toFixed(1), 'client', theirs[3].toFixed(1), theirs[4].toFixed(1));
    }
  }
  check(missing + other + far + b.size === 0 && a.length > 0, `${who} has the host's ${a.length} units (${missing} missing, ${b.size} too many, ${other} another's, ${far} elsewhere)`);
  check(felt === 0, `and their fields (${felt} not)`);
  const ground = (p) => p.evaluate(() => [[...net.module.Ground.grass], net.module.Ground.eaten.load()]);
  const [[grass, eaten], [theirGrass, theirEaten]] = [await ground(host), await ground(page)];
  const worst = Math.max(...grass.map((v, c) => Math.abs(v - theirGrass[c])));
  check(worst <= 0.0501 && eaten === theirEaten, `and its ground (${eaten} bites and ${theirEaten}, ${worst.toFixed(3)} off at most)`);
}

try {
  const host = await pages.host(url);
  await host.waitForFunction(() => window.ready === true);
  const code = await host.evaluate(() => net.Network.createRoom());
  const clients = [];
  const join = async (who, more = '') => {
    const { page, link } = await pages.client(url + more, who);
    await page.waitForFunction(() => window.ready === true);
    await page.evaluate((c) => net.Network.joinRoom(c), code);
    clients.push(page);
    return { page, link };
  };
  const poor = { delay: Number(arg('rtt', 60)) / 2, loss: Number(arg('loss', 0.02)) };
  const first = await join('the first');
  await host.evaluate(() => net.load());
  await first.page.waitForFunction(() => net.up(), null, { timeout: 60000 });
  await quiet(host, true);
  await sleep(1500);
  await same(host, first.page, 'the first, before anything happens,');
  let stats = (await host.evaluate(() => net.Network.getStats())).channel;
  console.log(`     told of ${stats.born} new units and ${stats.units} moves, ${(stats.bytes / 1024).toFixed(1)} KB`);
  Object.assign(first.link, poor);
  await quiet(host, false);
  await sleep(Number(arg('seconds', 8)) * 1000);
  // One that comes in the middle of it, whose create() is not even the same.
  const late = await join('the late one', '&odd=1');
  Object.assign(late.link, poor);
  await late.page.waitForFunction(() => net.up(), null, { timeout: 60000 });
  await sleep(Number(arg('seconds', 8)) * 500);
  await quiet(host, true);
  await sleep(Number(arg('settle', 3)) * 1000);
  for (const [page, who] of [[first.page, 'the first'], [late.page, 'the late one']]) {
    await same(host, page, who);
    const { channel, puppets } = await page.evaluate(() => net.Network.getStats());
    check(channel.refused === 0 && puppets.refused === 0, `${who} refused no packet; ${puppets.born} born there and ${puppets.gone} gone`);
  }
  stats = (await host.evaluate(() => net.Network.getStats())).channel;
  for (const c of stats.clients) console.log(`     player ${c.player}: ${c.born} new, ${c.gone} gone, ${c.units} moves, ${(c.cells / 1024).toFixed(0)} KB of fields in ${c.sends} sends, ${(c.bytes / 1024).toFixed(0)} KB`);
  const refused = await first.page.evaluate(() => {
    const { Gnat } = net.module;
    return [Gnat.spawn({ x: 1, y: 1 }), Gnat.spawnIndex({ x: 1, y: 1 })];
  });
  check(refused[0] === null && refused[1] === -1, 'a client spawns none of its own');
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
