# Deploying a WeedJS game

WeedJS shares memory between its workers through `SharedArrayBuffer`. Browsers only enable it on a page that is **cross-origin isolated**, which takes two response headers on the HTML page:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

If your host can send them, set them (see [Hosts](#hosts)). If it cannot, WeedJS can do it for you: put **`weed-sw.js`**, which ships with the engine, next to your `index.html` (see [Without headers](#without-headers-weed-swjs)). What else to upload: [What to upload](#what-to-upload).

When the page is not isolated, the scene does not start and the page shows an error that says why (no HTTPS, a private window, a missing `weed-sw.js`, …). To check a deployed page, open DevTools and type `crossOriginIsolated` in the console: it must print `true`.

`npm run dev` already sends both headers, so the demos work locally.

## Without headers: `weed-sw.js`

`weed-sw.js` is a small service worker. It adds the two headers to your page and to the engine's worker scripts as the browser loads them, and leaves every other request alone. The browser treats them exactly like headers from the server.

- **Where:** next to your `index.html`, on your own site (a service worker cannot come from a CDN). With npm, copy `node_modules/@weed.js/engine/dist/weed-sw.js`. With the CDN build, write a `weed-sw.js` of one line, which loads the same version's: `importScripts('https://cdn.jsdelivr.net/npm/@weed.js/engine@<version>/dist/weed-sw.js');`.
- **First visit:** the engine registers it before anything else loads, waits until it is active, and reloads the page once; the screen stays black meanwhile. Later visits load once. Measured in Chrome with the bundle, the first frame comes about 0.13 s later than with real headers on the first visit, and no later on the visits after it. Once the game runs, its frame times are the same.
- **Headers already there:** if the page is isolated (your host sends the headers, or `npm run dev`), the engine does nothing: no service worker is registered.
- **Its folder:** a service worker covers the folder it sits in and everything below it. Next to `index.html` covers the game. Worker scripts loaded by URL count too: if you serve the engine's source (`src/`) rather than a bundle, its workers load from `/src/`, so the engine looks for `weed-sw.js` at your site's root instead.
- **Another service worker:** if your site already has one (an offline cache, a PWA) over the game's folder, the engine never replaces it and shows an error instead. Add the two headers to that worker's responses.
- **Where it cannot help:** plain HTTP (browsers allow it only over HTTPS, or on `localhost`); Firefox private windows and the browsers built into apps, which block service workers; and a game embedded in a page on another site that is not isolated itself (see [Game portals](#game-portals-and-other-iframes)). The error says which.
- **Your own page:** the rules in [What `require-corp` changes](#what-require-corp-changes-for-your-own-page) apply as with real headers.

By default the engine looks for `weed-sw.js` next to the page (at the site root when it runs from source). To use another URL, or none:

```js
new GameEngine({ isolationServiceWorker: '/weed-sw.js' }); // at the site root
new GameEngine({ isolationServiceWorker: false });          // never register one
```

**Removing it** once your host sends the headers: `isolationServiceWorker: false` stops new visitors from getting it, but players who already have it keep it. Replace your `weed-sw.js` with this file, which removes itself and reloads the open pages:

```js
// weed-sw.js that removes itself
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.registration.unregister()
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((pages) => Promise.all(pages.map((page) => page.navigate(page.url)))),
  );
});
```

## Hosts

### Vercel

`vercel.json` at the project root (this repository ships the same file):

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" },
        { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" }
      ]
    }
  ]
}
```

### Netlify and Cloudflare Pages

A file named `_headers` in the published folder:

```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

### nginx

```nginx
location / {
  add_header Cross-Origin-Opener-Policy same-origin always;
  add_header Cross-Origin-Embedder-Policy require-corp always;
}
```

### Apache

`.htaccess` (needs `mod_headers`):

```apache
Header always set Cross-Origin-Opener-Policy "same-origin"
Header always set Cross-Origin-Embedder-Policy "require-corp"
```

### Vite (dev server and preview)

```js
// vite.config.js
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default {
  server: { headers: isolation },
  preview: { headers: isolation },
};
```

### GitHub Pages

GitHub Pages cannot set response headers: put `weed-sw.js` next to your `index.html` (see [Without headers](#without-headers-weed-swjs)). GitHub Pages serves over HTTPS, which it needs. You do not need coi-serviceworker: `weed-sw.js` does the same job, and the engine registers it for you.

### itch.io

Upload the game as an HTML project, then in the project's edit page, under **Embed options**, enable **SharedArrayBuffer support**. itch.io then serves the game's iframe with the isolation it needs.

### Game portals and other iframes

A game inside an iframe is only isolated when the page around it is isolated too and allows it on the frame (`<iframe allow="cross-origin-isolated">`). You do not control the portal's page, so ask the portal whether it supports `SharedArrayBuffer` games before you target it. The game's own host must also send the two headers for this: an isolated page refuses a frame from another site whose response does not carry them, and that first response comes before `weed-sw.js` could be installed there.

## What `require-corp` changes for your own page

With `Cross-Origin-Embedder-Policy: require-corp`, the browser refuses cross-origin resources that do not opt in. Files from your own origin are not affected. For anything loaded from another domain (a CDN image, a web font, an analytics or ad script):

- the server must send `Cross-Origin-Resource-Policy: cross-origin`, **or**
- the resource must be loaded with CORS (`crossorigin` attribute on `<img>` / `<script>` / `<link>`, and the server must send `Access-Control-Allow-Origin`).

Module scripts are always fetched with CORS, and jsDelivr allows any origin, so importing the engine from the CDN (see the README) works on an isolated page.

`Cross-Origin-Embedder-Policy: credentialless` is a looser alternative that loads cross-origin resources without cookies instead of refusing them. Check browser support before you rely on it; `require-corp` is the safe default.

## A Content-Security-Policy

Most games set none. If yours does, its `script-src` (the page's, and the one the engine's worker scripts are served
with) must allow `'unsafe-eval'`: the engine compiles a few small functions at run time (each thread's import of the
game's modules, the field accessors of every component) and compiles its WebAssembly, which `'unsafe-eval'` also
allows. Without it the engine does not start. A scene declared in an inline `<script>` reaches the workers as a
`blob:` module, so that page's `script-src` also allows `blob:`.

The page and every worker import your scene and entity files as ES modules, so the server sends them with a JavaScript
type (`text/javascript`; every static host does for `.js`).

## The player's GPU

A laptop with two GPUs usually gives the browser its integrated one (Intel HD/UHD/Iris, an AMD APU), even when the
page asks for high performance. `scene.gpu` says which GPU the page got, from `preload()` on:
`{ backend, name, vendor, kind }`, with `vendor` the maker (`'intel'`, `'amd'`, `'nvidia'`, …) and `kind` one of
`'integrated'`, `'discrete'`, `'tiled'` (Apple, phones), `'software'` (drawn by the CPU) or `'unknown'`. The engine
warns once in the console on an integrated GPU and shows players nothing; what to tell them is the game's choice. No
browser lists a machine's GPUs, so the game cannot know whether a faster one exists:

```js
create() {
  if (this.gpu?.kind === 'integrated') {
    const tip = document.createElement('p');
    tip.textContent = `Drawing on ${this.gpu.name}. If this computer has a dedicated GPU, Windows can give it to the ` +
      'browser in Settings > System > Display > Graphics.';
    document.body.append(tip);
  }
}
```

## Builds

- Develop with the debug build (`@weed.js/engine/debug`, or `weed.bundle*.min.js` on the CDN): debug panel, `DebugDraw`, overlays.
- Ship the production build (`@weed.js/engine`, or `weed.prod.bundle*.min.js`): same gameplay API, no debug code.
- Pin an exact engine version on the CDN (`@weed.js/engine@<version>/…`).

## What to upload

WeedJS needs no build step and no bundler: your `index.html`, your scripts and your assets go up as they are.

- **The engine from the CDN** (a game started with [START.md](./START.md)): change `weed.bundle.esm.min.js` to `weed.prod.bundle.esm.min.js` in `index.html`, and add the one-line `weed-sw.js` of [Without headers](#without-headers-weed-swjs). `server.mjs` stays home.
- **The engine from npm:** do not upload `node_modules`. Copy two files out of `node_modules/@weed.js/engine/dist/` next to your `index.html`, `weed.prod.bundle.esm.min.js` and `weed-sw.js`, and import `./weed.prod.bundle.esm.min.js` in the page you upload.
- **With a bundler:** your scene files have to reach the browser as they are ([Loading scenes](../../README.md#loading-scenes) says how with Vite).
- **A host that reads a `_headers` file** (Netlify, Cloudflare Pages) sends the headers itself: add that file, and `weed-sw.js` has nothing to do.

## Checklist

1. `crossOriginIsolated` is `true` on the deployed page (with `weed-sw.js`, after the first visit's reload).
2. Every cross-origin asset loads (DevTools **Network** shows no `blocked:NotSameOriginAfterDefaultedToSameOriginByCoep`).
3. The production build is the one being served.
4. Audio starts after the first click or key press (browsers block sound until a user gesture).
