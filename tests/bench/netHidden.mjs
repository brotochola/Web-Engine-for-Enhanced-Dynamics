#!/usr/bin/env node
/**
 * Two players in two tabs of one window, so that one of the two is always hidden (docs/internal/MULTIPLAYER_PLAN.md, stage 7):
 * the host's game goes on while nobody sees its page, a player whose page is hidden lets go of its keys and finds everything
 * where it is when it comes back, and a host that pauses is waited for.
 *
 *   xvfb-run -a node tests/bench/netHidden.mjs [--chromium path] [--units 300]
 *
 * It drives Chrome over its own protocol: Playwright makes every page think that it is seen. It needs a display (xvfb-run
 * gives it one). It fails (exit code 1) on the first thing that is not so.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

const chrome = arg('chromium', ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync));
if (!chrome) throw new Error('no Chrome found: --chromium <path>');
const debugPort = 9300 + (process.pid % 500);
const port = 8100 + (process.pid % 800);
const server = spawn(process.execPath, [path.join(root, 'server/node_server.js')], { env: { ...process.env, PORT: String(port), WEED_HOT_RELOAD: '0' }, stdio: 'ignore' });
const browser = spawn(chrome, [
  `--remote-debugging-port=${debugPort}`, `--user-data-dir=${mkdtempSync(path.join(os.tmpdir(), 'weed-hidden-'))}`, '--no-sandbox', '--no-first-run',
  '--no-default-browser-check', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--allow-loopback-in-peer-connection', 'about:blank',
], { stdio: 'ignore' });

/** Chrome's protocol, one socket for every tab. */
async function connect() {
  let url = null;
  for (let tries = 0; tries < 60 && url === null; tries++) {
    await sleep(200);
    url = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then((r) => r.json()).then((v) => v.webSocketDebuggerUrl, () => null);
  }
  const socket = new WebSocket(url);
  await new Promise((resolve) => {
    socket.onopen = resolve;
  });
  let last = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = (e) => {
    const message = JSON.parse(e.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, ({ result, error }) => (error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result)));
    socket.send(JSON.stringify({ id: last, method, params, sessionId }));
  });
  return {
    errors,
    async tab(address) {
      const { targetId } = await send('Target.createTarget', { url: address });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Runtime.enable', {}, sessionId);
      const evaluate = async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      };
      return {
        evaluate,
        async until(expression, what, ms = 30000) {
          for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await evaluate(expression).catch(() => false)) return check(true, what);
          return check(false, what);
        },
        front: () => send('Target.activateTarget', { targetId }),
      };
    },
  };
}

try {
  const protocol = await connect();
  const address = `http://localhost:${port}/tests/bench/netScenes/index.html?scene=roomNetScene&players=3`;
  const host = await protocol.tab(address);
  await host.until('window.ready === true', "the host's page");
  const code = await host.evaluate('net.Network.createRoom()');
  await host.evaluate('net.load()');
  const client = await protocol.tab(address);
  await client.until('window.ready === true', "the client's page");
  await client.evaluate(`net.Network.joinRoom('${code}').then(() => 1)`);
  await client.until('net.up()', "the host's scene is up on the client, while the host's page is hidden");
  await host.until('net.scene().sheep.size === 2', 'and the host, unseen, made its sheep');
  await sleep(1000);
  check(await host.evaluate('document.visibilityState') === 'hidden' && await client.evaluate('document.visibilityState') === 'visible', "the client's tab is in front");

  /** Frames a second of the page's loop and of logic0, and packets that come, for two seconds. */
  const rates = async (page) => {
    const look = () => page.evaluate('net.Network.getStats().then((s) => ({ at: performance.now(), main: net.scene().mainFrameNumber, logic: net.totals().logic.frames, packets: s.channel.packets }))');
    const a = await look();
    await sleep(2000);
    const b = await look();
    const of = (key) => Math.round(((b[key] - a[key]) * 1000) / (b.at - a.at));
    return { main: of('main'), logic: of('logic'), packets: of('packets') };
  };
  const unseen = await rates(host);
  check(unseen.main > 45 && unseen.main < 75 && unseen.logic > 45 && unseen.logic < 75, `the hidden host plays on: its page ${unseen.main} frames a second, its logic ${unseen.logic}`);
  const heard = await rates(client);
  check(heard.packets >= 9, `and the client hears it, ${heard.packets} packets a second`);
  check(await client.evaluate("net.Network.connectionState === 'connected' && net.Network.isPlayerAway(0) && !net.Network.isPlayerAway(net.Network.myPlayerId)"), 'the client knows that the host is on another page');

  // The client's keys, on a host that nobody sees.
  const key = (type, k) => client.evaluate(`window.dispatchEvent(new KeyboardEvent('${type}', { key: '${k}' })), 1`);
  const sheepX = () => host.evaluate('net.scene().sheep.get(1).x');
  const x0 = await sheepX();
  await key('keydown', 'd');
  await sleep(700);
  const x1 = await sheepX();
  check(x1 - x0 > 40, `its key moves its sheep there, ${(x1 - x0).toFixed(0)} px`);

  // It goes to another page with the key held.
  await host.front();
  await host.until('net.Network.isPlayerAway(1)', "the client's page is hidden, and the host knows", 3000);
  await sleep(200);
  const x2 = await sheepX();
  await sleep(1000);
  check(Math.abs(await sheepX() - x2) < 0.01, 'the key it held is let go of');
  const seen = await rates(host);
  check(seen.main > 45 && seen.main < 75 && seen.logic > 45 && seen.logic < 75, `the host is seen, and goes as before: ${seen.main} and ${seen.logic} frames a second`);
  const index = await host.evaluate('net.scene().sheep.get(0).x = 777, net.scene().sheep.get(0).index');
  const states = await client.evaluate('window.states = [], net.Network.onConnectionStateChanged((s) => states.push(s)), 1');
  check(states === 1, 'listening');
  await client.front();
  await host.until('!net.Network.isPlayerAway(1)', 'it is back');
  await client.until(`Math.abs(WEEDOf().Transform.x[${index}] - 777) < 1`, 'and sees what moved meanwhile', 3000);
  await sleep(1700);
  check(await client.evaluate('states.length') === 0, 'without a word of waiting');

  // The host stops the game, and goes on.
  await host.evaluate('net.scene().pause()');
  await client.until("net.Network.connectionState === 'waiting' && states.at(-1) === 'waiting'", 'the host pauses: its client waits', 5000);
  await host.evaluate('net.scene().resume()');
  await client.until("net.Network.connectionState === 'connected' && states.at(-1) === 'connected'", 'and goes on with it', 5000);
  await client.evaluate('net.Network.leaveRoom().then(() => 1)');
  await host.until('net.scene().sheep.size === 1 || net.Network.playerIds.length === 1', 'the last one leaves', 5000);
  await sleep(1500);
  const alone = await rates(host);
  check(alone.main <= 2, `and a hidden page with nobody else to play for rests (${alone.main} frames a second)`);
  for (const text of protocol.errors) check(false, text.slice(0, 300));
} catch (error) {
  failures.push(String(error?.stack || error).slice(0, 600));
} finally {
  browser.kill();
  server.kill();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} not so:\n${failures.join('\n')}`);
  process.exitCode = 1;
}
process.exit();
