// film.js: ?mode=film: a war at dusk told for the camera. Two armies of ?army= a side meet across the river, among the corn, and
// the view goes from one man to all forty thousand and back. It goes by the scene's own clock, so tools/film.mjs
// films it a frame at a time, however long each takes; on the page it plays as it comes.

import { seeded } from '../survivorsScene/farm.js';
import { POWERS } from './buildings.js';
import { muster } from './commander.js';
import { BLUE, RED, WORLD_H, WORLD_W } from './params.js';
import { fillRiver, riverLine } from './river.js';
import { ARMY, BlueSoldier, RedSoldier } from './soldier.js';
import { ORDER, Unit, tell } from './unit.js';
import { SOLDIERS } from './units.js';
import { Vehicle } from './vehicle.js';
import { PHASE, War } from './war.js';

const { Camera, Sun, Time, Transform } = WEED;

const MIDDLE_X = WORLD_W / 2;
const MIDDLE_Y = WORLD_H / 2;
/** The film begins with a tank a little up from here, in the corn (map.js, `sowStage`). */
const FROM_Y = MIDDLE_Y + 270;
/** Below the two armies, in the corn: where blue's last tanks go through red's rearguard. */
const FLANK_Y = MIDDLE_Y + 2420;
const FLANK_S = 45;
/** S before the first picture: the ground is painted, the plants are up. */
const BEFORE = 4;
/** Men abreast, px from the river to the first, and px from one to the next: loose, with the corn between them. */
const RANKS = 172;
const GAP = 600;
const APART = 19;
/** Px they are told to go: to the other bank and on. */
const FARTHER = 1900;

const RIVER = riverLine();
/** Where the river is at the height `y`. */
function riverX(y) {
  let k = 1;
  while (k < RIVER.length - 1 && RIVER[k][1] < y) k++;
  const [ax, ay] = RIVER[k - 1];
  const [bx, by] = RIVER[k];
  return ax + (bx - ax) * Math.min(1, Math.max(0, (y - ay) / (by - ay || 1)));
}

const kindOf = (key) => SOLDIERS.findIndex((s) => s.key === key);
const power = (key) => POWERS.findIndex((p) => p.key === key);
/** Who they are, and the share of the army each is. */
const PARTS = [['rifle', 0.44], ['gunner', 0.2], ['grenadier', 0.13], ['rocket', 0.14], ['flamer', 0.06], ['medic', 0.03]];
/** The tanks among them, by turns (units.js's VEHICLES), how many, and how many abreast; and the launchers behind. */
const STEEL = [2, 1, 3, 1, 2, 0, 1, 2];
const TANKS = 96;
const ABREAST = 24;
const LAUNCHERS = 26;

/** The sun of the whole film: low, behind blue's back, and the shadows long. */
const DUSK = { elevation: 0.24, angle: 0.6, intensity: 1.9, color: 0xffa86a, skyLight: 0.45, shadowAlpha: 0.55, shadowMaxLengthRatio: 2.4 };

/** From 0 to 1 with neither a start nor a stop to be seen. */
const ease = (t) => {
  const s = Math.min(1, Math.max(0, t));
  return s * s * s * (s * (s * 6 - 15) + 10);
};
const between = (a, b, t) => a + (b - a) * t;

/**
 * The film: from `at` s the camera goes, in `over` s, to `look` (a place, or whatever says where one is now), and its zoom from
 * `zoom[0]` to `zoom[1]` in the `lasts` s after: a picture 1080 px high's.
 */
const SHOTS = [
  { at: 0, over: 0, look: (film) => film.leader(10, -34), zoom: [3.5, 2.9], lasts: 7 },
  { at: 5.5, over: 9.5, look: () => ({ x: MIDDLE_X, y: MIDDLE_Y }), zoom: [0.45, 0.43], lasts: 8 },
  { at: 18, over: 7, look: (film) => film.front(MIDDLE_Y - 260), zoom: [1.9, 2.5], lasts: 8 },
  { at: 29, over: 7, look: (film) => film.front(MIDDLE_Y + 420), zoom: [1.6, 2.2], lasts: 8 },
  { at: 38, over: 6, look: (film) => film.front(MIDDLE_Y), zoom: [0.85, 0.75], lasts: 6 },
  { at: 44, over: 6.5, look: (film) => film.flanker(110, -10), zoom: [3, 2.3], lasts: 9 },
  { at: 57, over: 6, look: (film) => film.front(MIDDLE_Y + 60), zoom: [1.05, 0.95], lasts: 6 },
  { at: 68, over: 9, look: () => ({ x: MIDDLE_X, y: MIDDLE_Y }), zoom: [0.42, 0.36], lasts: 14 },
];

/** What falls from the sky: at `at` s, `key` (buildings.js's POWERS) on a crowd of the other side's within `reach` px of where the camera looks. */
const SKY = [
  { at: 16.5, side: BLUE, key: 'strike', dx: 900, dy: -500 },
  { at: 17.4, side: RED, key: 'strike', dx: -900, dy: 500 },
  { at: 24.5, side: BLUE, key: 'strike', dx: 260, dy: -60 },
  { at: 28, side: RED, key: 'strike', dx: -240, dy: 120 },
  { at: 34, side: BLUE, key: 'napalm', dx: 240, dy: 60 },
  { at: 38, side: BLUE, key: 'napalm', dx: 420, dy: -240 },
  { at: 40, side: RED, key: 'napalm', dx: -420, dy: 200 },
  { at: 41.5, side: BLUE, key: 'strike', dx: 500, dy: 240 },
  { at: 43, side: RED, key: 'strike', dx: -480, dy: -260 },
  { at: 53.4, side: BLUE, key: 'strike', dx: 240, dy: -20 },
  { at: 58, side: RED, key: 'napalm', dx: -500, dy: -100 },
  { at: 62.4, side: BLUE, key: 'big', dx: 340, dy: 60, reach: 150 },
  { at: 69, side: RED, key: 'big', dx: -900, dy: -300 },
  { at: 71, side: BLUE, key: 'napalm', dx: 900, dy: 500 },
  { at: 72.5, side: RED, key: 'strike', dx: -900, dy: 700 },
  { at: 74, side: BLUE, key: 'big', dx: 1200, dy: -700 },
  { at: 75.5, side: RED, key: 'napalm', dx: -1300, dy: 200 },
  { at: 77, side: BLUE, key: 'big', dx: 900, dy: 800 },
];

/** Slow: from `at` s to `to`, the war's clock at `pace` of its own. */
const SLOW = [
  { at: 25.6, to: 28.2, pace: 0.3 },
  { at: 52.6, to: 54.2, pace: 0.4 },
  { at: 63.7, to: 66.8, pace: 0.22 },
];

export class Film {
  /** S of film gone. */
  s = -BEFORE;
  _gone = false;
  _round = false;
  _sky = 0;
  _lead = -1;
  /** S till the ground shakes. */
  _shakes = 0;
  _fronts = new Map();
  /** Where the camera was put this frame. */
  at = { x: MIDDLE_X, y: MIDDLE_Y, zoom: 1 };

  constructor(scene) {
    this.scene = scene;
    scene.prepare(BLUE, true, 0);
    scene.hud.root.style.display = 'none';
    fillRiver(false);
    Object.assign(Sun, DUSK);
    this.heads = scene.heads;
    for (const head of this.heads) this.drawUp(head.side);
    this.drawFlank();
    War.phase[0] = PHASE.PLAYING;
    War.solids.add(1);
  }

  /** One side's army along the river: the tanks, and the men where no tank is. */
  drawUp(side) {
    const random = seeded(side + 4);
    const Soldier = side === BLUE ? BlueSoldier : RedSoldier;
    const facing = side === BLUE ? 0 : Math.PI;
    // Red's half is blue's turned round.
    const put = (y, back) => (side === BLUE ? { x: riverX(y) - back, y } : { x: WORLD_W - (riverX(y) - back), y: WORLD_H - y });
    const army = this.scene._picks.army;
    const wide = RANKS * APART;
    const steel = [];
    const tank = (y, back, vehicle) => {
      steel.push([y, back]);
      return Vehicle.spawn({ ...put(y, back), side, vehicle, facing });
    };
    for (let n = 0; n < TANKS; n++) {
      const column = Math.floor(n / ABREAST);
      const y = MIDDLE_Y + (((n % ABREAST) + 0.5 + (column % 2) * 0.5) / ABREAST - 0.5) * wide + (random() - 0.5) * 40;
      const leads = side === BLUE && column === 0 && Math.abs(y - FROM_Y) < wide / ABREAST / 2;
      const made = tank(y, GAP - 50 + column * 330 + random() * 90, leads ? 2 : STEEL[(n + column) % STEEL.length]);
      if (leads) this._lead = made.index;
    }
    let placed = 0;
    for (let spot = 0; placed < army; spot++) {
      const column = Math.floor(spot / RANKS);
      const y = MIDDLE_Y + ((spot % RANKS) - RANKS / 2 + (column % 2) * 0.5 + (random() - 0.5) * 0.5) * APART;
      const back = GAP + (column + (random() - 0.5) * 0.5) * APART;
      if (steel.some(([ty, tb]) => Math.abs(ty - y) < 34 && Math.abs(tb - back) < 52)) continue;
      let left = random();
      const [key] = PARTS.find(([, share]) => (left -= share) < 0) ?? PARTS[0];
      Soldier.spawn({ ...put(y, back), kind: kindOf(key), facing });
      placed++;
    }
    const deep = Math.ceil(army / RANKS) * APART;
    for (let n = 0; n < LAUNCHERS; n++) tank(MIDDLE_Y + ((n + 0.5) / LAUNCHERS - 0.5) * wide, GAP + deep + 120, 4);
  }

  /** In the corn below: red's men far from one another, and blue's tanks, with some men, to the left of them. */
  drawFlank() {
    const random = seeded(8);
    const x = riverX(FLANK_Y) - 1050;
    for (let n = 0; n < 300; n++) {
      RedSoldier.spawn({ x: x + 60 + random() * 760, y: FLANK_Y + (random() - 0.5) * 520, kind: kindOf(n % 9 === 0 ? 'grenadier' : n % 3 ? 'rifle' : 'gunner'), facing: Math.PI });
    }
    this._flank = [2, 1, 3, 2, 1, 2, 1].map((vehicle, k) => (
      Vehicle.spawn({ x: x - 420 - Math.abs(k - 3) * 46, y: FLANK_Y + (k - 3) * 84, side: BLUE, vehicle, facing: 0, health: 4 }).index
    ));
    this._flankMen = [];
    for (let n = 0; n < 170; n++) this._flankMen.push(BlueSoldier.spawn({ x: x - 560 - random() * 260, y: FLANK_Y + (random() - 0.5) * 520, kind: kindOf(n % 4 ? 'rifle' : 'gunner'), facing: 0 }).index);
  }

  /** The tanks below go through them, not at them. */
  goRound() {
    for (const i of this._flank) if (Unit.alive[i] === 1) tell(i, ORDER.MOVE, Transform.x[i] + 1500, Transform.y[i], Transform.x[i], Transform.y[i] + 9000);
    for (const i of this._flankMen) if (Unit.alive[i] === 1) tell(i, ORDER.HUNT, Transform.x[i] + 1500, Transform.y[i], Transform.x[i], Transform.y[i] + 9000);
  }

  /** Everybody goes for the other bank, straight ahead. */
  charge() {
    for (const { side } of this.heads) {
      const to = side === BLUE ? 1 : -1;
      for (const i of muster(side, (k) => Math.abs(Transform.y[k] - FLANK_Y) > 400)) {
        const x = Transform.x[i] + to * FARTHER;
        const y = Transform.y[i];
        // By no field: its place is too far from theirs (nav.js, `wayTo`). Armies that share one walk in furrows.
        tell(i, ORDER.HUNT, x, y, x, y + 9000);
      }
    }
  }

  /** The tank the film begins with (`drawUp`). */
  leader(dx, dy) {
    return { x: Transform.x[this._lead] + dx, y: Transform.y[this._lead] + dy };
  }

  /** The tank in the middle of those below. */
  flanker(dx, dy) {
    const i = this._flank[3];
    return { x: Transform.x[i] + dx, y: Transform.y[i] + dy };
  }

  /** Where the two armies touch at the height `y`: halfway from blue's first to red's first, as it comes and goes. */
  front(y) {
    let it = this._fronts.get(y);
    if (!it) this._fronts.set(y, it = { x: riverX(y), y });
    return it;
  }

  /** The fronts that are looked at, a little nearer to where they are now. */
  follow(s) {
    for (const it of this._fronts.values()) {
      const first = [-Infinity, Infinity];
      const near = [[], []];
      for (const side of [BLUE, RED]) {
        for (const i of ARMY[side].getAllActive()) if (Unit.alive[i] === 1 && Math.abs(Transform.y[i] - it.y) < 150) near[side].push(Transform.x[i]);
        near[side].sort((a, b) => (side === BLUE ? b - a : a - b));
        // Not the very first, who may be alone.
        if (near[side].length > 0) first[side] = near[side][Math.floor(near[side].length * 0.06)];
      }
      if (first[0] === -Infinity || first[1] === Infinity) continue;
      it.x += ((first[0] + first[1]) / 2 - it.x) * Math.min(1, s / 1.6);
    }
  }

  /** Where the thick of `side` is, near (x, y): the one of forty with the most round it. */
  crowd(side, x, y, reach) {
    const near = ARMY[side].getAllActive().filter((i) => Unit.alive[i] === 1 && (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2 < reach * reach);
    let best = { x, y, round: -1 };
    for (let k = 0; k < 40 && near.length > 0; k++) {
      const i = near[Math.floor((k / 40) * near.length)];
      let round = 0;
      for (let n = 0; n < near.length; n += 3) if ((Transform.x[near[n]] - Transform.x[i]) ** 2 + (Transform.y[near[n]] - Transform.y[i]) ** 2 < 110 ** 2) round++;
      if (round > best.round) best = { x: Transform.x[i], y: Transform.y[i], round };
    }
    return best;
  }

  /** Where the camera is at `s`: each shot takes over from the one before it. */
  view(s) {
    let view = null;
    for (const { at, over, look, zoom, lasts } of SHOTS) {
      if (s < at && view) break;
      const { x, y } = look(this);
      const next = { x, y, zoom: Math.exp(between(Math.log(zoom[0]), Math.log(zoom[1]), ease((s - at - over * 0.6) / lasts))) };
      if (!view) {
        view = next;
        continue;
      }
      const share = ease((s - at) / over);
      const near = Math.exp(between(Math.log(view.zoom), Math.log(next.zoom), share));
      // As it zooms, the place it goes to stays where it is on the screen; between two alike, it just goes.
      const wide = 1 / next.zoom - 1 / view.zoom;
      const by = Math.abs(Math.log(next.zoom / view.zoom)) > 0.5 ? (1 / near - 1 / view.zoom) / wide : share;
      view = { x: between(view.x, next.x, by), y: between(view.y, next.y, by), zoom: near };
    }
    return view;
  }

  /** `ms` of the war's clock. */
  update(ms) {
    const s = ms / 1000 / (Time.scale || 1);
    this.s += s;
    Time.scale = this.pace();
    if (this.s < 0) {
      this.look();
      return;
    }
    if (!this._gone) this.charge();
    this._gone = true;
    if (this.s >= FLANK_S && !this._round) this.goRound();
    this._round = this.s >= FLANK_S;
    if (this._shakes > 0 && (this._shakes -= ms / 1000) <= 0) Camera.shake(16, 700);
    this.follow(s);
    this.look();
    while (this._sky < SKY.length && SKY[this._sky].at <= this.s) this.fall(SKY[this._sky++]);
  }

  pace() {
    let pace = 1;
    for (const it of SLOW) pace = Math.min(pace, between(1, it.pace, ease((this.s - it.at) / 0.35) - ease((this.s - it.to) / 0.9)));
    return pace;
  }

  look() {
    this.at = this.view(Math.max(0, this.s));
    Camera.setZoom((this.at.zoom * Camera.canvasHeight) / 1080);
    Camera.centerOn(this.at.x, this.at.y);
  }

  fall({ side, key, dx, dy, reach = 420 }) {
    const { x, y } = this.crowd(1 - side, this.at.x + dx, this.at.y + dy, reach);
    this.heads[side].call(power(key), x, y);
    // Its fall is 1.6 s of the war's clock (director.js), and the ground shakes.
    if (key === 'big') this._shakes = 1.6;
  }
}
