// bench.js: ?mode=bench: how many soldiers this machine bears. Battles of more and more, each looked at from near and from as
// far as the view goes, with nobody dying so that the load holds; then a table: frames drawn a second and ms of work of each
// thread. It stops by itself where the machine no longer copes.

import { el } from '../survivorsScene/hud.js';
import { command, muster } from './commander.js';
import { Crowd } from './crowd.js';
import { ARMIES, ARMY, BLUE, COMPARE, MARCH, MAZE, RED, WORLD_H, WORLD_W } from './params.js';
import { ORDER } from './unit.js';

const { Camera, Transform } = WEED;

const STEPS = ARMIES.length > 0 ? ARMIES : COMPARE ? [4, 2, 1].map((part) => Math.round(ARMY / part)) : [500, 1000, 2000, 5000, 10000, 15000, 20000, 30000, 50000, 75000, 100000].filter((n) => n <= ARMY);
/** ?compare=1: what each turn of the page adds to its address. */
const WAYS = [['As now', {}], ['No Box2D', { bodies: '0' }], ['No pixelDepth', { depth: '0' }], ['As now, again', {}]];
const KEPT = 'rh-compare';
/** Ms from the start of a battle till it is thick; to get used to a view; and measured. */
const WARM_MS = 5000;
const TURN_MS = 1500;
const LOOK_MS = 4000;
/** Till the navigation knows of a maze's walls, before the first battle; and till those of a march are drawn up. */
const MAZE_MS = 4000;
const DRAWN_UP_MS = 1500;
/** ?march=: from the order on, how many are there is told each so long, so many times. */
const MARCH_MS = 15000;
const MARCH_LOOKS = 4;
/** They go in this many columns, each with a way of its own, as the machine's armies do (rival.js). */
const MARCH_COLUMNS = 12;
/** It goes on while it draws at least this many frames a second from near. */
const COPES = 18;
/** Armies on the field. */
const SIDES = MARCH === 1 ? 1 : 2;
/** A stat block's first word is its worker's frames a second (src/util/workersUtils.js). */
const FPS = 0;

export class Bench {
  constructor(scene) {
    this.scene = scene;
    this.rows = [];
    this.step = -1;
    this.box = el('div', 'rh-bench');
    this.box.style.cssText = 'position:absolute;left:.6em;top:3.4em;background:#0a0e13e6;padding:.7em .9em;font-size:1.05em;font-variant-numeric:tabular-nums;pointer-events:auto;user-select:text';
    scene.hud.root.append(this.box);
    // Not by `update`: the scene calls it only once a battle has begun.
    if (MAZE) setTimeout(() => this.next(), MAZE_MS);
    else this.next();
  }

  next() {
    const { scene } = this;
    this.step++;
    const last = this.rows[this.rows.length - 1];
    if (this.step >= STEPS.length || (!COMPARE && ARMIES.length === 0 && last && last.near.fps < COPES)) {
      this.finish();
      return;
    }
    scene._picks.army = STEPS[this.step];
    scene.start(true, true);
    this.row = { army: STEPS[this.step], near: null, far: null };
    this.look('near');
    this.leftMs = MARCH > 0 ? DRAWN_UP_MS : WARM_MS;
    this.phase = 'warm';
    if (MARCH > 0) {
      scene.rivals = [];
      scene.endless = true;
    }
    this.show(`${(STEPS[this.step] * SIDES).toLocaleString('en-US')} soldiers...`);
  }

  look(view) {
    const { controls } = this.scene;
    const zoom = view === 'near' ? 1 : controls.leastZoom;
    controls.view.zoom = controls.want.zoom = zoom;
    Camera.setZoom(zoom);
    controls.look(WORLD_W / 2, WORLD_H / 2);
    this.view = view;
    this.sum = { n: 0, fps: 0, steps: {}, rates: { physics: 0, logic: 0 } };
  }

  /** Every frame of the page. */
  update(ms) {
    if (this.phase === 'done') return;
    this.leftMs -= ms;
    if (this.phase === 'look') {
      this.sample();
      this.crowd.update(ms);
    }
    if (this.leftMs > 0) return;
    if (MARCH > 0) {
      this.march();
      return;
    }
    if (this.phase !== 'look') {
      this.phase = 'look';
      this.leftMs = LOOK_MS;
      this.crowd = new Crowd();
      return;
    }
    this.keep();
    if (this.view === 'near') {
      this.look('far');
      this.phase = 'turn';
      this.leftMs = TURN_MS;
      return;
    }
    this.rows.push(this.row);
    this.next();
  }

  /** What was seen since the last `look`. */
  keep() {
    const { n, fps, steps, rates } = this.sum;
    const mean = (sums) => Object.fromEntries(Object.entries(sums).map(([name, sum]) => [name, Math.round((sum / n) * 10) / 10]));
    this.row[this.view] = { fps: Math.round(fps / n), ms: mean(steps), rates: mean(rates), ...this.crowd.result() };
  }

  /** ?march=: they set off, and then how many are there is seen from time to time. */
  march() {
    if (this.phase === 'warm') {
      for (const side of MARCH === 2 ? [BLUE, RED] : [BLUE]) this.setOff(side);
      this.row.there = [];
      this.crowd = new Crowd();
      this.phase = 'look';
    } else this.row.there.push(this.crowd.there());
    this.leftMs = MARCH_MS;
    if (this.row.there.length < MARCH_LOOKS) return;
    this.keep();
    this.row.far = this.row.near;
    this.rows.push(this.row);
    this.next();
  }

  /** An army crosses to where the other one stands: each stretch of its line to the same height of the other side. */
  setOff(side) {
    const army = muster(side).sort((a, b) => Transform.y[a] - Transform.y[b]);
    for (let k = 0; k < MARCH_COLUMNS; k++) {
      const some = army.slice(Math.floor((k * army.length) / MARCH_COLUMNS), Math.floor(((k + 1) * army.length) / MARCH_COLUMNS));
      if (some.length === 0) continue;
      const middle = (of) => some.reduce((sum, i) => sum + of[i], 0) / some.length;
      command(some, ORDER.MOVE, WORLD_W - middle(Transform.x), middle(Transform.y));
    }
  }

  sample() {
    const { scene, sum } = this;
    const { numberOfLogicWorkers = 1 } = scene.config.logic;
    const { numberOfSpatialWorkers = 1 } = scene.config.spatial;
    const step = scene.readWorkerStepMs();
    // The threads of a kind are added up there.
    const each = { spatial: step.spatial / numberOfSpatialWorkers, logic: step.logic / numberOfLogicWorkers, physics: step.physics, preRender: step.preRender, lighting: step.lighting, renderer: step.renderer };
    sum.n++;
    sum.fps += new Float32Array(scene.buffers.rendererStats)[FPS];
    for (const name of Object.keys(sum.rates)) if (scene.buffers[`${name}Stats`]) sum.rates[name] += new Float32Array(scene.buffers[`${name}Stats`])[FPS];
    for (const [name, v] of Object.entries(each)) sum.steps[name] = (sum.steps[name] ?? 0) + v;
  }

  finish() {
    this.phase = 'done';
    this.scene.halt();
    const holds = (fps, view) => this.rows.filter((row) => row[view].fps >= fps).reduce((most, row) => Math.max(most, row.army * SIDES), 0);
    this.result = { cores: navigator.hardwareConcurrency, screen: `${Camera.canvasWidth}x${Camera.canvasHeight}`, world: `${WORLD_W}x${WORLD_H}`, at55: [holds(55, 'near'), holds(55, 'far')], at30: [holds(30, 'near'), holds(30, 'far')], rows: this.rows };
    if (COMPARE && this.turnOver()) return;
    console.info('war bench', JSON.stringify(this.result));
    this.show('Done');
    const copy = el('button', '', 'Copy');
    copy.addEventListener('click', () => navigator.clipboard?.writeText(JSON.stringify(this.result)));
    this.box.append(copy);
  }

  /** Keeps what this turn found, and opens the page again for the next. False after the last: all of them are in `result`. */
  turnOver() {
    const url = new URL(location.href);
    const turn = Number(url.searchParams.get('turn') ?? 0);
    const found = turn === 0 ? [] : JSON.parse(sessionStorage.getItem(KEPT) ?? '[]');
    found.push({ way: WAYS[turn][0], rows: this.rows });
    if (turn + 1 < WAYS.length) {
      sessionStorage.setItem(KEPT, JSON.stringify(found));
      for (const key of ['bodies', 'depth']) url.searchParams.delete(key);
      for (const [key, value] of Object.entries(WAYS[turn + 1][1])) url.searchParams.set(key, value);
      url.searchParams.set('turn', turn + 1);
      location.replace(url);
      return true;
    }
    sessionStorage.removeItem(KEPT);
    this.result.ways = found;
    delete this.result.rows;
    this.rows = found.flatMap(({ way, rows }) => rows.map((row) => ({ ...row, way })));
    return false;
  }

  show(title) {
    const cells = this.rows.flatMap((row) => [
      ...(COMPARE ? [row.way ?? WAYS[Number(new URLSearchParams(location.search).get('turn') ?? 0)][0]] : []),
      (row.army * SIDES).toLocaleString('en-US'), row.near.fps, row.far.fps, ...['spatial', 'logic', 'physics', 'preRender', 'renderer'].map((name) => `${row.near.ms[name]} / ${row.far.ms[name]}`),
    ]);
    const heads = [...(COMPARE ? ['Way'] : []), 'Soldiers', 'fps near', 'fps far', 'spatial ms', 'logic ms', 'physics ms', 'pre-render ms', 'renderer ms'];
    const table = [...heads.map((h) => `<b>${h}</b>`), ...cells.map((c) => `<span>${c}</span>`)].join('');
    this.box.innerHTML = `<div>${title}</div>${this.rows.length > 0 ? `<div style="display:grid;grid-template-columns:repeat(${heads.length},auto);gap:.15em 1.2em;margin:.5em 0">${table}</div>` : ''}`;
  }
}
