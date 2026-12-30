// Destructible terrain multiplayer: its page (index.html). An engine with a network, and a room to make or to join (../network/room.js).
//   ?join=<code>          straight into a room
//   ?size=<n>&kbps=<n>    what the form starts with
//   ?debug, ?log          the engine's debug bar; each step of the connection in the console
//   ?signaling=local      for two tabs of one browser, with no Firebase: the tests

import WEED from '/src/index.js';
import { openRoom } from '../network/room.js';

const { GameEngine } = WEED;
const query = new URLSearchParams(location.search);
const scene = new URL('./destructibleTerrainMultiplayerScene.js', import.meta.url).href;

const game = new GameEngine({
  autoResize: true,
  debug: query.has('debug'),
  isolationServiceWorker: new URL('../../weed-sw.js', import.meta.url).href,
  network: {
    // What is played over the network: the same list on every page.
    scenes: [scene],
    // Where the players' pages find each other, by the code of their room. Nothing of the game goes through it: that goes straight from
    // one browser to the other. This database is the demos'; for a game of yours make one, which is free: docs/guide/MULTIPLAYER.md.
    firebase: { databaseURL: 'https://webrtc-5c119-default-rtdb.firebaseio.com' },
    signaling: query.get('signaling') ?? 'firebase',
    log: query.has('log'),
  },
});
window.game = game;

openRoom(game, {
  scene,
  name: 'Destructible terrain multiplayer',
  says: 'A mine that everyone digs. Only what is dug goes over the network.',
  controls: 'WASD: walk. The mouse aims; hold its button to dig.',
  param: 'mine', sizes: [160, 240, 480, 960, 2000], size: 240, unit: 'cells wide',
});
