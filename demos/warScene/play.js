// play.js: Red Harvest on a page of its own (index.html): the engine, a loading bar, and the game. `npm run dev` runs the
// engine's source; anywhere else it is the bundle, one file instead of some hundreds.
//
//   ?room=new      a war for two (room.js): this page makes the room, and hosts
//   ?join=<code>   goes into another page's: the host's war loads here by itself
//   ?db=<url>      the Firebase Realtime Database where the pages of two computers find each other (docs/guide/MULTIPLAYER.md); it is
//                  remembered, with the network demos'. Without one, two tabs of this browser can play

const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const params = new URLSearchParams(location.search);
const loading = document.getElementById('loading');
const word = document.getElementById('word');
const bar = document.querySelector('#bar i');

const DB_KEY = 'weed-demos-firebase-url';
/** The database's address: this page's, else the last one; '' for none. */
function database() {
  try {
    if (params.has('db')) localStorage.setItem(DB_KEY, params.get('db'));
    return localStorage.getItem(DB_KEY) ?? '';
  } catch {
    return params.get('db') ?? ''; // a private window
  }
}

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
  const scene = new URL('./warScene.js', import.meta.url).href;
  const joins = params.get('join');
  const makes = params.get('room') === 'new';
  const db = database();
  if (makes && db && !params.has('db')) {
    // In the address, so that the link for the other player has it too (room.js, pageFor).
    params.set('db', db);
    history.replaceState(null, '', `?${params}`);
  }
  // A game for one has no network, and loads none of it.
  const network = joins || makes ? { scenes: [scene], maxPlayers: 2, ...(db ? { firebase: { databaseURL: db } } : { signaling: 'local' }) } : undefined;
  const game = new WEED.GameEngine({ autoResize: false, debug: false, isolationServiceWorker: new URL('../../weed-sw.js', import.meta.url).href, ...(network ? { network } : {}) });
  window.game = game;
  if (network) WEED.Network.onError((error) => fail(error.message));
  if (joins) {
    word.textContent = 'Going into the room';
    await WEED.Network.joinRoom(joins).catch((error) => {
      throw new Error(`The room ${joins}: ${error.message}`, { cause: 'room' });
    });
    word.textContent = 'Loading';
    // The host's war comes by itself.
    while (!game.currentScene?.room) await new Promise((resolve) => { setTimeout(resolve, 100); });
  } else {
    if (makes) await WEED.Network.createRoom();
    await game.loadScene(scene, {
      export: 'WarScene',
      onProgress: (done, total) => { bar.style.width = `${4 + (96 * done) / total}%`; },
    });
  }
  loading.style.opacity = 0;
  setTimeout(() => loading.remove(), 450);
} catch (error) {
  console.error(error);
  if (error.cause === 'room') fail(error.message);
  else fail(self.SharedArrayBuffer ? 'It could not start. Reload the page, or try the latest Chrome, Edge or Firefox.' : 'This browser does not let the game use its cores. Try the latest Chrome, Edge or Firefox.');
}
