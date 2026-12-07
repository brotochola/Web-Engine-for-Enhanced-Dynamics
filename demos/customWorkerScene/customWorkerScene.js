// Custom workers: a game's own workers next to the engine's (docs/guide/CUSTOM_WORKERS.md).
//
// Two of them, each showing one way to talk:
// - HeatWorker (fixedFps 10) moves a warm spot and writes the HeatGrid SharedResource; every Dot reads its cell and
//   tints itself blue to red. Shared memory, no messages.
// - SlowMathWorker (two copies, no update) answers requests that take 100 ms each. Space: 20 random dots ask, and the
//   engine picks the copy with the fewest unfinished messages; 1 or 2: they ask copy 0 or copy 1. Each copy answers
//   the dot (it flashes in the copy's colour) and the scene (the line at the bottom). The frames never wait for it.
import WEED from '/src/index.js';
import { COPY_COLORS, Dot } from './dot.js';
import { HeatGrid, WORLD_H, WORLD_W } from './heatGrid.js';
import { HeatWorker } from './heatWorker.js';
import { SlowMathWorker } from './slowMathWorker.js';

const { Scene, Camera, rng } = WEED;

// Bench knobs (CUSTOM_WORKERS_PLAN.md CW-7): `?dots=<n>` (200 by default, up to 10 000) and `?heat=off` (no HeatWorker) or
// `?heat=busy` (HeatWorker as fast as it can, its core kept busy, the grid still written ten times a second: heatWorker.js).
const DOTS = Math.max(1, Math.min(10000, Number(WEED.params?.get('dots') ?? 200) | 0));
const HEAT = WEED.params?.get('heat') ?? 'on';
const REQUESTS_PER_KEY = 20;

const HUD_CSS =
  'position:fixed;left:12px;bottom:12px;z-index:940;pointer-events:none;' +
  'color:#eee;font:14px/1.45 system-ui,sans-serif;background:rgba(0,0,0,0.6);' +
  'padding:8px 12px;border-radius:6px;';

export class CustomWorkerScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    // A spawned dot is about eight Box2D commands: the ring holds the whole first frame's spawns.
    physics: { gravity: { x: 0, y: 0 }, commandRingCapacity: Math.max(4096, 2 ** Math.ceil(Math.log2(DOTS * 8))) },
    logic: { numberOfLogicWorkers: 2 },
    renderer: { backend: 'webgl' },
    lighting: { enabled: false },
  };

  static entities = [[Dot, DOTS]];

  static sharedResources = [[HeatGrid, HeatGrid.schema]];

  // Each row is [Class] or [Class, options]: the engine starts a worker per copy and waits for each one's create().
  static customWorkers = [
    ...(HEAT === 'off' ? [] : [[HeatWorker, HEAT === 'busy' ? { noLimitFPS: true } : { fixedFps: 10 }]]),
    [SlowMathWorker, { count: 2 }],
  ];

  constructor(game) {
    super(game);
    this.hud = null;
    this.answers = [0, 0];
    this.lastAnswer = '';
  }

  create() {
    Camera.setZoom(1);
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    for (let i = 0; i < DOTS; i++) Dot.spawn({ x: rng() * WORLD_W, y: rng() * WORLD_H });
    this.buildHud();
  }

  onKeyDown(key) {
    super.onKeyDown(key);
    if (key === ' ') this.askSlowMath(undefined);
    else if (key === '1') this.askSlowMath(0);
    else if (key === '2') this.askSlowMath(1);
  }

  /** 20 random dots ask SlowMathWorker: `copy` undefined lets the engine pick, 0 or 1 names the copy. */
  askSlowMath(copy) {
    for (let k = 0; k < REQUESTS_PER_KEY; k++) {
      const dot = Dot.startIndex + Math.floor(rng() * DOTS);
      SlowMathWorker.send({ dot, n: k }, copy);
    }
  }

  /** What a SlowMathWorker copy sends back with Scene.send. */
  onMessage(data) {
    if (data?.answeredBy === undefined) return;
    this.answers[data.answeredBy]++;
    this.lastAnswer = `copy ${data.answeredBy} answered dot ${data.dot}`;
    this.updateHud();
  }

  buildHud() {
    const el = document.createElement('div');
    el.id = 'custom-worker-hud';
    el.style.cssText = HUD_CSS;
    document.body.appendChild(el);
    this.hud = el;
    this.updateHud();
  }

  updateHud() {
    if (!this.hud) return;
    const swatch = (copy) => `<span style="color:#${COPY_COLORS[copy].toString(16).padStart(6, '0')}">copy ${copy}</span>`;
    this.hud.innerHTML =
      `Space: ${REQUESTS_PER_KEY} dots ask SlowMathWorker (the least busy copy) · 1: ask ${swatch(0)} · 2: ask ${swatch(1)}` +
      `<br>Answers: ${swatch(0)} ${this.answers[0]}, ${swatch(1)} ${this.answers[1]}` +
      (this.lastAnswer ? ` · last: ${this.lastAnswer}` : '');
  }

  async destroy() {
    this.hud?.remove();
    this.hud = null;
    await super.destroy();
  }
}
