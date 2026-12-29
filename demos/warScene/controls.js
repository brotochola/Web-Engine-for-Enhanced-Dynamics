// controls.js: the player's hands: the camera, the selection, and what a click means. The rules are those the genre settled on:
//
//   left    a click takes one, a drag a box of them (soldiers before workers), a double click all of its kind in view; Shift
//           adds or leaves out
//   right   does what makes sense there: goes, attacks, harvests, or says where a building sends its own; on the map too
//   A       attack-move: goes there and fights whoever is on the way (Ctrl and the right button do the same)
//   S, H    stop; hold: fight without moving
//   Del     the selected building or piece of wall comes down
//   U       whoever is in the selected carriers gets out; the right button on a carrier gets the selected soldiers in
//   1 to 9  a group: Ctrl or Alt makes it, Shift adds to it, twice goes there
//   F       every soldier and tank; I the next idle worker; Space where the last alarm was; Home the base
//   arrows, the screen's edges, the middle button and the map move the view; the wheel zooms to the pointer
//
// Every order answers at once, with a mark and a sound, before anybody has moved.

import { ROLL } from './aim.js';
import { BaseState } from './base.js';
import { BUILDINGS } from './buildings.js';
import { command, isArmed, isFighter, muster } from './commander.js';
import { WORLD_H, WORLD_W } from './params.js';
import { Fog, shown } from './fog.js';
import { ARMY } from './soldier.js';
import { choose } from './marks.js';
import { VIEW } from './tuning.js';
import { ORDER, Unit } from './unit.js';
import { FIRST_BUILDING, FIRST_VEHICLE, FOOD, OIL, VEHICLES, WORKER } from './units.js';
import { Wheels, seated } from './vehicle.js';
import { Nodes, War } from './war.js';

const { Camera, Network, SoundManager, Transform } = WEED;

/** Whether `i` takes people in. */
export const carries = (i) => (VEHICLES[Unit.kind[i] - FIRST_VEHICLE]?.seats ?? 0) > 0;
/** A press that moves less than this is a click, px of page. */
const CLICK_PX = 6;
const DOUBLE_MS = 320;
const EDGE_PX = 12;

const CURSORS = (() => {
  const svg = (inside, x, y, or) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke-linejoin="round">${inside}</svg>`)}") ${x} ${y}, ${or}`;
  const cross = (hue) => `<g stroke="#000" stroke-width="5"><circle cx="16" cy="16" r="8"/><path d="M16 2v8M16 22v8M2 16h8M22 16h8"/></g><g stroke="${hue}" stroke-width="2.4"><circle cx="16" cy="16" r="8"/><path d="M16 2v8M16 22v8M2 16h8M22 16h8"/></g>`;
  const corners = (hue) => `<g stroke="#000" stroke-width="5"><path d="M5 11V5h6M21 5h6v6M27 21v6h-6M11 27H5v-6"/></g><g stroke="${hue}" stroke-width="2.4"><path d="M5 11V5h6M21 5h6v6M27 21v6h-6M11 27H5v-6"/></g>`;
  return {
    plain: svg('<path d="M4 3l7.5 20 3.6-7.4 7.6-3.2z" fill="#f4f7fa" stroke="#0a0e13" stroke-width="2"/>', 4, 3, 'default'),
    take: svg(corners('#8dff7a'), 16, 16, 'pointer'),
    go: svg('<g stroke="#000" stroke-width="5"><path d="M6 8l10 8 10-8M6 17l10 8 10-8"/></g><g stroke="#8dff7a" stroke-width="2.6"><path d="M6 8l10 8 10-8M6 17l10 8 10-8"/></g>', 16, 25, 'default'),
    attack: svg(cross('#ff4a3a'), 16, 16, 'crosshair'),
    hunt: svg(cross('#ff9a3a'), 16, 16, 'crosshair'),
    gather: svg('<path d="M8 26L20 9M13 6c6-2 11 1 13 7-4-3-8-4-13-7z" stroke="#000" stroke-width="5"/><path d="M8 26L20 9" stroke="#c98a4a" stroke-width="2.6"/><path d="M13 6c6-2 11 1 13 7-4-3-8-4-13-7z" fill="#dfe6ec" stroke="#5a6672" stroke-width="1"/>', 8, 26, 'cell'),
    board: svg('<g stroke="#000" stroke-width="5"><path d="M16 4v15M9 13l7 7 7-7M6 26h20"/></g><g stroke="#7fd0ff" stroke-width="2.6"><path d="M16 4v15M9 13l7 7 7-7M6 26h20"/></g>', 16, 20, 'pointer'),
    sky: svg(`${cross('#ffd23a')}<circle cx="16" cy="16" r="2.4" fill="#ffd23a"/>`, 16, 16, 'crosshair'),
  };
})();

/** Whether an event is over the field, and over nothing of the page's. */
export const onField = (event) => !event.target.closest?.('.rh-side, .rh button, .rh-screen, .debug-ui-header, .rh-chosen, .rh-debug');
/** Whether somebody is writing in a box of the page. */
const writes = ({ target }) => target.matches?.('input:not([type=range]), textarea, select');

export class Controls {
  /** `game`: the scene: { head, hud, holding, running() }. */
  constructor(game) {
    this.game = game;
    // The listeners hold on to these three: a new war keeps them.
    this.pointer = { x: innerWidth / 2, y: innerHeight / 2, on: false, inside: false, moved: true, type: 'mouse' };
    this.keys = new Set();
    this.touches = new Map();
    this.reset();
    this.listen();
  }

  reset() {
    /** The selected soldiers and vehicles; and the selected building, -1. */
    this.units = [];
    this.building = -1;
    this.groups = Array.from({ length: 10 }, () => []);
    /** Where a line of walls was begun, { x, y } of world, while it is drawn. */
    this.line = null;
    /** 'hunt' while the next click says where to attack; '' else. */
    this.mode = '';
    this.box = null;
    this.hover = -1;
    this.want = { x: WORLD_W / 2, y: WORLD_H / 2, zoom: 1 };
    this.view = { ...this.want };
    this.anchor = null;
    this.speedX = 0;
    this.speedY = 0;
    this.idle = 0;
    this.lastTap = { key: 0, at: 0 };
    this.lastClick = { at: 0, kind: -1, x: 0, y: 0 };
  }

  destroy() {
    this.stop?.();
    document.documentElement.style.cursor = '';
  }

  // ---- the view ----

  /** The world's place under the page's (x, y), by the view that is drawn: the canvas starts at the page's corner. */
  under(x, y) {
    const at = Camera.screenToWorld(x, y);
    return { x: at.x, y: at.y };
  }

  /** Looks at (x, y) at once; `soft`: glides there. */
  look(x, y, soft = false) {
    this.want.x = x;
    this.want.y = y;
    this.anchor = null;
    this.keep(this.want);
    if (soft) return;
    this.view.x = this.want.x;
    this.view.y = this.want.y;
  }

  zoomTo(zoom, px = Camera.canvasWidth / 2, py = Camera.canvasHeight / 2) {
    const at = this.under(px, py);
    this.want.zoom = Math.min(VIEW.nearest, Math.max(this.leastZoom, zoom));
    this.anchor = { wx: at.x, wy: at.y, px, py };
  }

  get leastZoom() {
    return Math.max(VIEW.farthest, Camera.canvasWidth / WORLD_W, Camera.canvasHeight / WORLD_H);
  }

  /** Inside the world. */
  keep(at) {
    const zoom = this.view.zoom || 1;
    const halfW = Camera.canvasWidth / 2 / zoom;
    const halfH = Camera.canvasHeight / 2 / zoom;
    at.x = halfW * 2 > WORLD_W ? WORLD_W / 2 : Math.min(WORLD_W - halfW, Math.max(halfW, at.x));
    at.y = halfH * 2 > WORLD_H ? WORLD_H / 2 : Math.min(WORLD_H - halfH, Math.max(halfH, at.y));
  }

  /** Every frame, by the page's own clock: the view glides while the game stands still too. */
  move(s) {
    const { pointer, want, view, keys } = this;
    let dx = (keys.has('arrowright') ? 1 : 0) - (keys.has('arrowleft') ? 1 : 0);
    let dy = (keys.has('arrowdown') ? 1 : 0) - (keys.has('arrowup') ? 1 : 0);
    if (pointer.inside && !this.game.hud.open_ && document.hasFocus() && this.touches.size === 0 && pointer.type !== 'touch') {
      // Not from the debug panel, which is by that edge.
      if (pointer.x < EDGE_PX && pointer.on) dx = -1;
      else if (pointer.x > innerWidth - EDGE_PX) dx = 1;
      if (pointer.y < EDGE_PX) dy = -1;
      else if (pointer.y > innerHeight - EDGE_PX) dy = 1;
    }
    const lean = Math.min(1, 9 * s);
    this.speedX += (dx - this.speedX) * lean;
    this.speedY += (dy - this.speedY) * lean;
    const pace = (VIEW.pan * s) / view.zoom;
    if (Math.abs(this.speedX) > 0.01 || Math.abs(this.speedY) > 0.01) {
      want.x += this.speedX * pace;
      want.y += this.speedY * pace;
      this.anchor = null;
      pointer.moved = true;
    }
    const zooms = Math.abs(want.zoom / view.zoom - 1) > 0.0008;
    view.zoom = zooms ? view.zoom * (want.zoom / view.zoom) ** Math.min(1, VIEW.zoomEase * s) : want.zoom;
    if (this.anchor) {
      // What was under the pointer stays there.
      want.x = this.anchor.wx - (this.anchor.px - Camera.canvasWidth / 2) / view.zoom;
      want.y = this.anchor.wy - (this.anchor.py - Camera.canvasHeight / 2) / view.zoom;
      this.keep(want);
      view.x = want.x;
      view.y = want.y;
      if (!zooms) this.anchor = null;
    } else {
      this.keep(want);
      const ease = Math.min(1, VIEW.ease * s);
      view.x += (want.x - view.x) * ease;
      view.y += (want.y - view.y) * ease;
      this.keep(view);
    }
    if (view.zoom !== this._zoom) {
      this._zoom = view.zoom;
      Camera.setZoom(view.zoom);
    }
    Camera.centerOn(view.x, view.y);
  }

  // ---- who is where ----

  /** The unit or building under (x, y) of world, the nearest in front; `side` its side. -1 for none. */
  at(x, y, side) {
    const hides = side !== Fog.mine[0];
    let best = -1;
    let least = Infinity;
    const grace = Math.min(10, 5 / Camera.zoom);
    for (const i of ARMY[side].getAllActive()) {
      if (Unit.alive[i] !== 1) continue;
      const dx = Math.abs(Transform.x[i] - x);
      const dy = Transform.y[i] - y;
      if (dx > 9 + grace || dy < -5 - grace || dy > 32 + grace || (hides && !shown(Transform.x[i], Transform.y[i]))) continue;
      const d = dx + Math.abs(dy - 13) * 0.6;
      if (d < least) {
        least = d;
        best = i;
      }
    }
    for (const i of ROLL.vehicles.getAllActive()) {
      if (Unit.alive[i] !== 1 || Unit.side[i] !== side) continue;
      const r = Unit.radius[i];
      const dx = Math.abs(Transform.x[i] - x);
      const dy = Transform.y[i] - y;
      if (dx > r * 1.8 || dy < -r * 0.8 || dy > r * 2 || (hides && !shown(Transform.x[i], Transform.y[i]))) continue;
      const d = dx * 0.5 + Math.abs(dy - r * 0.6) * 0.5;
      if (d < least) {
        least = d;
        best = i;
      }
    }
    if (best >= 0) return best;
    for (const i of [...ROLL.buildings.getAllActive(), ...ROLL.walls.getAllActive()]) {
      if (Unit.alive[i] !== 1 || Unit.side[i] !== side || BaseState.known[i] === 0) continue;
      const b = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
      const up = b.wall ? 26 : (b.size[1] - b.rise) * b.scale;
      const dy = Transform.y[i] - y;
      if (Math.abs(Transform.x[i] - x) > b.wide * 0.56 || dy < -b.deep * 0.6 || dy > up) continue;
      const d = 1e4 - Transform.y[i];
      if (d < least) {
        least = d;
        best = i;
      }
    }
    return best;
  }

  /** What can be harvested under (x, y), -1 for nothing. */
  nodeAt(x, y) {
    let best = -1;
    let least = Infinity;
    for (let k = 0; k < Nodes.count[0]; k++) {
      const good = Nodes.good[k];
      if (good === OIL || Nodes.left.view[k] <= 0) continue;
      const reach = good === FOOD ? 34 : good === 1 ? 26 : 62;
      const dx = Nodes.x[k] - x;
      // A tree and a rock stand over their place.
      const dy = Nodes.y[k] - y - (good === FOOD ? 6 : good === 1 ? 26 : 24);
      const d = dx * dx + dy * dy * (good === 1 ? 0.35 : 1);
      if (d < reach * reach && d < least) {
        least = d;
        best = k;
      }
    }
    return best;
  }

  // ---- the selection ----

  clear() {
    for (const i of this.units) Unit.chosen[i] = 0;
    this.units = [];
    this.building = -1;
    this.mode = '';
  }

  /** Selects `units` and nothing else; `add`: besides. */
  take(units, add = false) {
    if (!add) this.clear();
    this.building = -1;
    for (const i of units) {
      if (Unit.chosen[i] === 1) continue;
      choose(i);
      this.units.push(i);
    }
    if (units.length > 0) SoundManager.play('select');
  }

  leave(units) {
    const out = new Set(units);
    for (const i of units) Unit.chosen[i] = 0;
    this.units = this.units.filter((i) => !out.has(i));
  }

  /** The dead leave it. Every frame. */
  prune() {
    const alive = (i) => Unit.alive[i] === 1 && Unit.chosen[i] === 1;
    for (const i of this.units) {
      if (alive(i)) continue;
      this.units = this.units.filter(alive);
      break;
    }
    if (this.building >= 0 && Unit.alive[this.building] !== 1) this.building = -1;
    if (this.units.length === 0 && this.mode === 'hunt') this.mode = '';
    const { side } = this.game.head;
    // A pool gives a dead one's place to another: its group is not that one's.
    this.groups.forEach((group, k) => {
      if (group.some((i) => Unit.alive[i] === 0 || Unit.group[i] !== k || Unit.side[i] !== side)) this.groups[k] = group.filter((i) => Unit.alive[i] !== 0 && Unit.group[i] === k && Unit.side[i] === side);
    });
  }

  inBox(box) {
    const a = this.under(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1));
    const b = this.under(Math.max(box.x0, box.x1), Math.max(box.y0, box.y1));
    const { side } = this.game.head;
    const units = muster(side, (i) => {
      const x = Transform.x[i];
      const y = Transform.y[i] - (Unit.kind[i] >= FIRST_VEHICLE ? 14 : 12);
      return x > a.x && x < b.x && y > a.y && y < b.y;
    });
    // Soldiers first: a box over the fields takes the army, not its farmers.
    const fighters = units.filter(isFighter);
    return fighters.length > 0 ? fighters : units;
  }

  click(x, y, shift, all) {
    const { head } = this.game;
    const at = this.under(x, y);
    const i = this.at(at.x, at.y, head.side);
    const now = performance.now();
    const last = this.lastClick;
    const twice = now - last.at < DOUBLE_MS && i >= 0 && last.kind === Unit.kind[i] && Math.abs(last.x - x) + Math.abs(last.y - y) < 14;
    this.lastClick = { at: now, kind: i >= 0 ? Unit.kind[i] : -1, x, y };
    if (i < 0) {
      if (!shift) this.clear();
      return;
    }
    if (Unit.kind[i] >= FIRST_BUILDING) {
      this.clear();
      this.building = i;
      SoundManager.play('select');
      this.game.chose(i);
      return;
    }
    if (twice || all) {
      const kind = Unit.kind[i];
      this.take(muster(head.side, (j) => Unit.kind[j] === kind && Camera.isOnScreen(Transform.x[j], Transform.y[j])), shift);
      return;
    }
    if (shift && Unit.chosen[i] === 1) this.leave([i]);
    else this.take([i], shift);
  }

  /** The chip of `kind`: only these stay, or (`out`) these leave. */
  only(kind, out) {
    const those = this.units.filter((i) => Unit.kind[i] === kind);
    if (out) this.leave(those);
    else this.leave(this.units.filter((i) => Unit.kind[i] !== kind));
  }

  group(k, make = false, add = false) {
    if (make || add) {
      const units = add ? [...new Set([...this.groups[k], ...this.units])] : [...this.units];
      for (const i of this.groups[k]) if (Unit.group[i] === k) Unit.group[i] = 0;
      for (const i of units) Unit.group[i] = k;
      this.groups[k] = units;
      if (units.length > 0) this.game.hud.say(`Group ${k}: ${units.length}`);
      return;
    }
    const units = this.groups[k].filter((i) => Unit.alive[i] === 1);
    if (units.length === 0) return;
    const now = performance.now();
    const twice = this.lastTap.key === k && now - this.lastTap.at < 420;
    this.lastTap = { key: k, at: now };
    if (twice) this.center(units);
    else this.take(units);
  }

  center(units) {
    if (units.length === 0) return;
    let x = 0;
    let y = 0;
    for (const i of units) {
      x += Transform.x[i];
      y += Transform.y[i];
    }
    this.look(x / units.length, y / units.length, true);
  }

  army() {
    this.take(muster(this.game.head.side, isFighter));
  }

  nextIdle() {
    const idle = muster(this.game.head.side, (i) => Unit.kind[i] === WORKER && Unit.order[i] === ORDER.GUARD);
    if (idle.length === 0) {
      this.game.hud.say('Nobody is idle');
      return;
    }
    const i = idle[this.idle++ % idle.length];
    this.take([i]);
    this.look(Transform.x[i], Transform.y[i], true);
  }

  // ---- the orders ----

  /** What the right button means at (x, y) of world, for who is selected: { does, aim }. */
  sense(x, y) {
    const { side } = this.game.head;
    if (this.units.length === 0) return { does: this.building >= 0 ? 'rally' : '', aim: -1 };
    const own = this.at(x, y, side);
    if (own >= 0 && carries(own)) {
      if (this.units.some((i) => Unit.kind[i] < FIRST_VEHICLE)) return { does: 'board', aim: own };
      if (Unit.chosen[own] === 1 && seated(own) > 0) return { does: 'open', aim: own };
    }
    const foe = this.at(x, y, 1 - side);
    if (foe >= 0 && this.units.some(isArmed)) return { does: 'attack', aim: foe };
    if (this.units.some((i) => Unit.kind[i] === WORKER)) {
      const node = this.nodeAt(x, y);
      if (node >= 0) return { does: 'gather', aim: node };
    }
    return { does: 'go', aim: -1 };
  }

  smart(x, y, hunts = false) {
    const { hud } = this.game;
    const { does, aim } = hunts ? { does: this.units.length > 0 ? 'hunt' : '', aim: -1 } : this.sense(x, y);
    if (does === '') return;
    if (does === 'rally') {
      const node = this.nodeAt(x, y);
      BaseState.rallyX[this.building] = x;
      BaseState.rallyY[this.building] = y;
      BaseState.rallyNode[this.building] = node;
      hud.mark(x, y, node >= 0 ? 'gather' : 'go');
      SoundManager.play('order');
      return;
    }
    if (does === 'open') {
      this.unload();
      return;
    }
    if (does === 'board') {
      this.board(aim);
      return;
    }
    const fighters = this.units.filter(isFighter);
    const workers = this.units.filter((i) => Unit.kind[i] === WORKER);
    if (does === 'attack') {
      command(this.units, ORDER.ATTACK, Transform.x[aim], Transform.y[aim] + (Unit.kind[aim] >= FIRST_BUILDING ? 60 : 0), aim);
      hud.mark(Transform.x[aim], Transform.y[aim], 'attack');
    } else if (does === 'gather') {
      // Each to a patch of its own round there.
      const good = Nodes.good[aim];
      this.spread(workers, good, aim);
      command(fighters, ORDER.MOVE, x, y);
      hud.mark(Nodes.x[aim], Nodes.y[aim], 'gather');
    } else {
      command(this.units, does === 'hunt' ? ORDER.HUNT : ORDER.MOVE, x, y);
      hud.mark(x, y, does);
    }
    SoundManager.play('order');
  }

  /** The selected soldiers get into `car`, and into the other carriers near it when there is no room for all. */
  board(car) {
    const { side } = this.game.head;
    const cars = muster(side, (i) => i === car || (carries(i) && (Transform.x[i] - Transform.x[car]) ** 2 + (Transform.y[i] - Transform.y[car]) ** 2 < 320 ** 2))
      .sort((a, b) => (a === car ? -1 : b === car ? 1 : a - b));
    const men = this.units.filter((i) => Unit.kind[i] < FIRST_VEHICLE);
    let at = 0;
    for (const i of cars) {
      const room = VEHICLES[Unit.kind[i] - FIRST_VEHICLE].seats - seated(i);
      const some = men.slice(at, at + room);
      if (some.length === 0) continue;
      at += some.length;
      command([i], ORDER.GUARD, 0, 0, -2);
      command(some, ORDER.BOARD, Transform.x[i], Transform.y[i], i);
      this.game.hud.mark(Transform.x[i], Transform.y[i], 'go');
    }
    if (at < men.length) this.game.hud.say(at === 0 ? 'It is full' : `Room for ${at} only`, at === 0);
    SoundManager.play(at > 0 ? 'order' : 'empty');
  }

  /** Whoever is inside the selected carriers gets out. */
  unload() {
    const cars = this.units.filter((i) => carries(i) && seated(i) > 0);
    // The host opens them, whoever's they are (room.js).
    if (cars.length > 0 && !Network.isHost) Network.sendToHost('unload', Int32Array.from(cars));
    else {
      for (const i of cars) {
        Wheels.opens[i]++;
        command([i], ORDER.GUARD, 0, 0, -2);
      }
    }
    if (cars.length > 0) SoundManager.play('order');
  }

  spread(workers, good, aim) {
    const near = [];
    for (let k = 0; k < Nodes.count[0]; k++) {
      if (Nodes.good[k] !== good || Nodes.left.view[k] <= 0) continue;
      const d = (Nodes.x[k] - Nodes.x[aim]) ** 2 + (Nodes.y[k] - Nodes.y[aim]) ** 2;
      if (d < 260 ** 2) near.push({ k, d });
    }
    near.sort((a, b) => a.d - b.d);
    const each = good === 2 ? workers.length : 2;
    workers.forEach((i, n) => {
      const { k } = near[Math.floor(n / each) % near.length];
      command([i], ORDER.GATHER, Nodes.x[k], Nodes.y[k], k);
    });
  }

  order(key) {
    if (this.units.length === 0) return;
    if (key === 'open') {
      this.unload();
      return;
    }
    if (key === 'hunt') {
      this.mode = this.mode === 'hunt' ? '' : 'hunt';
      return;
    }
    this.mode = '';
    if (key === 'stop') command(this.units, ORDER.GUARD, 0, 0, -2);
    else command(this.units.filter(isFighter), ORDER.HOLD, 0, 0);
    SoundManager.play('order');
  }

  // ---- the hands ----

  /** What the pointer looks like, and whom it is over. Every frame, when something moved. */
  point() {
    const { pointer, game } = this;
    if (!pointer.on || game.hud.open_) {
      this.hover = -1;
      this.cursor(game.hud.open_ || !pointer.on ? '' : 'plain');
      return;
    }
    if (!pointer.moved && this.pointIn-- > 0) return;
    this.pointIn = 6;
    pointer.moved = false;
    const at = this.under(pointer.x, pointer.y);
    const { side } = game.head;
    if (game.holding?.power >= 0 || game.debug.tool !== '') this.cursor('sky');
    else if (game.wallInHand >= 0) this.cursor('take');
    else if (this.mode === 'hunt') this.cursor('hunt');
    else {
      const own = this.at(at.x, at.y, side);
      this.hover = own;
      const { does, aim } = this.sense(at.x, at.y);
      if (does === 'attack') {
        this.hover = aim;
        this.cursor('attack');
      } else if (does === 'gather') this.cursor('gather');
      else if (does === 'board' || does === 'open') this.cursor('board');
      else if (own >= 0) this.cursor('take');
      else {
        const foe = this.at(at.x, at.y, 1 - side);
        if (foe >= 0) this.hover = foe;
        this.cursor(does === 'go' || does === 'rally' ? 'go' : 'plain');
      }
    }
  }

  cursor(name) {
    if (name === this._cursor) return;
    this._cursor = name;
    document.documentElement.style.cursor = name === '' ? '' : CURSORS[name];
    for (const canvas of document.querySelectorAll('body > canvas')) canvas.style.cursor = name === '' ? '' : CURSORS[name];
  }

  listen() {
    const { pointer, touches, keys, game } = this;
    /** The hand has a wall in it: a drag draws a line of it. */
    const walls = () => game.wallInHand >= 0;
    let from = null;
    let pan = null;
    let spread = 0;
    let holdTimer = 0;
    const down = (event) => {
      Object.assign(pointer, { x: event.clientX, y: event.clientY, on: onField(event), inside: true, moved: true, type: event.pointerType });
      if (!onField(event) || !game.running()) return;
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        spread = 0;
        from = touches.size === 1 ? { x: event.clientX, y: event.clientY, moved: false, boxes: false } : null;
        clearTimeout(holdTimer);
        this.line = from && walls() ? this.under(from.x, from.y) : null;
        // Held still, a finger draws a box instead of moving the view.
        if (from && !this.line) {
          const held = from;
          holdTimer = setTimeout(() => {
            if (!held.moved && from === held) {
              held.boxes = true;
              this.box = { x0: held.x, y0: held.y, x1: held.x, y1: held.y };
            }
          }, 330);
        }
        return;
      }
      if (event.button === 1) {
        event.preventDefault();
        pan = { x: event.clientX, y: event.clientY };
        return;
      }
      if (event.button === 0) {
        from = { x: event.clientX, y: event.clientY, moved: false, boxes: true };
        this.line = walls() ? this.under(event.clientX, event.clientY) : null;
      }
      if (event.button !== 2) return;
      this.line = null;
      if (game.letGo()) return;
      if (this.mode === 'hunt') {
        this.mode = '';
        return;
      }
      const at = this.under(event.clientX, event.clientY);
      this.smart(at.x, at.y, event.ctrlKey);
    };
    const move = (event) => {
      Object.assign(pointer, { x: event.clientX, y: event.clientY, on: onField(event), inside: true, moved: true, type: event.pointerType });
      const { view } = this;
      const drag = (dx, dy) => {
        this.want.x -= dx / view.zoom;
        this.want.y -= dy / view.zoom;
        this.keep(this.want);
        view.x = this.want.x;
        view.y = this.want.y;
        this.anchor = null;
      };
      if (event.pointerType === 'touch') {
        const touch = touches.get(event.pointerId);
        if (!touch) return;
        const dx = event.clientX - touch.x;
        const dy = event.clientY - touch.y;
        touch.x = event.clientX;
        touch.y = event.clientY;
        if (touches.size === 2) {
          const [a, b] = [...touches.values()];
          const now = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
          if (spread > 0) {
            this.zoomTo((this.want.zoom * now) / spread, (a.x + b.x) / 2, (a.y + b.y) / 2);
            view.zoom = this.want.zoom;
          }
          spread = now;
          this.line = null;
          drag(dx / 2, dy / 2);
          return;
        }
        if (this.line) return;
        if (from?.boxes) {
          this.box = { x0: from.x, y0: from.y, x1: event.clientX, y1: event.clientY };
          return;
        }
        if (from && Math.abs(event.clientX - from.x) + Math.abs(event.clientY - from.y) > 12) from.moved = true;
        if (!from || from.moved) drag(dx, dy);
        return;
      }
      if (pan) {
        drag(event.clientX - pan.x, event.clientY - pan.y);
        pan = { x: event.clientX, y: event.clientY };
        return;
      }
      if (!from) return;
      if (!from.moved && Math.max(Math.abs(event.clientX - from.x), Math.abs(event.clientY - from.y)) > CLICK_PX) from.moved = true;
      if (from.moved && !game.holding && this.mode === '') this.box = { x0: from.x, y0: from.y, x1: event.clientX, y1: event.clientY };
    };
    const up = (event) => {
      if (event.pointerType === 'touch') {
        touches.delete(event.pointerId);
        clearTimeout(holdTimer);
      }
      if (event.button === 1) pan = null;
      const press = from;
      if (event.button !== 0 || !press) return;
      from = null;
      const { box, line } = this;
      this.box = this.line = null;
      if (event.type === 'pointercancel' || !game.running()) return;
      const at = this.under(event.clientX, event.clientY);
      if (line) {
        game.putWall(line, at);
        return;
      }
      if (box && Math.max(Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0)) > CLICK_PX) {
        const units = this.inBox(box);
        if (units.length > 0 || !event.shiftKey) this.take(units, event.shiftKey);
        return;
      }
      if (press.moved) return;
      if (game.use(at.x, at.y, event.shiftKey)) return;
      if (this.mode === 'hunt') {
        const foe = this.at(at.x, at.y, 1 - game.head.side);
        this.smart(at.x, at.y, foe < 0);
        if (!event.shiftKey) this.mode = '';
        return;
      }
      // On a screen with no right button, a tap does what it would do.
      if (event.pointerType === 'touch' && this.units.length > 0 && (this.at(at.x, at.y, game.head.side) < 0 || this.sense(at.x, at.y).does === 'board')) {
        this.smart(at.x, at.y);
        return;
      }
      this.click(event.clientX, event.clientY, event.shiftKey, event.ctrlKey);
    };
    const wheel = (event) => {
      if (!onField(event) || game.hud.open_) return;
      event.preventDefault();
      const steps = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;
      this.zoomTo(this.want.zoom * Math.exp(-Math.max(-240, Math.min(240, steps)) * 0.0016), event.clientX, event.clientY);
    };
    const key = (event) => {
      const name = event.key.toLowerCase();
      if (writes(event) && name !== 'f2') return;
      if (name.startsWith('arrow')) {
        keys.add(name);
        event.preventDefault();
        return;
      }
      if (game.key(name, event)) event.preventDefault();
    };
    const keyUp = (event) => keys.delete(event.key.toLowerCase());
    const quiet = (event) => { if (event.target.closest?.('.rh') || onField(event)) event.preventDefault(); };
    const away = () => {
      pointer.inside = false;
      pointer.on = false;
    };
    const lost = () => {
      keys.clear();
      away();
      from = pan = null;
      this.box = this.line = null;
    };
    const listeners = [
      [window, 'pointerdown', down], [window, 'pointermove', move], [window, 'pointerup', up], [window, 'pointercancel', up], [window, 'contextmenu', quiet],
      [window, 'keydown', key, true], [window, 'keyup', keyUp, true], [window, 'blur', lost], [document.documentElement, 'pointerleave', away],
      [window, 'wheel', wheel, { passive: false }],
    ];
    for (const [target, type, listener, options] of listeners) target.addEventListener(type, listener, options);
    this.stop = () => listeners.forEach(([target, type, listener, options]) => target.removeEventListener(type, listener, options));
  }

  /** The place of the last thing of ours that was hurt. */
  alarmPlace() {
    const { side } = this.game.head;
    return { x: War.alarmX[side], y: War.alarmY[side] };
  }
}
