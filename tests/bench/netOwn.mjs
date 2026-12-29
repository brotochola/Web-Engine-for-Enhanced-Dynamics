#!/usr/bin/env node
/**
 * One's own character over a late link (docs/internal/MULTIPLAYER_PLAN.md, stage 3): how soon it answers its player's keys on
 * that player's page, how evenly it goes, and how much the host puts it right.
 *
 *   node tests/bench/netOwn.mjs [--rtt 100] [--loss 0.01] [--seconds 20] [--query push=3] [--query predict=0] [--json]
 *                               [--chromium path] [--headed] [--log]
 *
 * It fails (exit code 1) when, with prediction on, it does not answer in the frame that reads the key, or ends elsewhere than
 * where the host has it.
 */
import { makePages, sleep } from './netPages.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);
const SECONDS = Number(arg('seconds', 20));
const query = argv.flatMap((a, i) => (a === '--query' ? [argv[i + 1]] : [])).join('&');
const predicted = !/predict=0/.test(query);
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  if (!flag('json')) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const SPEED = 0.25;

const pages = await makePages({ chromiumPath: arg('chromium', null), headed: flag('headed'), log: flag('log'), problem: (text) => failures.push(text) });
try {
  const url = `/tests/bench/netScenes/index.html?scene=ownNetScene&${query}`;
  const host = await pages.host(url);
  const { page: client, link } = await pages.client(url, 'client');
  for (const page of [host, client]) await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const code = await host.evaluate(() => net.Network.createRoom());
  await client.evaluate((c) => net.Network.joinRoom(c), code);
  await host.evaluate(() => net.load());
  await client.waitForFunction(() => net.up(), null, { timeout: 90000 });
  await sleep(1500);
  Object.assign(link, { delay: Number(arg('rtt', 100)) / 2, loss: Number(arg('loss', 0)) });
  await sleep(3000);
  const from = [await host.evaluate(() => net.scene().trail().length), await client.evaluate(() => net.scene().trail().length)];
  // A key now, another then, some together, as somebody who runs from side to side.
  await client.evaluate((ms) => new Promise((resolve) => {
    const down = new Set();
    const until = performance.now() + ms;
    const say = (type, key) => window.dispatchEvent(new KeyboardEvent(type, { key }));
    let seed = 5;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const step = () => {
      const over = performance.now() > until;
      for (const key of ['w', 'a', 's', 'd']) {
        const on = !over && rnd() < 0.35;
        if (on === down.has(key)) continue;
        say(on ? 'keydown' : 'keyup', key);
        if (on) down.add(key);
        else down.delete(key);
      }
      if (over) resolve();
      else setTimeout(step, 60 + rnd() * 500);
    };
    step();
  }), SECONDS * 1000);
  await sleep(1500);
  // A shove of the host's own (?push=) that has just happened is still on its way here: it is waited for.
  const shovedNow = () => host.evaluate(() => net.scene().trail().slice(-60).some((row, k, last) => k > 0 && Math.abs(row[2] - last[k - 1][2]) > 30));
  while (await shovedNow()) await sleep(200);
  const rows = [await host.evaluate((f) => net.scene().trail(f), from[0]), await client.evaluate((f) => net.scene().trail(f), from[1])];
  const stats = await client.evaluate(() => net.Network.getStats());

  /** After each change of the keys that makes it go another way, how long until it does. */
  const answers = (trail) => {
    const out = [];
    for (let k = 1; k < trail.length - 1; k++) {
      const [dx, dy] = [trail[k][3], trail[k][4]];
      if (dx === trail[k - 1][3] && dy === trail[k - 1][4]) continue;
      if ((dx === 0 && dy === 0) || (trail[k - 1][3] !== 0 || trail[k - 1][4] !== 0)) continue;
      for (let j = k; j < trail.length && trail[j][3] === dx && trail[j][4] === dy; j++) {
        const [mx, my] = [trail[j][1] - trail[j - 1][1], trail[j][2] - trail[j - 1][2]];
        if (mx * dx + my * dy > 0.8) {
          out.push({ ms: trail[j][0] - trail[k][0], frames: j - k });
          break;
        }
      }
    }
    return out;
  };
  const answered = answers(rows[1]);
  const mid = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
  // What it went by between two frames against what its keys ask, where nothing stops it.
  let off = 0;
  let most = 0;
  let frames = 0;
  for (let k = 1; k < rows[1].length; k++) {
    const [a, b] = [rows[1][k - 1], rows[1][k]];
    for (const axis of [1, 2]) {
      const went = b[axis] - a[axis];
      const asked = b[axis + 2] * SPEED * (b[0] - a[0]);
      if (b[axis + 2] !== 0 && Math.abs(went) < 1e-6) continue; // a pillar
      const d = Math.abs(went - asked);
      off += d;
      most = Math.max(most, d);
    }
    frames++;
  }
  const [h, c] = rows.map((r) => r[r.length - 1]);
  const apart = Math.sqrt((h[1] - c[1]) ** 2 + (h[2] - c[2]) ** 2);
  const result = {
    changes: answered.length, answerMs: mid(answered.map((a) => a.ms)), answerFrames: mid(answered.map((a) => a.frames)), slowest: Math.max(...answered.map((a) => a.frames)),
    unevenPx: off / frames, mostUnevenPx: most, apartPx: apart, aimApart: Math.abs(h[5] - c[5]), prediction: stats?.puppets?.prediction ?? null, stats,
  };
  if (flag('json')) console.log(JSON.stringify(result));
  else {
    console.log(`     it answers in ${result.answerFrames} frames, ${result.answerMs.toFixed(1)} ms (${result.changes} changes; the slowest ${result.slowest} frames)`);
    console.log(`     between two frames it is ${result.unevenPx.toFixed(2)} px from what its keys ask, ${result.mostUnevenPx.toFixed(1)} at most`);
    console.log(`     at the end ${apart.toFixed(2)} px from where the host has it, its aim ${result.aimApart.toFixed(3)} rad`);
    console.log(`     ${JSON.stringify(result.prediction)}`);
  }
  if (predicted) {
    check(result.answerFrames === 0 && result.slowest <= 1, 'it answers in the frame that reads the key');
    check(apart < 0.6, 'and ends where the host has it');
  }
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
