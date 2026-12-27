// The pages of the network's checks (netTwoPages.mjs, netRoom.mjs): one Chromium, the engine from source, a host's page and as
// many clients' as asked for, with real WebRTC between them through a UDP relay for each client that delays and drops.

import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Two sockets, one for each page to think the other is at; what comes in one leaves by the other, late or never. */
async function makeRelay() {
  let sockets = null;
  /** Where each page really is. */
  let at = null;
  const link = { delay: 0, loss: 0, dropped: 0, bytes: { host: 0, client: 0 }, move: null };
  // The host sends to the socket that stands for the client, and hears from it.
  const wire = (from, to) => {
    const [mine, places] = [sockets, at];
    mine[to].on('message', (message, sender) => {
      places[from] = sender;
      link.bytes[from] += message.length;
      if (Math.random() < link.loss) {
        link.dropped++;
        return;
      }
      const send = () => places[to] && mine === sockets && mine[from].send(message, places[to].port, places[to].address);
      if (link.delay > 0) setTimeout(send, link.delay);
      else send();
    });
  };
  /** Other sockets, and nothing more through the ones there were: a page that goes from one network to another. */
  link.move = async () => {
    const old = sockets;
    sockets = { host: dgram.createSocket('udp4'), client: dgram.createSocket('udp4') };
    at = { host: null, client: null };
    for (const s of Object.values(sockets)) await new Promise((resolve) => s.bind(0, '127.0.0.1', resolve));
    wire('host', 'client');
    wire('client', 'host');
    if (old !== null) for (const s of Object.values(old)) s.close();
  };
  await link.move();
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

/**
 * The browser and its server.
 * @param {{ chromiumPath?: string | null, headed?: boolean, v8Log?: string, log?: boolean,
 *   problem: (text: string) => void }} options problem: an error of a page
 */
export async function makePages({ chromiumPath = null, headed = false, v8Log = '', log = false, problem }) {
  const port = 8100 + (process.pid % 800);
  const server = spawn(process.execPath, [path.join(root, 'server/node_server.js')], {
    env: { ...process.env, PORT: String(port), WEED_HOT_RELOAD: '0' },
    stdio: 'ignore',
  });
  const browser = await chromium.launch({
    ...(chromiumPath ? { executablePath: chromiumPath } : { channel: 'chrome' }),
    headless: !headed,
    args: [
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--allow-loopback-in-peer-connection',
      '--enable-unsafe-swiftshader',
      '--mute-audio',
      // Every page runs, whichever is in front.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      ...(v8Log ? ['--no-sandbox', `--js-flags=--log-deopt --logfile=${path.resolve(v8Log)}/v8-%p.log`] : []),
    ],
  });
  await sleep(800);
  const context = await browser.newContext({ viewport: { width: 500, height: 300 } });
  /** The clients' relays; the last one's is the one that connects: they join one after another. */
  const relays = [];
  const open = async (whose, url, relayFor) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => problem(`${whose}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('404')) problem(`${whose}: ${m.text().slice(0, 300)}`);
      else if (log) console.log(whose, m.text().slice(0, 200));
    });
    await page.exposeFunction('relayCandidate', (init) => relayFor(init));
    await page.addInitScript(() => {
      const add = RTCPeerConnection.prototype.addIceCandidate;
      RTCPeerConnection.prototype.addIceCandidate = async function (init) {
        const c = init && (await window.relayCandidate(init.toJSON ? init.toJSON() : init));
        return c ? add.call(this, c) : undefined;
      };
    });
    await page.goto(`http://localhost:${port}${url}`);
    return page;
  };
  return {
    browser,
    host: (url) => open('host', url, (init) => relays[relays.length - 1].candidate('client', init)),
    /** @returns {Promise<{ page: import('playwright-core').Page, link: { delay: number, loss: number, bytes: { host: number, client: number } } }>} */
    async client(url, whose = `client ${relays.length + 1}`) {
      const relay = await makeRelay();
      relays.push(relay);
      return { page: await open(whose, url, (init) => relay.candidate('host', init)), link: relay.link };
    },
    async close() {
      await browser.close();
      for (const relay of relays) relay.close();
      server.kill();
    },
  };
}
