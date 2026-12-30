// room.js: a war for two, each on a page: ?room=new. The page that made the room is the host: the whole war runs there, and it plays
// blue. The other plays red. The engine's docs/guide/MULTIPLAYER.md says how a page is told of the other's units; here is what this
// game does with it:
//
//   what is told    where each soldier and tank is, its health, at whom it aims (unit.js, TOLD), and the war's numbers (war.js)
//   what is not     shots, blasts, blood, smoke and noise: each page makes its own from that, by the same functions, and only the
//                   host's hurt anybody (unit.js, hurt)
//   what is asked   an order of the other player's is a message, and the host gives it if those units are that player's (obey)
//   what is seen    the camera, the selection and the marks are each page's own, and never travel
//
// If the other player leaves, the machine (rival.js) plays red till somebody comes in again.

import { el } from '../survivorsScene/hud.js';
import { command } from './commander.js';
import { BLUE, FOR_TWO, RED, WORLD_H, WORLD_W } from './params.js';
import { ORDER, Unit } from './unit.js';
import { FIRST_BUILDING, FIRST_VEHICLE } from './units.js';
import { Wheels } from './vehicle.js';
import { Nodes, PHASE, War } from './war.js';

const { Network, SoundManager, Sun } = WEED;

/** The address of a page of the game's own with `asked` in it, and nothing of this one's but where the pages meet and the engine. */
export function pageFor(asked) {
  const url = new URL('./index.html', import.meta.url);
  const { searchParams: here } = new URL(location.href);
  for (const key of ['signaling', 'src']) if (here.has(key)) url.searchParams.set(key, here.get(key));
  for (const [key, value] of Object.entries(asked)) url.searchParams.set(key, value);
  return url.href;
}

/** Whose war player `playerId` fights. */
const sideOf = (playerId) => (playerId === 0 ? BLUE : RED);
const within = (v, most) => Math.min(most, Math.max(0, v));
const alive = (i) => Unit.alive[i] === 1;

export class Room {
  /** `scene`: the war (warScene.js). */
  constructor(scene) {
    this.scene = scene;
    this.side = sideOf(Network.myPlayerId);
    /** The other page's: the war it is in, by War.round; 0 for none. */
    this.round = 0;
    Network.onMessage('command', (order, playerId) => this.obey(order, playerId));
    Network.onMessage('unload', (cars, playerId) => this.unload(cars, playerId));
    Network.onMessage('hour', (hour) => Sun.setTimeOfDay(hour));
    Network.onPlayerJoined((playerId) => playerId > 0 && this.comes(playerId));
    Network.onPlayerLeft(() => this.goes());
    Network.onConnectionStateChanged((state) => this.connection(state));
    this.wait();
  }

  /** Whether the other player is here. */
  get together() {
    return Network.playerIds.length > 1;
  }

  // ---- the host's ----

  comes(playerId) {
    Network.sendToPlayer(playerId, 'hour', Sun.hour);
    for (const rival of this.scene.rivals) rival.asleep = true;
    if (War.phase[0] === PHASE.TITLE) this.begin();
    else this.scene.hud.say('The other player is back');
  }

  goes() {
    for (const rival of this.scene.rivals) rival.asleep = false;
    if (War.phase[0] === PHASE.PLAYING) this.scene.hud.say('The other player left: the machine leads the red', true, 4200);
  }

  /** The host's: the war of both begins, or another. */
  begin() {
    this.scene.start(true);
    for (const rival of this.scene.rivals) rival.asleep = this.together;
  }

  /** Of `units`, a player's word, those that are there, alive and its own. */
  own(units, playerId) {
    if (!(units instanceof Int32Array)) return [];
    const side = sideOf(playerId);
    return [...new Set(units)].filter((i) => i >= 0 && i < Unit.side.length && alive(i) && Unit.side[i] === side && Unit.kind[i] < FIRST_BUILDING);
  }

  /** An order of the other player's (commander.js, command). Its page may say anything: only its own units, and only what can be. */
  obey({ units, order, x, y, aim } = {}, playerId) {
    if (War.phase[0] !== PHASE.PLAYING || !Number.isFinite(x) || !Number.isFinite(y) || !Object.values(ORDER).includes(order)) return;
    const own = this.own(units, playerId);
    if (own.length === 0 || !this.canAim(order, aim, sideOf(playerId))) return;
    command(own, order, within(x, WORLD_W), within(y, WORLD_H), aim);
  }

  canAim(order, aim, side) {
    if (order === ORDER.GATHER) return Number.isInteger(aim) && aim >= 0 && aim < Nodes.count[0];
    if (order !== ORDER.ATTACK && order !== ORDER.BOARD) return aim === -1 || aim === -2;
    if (!Number.isInteger(aim) || aim < 0 || aim >= Unit.side.length || !alive(aim)) return false;
    if (order === ORDER.ATTACK) return Unit.side[aim] !== side;
    return Unit.side[aim] === side && Unit.kind[aim] >= FIRST_VEHICLE && Unit.kind[aim] < FIRST_BUILDING;
  }

  /** Everybody out of the other player's carriers `cars`. */
  unload(cars, playerId) {
    for (const i of this.own(cars, playerId)) {
      if (Unit.kind[i] < FIRST_VEHICLE) continue;
      Wheels.opens[i]++;
      command([i], ORDER.GUARD, 0, 0, -2);
    }
  }

  // ---- the other page's ----

  /** Every frame: the war that the host began, or began again. */
  follow() {
    if (Network.isHost || War.phase[0] !== PHASE.PLAYING || War.round[0] === this.round) return;
    this.round = War.round[0];
    this.scene.join(this.side);
  }

  // ---- the screens ----

  /** Before the war: how the other comes in, or that the host is about to begin. */
  wait() {
    const { hud } = this.scene;
    hud.run(false);
    if (!Network.isHost) {
      hud.openScreen([el('h1', '', 'RED HARVEST'), el('p', '', 'You lead the red. The war is about to begin.')], true);
      return;
    }
    const link = pageFor({ join: Network.roomCode });
    const row = el('div', 'rh-row');
    const copy = this.scene.button('Copy the link', async () => {
      await navigator.clipboard.writeText(link);
      copy.textContent = 'Copied';
    }, 'rh-go');
    row.append(copy, this.scene.button('Open the red here', () => window.open(link, '_blank')), this.scene.button('Back', () => this.leave()));
    hud.openScreen([
      el('h1', '', 'RED HARVEST'),
      el('h2', '', `The room: ${Network.roomCode}`),
      el('p', '', 'Send the link to whoever plays the red. The war begins when they come in.'),
      ...(['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
        ? [el('p', '', 'A link to localhost opens on this computer alone. On another one, open the game there and type the code.')] : []),
      row,
    ], true);
  }

  /** What an end leaves to do: the host may begin another. */
  buttons() {
    const leave = this.scene.button('Leave', () => this.leave());
    if (Network.isHost) return [this.scene.button('Another war', () => this.begin(), 'rh-go'), leave];
    return [el('p', '', 'The host may begin another war.'), leave];
  }

  async leave() {
    await Network.leaveRoom();
    location.href = pageFor({});
  }

  connection(state) {
    const { hud } = this.scene;
    if (state === 'waiting') hud.say('Waiting for the host', true, 4200);
    if (state !== 'disconnected') return;
    SoundManager.play('lost');
    const row = el('div', 'rh-row');
    row.append(this.scene.button('To the title', () => this.leave(), 'rh-go'));
    hud.openScreen([el('h2', '', 'The host left'), row]);
  }
}

/** The room of this page's war, or null in a war for one. */
export const roomOf = (scene) => (FOR_TWO ? new Room(scene) : null);
