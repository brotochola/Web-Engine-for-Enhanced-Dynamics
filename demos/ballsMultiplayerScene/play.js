// Balls multiplayer: its page (index.html). An engine with a network, and a room to make or to join (../network/room.js).
//   ?join=<code>          straight into a room
//   ?size=<n>&kbps=<n>    what the form starts with
//   ?debug, ?log          the engine's debug bar; each step of the connection in the console
//   ?signaling=local      for two tabs of one browser, with no Firebase: the tests

import WEED from '/src/index.js';
import { openRoom } from '../network/room.js';

const { GameEngine } = WEED;
const query = new URLSearchParams(location.search);
const scene = new URL('./ballsMultiplayerScene.js', import.meta.url).href;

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
  name: 'Balls multiplayer',
  says: 'One table, and a hand for each player. The physics runs on the page of whoever makes the room.',
  controls: 'Hold the button: pull. The right button: push. Wheel and WASD: the view.',
  param: 'balls', sizes: [200, 600, 1500, 3000, 6000], size: 600, unit: 'balls and boxes',
});
