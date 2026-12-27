#!/usr/bin/env node
/**
 * A room of several pages (docs/internal/MULTIPLAYER_PLAN.md): who comes, who leaves, each one's keyboard and mouse on the
 * host, the messages every way, a room that is full.
 *
 *   node tests/bench/netRoom.mjs [--clients 3] [--rtt 60] [--loss 0.02] [--chromium path] [--headed] [--log]
 *
 * It fails (exit code 1) on the first thing that is not so.
 */
import { makePages, sleep } from './netPages.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const CLIENTS = Number(arg('clients', 3));
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

const problems = [];
const pages = await makePages({
  chromiumPath: arg('chromium', null), headed: argv.includes('--headed'), log: argv.includes('--log'), problem: (text) => problems.push(text),
});
const url = `/tests/bench/netScenes/index.html?scene=roomNetScene&players=${CLIENTS + 1}`;
/** Until fn(arg) is true in the page. */
const until = (page, fn, value, what, timeout = 15000) => page.waitForFunction(fn, value, { timeout }).then(() => check(true, what), () => check(false, what));

try {
  const host = await pages.host(url);
  await host.waitForFunction(() => window.ready === true);
  const code = await host.evaluate(() => net.Network.createRoom());
  await host.evaluate(() => net.load());
  await until(host, () => net.scene().heard.some(([what, id]) => what === 'join' && id === 0), null, "the host's own player joins");

  const clients = [];
  const join = async (seat) => {
    const { page, link } = await pages.client(url);
    await page.waitForFunction(() => window.ready === true);
    await page.evaluate((c) => net.Network.joinRoom(c), code);
    Object.assign(link, { delay: Number(arg('rtt', 0)) / 2, loss: Number(arg('loss', 0)) });
    await page.waitForFunction(() => net.up(), null, { timeout: 60000 });
    await until(host, (id) => net.scene().heard.some(([what, who]) => what === 'join' && who === id) && net.Network.isPlayerConnected(id), seat, `player ${seat} joins`);
    clients[seat] = page;
    return page;
  };
  for (let seat = 1; seat <= CLIENTS; seat++) await join(seat);

  const all = [host, ...clients.slice(1)];
  for (const [seat, page] of all.entries()) {
    await until(page, (n) => net.Network.playerIds.length === n, CLIENTS + 1, `player ${seat} sees ${CLIENTS + 1} players`);
    const me = await page.evaluate(() => ({ me: net.Network.myPlayerId, isHost: net.Network.isHost, ids: net.Network.playerIds, mine: net.Network.playerIds.filter((id) => id === net.Network.myPlayerId).length, inRoom: net.Network.playerCountInRoom }));
    check(me.me === seat && me.isHost === (seat === 0) && me.mine === 1 && me.ids.join() === [...all.keys()].join() && me.inRoom === CLIENTS + 1, `player ${seat} knows who it is`);
  }

  /** Until a page has the sheep of these players, each where the host has it. */
  const flock = async (page, ids, what) => {
    const there = await host.evaluate(() => [...net.scene().sheep].map(([id, sheep]) => [id, sheep.index]));
    await until(page, ([sheep, n]) => {
      const { Transform } = WEEDOf();
      const { Sheep } = net.module;
      const { PlayerInput } = window.WEEDOf();
      let alive = 0;
      for (let i = Sheep.startIndex; i < Sheep.endIndex; i++) alive += Transform.active[i];
      return alive === n && sheep.every(([id, i]) => Transform.active[i] === 1 && PlayerInput.playerId[i] === id);
    }, [there, ids], what);
  };
  for (const [seat, page] of all.entries()) await flock(page, CLIENTS + 1, `player ${seat} sees the ${CLIENTS + 1} sheep`);

  // A full room says so.
  const { page: late } = await pages.client(url, 'one too many');
  await late.waitForFunction(() => window.ready === true);
  const no = await late.evaluate((c) => net.Network.joinRoom(c).then(() => 'in', (e) => e.message), code);
  check(/full/.test(no), `one too many is told: ${no}`);
  await late.close();

  // Each one's keys move its own sheep, on the host.
  const state = () => host.evaluate(() => [...net.scene().sheep].map(([id, sheep]) => ({ id, x: sheep.x, jumps: sheep.wool.jumps, clicks: sheep.wool.clicks, atX: sheep.wool.atX })));
  const before = await state();
  for (let seat = 1; seat <= CLIENTS; seat++) {
    const page = clients[seat];
    await page.keyboard.down(seat % 2 ? 'd' : 'a');
    await page.keyboard.press(' ');
    await sleep(60);
    await page.keyboard.press(' ');
    await page.mouse.move(100 + seat * 40, 120);
    await page.mouse.click(100 + seat * 40, 120);
    await sleep(400);
    await page.keyboard.up(seat % 2 ? 'd' : 'a');
  }
  await sleep(700);
  const after = await state();
  for (let seat = 1; seat <= CLIENTS; seat++) {
    const [a, b] = [before, after].map((s) => s.find((sheep) => sheep.id === seat));
    const went = b.x - a.x;
    check((seat % 2 ? went : -went) > 20, `player ${seat}'s sheep went ${went.toFixed(0)} px by its keys`);
    check(b.jumps - a.jumps === 2 && b.clicks - a.clicks === 1, `player ${seat} pressed ${b.jumps - a.jumps} times and clicked ${b.clicks - a.clicks}`);
    const own = await clients[seat].evaluate(() => WEEDMouse());
    check(Math.abs(b.atX - own) < 0.01, `the host has its mouse at ${b.atX.toFixed(1)}, where it is`);
  }
  check(after[0].x === before[0].x && after[0].jumps === 0, "the host's own did not move");
  await sleep(300);
  const settled = await state();
  await sleep(300);
  check(JSON.stringify(settled) === JSON.stringify(await state()), 'let go is let go');

  // Messages: a client's to the host, the host's to that one alone, and a worker's to everyone.
  await clients[1].evaluate(() => net.Network.sendToHost('build', { what: 'barn', at: new Float32Array([1, 2, 3]) }));
  await until(host, () => net.scene().heard.some((h) => h.join() === 'build,barn,3,1'), null, "the host hears player 1's message as player 1's");
  await until(clients[1], () => net.scene().heard.some((h) => h.join() === 'built,barn,0'), null, 'player 1 hears the answer, from player 0');
  for (const [seat, page] of all.entries()) {
    const heard = await page.evaluate(() => net.scene().heard.filter(([what]) => what === 'jumped').map(([, id]) => id).sort().join());
    check(heard === clients.slice(1).flatMap((_, i) => [i + 1, i + 1]).join(), `player ${seat} heard each jump once, said by a worker (${heard})`);
  }
  for (const [seat, page] of all.entries()) {
    const marks = await page.evaluate(() => net.module.Mark.getAllActive().length);
    check(marks === 2 * CLIENTS, `player ${seat} sees ${marks} marks, one for each jump: a tick that runs on two pages spawns once`);
  }
  if (CLIENTS > 1) check(await clients[2].evaluate(() => !net.scene().heard.some(([what]) => what === 'built')), 'and player 2 does not hear what was for player 1');
  const said = await clients[1].evaluate(() => {
    try {
      net.Network.sendToAllPlayers('all', 1);
      return '';
    } catch (e) {
      return e.message;
    }
  });
  check(/only the host/.test(said), 'a client cannot speak to everyone');

  // One leaves, its seat is another's, who finds nothing pressed.
  await clients[1].keyboard.down('d');
  await sleep(300);
  await clients[1].close();
  await until(host, () => net.scene().heard.some((h) => h.join() === 'leave,1,false'), null, 'player 1 leaves');
  if (CLIENTS > 1) {
    await until(clients[2], (n) => net.Network.playerIds.length === n && !net.Network.isPlayerConnected(1), CLIENTS, 'and the others see it');
    await flock(clients[2], CLIENTS, 'and its sheep gone');
  }
  await host.evaluate(() => { net.scene().heard.length = 0; });
  await join(1);
  const [x0] = (await state()).filter((s) => s.id === 1).map((s) => s.x);
  await sleep(400);
  const [again] = (await state()).filter((s) => s.id === 1);
  check(again.x === x0 && again.jumps === 0, "who takes its place starts with nothing pressed");
  await flock(clients[1], CLIENTS + 1, 'it sees the sheep of those who were there, and its own');
  if (CLIENTS > 1) {
    await until(clients[2], (n) => net.Network.playerIds.length === n, CLIENTS + 1, 'and is one more for the others');
    await flock(clients[2], CLIENTS + 1, 'with a sheep');
  }

  // The host's page goes.
  await host.close();
  await until(clients[1], () => net.Network.connectionState === 'disconnected' && net.Network.playerIds.length === 1, null, 'the host leaves, and its clients are told');
} catch (error) {
  failures.push(String(error?.stack || error).slice(0, 600));
} finally {
  await pages.close();
}
for (const text of problems) check(false, text);
if (failures.length > 0) {
  console.error(`\n${failures.length} not so:\n${failures.join('\n')}`);
  process.exitCode = 1;
}
process.exit();
