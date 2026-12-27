// play.js: Red Harvest on a page of its own (index.html): the engine, a loading bar, and the game. `npm run dev` runs the
// engine's source; anywhere else it is the bundle, one file instead of some hundreds.

const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const params = new URLSearchParams(location.search);
const loading = document.getElementById('loading');
const word = document.getElementById('word');
const bar = document.querySelector('#bar i');

function fail(text) {
  loading.classList.add('failed');
  word.textContent = text;
}

try {
  const source = new URL('../../src/index.js', import.meta.url).href;
  const bundle = new URL('../../dist/weed.prod.bundle.esm.min.js', import.meta.url).href;
  const wants = params.get('src') === '1' || (local && params.get('src') !== '0') ? source : bundle;
  const { default: WEED } = await import(wants).catch(() => import(source));
  // The scene fits the canvas itself: beside its side bar (hud.js).
  const game = new WEED.GameEngine({ autoResize: false, debug: false, isolationServiceWorker: new URL('../../weed-sw.js', import.meta.url).href });
  window.game = game;
  await game.loadScene(new URL('./warScene.js', import.meta.url).href, {
    export: 'WarScene',
    onProgress: (done, total) => { bar.style.width = `${4 + (96 * done) / total}%`; },
  });
  loading.style.opacity = 0;
  setTimeout(() => loading.remove(), 450);
} catch (error) {
  console.error(error);
  fail(self.SharedArrayBuffer ? 'It could not start. Reload the page, or try the latest Chrome, Edge or Firefox.' : 'This browser does not let the game use its cores. Try the latest Chrome, Edge or Firefox.');
}
