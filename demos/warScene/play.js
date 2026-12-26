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
  const engine = params.get('src') === '1' || (local && params.get('src') !== '0') ? '../../src/index.js' : '../../dist/weed.prod.bundle.esm.min.js';
  const { default: WEED } = await import(new URL(engine, import.meta.url).href);
  const game = new WEED.GameEngine({ autoResize: true, debug: false, isolationServiceWorker: new URL('../../weed-sw.js', import.meta.url).href });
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
