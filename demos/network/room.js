// The room of the games for two: make one, join one, and what goes between the two pages while they play.
//   ?join=<code>   straight into a room; &db=<url> with the Firebase database its pages meet in
//   ?scene=armies|balls|dig|battle&size=<n>&kbps=<n>   what the form starts with
//   ?debug, ?log   the engine's debug bar; each step of the connection in the console
import WEED from '/src/index.js';

const { Network } = WEED;

const at = (path) => new URL(path, import.meta.url).href;
const query = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

/** What two pages of this one can play: the same list on both (GameEngine's network.scenes). */
const GAMES = [
  {
    id: 'armies', name: 'Two Armies', url: at('../twoArmiesScene/twoArmiesScene.js'), param: 'units',
    says: 'Send thousands of soldiers across the field. Each player has a side.',
    controls: 'Click: your army forms up there. Drag from some of yours: those go. Wheel and WASD: the view.',
    sizes: [1000, 4000, 10000, 20000, 50000, 100000, 200000], size: 4000, unit: 'soldiers',
  },
  {
    id: 'balls', name: 'Push the Balls', url: at('../pushBallsScene/pushBallsScene.js'), param: 'balls',
    says: 'One table, two hands. The physics runs on the host alone.',
    controls: 'Hold the button: pull. The right button: push. Wheel and WASD: the view.',
    sizes: [200, 600, 1500, 3000, 6000], size: 600, unit: 'balls and boxes',
  },
  {
    id: 'dig', name: 'Dig Together', url: at('../digTogetherScene/digTogetherScene.js'), param: 'mine',
    says: 'A mine that everyone digs. Only what is dug goes over the network.',
    controls: 'WASD: walk. The mouse aims; hold its button to dig.',
    sizes: [160, 240, 480, 960, 2000], size: 240, unit: 'cells wide',
  },
  {
    id: 'battle', name: 'Battle', url: at('../battleScene/battleScene.js'), param: 'units',
    says: 'Two armies, two headquarters. Whoever loses theirs loses.',
    controls: 'Drag: take soldiers (E: all). The right button: go there, or at the enemy under it. Wheel and WASD: the view.',
    sizes: [100, 300, 600, 1200, 3000, 6000, 12000], size: 600, unit: 'soldiers',
  },
];

// Saved by hand here and nowhere else; a page that cannot keep it works without.
const DB_KEY = 'weed-demos-firebase-url';
const saved = {
  get db() {
    try {
      return localStorage.getItem(DB_KEY) || '';
    } catch {
      return '';
    }
  },
  set db(url) {
    try {
      localStorage.setItem(DB_KEY, url);
    } catch { /* a private window */ }
  },
};

const chosen = () => GAMES.find((g) => g.id === new FormData($('create')).get('scene')) || GAMES[0];

function fillSizes(size) {
  const game = chosen();
  $('size').replaceChildren(...game.sizes.map((n) => new Option(`${n.toLocaleString('en')} ${game.unit}`, n, false, n === (size || game.size))));
}

for (const game of GAMES) {
  const label = document.createElement('label');
  label.className = 'scene';
  const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'scene', value: game.id });
  radio.checked = game.id === (query.get('scene') || GAMES[0].id);
  const name = Object.assign(document.createElement('b'), { textContent: game.name });
  const says = Object.assign(document.createElement('span'), { textContent: game.says });
  label.append(radio, name, says);
  label.addEventListener('change', () => fillSizes());
  $('scenes').append(label);
}
fillSizes(Number(query.get('size')));
if (query.has('kbps')) $('kbps').value = query.get('kbps');
$('debug').checked = query.has('debug');
$('code').value = query.get('join') || '';
$('db').value = query.get('db') || saved.db;

function sayWhere() {
  $('where').textContent = $('db').value
    ? 'Anywhere: the two pages meet in the database below.'
    : 'In another tab or window of this browser. For two computers, give both the address of a Firebase database (a free project has one):';
}
sayWhere();
$('db').addEventListener('change', () => {
  saved.db = $('db').value.trim();
  sayWhere();
});

const problem = (text) => {
  $('problem').textContent = text;
};

/** @type {InstanceType<typeof WEED.GameEngine> | null} */
let game = null;

/** The engine, made once there is a room to go to: its network needs to know where the pages meet. */
function makeGame() {
  if (game) return game;
  const db = $('db').value.trim();
  game = new WEED.GameEngine({
    autoResize: true,
    debug: $('debug').checked,
    isolationServiceWorker: at('../../weed-sw.js'),
    network: {
      scenes: GAMES.map((g) => g.url),
      ...(db ? { firebase: { databaseURL: db } } : { signaling: 'local' }),
      log: query.has('log'),
    },
  });
  window.game = game;
  Network.onError((error) => problem(error.message));
  Network.onConnectionStateChanged(showWho);
  setInterval(showNumbers, 1000);
  return game;
}

/** A button of the form at work: what it does, and what went wrong said where it can be read. */
async function during(form, work) {
  problem('');
  const buttons = document.querySelectorAll('#room button');
  const button = form.querySelector('button');
  const text = button.textContent;
  for (const b of buttons) b.disabled = true;
  button.textContent = 'Connecting…';
  try {
    await work();
  } catch (error) {
    const alone = !$('db').value && form.id === 'join' ? ' Without a database (below), a room is only for tabs of the browser it was made in.' : '';
    problem(`${error?.message ?? error}${alone}`);
    if (alone) $('far').open = true;
    $('room').hidden = false;
    $('panel').hidden = true;
  } finally {
    for (const b of buttons) b.disabled = false;
    button.textContent = text;
  }
}

$('create').addEventListener('submit', (event) => {
  event.preventDefault();
  during(event.target, async () => {
    const played = chosen();
    makeGame();
    await Network.createRoom();
    enter(played);
    await game.loadScene(played.url, { params: { [played.param]: $('size').value, kbps: $('kbps').value } });
  });
});

$('join').addEventListener('submit', (event) => {
  event.preventDefault();
  during(event.target, async () => {
    makeGame();
    await Network.joinRoom($('code').value);
    enter(null);
  });
});

/** In the room: the panel in the form's place. The host's game is known; a client's is whatever comes. */
function enter(played) {
  $('room').hidden = true;
  $('panel').hidden = false;
  $('panel_code').textContent = Network.roomCode;
  const link = new URL(location.pathname, location.origin);
  link.searchParams.set('join', Network.roomCode);
  if ($('db').value) link.searchParams.set('db', $('db').value.trim());
  $('open_other').href = link.href;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(link.href);
    $('copy').textContent = 'Copied';
    setTimeout(() => {
      $('copy').textContent = 'Copy the link';
    }, 1500);
  };
  if (played) $('controls').textContent = played.controls;
  showWho();
}

function showWho() {
  const hosting = Network.connectionState === 'hosting';
  const together = Network.playerCountInRoom > 1;
  $('invite').hidden = !hosting || together;
  $('panel_who').textContent = Network.connectionState === 'disconnected' ? 'the host left' : Network.connectionState === 'waiting' ? 'waiting for the host' : !hosting ? `player ${Network.myPlayerId + 1} of ${Network.playerIds.length}` : together ? `hosting, ${Network.playerCountInRoom} here` : 'waiting for another';
}

/** What the last second took, from the counts since the scene began. */
let last = null;
async function showNumbers() {
  // Under the debug bar, where there is one.
  const bar = document.querySelector('.debug-ui-header');
  if (bar) document.body.style.setProperty('--bar', `${Math.ceil(bar.getBoundingClientRect().bottom)}px`);
  const scene = game.currentScene;
  if (!scene || $('panel').hidden) return;
  if (!$('controls').textContent) $('controls').textContent = GAMES.find((g) => g.url === scene.constructor.scriptUrl)?.controls ?? '';
  showWho();
  const now = performance.now();
  const stats = await Network.getStats();
  const rows = [];
  const add = (name, value) => rows.push([name, value]);
  const ping = Math.max(...Network.playerIds.map((playerId) => Network.getPlayerPing(playerId) || 0));
  if (Network.playerIds.length > 1) add('Round trip', `${Math.round(ping)} ms`);
  const channel = stats?.channel;
  if (channel && last?.scene === scene) {
    const seconds = (now - last.now) / 1000;
    const since = (key) => channel[key] - last.channel[key];
    add('Traffic', `${((since('bytes') * 8) / seconds / 1e6).toFixed(2)} Mbit/s`);
    if (Network.isHost) {
      const sends = since('sends');
      if (sends > 0) {
        add('Told each send', `${Math.round(since('units') / sends).toLocaleString('en')} units`);
        add('Left for the next', Math.round(since('left') / sends).toLocaleString('en'));
        add('Work a send', `${(since('ms') / sends).toFixed(2)} ms`);
      }
      add('Sends left out', since('skipped'));
    } else {
      add('Units heard', `${Math.round(since('units') / seconds).toLocaleString('en')} a second`);
      if (stats.puppets) add('Moving', stats.puppets.moved.toLocaleString('en'));
    }
  }
  last = channel ? { scene, now, channel } : null;
  $('numbers').replaceChildren(...rows.flatMap(([name, value]) => [
    Object.assign(document.createElement('dt'), { textContent: name }),
    Object.assign(document.createElement('dd'), { textContent: value }),
  ]));
}

if (query.has('join')) $('join').requestSubmit();
