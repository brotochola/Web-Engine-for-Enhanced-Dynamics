# WeedJS - ways to use the bundle

Hand-run examples, one per **technical form**. Where it applies they share one mini game: a `Scene`, a `Ball` and a
spawn. They are not an automated suite.

## How to try them

- Static examples: from the repo root run `npm run make_bundle`, then `npm run dev`, and open
  `http://localhost:8000/tests/bundle_dist/<folder>/`. They load the bundles from `dist/` (`../../../dist/...`); in your
  own project put the bundle next to the HTML and change that path. Do not open the HTML with `file://`: the engine
  needs workers and `SharedArrayBuffer`.
- On a static host that cannot send the COOP/COEP headers, the engine registers `weed-sw.js` from the page's folder
  (a copy of `dist/weed-sw.js`, in `01`) and reloads once.
- Vite: in `06-vite-npm/` run `npm install`, then `npm run dev`.

| Folder | Form | Format | Engine from | App build | State |
|---|---|---|---|---|---|
| `01-single-html-classic-inline` | one HTML | classic/global | local bundle | no | Works; the scene and entity are an inline script the workers get as text |
| `02-single-html-esm-cdn` | one HTML | ESM | local bundle | no | Works; the entity is a blob module the workers import |
| `03-multi-file-umd-static` | several static files | classic engine, module game files | local bundle | no | Works |
| `04-multi-file-esm-static` | several static files | ESM | local bundle | no | Works |
| `05-multi-file-esm-importmap-cdn` | several static files | ESM + import map | local bundle | no | Works |
| `06-vite-npm` | bundler project | ESM/npm | npm | yes | Works; the recommended way |
| `07-single-html-classic-blob-workaround` | one HTML | classic + blob module | local bundle | no | Works |
| `10-embed-in-existing-app` | inside an existing page | classic engine, module game files | local bundle | no | Works; the canvas goes in a `container`, the entity comes from `entities.js` |

Notes:
- A game file (a scene, an entity) given by URL is an ES module that reads the global `WEED` and does not import the
  engine: every worker imports it by its URL. A classic `<script src>` game file does not reach the workers.
- Global or ESM, CDN or local are variants of a form, not new forms.
- `10` is a way to embed the canvas in a page; it combines with `01`, `03` or `06`.
- An inline scene script runs again inside each worker, with `GameEngine` stubbed: keep page-only code (the DOM, UI
  wiring) out of the script that declares the scene and its entities.
