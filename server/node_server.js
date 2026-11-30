#!/usr/bin/env node
/**
 * Simple Node.js HTTP server with CORS headers for SharedArrayBuffer support.
 * Enables Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy.
 *
 * --sw (npm run dev:sw): no isolation headers, as GitHub Pages or a plain static
 * host serves a game, and /weed-sw.js is the engine's isolation service worker, so
 * pages become isolated through it (DX-SW). Its own port by default (8090), so the
 * service worker the browser keeps never lands on the usual dev origin.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { devBanner } from './devBanner.js';
import { serveStaticFile, listenHost, listenAddresses, listenFrom } from './staticFiles.js';

const SW_MODE = process.argv.includes('--sw');
const PORT = Number(process.env.PORT) || (SW_MODE ? 8090 : 8000);
// This machine only, unless --host or WEED_HOST opens it to the network (review N-80: it listened on every interface).
const HOST = listenHost(process.argv, process.env);
const ISOLATION_WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/workers/isolationServiceWorker.js');
/** What makes a page cross-origin isolated; left out in --sw mode, where weed-sw.js adds it. */
const ISOLATION_HEADERS = SW_MODE
  ? {}
  : {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'cross-origin', // Allow COEP to load resources
  };

// Hot reload: a change under the served folder pings /__weed/reload (Server-Sent
// Events), on the streams of the pages it can matter to (changeReachesPage). The
// engine's debug build puts a changed game script into the running game; other
// changes reload the page and restore the scene. WEED_HOT_RELOAD=0 turns it off.
const HOT_RELOAD = process.env.WEED_HOT_RELOAD !== '0';
// A page of the demos asks for hundreds of modules: by default only failures are logged, so the
// banner stays readable. WEED_LOG_REQUESTS=1 logs every request.
const LOG_REQUESTS = process.env.WEED_LOG_REQUESTS === '1';
/** Each open stream, and the top folder of the page that opened it (see changeReachesPage). */
const reloadClients = new Map();
const WATCHED_EXT = new Set(['.js', '.mjs', '.json', '.frag', '.vert', '.glsl', '.wgsl', '.png', '.jpg', '.css', '.html']);
const IGNORED = /(^|[\\/])(node_modules|\.git|dist|scratch|\.claude)([\\/]|$)|(^|[\\/])tests[\\/]results([\\/]|$)/;
let reloadTimer = null;
/** The files changed in the current burst, in order. */
const burstFiles = [];

/**
 * The top folder of the page behind a stream ('' for a page at the site root), from the request's Referer;
 * null when the browser sent none.
 * @param {string|undefined} referer
 * @returns {string|null}
 */
function pageTopFolder(referer) {
  if (!referer) return null;
  let pathname;
  try {
    pathname = new URL(referer).pathname;
  } catch {
    return null;
  }
  const parts = decodeURIComponent(pathname).split('/').filter(Boolean);
  return parts.length > 1 ? parts[0] : '';
}

/**
 * Whether a change can matter to a page: the engine (src/) is everyone's, any other file only its own top
 * folder's (demos/ for a demo, docs/ for the register page). So the docs, the tests, the scripts and the
 * files at the root (package.json, which every commit bumps) leave the games alone. A page whose top folder is
 * unknown hears every change.
 * @param {string} file relative to the served folder, with '/'
 * @param {string|null} pageTop
 */
function changeReachesPage(file, pageTop) {
  if (pageTop === null) return true;
  const slash = file.indexOf('/');
  const fileTop = slash === -1 ? '' : file.slice(0, slash);
  return fileTop === 'src' || fileTop === pageTop;
}

// Serving a file reads it, and on Windows a read is reported as a change (its
// last-access time moves, at most once an hour per file): a ping per event
// reloaded the page again and again while it loaded. Ping only when the file's
// modification time or size is new; a removed or renamed file pings too.
const fileStamps = new Map();
const watchStartedAt = Date.now();
function contentChanged(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    fileStamps.delete(file);
    return true;
  }
  const stamp = `${st.mtimeMs}:${st.size}`;
  const before = fileStamps.get(file);
  fileStamps.set(file, stamp);
  // First event for this file: written since the server started, or only read.
  return before === undefined ? st.mtimeMs >= watchStartedAt : before !== stamp;
}

function watchForReload() {
  try {
    fs.watch('.', { recursive: true }, (event, file) => {
      if (!file || IGNORED.test(file) || !WATCHED_EXT.has(path.extname(file).toLowerCase())) return;
      if (!contentChanged(file)) return;
      burstFiles.push(file.replace(/\\/g, '/'));
      // Editors write a file in several steps: one ping per burst and page, naming the burst's last file
      // that page cares about.
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        const files = burstFiles.splice(0);
        const told = new Map();
        for (const [res, pageTop] of reloadClients) {
          let last = '';
          for (const f of files) if (changeReachesPage(f, pageTop)) last = f;
          if (!last) continue;
          res.write('data: ' + JSON.stringify({ file: last }) + '\n\n');
          told.set(last, (told.get(last) || 0) + 1);
        }
        for (const [f, pages] of told) console.log('♻️  ' + f + ' changed: hot reload (' + pages + ' page(s))');
      }, 150);
    });
  } catch (err) {
    console.log('⚠️ Hot reload off: this platform cannot watch folders recursively', err.message);
  }
}

const handleRequest = (req, res) => {
  if (LOG_REQUESTS) console.log(`${req.method} ${req.url}`);

  const urlPath = req.url.split('?')[0];

  if (urlPath === '/__weed/reload') {
    if (!HOT_RELOAD) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...ISOLATION_HEADERS,
    });
    res.write(': hot reload\n\n');
    reloadClients.set(res, pageTopFolder(req.headers.referer));
    req.on('close', () => reloadClients.delete(res));
    return;
  }
  // The served folder on disk, for pages that link into the editor (docs/internal/hypotheses.html opens a
  // doc's row in VS Code at its line).
  if (urlPath === '/__weed/root') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', ...ISOLATION_HEADERS });
    res.end(process.cwd());
    return;
  }
  // A file of the served folder (staticFiles.js keeps the path inside it: review N-80). From source the engine
  // looks for its isolation service worker at the site root.
  serveStaticFile(req, res, {
    root: process.cwd(),
    headers: ISOLATION_HEADERS,
    special: SW_MODE ? (sitePath) => (sitePath === '/weed-sw.js' ? ISOLATION_WORKER : null) : null,
  });
};

if (HOT_RELOAD) watchForReload();
// One server per address (both loopback ones by default, so `localhost` reaches this server whichever the browser
// takes), on the first port from PORT that every address takes.
listenFrom(PORT, listenAddresses(HOST), () => http.createServer(handleRequest), (port) => {
  console.log(`⚠️ Port ${port} is in use, trying ${port + 1}...`);
}).then(
  ({ port, servers }) => {
    for (const server of servers) server.on('error', (e) => console.error('❌ Server error:', e));
    console.log(devBanner({ port, host: HOST, swMode: SW_MODE, hotReload: HOT_RELOAD, logRequests: LOG_REQUESTS, root: process.cwd() }));
  },
  (e) => {
    console.error('❌ Server error:', e);
    process.exit(1);
  },
);
