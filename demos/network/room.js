// The room of a demo for several players (the `multiplayer` ones of ../menu.js): its form, to make one or to join one, and the panel
// that is over the game while they play. The engine, with its network, is the menu's.

import WEED from '/src/index.js';

const { Network } = WEED;

const $ = (id) => document.getElementById(id);
/** Two tabs of this browser, with no Firebase. */
const TABS_ONLY = new URLSearchParams(location.search).get('signaling') === 'local';
const ON_LOCALHOST = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const FORM = `
  <main id="room">
    <h1></h1>
    <p class="lead"></p>

    <form id="create">
      <div class="row">
        <label id="how_many">How many <select id="size"></select></label>
        <label>Network limit
          <select id="kbps">
            <option value="1000">1 Mbit/s</option>
            <option value="3000" selected>3 Mbit/s</option>
            <option value="10000">10 Mbit/s</option>
            <option value="1000000">None</option>
          </select>
        </label>
      </div>
      <button class="main">Create a room</button>
    </form>

    <form id="join">
      <label for="code" id="code_label">Or join one</label>
      <div class="row">
        <input id="code" placeholder="K7F2-Q9MX" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" />
        <button>Join</button>
      </div>
    </form>

    <p class="problem" role="alert"></p>
    <a class="back" href="./">All the demos</a>
  </main>

  <aside id="panel" hidden>
    <header>
      <strong id="panel_code"></strong>
      <span id="panel_who"></span>
    </header>
    <div id="invite">
      <a id="open_other" target="_blank" rel="opener">Open another player here</a>
      <button id="copy" type="button">Copy the link</button>
      <p id="reach"></p>
    </div>
    <p class="problem" role="alert"></p>
    <dl id="numbers"></dl>
    <p id="controls"></p>
    <a class="back" href="./">Leave</a>
  </aside>`;

/**
 * The form, and the room it leads to.
 * @param {InstanceType<typeof WEED.GameEngine>} game made with `scenes` and a `network`
 * @param {{ name: string, url: string, export?: string, multiplayer: { maxPlayers: number, says?: string, controls?: string, param?: string,
 *   sizes?: number[], size?: number, unit?: string } } | null} entry the demo (../menu.js). `param`: the parameter of its scene that says
 *   how many; `sizes` of them to choose from, `size` at first, each a `unit`. null: only to join a room, whose host says which it is
 * @param {string} [code] straight into that room
 */
export function openRoom(game, entry, code = '') {
  document.body.insertAdjacentHTML('beforeend', FORM);
  document.querySelector('#room h1').textContent = entry ? entry.name.replace(/^[^\p{L}]+/u, '') : 'Join a room';
  $('create').hidden = entry === null;
  if (entry) fillForm(entry.multiplayer);
  else $('code_label').textContent = 'Its code';
  $('code').value = code;
  // Over the game the engine keeps the right button for itself; here it pastes a code.
  $('room').addEventListener('contextmenu', (event) => event.stopPropagation());

  $('create').addEventListener('submit', (event) => {
    event.preventDefault();
    during(event.target, async () => {
      const { maxPlayers, param } = entry.multiplayer;
      await Network.createRoom({ maxPlayers });
      enter();
      // Whoever joins loads this scene too, with these same parameters.
      const params = { kbps: $('kbps').value };
      if (param) params[param] = $('size').value;
      await game.loadScene(entry.url, { export: entry.export, params });
    });
  });

  $('join').addEventListener('submit', (event) => {
    event.preventDefault();
    during(event.target, async () => {
      await Network.joinRoom($('code').value); // the host's scene loads here by itself
      enter();
    });
  });

  Network.onError((error) => sayProblem(error.message));
  Network.onConnectionStateChanged(showWho);
  setInterval(() => showNumbers(game), 1000);

  if (code) $('join').requestSubmit();
}

function fillForm({ says = '', sizes, size, unit }) {
  document.querySelector('#room .lead').textContent = says;
  $('how_many').hidden = !sizes;
  if (sizes) $('size').append(...sizes.map((n) => new Option(`${n.toLocaleString('en')} ${unit}`, n, false, n === size)));
}

/** In the panel, how the demo that begins is played. */
export function showControls(entry) {
  if ($('controls')) $('controls').textContent = entry?.multiplayer?.controls ?? '';
}

/** In the form and in the panel: whichever is there. */
function sayProblem(text) {
  for (const place of document.querySelectorAll('#room .problem, #panel .problem')) place.textContent = text;
}

/** A button of the form at work: what it does, and what went wrong said where it can be read. */
async function during(form, work) {
  sayProblem('');
  const buttons = document.querySelectorAll('#room button');
  const button = form.querySelector('button');
  const text = button.textContent;
  for (const b of buttons) b.disabled = true;
  button.textContent = 'Connecting…';
  try {
    await work();
  } catch (error) {
    await Network.leaveRoom();
    sayProblem(String(error?.message ?? error));
    $('room').hidden = false;
    $('panel').hidden = true;
  } finally {
    for (const b of buttons) b.disabled = false;
    button.textContent = text;
  }
}

/** In the room: the panel in the form's place. */
function enter() {
  $('room').hidden = true;
  $('panel').hidden = false;
  $('panel_code').textContent = Network.roomCode;
  const link = new URL(location.pathname, location.origin);
  link.searchParams.set('join', Network.roomCode);
  if (TABS_ONLY) link.searchParams.set('signaling', 'local');
  $('open_other').href = link.href;
  $('reach').textContent = TABS_ONLY ? 'For another tab of this browser.' : ON_LOCALHOST ? 'A link to localhost opens on this computer alone. On another one, open the demos there and type the code.' : '';
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(link.href);
    $('copy').textContent = 'Copied';
    setTimeout(() => {
      $('copy').textContent = 'Copy the link';
    }, 1500);
  };
  showWho();
}

function showWho() {
  const state = Network.connectionState;
  const hosting = state === 'hosting';
  const together = Network.playerCountInRoom > 1;
  $('invite').hidden = !hosting || together;
  $('panel_who').textContent = state === 'disconnected' ? 'the host left' : state === 'waiting' ? 'waiting for the host' : !hosting ? `player ${Network.myPlayerId + 1} of ${Network.playerIds.length}` : together ? `hosting, ${Network.playerCountInRoom} here` : 'waiting for another';
}

/** What the last second took, from the counts since the scene began. */
let last = null;
async function showNumbers(game) {
  // Under the debug bar, where there is one.
  const bar = document.querySelector('.debug-ui-header');
  if (bar) $('panel').style.setProperty('--bar', `${Math.ceil(bar.getBoundingClientRect().bottom)}px`);
  const scene = game.currentScene;
  if (!scene || $('panel').hidden) return;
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
