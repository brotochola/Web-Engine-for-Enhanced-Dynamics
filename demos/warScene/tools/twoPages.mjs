#!/usr/bin/env node
// twoPages.mjs: a war for two (room.js) between two real pages, from the room to the end, in a minute and a half: do both see the
// same war, is each told how it ended, does the machine take the red when its player leaves, and can that player come back.
//
//   node demos/warScene/tools/twoPages.mjs [--army 60] [--steel 1] [--out <folder for pictures>]
//
// Between them 60 ms there and back, and one packet in a hundred is lost (tests/bench/netPages.mjs). One browser at a time on the
// owner's PC: take tests/results' lock. From Git Bash, with MSYS_NO_PATHCONV=1.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../../../tests/bench/microbenchHelpers.mjs';
import { makePages, sleep } from '../../../tests/bench/netPages.mjs';

const args = parseArgs();
const army = Number(args.army) || 60;
const steel = Number(args.steel) === 1 ? '' : '&steel=0';
const out = args.out ? path.resolve(args.out) : null;
if (out) fs.mkdirSync(out, { recursive: true });

let bad = 0;
const began = performance.now();
const check = (ok, what) => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${((performance.now() - began) / 1000).toFixed(0)} s: ${what}`);
};

/** In the page: window.__about() says what it sees of the war. */
const setup = async () => {
  const { Network, Transform } = (await import('/src/index.js')).default;
  const { Unit } = await import('/demos/warScene/unit.js');
  const { War } = await import('/demos/warScene/war.js');
  const { ARMY } = await import('/demos/warScene/soldier.js');
  const { Vehicle } = await import('/demos/warScene/vehicle.js');
  const { Wreck } = await import('/demos/warScene/wreck.js');
  window.__about = () => {
    const scene = window.game.currentScene;
    const alive = (C, side) => [...C.getAllActive()].filter((i) => Unit.side[i] === side && Unit.health[i] > 0);
    return {
      catching: Network.isCatchingUp, players: Network.playerIds.length, side: scene.head.side, phase: War.phase[0], round: War.round[0],
      men: [0, 1].map((side) => alive(ARMY[side], side).length), steel: [0, 1].map((side) => alive(Vehicle, side).length),
      at: [...ARMY, Vehicle].flatMap((C) => [0, 1].flatMap((side) => alive(C, side))).map((i) => [i, Transform.x[i], Transform.y[i]]),
      wrecks: [...Wreck.getAllActive()].map((i) => [i, Transform.x[i], Transform.y[i]]),
      lost: [War.lostMen.load(0), War.lostMen.load(1), War.lostSteel.load(0), War.lostSteel.load(1)],
      asleep: scene.rivals.map((rival) => rival.asleep), screen: scene.hud.screen.hidden ? '' : scene.hud.screen.textContent,
    };
  };
};
const about = (page) => page.evaluate(() => window.__about());
const until = (page, what, ms) => page.waitForFunction(what, null, { timeout: ms, polling: 250 });
const shot = (page, name) => (out ? page.screenshot({ path: path.join(out, `${name}.png`) }) : null);
/** Everybody of that page's side to `dx` px from where it looks, fighting whoever is on the way. */
const charge = (page, dx) => page.evaluate((to) => {
  const { controls } = window.game.currentScene;
  controls.army();
  controls.smart(controls.view.x + to, controls.view.y, true);
}, dx);

/** How far apart the same ones are on both, px on average; and which only one of them has. */
function apart(h, c, what = 'at') {
  const there = new Map(h[what].map(([i, x, y]) => [i, [x, y]]));
  const alone = [];
  let sum = 0;
  let both = 0;
  for (const [i, x, y] of c[what]) {
    const at = there.get(i);
    if (!at) {
      alone.push(i);
      continue;
    }
    there.delete(i);
    sum += Math.sqrt((at[0] - x) ** 2 + (at[1] - y) ** 2);
    both++;
  }
  return { px: sum / Math.max(1, both), alone: [...alone, ...there.keys()] };
}
/**
 * Both pages at once. The other hears a little later, so while they fight it has some that have just died on the host: those have to
 * be the same on both a second after. One that is not is a ghost.
 */
const look = async (host, client, when) => {
  const both = () => Promise.all([about(host), about(client)]);
  const [h, c] = await both();
  const { px, alone } = apart(h, c);
  let ghosts = [];
  if (alone.length > 0) {
    await sleep(1000);
    const later = new Set(apart(...await both()).alone);
    ghosts = alone.filter((i) => later.has(i));
  }
  check(px < 25 && ghosts.length === 0, `${when}: ${h.men} men and ${h.steel} tanks on the host, ${c.men} and ${c.steel} on the other; ${px.toFixed(1)} px apart; ${alone.length} on one page only, and a second later ${ghosts.length} of them`);
  return [h, c];
};

const problems = [];
const pages = await makePages({ problem: (text) => problems.push(text) });
const ready = async (page) => {
  await page.setViewportSize({ width: 1000, height: 620 });
  await until(page, () => window.game?.currentScene?.room, 90000);
  await page.evaluate(setup);
};
const enter = async (code) => {
  const { page, link } = await pages.client(`/demos/warScene/index.html?src=1&signaling=local&join=${code}`);
  await ready(page);
  Object.assign(link, { delay: 30, loss: 0.01 });
  await until(page, () => window.__about().phase === 1 && !window.__about().catching && window.__about().screen === '', 60000);
  await sleep(1500);
  return page;
};

try {
  const host = await pages.host(`/demos/warScene/index.html?src=1&signaling=local&room=new&mode=battle&army=${army}${steel}&grass=20000`);
  await ready(host);
  await shot(host, 'room');
  const code = await host.evaluate(async () => (await import('/src/index.js')).default.Network.roomCode);
  const client = await enter(code);
  let [h, c] = await look(host, client, 'as it begins');
  check(h.side === 0 && c.side === 1 && h.asleep.every(Boolean), 'the host leads the blue, the other the red, and the machine nobody');

  await charge(host, 900);
  await charge(client, -900);
  await sleep(9000);
  await look(host, client, 'as they fight');
  await shot(host, 'fight-host');
  await shot(client, 'fight-other');
  await until(host, () => Math.min(...window.__about().men) < 12, 40000).catch(() => {});
  // Whoever has fewer falls at once: the last few may stand far from one another for long.
  await host.evaluate(async () => {
    const { hurt } = await import('/demos/warScene/unit.js');
    const { ARMY } = await import('/demos/warScene/soldier.js');
    const { Vehicle } = await import('/demos/warScene/vehicle.js');
    const { Unit } = await import('/demos/warScene/unit.js');
    const [blue, red] = window.__about().men;
    const side = blue <= red ? 0 : 1;
    for (const i of [...ARMY[side].getAllActive(), ...Vehicle.getAllActive()]) if (Unit.side[i] === side) hurt(i, 1e6, 0, 0, 0, 0);
  });
  await until(host, () => window.__about().phase === 2, 20000);
  await until(client, () => /Victory|Defeat/.test(window.__about().screen), 10000).catch(() => {});
  [h, c] = [await about(host), await about(client)];
  const word = ({ screen }) => screen.match(/Victory|Defeat/)?.[0] ?? 'nothing';
  check([word(h), word(c)].sort().join() === 'Defeat,Victory', `one is told ${word(h)}, the other ${word(c)}`);
  check(String(h.lost) === String(c.lost), `and the same losses: ${h.lost}; ${c.lost}`);
  const hulks = apart(h, c, 'wrecks');
  check(h.wrecks.length === h.lost[2] + h.lost[3] && hulks.alone.length === 0 && hulks.px < 3, `${h.wrecks.length} wrecks on the host, ${c.wrecks.length} on the other, ${hulks.px.toFixed(1)} px apart`);
  await shot(host, 'end-host');
  await shot(client, 'end-other');

  await host.evaluate(() => window.game.currentScene.room.begin());
  await until(client, () => window.__about().phase === 1 && window.__about().screen === '', 20000);
  await sleep(1500);
  [h, c] = await look(host, client, 'another war');
  check(h.round === c.round && String(c.lost) === '0,0,0,0', `its round ${h.round}, ${c.round}, and nobody lost yet`);

  await client.close();
  await until(host, () => window.__about().players === 1, 40000);
  check((await about(host)).asleep.every((asleep) => asleep === false), 'the other player left: the machine leads the red');
  await charge(host, 900);
  await sleep(5000);
  const again = await enter(code);
  [h, c] = await look(host, again, 'back, in the middle of it');
  check(c.side === 1 && h.asleep.every(Boolean), 'and leads the red again');
  await shot(again, 'back-other');
  await host.close();
  await until(again, () => /The host left/.test(window.__about().screen), 60000);
  check(true, 'the host left, and the other is told');
} catch (error) {
  check(false, String(error).slice(0, 600));
}
check(problems.length === 0, `no errors on the pages: ${problems.length} ${[...new Set(problems)].slice(0, 8).join('\n        ')}`);
await pages.close();
process.exit(bad ? 1 : 0);
