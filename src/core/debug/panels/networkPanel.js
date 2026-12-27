// networkPanel.js: the debug UI's Network tab, for a scene played over the network: who is in the room, what goes to each one
// and what it is made of, which field costs what, and on a client, how it goes with the host.

import { createPanel, createStat, elem } from '../ui/debugDom.js';
import { DebugPanel } from '../ui/debugPanel.js';
import { Network } from '../../network/network.js';

/** Between two looks, ms, and how many the graph has. */
const EVERY = 1000;
const LOOKS = 90;
const TOP_FIELDS = 6;

const mbit = (bytes, seconds) => `${((bytes * 8) / seconds / 1e6).toFixed(2)} Mbit/s`;
const count = (value) => Math.round(value).toLocaleString('en');
const share = (part, all) => (all > 0 ? `${Math.round((part / all) * 100)} %` : '0 %');

/**
 * What the panel says of the time between two answers of Network.getStats(), `seconds` apart.
 * @param {any} now
 * @param {any} last
 * @param {number} seconds
 * @param {{ isHost: boolean, players: { playerId: number, ping: number, isMe: boolean }[] }} who
 * @returns {{ bytes: number, lines: string[], players: string[], fields: string[] }}
 */
export function networkText(now, last, seconds, { isHost, players }) {
  const [to, from] = [now.channel, last.channel];
  const since = (key, a = to, b = from) => (a[key] ?? 0) - (b?.[key] ?? 0);
  const bytes = since('bytes');
  if (!isHost) {
    const [mine, before] = [now.puppets, last.puppets];
    const lines = [
      `From the host: ${mbit(bytes, seconds)}, ${count(since('packets') / seconds)} packets and ${count(since('units') / seconds)} poses a second`,
      `Controls to it: ${count((to.controls.packets - (from.controls?.packets ?? 0)) / seconds)} packets a second`,
    ];
    if (mine) {
      lines.push(`Moving now: ${count(mine.moved)}; born ${count(since('born', mine, before))}, gone ${count(since('gone', mine, before))}`);
      if (mine.prediction) {
        const right = since('corrections', mine.prediction, before?.prediction);
        const px = right > 0 ? since('corrected', mine.prediction, before?.prediction) / right : 0;
        lines.push(`Its own (networkPredict): put right ${count(right)} times, ${px.toFixed(1)} px each; ${mine.prediction.snaps} jumps`);
      }
    }
    const refused = to.refused + (mine?.refused ?? 0);
    if (refused > 0) lines.push(`Packets refused: ${refused}`);
    return { bytes, lines, players: players.map(({ playerId, ping, isMe }) => `Player ${playerId}${isMe ? ' (this page)' : playerId === 0 ? ' (host)' : ''}: ${ping === ping ? `${Math.round(ping)} ms` : 'ping not known'}`), fields: [] };
  }
  const sends = since('sends');
  const lines = [
    `To all: ${mbit(bytes, seconds)}: poses ${share(since('poseBytes'), bytes)}, births and deaths ${share(since('lifeBytes'), bytes)}, fields ${share(since('fieldBytes'), bytes)}`,
    `Work: ${(since('ms') / Math.max(1, sends + since('skipped'))).toFixed(2)} ms a send of the misc worker`,
  ];
  const rows = players.map(({ playerId: id, ping, isMe }) => {
    if (isMe) return `Player ${id} (host, this page)`;
    const link = to.clients.find((c) => c.player === id);
    if (!link) return `Player ${id}: nothing sent yet`;
    const before = from.clients?.find((c) => c.player === id);
    const of = (key) => since(key, link, before);
    const each = Math.max(1, of('sends'));
    const short = of('skipped') > 0 || of('left') > 0;
    return `Player ${id}: ${ping === ping ? `${Math.round(ping)} ms` : '? ms'}, ${mbit(of('bytes'), seconds)}, ${count(of('units') / each)} units a send`
      + `${short ? `; the link is short: ${count(of('left') / each)} wait a send, ${of('skipped')} sends left out` : ''}`;
  });
  // A component's field is once here, however many classes have it.
  const went = new Map();
  to.fields.forEach(({ name, bytes: all }, k) => went.set(name, (went.get(name) ?? 0) + all - (from.fields?.[k]?.bytes ?? 0)));
  const fields = [...went].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, TOP_FIELDS)
    .map(([name, n]) => `${name}: ${((n * 8) / seconds / 1000).toFixed(1)} kbit/s`);
  return { bytes, lines, players: rows, fields };
}

export class NetworkPanel extends DebugPanel {
  constructor(debugUI) {
    super(debugUI);
    this._last = null;
    this._asks = false;
    this._scene = null;
    this._rates = [];
  }

  create() {
    this.panel = createPanel();
    const { elements } = this;
    const box = elem('div');
    box.style.cssText = 'display:flex;flex-direction:column;gap:8px;min-width:340px';
    elements.room = createStat('');
    elements.lines = elem('div');
    elements.graph = elem('canvas');
    Object.assign(elements.graph, { width: 360, height: 48 });
    elements.graph.style.cssText = 'position:static;width:360px;height:48px;background:rgba(0,0,0,0.3);border-radius:4px';
    elements.players = elem('div');
    elements.fields = elem('div');
    for (const list of [elements.lines, elements.players, elements.fields]) list.style.cssText = 'display:flex;flex-direction:column;gap:2px';
    box.append(elements.room, elements.graph, elements.lines, elements.players, elements.fields);
    this.panel.append(box);
    return this.panel;
  }

  attach() {
    this._last = null;
    this._rates.length = 0;
  }

  update() {
    const { elements } = this;
    const { scene } = this.debugUI;
    elements.room.textContent = Network.connectionState === 'alone' ? 'Not in a room' : `Room ${Network.roomCode || '-'}: ${Network.connectionState}, ${Network.playerCountInRoom} in it, ${Network.playerIds.length} playing${Network.isCatchingUp ? '; catching up' : ''}`;
    if (this._asks || !scene || Network.connectionState === 'alone' || (this._last && performance.now() - this._last.at < EVERY)) return;
    this._asks = true;
    Network.getStats().then((stats) => {
      this._asks = false;
      if (stats === null || !stats.channel || this.debugUI.scene !== scene) return;
      const now = { at: performance.now(), ...stats };
      if (this._last !== null && this._scene === scene) this._show(networkText(now, this._last, (now.at - this._last.at) / 1000, { isHost: Network.isHost, players: Network._list }), (now.at - this._last.at) / 1000);
      this._last = now;
      this._scene = scene;
    }, () => {
      this._asks = false;
    });
  }

  _show({ bytes, lines, players, fields }, seconds) {
    const { elements } = this;
    const fill = (list, texts) => list.replaceChildren(...texts.map((text) => createStat(text)));
    fill(elements.lines, lines);
    fill(elements.players, players);
    fill(elements.fields, fields.length > 0 ? ['Fields that cost most:', ...fields] : []);
    this._rates.push((bytes * 8) / seconds / 1e6);
    if (this._rates.length > LOOKS) this._rates.shift();
    this._draw();
  }

  /** The traffic of the last minute and a half. */
  _draw() {
    const { graph } = this.elements;
    const context = graph.getContext('2d');
    const most = Math.max(0.05, ...this._rates);
    const step = graph.width / LOOKS;
    context.clearRect(0, 0, graph.width, graph.height);
    context.fillStyle = '#4aa3ff';
    this._rates.forEach((rate, k) => {
      const height = (rate / most) * (graph.height - 14);
      context.fillRect((LOOKS - this._rates.length + k) * step, graph.height - height, step - 1, height);
    });
    context.fillStyle = '#cfd8e3';
    context.font = '10px system-ui, sans-serif';
    context.fillText(`${most.toFixed(2)} Mbit/s at most`, 4, 10);
  }
}
