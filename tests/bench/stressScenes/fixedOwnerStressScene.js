/**
 * E-726 at its limit: one entity's code (its ticks, shots, contacts and letters) belongs to one logic worker, and every
 * living entity ticks once a frame, however many workers there are and whatever is born or dies meanwhile. All the loads
 * run at once, each with its knob (0 turns it off):
 *
 *   ?logic=2          logic workers, 1 to 4
 *   ?n=100000         walkers alive, whose tick moves them (no body, not drawn)
 *   ?mode=tickAll     or tick: tick() on instances
 *   ?churn=2000       walkers that die, and as many that are born, every frame
 *   ?pins=0           the share of the births pinned to a logic worker drawn at random (0 to 1)
 *   ?fighters=4000    bodies that bounce about a walled arena, with every hook an entity can hear there
 *   ?deaths=20        of the fighters, the ghosts (triggers) that die and are born every frame, among their contacts
 *   ?swaps=20         ghosts that die every frame and leave their slot, at once, to another born somewhere else (`swapped`:
 *                     how many did; the others' slot waits for a birth of their logic worker's)
 *   ?swappers=        the logic workers that swap them (all). 1: worker 0 alone, which soon has no slot of its own left, so
 *                     most are born in a slot of another worker's, which may be telling the last ghost there of a contact
 *   ?bullets=2000     shots a frame, each from inside a fighter
 *   ?messages=4000    letters (sendFast) a frame, to fighters
 *   ?coins=4000       coins, each of which ends itself when a fighter touches it (they are made again for each count)
 *   ?remint=0         1: a coin that is taken is born again at once, in the same slot, somewhere else
 *   ?queries=1        times a frame each worker walks the walkers' list and a query's, before its ticks and after them
 *   ?stay=0           1: the fighters have onCollisionStay too
 *   ?work=0           steps of arithmetic inside every hook of a fighter, for two at once to have time to meet
 *
 * It counts (fixedOwner/tally.js), and `await scene.count(ms)` says what came out wrong over `ms` of play between two
 * moments of rest: tests/bench/fixedOwnerCheck.mjs prints it and fails when anything did. The bench's probe has the same
 * numbers without the rests, where what is still under way looks lost.
 *
 * Primary: logic STEP_MS (the lists, the ticks, the callbacks). Load: ENTITIES_PROCESSED.
 */
import * as K from './fixedOwner/knobs.js';
import {
  COIN_HEARD, COIN_TAKERS, FAR_COLUMNS, FAR_NUMBERS, FAR_ROWS, HOOK, HOOKS, OF_THE_LIVING, PLAY, REST, T, TOTALS, Tally,
} from './fixedOwner/tally.js';
import { Coin, Fighter, Walk, Walker, Wall, inArena } from './fixedOwner/crowd.js';
import { Churner, Clock, EarlyReader, Gunner, LateReader, Postman } from './fixedOwner/drivers.js';

const { Scene, Camera, Transform } = WEED;

/** What was fired, sent or pushed lands within this long, and the fighters stop. */
const REST_MS = 1500;
const DRIVERS = [Clock, EarlyReader, Churner, Gunner, Postman, LateReader];

export const stressSceneConfig = {
  requested: {
    logic: K.LOGIC, walkers: K.WALKERS, mode: K.TICK ? 'tick' : 'tickAll', churn: K.CHURN, pins: K.PINS, fighters: K.FIGHTERS,
    deaths: K.GHOST_DEATHS, swaps: K.SWAPS, swappers: K.SWAPPERS, bullets: K.BULLETS, messages: K.LETTERS, coins: K.COINS,
    remint: K.REMINT, queries: K.QUERIES, stay: K.STAY, work: K.WORK,
  },
};

export class FixedOwnerStressScene extends Scene {
  static config = {
    worldWidth: K.WORLD,
    worldHeight: K.WORLD,
    seed: 0xf1ed,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 255, noLimitFPS: false },
    logic: { numberOfLogicWorkers: K.LOGIC, messageInboxNumbers: Math.max(4096, K.LETTERS * 4), noLimitFPS: false },
    physics: { enabled: K.FIGHTERS > 0, gravity: { x: 0, y: 0 }, subStepCount: 1, noLimitFPS: false },
    // Every hit of a frame is told: this scene is about who tells it.
    bullet: { maxBullets: K.BULLETS * 8, maxImpactsPerFrame: Math.max(64, K.BULLETS * 4) },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 0 },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: Math.max(256, K.FIGHTER_POOL + K.COINS), ySort: false },
    lighting: { enabled: false },
  };

  static assets = { textures: { ball: '/demos/img/bola.png' } };

  // In the order they tick: each worker's Clock first, its lists read before and after everything else.
  static entities = [
    [Clock, K.LOGIC],
    [EarlyReader, K.LOGIC],
    [Churner, K.LOGIC],
    [Walker, K.WALKER_POOL],
    [Fighter, K.FIGHTER_POOL],
    [Wall, 4],
    [Coin, K.COINS],
    [Gunner, K.LOGIC],
    [Postman, K.LOGIC],
    [LateReader, K.LOGIC],
  ];

  static queries = [[Walk]];
  static sharedResources = [[Tally, Tally.schema]];

  create() {
    const walkers = Array.from({ length: K.WALKERS }, () => Walker.spawnIndex({ x: this.rng() * K.WORLD, y: this.rng() * K.WORLD }));
    const fighters = Array.from({ length: K.FIGHTERS }, (_, k) => Fighter.spawnIndex({ x: inArena(), y: inArena(), veteran: k < K.VETERANS }));
    /** The walkers that live for the whole run. */
    this.veteranWalkers = walkers.slice(0, K.WALKERS - K.YOUNG);
    const young = walkers.slice(K.WALKERS - K.YOUNG);
    const ghosts = fighters.slice(K.VETERANS);
    Tally.veterans.set(fighters.slice(0, K.VETERANS));
    const { ARENA, MARGIN, WALL } = K;
    const middle = MARGIN + ARENA / 2;
    const long = ARENA + 2 * WALL;
    for (const side of [MARGIN - WALL / 2, MARGIN + ARENA + WALL / 2]) {
      Wall.spawn({ x: middle, y: side, width: long, height: WALL });
      Wall.spawn({ x: side, y: middle, width: WALL, height: long });
    }
    this.mintCoins();
    // Each worker's drivers, with those that die and are born dealt out among the Churners.
    for (let w = 0; w < K.LOGIC; w++) {
      const mine = (_, k) => k % K.LOGIC === w;
      for (const Driver of DRIVERS) {
        const config = { forceProcessOnLogicWorker: w };
        if (Driver === Clock) config.worker = w;
        if (Driver === Churner) Object.assign(config, { young: young.filter(mine), ghosts: ghosts.filter((_, k) => k % K.SWAPPERS === w) });
        Driver.spawn(config);
      }
    }
    Camera.centerOn(middle, middle);
    Camera.setZoom(Math.min(1, 700 / ARENA));
  }

  /** A coin in every free slot. */
  mintCoins() {
    for (let i = Coin.startIndex; i < Coin.endIndex; i++) if (Transform.active[i] === 0) Coin.spawnIndex({ x: inArena(), y: inArena() });
  }

  /** What the workers counted over `ms` of play, from a moment of rest to another. */
  async count(ms) {
    await this._rest();
    // The phase too: PLAY.
    for (const name of Object.keys(Tally.schema)) if (!OF_THE_LIVING.has(name)) Tally[name].fill(0);
    this.mintCoins();
    this.resume();
    await wait(ms);
    await this._rest();
    const counted = this.read();
    Tally.phase[0] = PLAY;
    this.resume();
    return counted;
  }

  /** Nothing new starts, what is under way lands, and every worker stops. */
  async _rest() {
    Tally.phase[0] = REST;
    await wait(REST_MS);
    await this.pauseAndSettle();
  }

  benchProbe() {
    return this.read();
  }

  /**
   * `wrong`: how many of each thing should not have happened (all zeros on an engine that keeps the rule; with one logic
   * worker any engine should). `perFrame`: the loads, over the frames of play. `boss`: the hits of every fighter's tick on
   * one other entity, and how many were lost with a plain -= and with Atomics.sub: that column is not the boss's own
   * worker's alone, so only the atomic one is safe whatever the engine does.
   */
  read() {
    const total = (which) => sum(K.LOGIC, (w) => Tally.totals[w * TOTALS + which]);
    const frames = Array.from({ length: K.LOGIC }, (_, w) => Tally.totals[w * TOTALS + T.FRAMES]);
    const mostFrames = Math.max(1, ...frames);
    const played = Math.max(1, total(T.PLAYED) / K.LOGIC);
    const wrong = { ticks: 0, movedWorker: 0, severalWorkers: 0, hooksOnSeveral: 0 };
    const share = new Array(K.LOGIC).fill(0);

    /** An entity alive all along: one tick in each frame of the one worker that runs it. */
    const checkTicks = (ticksOn) => {
      let ran = -1;
      let workers = 0;
      let ticks = 0;
      for (let w = 0; w < K.LOGIC; w++) {
        const n = ticksOn(w);
        if (n === 0) continue;
        ran = w;
        workers++;
        ticks += n;
      }
      if (workers > 1) wrong.movedWorker++;
      if (ran < 0 || (workers === 1 && ticks !== frames[ran]) || ticks < Math.min(...frames) || ticks > mostFrames) wrong.ticks++;
      if (workers === 1) share[ran]++;
    };
    for (const i of this.veteranWalkers) checkTicks((w) => Tally.ticks[w * K.WALKER_POOL + i - Walker.startIndex]);

    const hooked = (w, hook, k) => Tally.hooks[(w * HOOKS + hook) * K.FIGHTER_POOL + k];
    const calls = new Array(HOOKS).fill(0);
    let marks = 0;
    for (let k = 0; k < K.FIGHTER_POOL; k++) {
      let workers = 0;
      let hookWorkers = 0;
      for (let w = 0; w < K.LOGIC; w++) {
        let here = 0;
        for (let hook = 0; hook < HOOKS; hook++) {
          const n = hooked(w, hook, k);
          calls[hook] += n;
          here += n;
        }
        if (here > 0) workers++;
        if (here > hooked(w, HOOK.TICK, k)) hookWorkers++;
      }
      marks += Tally.mark[k];
      if (Tally.veteranSlot[k] === 0) continue; // a ghost's slot has many lives, each on the worker it was given
      if (workers > 1) wrong.severalWorkers++;
      if (hookWorkers > 1) wrong.hooksOnSeveral++;
      checkTicks((w) => hooked(w, HOOK.TICK, k));
    }

    let coinsTaken = 0;
    let coinsUnheard = 0;
    let takersGone = 0;
    for (let c = 0; c < K.COINS; c++) {
      coinsTaken += Tally.takerCount[c];
      if (Tally.heardCount[c] > COIN_HEARD) continue;
      const heard = [...Tally.heard.subarray(c * COIN_HEARD, c * COIN_HEARD + Tally.heardCount[c])];
      const takers = Tally.taker.subarray(c * COIN_TAKERS, c * COIN_TAKERS + Math.min(COIN_TAKERS, Tally.takerCount[c]));
      for (const taker of takers) {
        // Each life of the coin has one taker, whose own hook named it once: that one is spoken for.
        const at = heard.indexOf(taker);
        if (at >= 0) heard[at] = 0;
        // With several workers a ghost may die between the coin's hook and its own, each on its worker: the dead hear nothing.
        else if (K.LOGIC > 1 && Tally.veteranSlot[taker - 1 - Fighter.startIndex] === 0) takersGone++;
        else coinsUnheard++;
      }
    }
    const allCalls = calls.reduce((a, b) => a + b, 0);
    Object.assign(wrong, {
      atOnce: total(T.AT_ONCE),
      lostWrites: allCalls - marks,
      shots: total(T.FIRED) - calls[HOOK.SHOT] - total(T.WALL_SHOTS),
      letters: total(T.SENT) - calls[HOOK.LETTER],
      oneSidedEnters: total(T.ENTER_BALANCE) | 0,
      oneSidedExits: total(T.EXIT_BALANCE) | 0,
      oneSidedHits: total(T.HIT_BALANCE) | 0,
      strangers: total(T.STRANGERS),
      coinsUnheard,
      tornLists: total(T.TORN_LISTS),
      movedLists: total(T.MOVED_LISTS),
    });
    const perFrame = (n) => Math.round((n / played) * 10) / 10;
    const hits = total(T.BOSS_HITS);
    return {
      frames,
      wrong,
      of: {
        walkers: this.veteranWalkers.length, fighters: K.VETERANS, calls: allCalls, coinsTaken, takersGone, share,
        bornSinceLook: total(T.BORN_SINCE_LOOK),
      },
      perFrame: {
        births: perFrame(total(T.BIRTHS)),
        deaths: perFrame(total(T.DEATHS)),
        swapped: perFrame(total(T.SWAPPED)),
        fired: perFrame(total(T.FIRED)),
        shots: perFrame(calls[HOOK.SHOT]),
        enters: perFrame(calls[HOOK.ENTER]),
        stays: perFrame(calls[HOOK.STAY]),
        exits: perFrame(calls[HOOK.EXIT]),
        hits: perFrame(calls[HOOK.HIT]),
        letters: perFrame(calls[HOOK.LETTER]),
      },
      boss: { hits, lostPlain: hits + Tally.boss[0], lostAtomic: hits + Tally.boss[16] },
      far: { contacts: total(T.FAR_CONTACTS), first: this._farContacts() },
    };
  }

  /** The first far contacts of each worker: px apart, the most they can have gone, ms since its last frame and since the ghost was born. */
  _farContacts() {
    const rows = [];
    for (let w = 0; w < K.LOGIC; w++) {
      for (let r = 0; r < Math.min(FAR_ROWS, Tally.totals[w * TOTALS + T.FAR_CONTACTS]); r++) {
        const row = Tally.farContacts.subarray((w * FAR_ROWS + r) * FAR_COLUMNS);
        const at = (which) => Math.round(row[FAR_NUMBERS[which]]);
        rows.push({
          worker: w, apart: at('APART'), most: at('MOST'), sinceFrame: at('SINCE_FRAME'), age: at('AGE'), speeds: at('SPEEDS'),
          bornSince: at('BORN_SINCE') === 1,
        });
      }
    }
    return rows;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sum(n, of) {
  let all = 0;
  for (let k = 0; k < n; k++) all += of(k);
  return all;
}
