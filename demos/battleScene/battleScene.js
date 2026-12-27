// Battle: a war for two over the network (demos/network/), or against the machine on one's own page; a third and a fourth fight
// beside the first two. Drag: take soldiers. The right button: they go there, fighting whoever is in the way, or at the enemy
// under it. Whoever's headquarters falls loses. ?units= of the two sides together, ?kbps= the most the host sends each one.
//
// What the network asks of it, by the order one meets it below:
// - Unit.networkSync: a soldier's health, what it does and at whom go besides where it is. What only the host thinks with, or
//   what only this page knows (whom its player has chosen), does not.
// - clientTickAll: what is seen of a soldier is made on each page from those three: its walk, its shots, their smoke and noise.
//   Nothing of that travels.
// - Fallen, Ring, Bar, Box: classes with no networkSync, each page's own.
// - Network.sendToHost('order'): what a player wants. The host checks it and obeys.

const {
  Scene, GameObject, Component, SpriteRenderer, LpcAnimComponent, Collider, NeighborAggregates, ParticleEmitter, SoundManager, Camera,
  Keyboard, Mouse, Network, Transform, enums, params, rng,
} = WEED;

const number = (name, fallback, least, most) => {
  const value = Number(params.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
};
/** What a side begins with, and the most it has. */
const EACH = Math.round(number('units', 600, 20, 40000) / 2);
const MOST = Math.ceil(EACH * 1.5);
const WORLD_WIDTH = Math.round(Math.max(2200, Math.sqrt(EACH) * 130));
const WORLD_HEIGHT = Math.round(WORLD_WIDTH * 0.62);
const SIDES = ['Blue', 'Red'];
const COLORS = [0x4aa3ff, 0xff6152];
/** Who comes third and fourth is with the first and the second. */
const sideOf = (player) => player % 2;

const SPEED = 0.075; // px a ms
const RANGE = 175;
const SIGHT = 260;
const HEALTH = 100;
const HQ_HEALTH = Math.min(60000, 24000 + EACH * 12);
const HQ_RADIUS = 82;
/** The headquarters sends one out this often, ms: a side makes up for its dead in two minutes. */
const TRAINS = 120000 / EACH;
/** Just ordered somewhere, it goes for this long without stopping for anyone: so one can get out of a fight. */
const HURRY = 1800;
const ACT = Object.freeze({ STAND: 0, GO: 1, FIRE: 2 });
/** On the ground at once. */
const MOST_FALLEN = 600;
/** Those of this frame, which its list has on the next. */
let fellNow = 0;
const TAU = Math.PI * 2;

export class Unit extends Component {
  static ARRAY_SCHEMA = {
    side: Uint8Array,
    // What every page is told.
    health: Uint16Array,
    act: Uint8Array, // ACT
    target: Int32Array, // at whom it fires, -1
    // The host's own: where it was sent, at whom, for how long it hurries, when it hurts again.
    toX: Float32Array, toY: Float32Array,
    aim: Int32Array,
    hurry: Float32Array,
    cool: Float32Array,
    // This page's own: what it shows, and whether its player has it.
    shows: Uint8Array,
    chosen: Uint8Array,
  };
}

// ---- what is seen and heard ----

const TRACER = ParticleEmitter.define({
  flat: true, texture: '_white', layer: 'shots', speed: 2000, streakMs: 20, gravity: 0, lifespan: 78, scale: 0.16, tint: 0xfff2b0,
  alpha: { from: 0.9, to: 0.3 },
});
const MUZZLE = ParticleEmitter.define({
  flat: true, texture: '_whiteCircle', layer: 'shots', count: 2, angleXY: { min: 0, max: TAU }, speed: { min: 0, max: 14 }, gravity: 0,
  lifespan: { min: 40, max: 90 }, scale: { from: { min: 0.5, max: 0.9 }, to: 0.1 }, tint: { min: 0xffa030, max: 0xffe8a0 }, alpha: { from: 1, to: 0 },
});
const BLOOD = ParticleEmitter.define({
  texture: '_whiteCircle', angleXY: { min: 0, max: TAU }, speed: { min: 8, max: 60 }, vz: { min: 20, max: 90 }, gravity: 420,
  lifespan: { min: 300, max: 700 }, scale: { min: 0.15, max: 0.45 }, tint: { min: 0x6a0a0a, max: 0xa81414 }, alpha: { from: 1, to: 0.6 },
});
const DUST = ParticleEmitter.define({
  flat: true, texture: '_whiteCircle_64x64', layer: 'smoke', angleXY: { min: 0, max: TAU }, speed: { min: 10, max: 120 }, drag: 1.5, gravity: -14,
  lifespan: { min: 1400, max: 3800 }, scale: { from: { min: 0.3, max: 0.9 }, to: 2.4 }, tint: { min: 0x2c2620, max: 0x6e6456 }, alpha: { from: 0.7, to: 0 },
});
const FIRE = ParticleEmitter.define({
  flat: true, texture: '_lightGradient', layer: 'shots', angleXY: { min: 0, max: TAU }, speed: { min: 20, max: 260 }, drag: 3, gravity: -40,
  lifespan: { min: 300, max: 1100 }, scale: { from: { min: 0.3, max: 0.9 }, to: 0.1 }, tint: { min: 0xff7a20, max: 0xffe090 }, alpha: { from: 0.9, to: 0 },
});

/** Of one shot at (tx, ty): the flash, the bullet's streak, the noise of some of them. */
function shot(x, y, tx, ty) {
  if (!Camera.isOnScreen(x, y, 60)) return;
  const [dx, dy] = [tx - x, ty - y];
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const [c, s] = [dx / d, dy / d];
  ParticleEmitter.emitPreset(MUZZLE, x + c * 17, y + s * 17, 0);
  ParticleEmitter.emitPreset(TRACER, x + c * 20, y + s * 20, 0, 1, c, s);
  if (rng() < 0.25) SoundManager.play('rifle', x, y);
}

/** What each ACT looks like: the action, and its pace. */
const LOOKS = [['m16_aim', 1], ['m16_run', (SPEED * 1000) / 88], ['m16_shoot', 1]];

/** On every page: what soldier i does, as its fields say. */
function show(i) {
  const act = Unit.act[i];
  if (Unit.shows[i] !== act + 1) {
    Unit.shows[i] = act + 1;
    const [action, pace] = LOOKS[act];
    LpcAnimComponent.play(i, action, true);
    LpcAnimComponent.setPlaybackRate(i, pace * (0.9 + (i % 7) * 0.03));
    LpcAnimComponent.setFacingFrom(i, act === ACT.GO ? 'velocity' : 'manual');
  }
  const target = Unit.target[i];
  if (act === ACT.FIRE && target >= 0) LpcAnimComponent.lookAt(i, Transform.x[target], Transform.y[target]);
}

// ---- the soldiers ----

const isAlive = (i) => Transform.active[i] === 1 && Unit.health[i] > 0;
const distance2 = (i, j) => (Transform.x[i] - Transform.x[j]) ** 2 + (Transform.y[i] - Transform.y[j]) ** 2;

class Soldier extends GameObject {
  static components = [Collider, LpcAnimComponent, Unit];
  static networkSync = { Unit: ['health', 'act', 'target'] };

  /** On every page, with what its spawn was given on the host. */
  static onSpawned(i, { toX, toY }) {
    const { side } = this;
    Unit.side[i] = side;
    Unit.health[i] = HEALTH;
    Unit.act[i] = ACT.STAND;
    Unit.target[i] = Unit.aim[i] = -1;
    Unit.toX[i] = toX;
    Unit.toY[i] = toY;
    Unit.hurry[i] = Unit.cool[i] = 0;
    Unit.shows[i] = Unit.chosen[i] = 0;
    LpcAnimComponent.setAsset(i, side === 0 ? 'blue' : 'red', 'm16_aim', { scaleX: 0.6, scaleY: 0.6 });
    LpcAnimComponent.setFacing(i, side === 0 ? 0 : Math.PI);
    Collider.setRadius(i, 5);
    // Whom it sees is for the host's tick: on the other pages nobody looks for it.
    Collider.visualRange[i] = Network.isHost ? SIGHT : 0;
    Ring.spawn({ parent: i, localX: 0, localY: 1, of: i });
  }

  /** On every page too: it falls here. One who comes late does not see those who fell before. */
  static onDespawned(i) {
    if (Network.isCatchingUp || Fallen.getAllActive().length + fellNow >= MOST_FALLEN) return;
    fellNow++;
    Fallen.spawn({ x: Transform.x[i], y: Transform.y[i], side: this.side, facing: LpcAnimComponent.facing[i] });
  }

  /** Its rifle went off in its animation, on this page. */
  static onAnimationEvent(i, name) {
    const target = Unit.target[i];
    if (name === 'fire' && Unit.act[i] === ACT.FIRE && target >= 0) shot(Transform.x[i], Transform.y[i] - 18, Transform.x[target], Transform.y[target] - 16);
  }

  /** On the host: the war. */
  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.67;
    const { x, y } = Transform;
    const { act, target, toX, toY, aim, hurry, cool, health } = Unit;
    const { separationX, separationY, nearestCount, nearestIndex } = NeighborAggregates;
    const theirHq = hqOf(1 - this.side);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (health[i] === 0) {
        this.despawn(i);
        continue;
      }
      if (hurry[i] > 0) hurry[i] -= ms;
      if (aim[i] >= 0 && !isAlive(aim[i])) {
        aim[i] = -1;
        toX[i] = x[i];
        toY[i] = y[i];
      }
      // At whom: the one it was sent at, or the nearest, or their headquarters.
      let foe = aim[i] >= 0 && inRange(i, aim[i]) ? aim[i] : -1;
      let seen = -1;
      if (foe < 0 && nearestCount[i] > 0) {
        const near = nearestIndex[NeighborAggregates.nearestOffset(i)];
        if (isAlive(near)) {
          seen = near;
          if (inRange(i, near)) foe = near;
        }
      }
      if (foe < 0 && theirHq >= 0 && inRange(i, theirHq)) foe = theirHq;
      if (foe >= 0 && hurry[i] <= 0) {
        act[i] = ACT.FIRE;
        target[i] = foe;
        cool[i] -= ms;
        if (cool[i] <= 0) {
          cool[i] = 600 + rng() * 500;
          if (rng() < 0.7) health[foe] = Math.max(0, health[foe] - 8 - Math.floor(rng() * 9));
        }
        // It makes room, a little.
        const push = separationX[i] * separationX[i] + separationY[i] * separationY[i];
        if (push > 0.5) step(i, x[i] + separationX[i] * 0.006 * ms, y[i] + separationY[i] * 0.006 * ms);
        continue;
      }
      target[i] = -1;
      // Where to: at the one it was sent at, to its place, or up to an enemy that it sees from there.
      let dx = (aim[i] >= 0 ? x[aim[i]] : toX[i]) - x[i];
      let dy = (aim[i] >= 0 ? y[aim[i]] : toY[i]) - y[i];
      if (dx * dx + dy * dy < 36 && seen >= 0) {
        dx = x[seen] - x[i];
        dy = y[seen] - y[i];
      }
      const far = Math.sqrt(dx * dx + dy * dy);
      const goes = far > 6;
      act[i] = goes ? ACT.GO : ACT.STAND;
      let vx = separationX[i] * 0.012;
      let vy = separationY[i] * 0.012;
      if (goes) {
        vx += (dx / far) * SPEED;
        vy += (dy / far) * SPEED;
      } else if (vx * vx + vy * vy < 0.0003) continue;
      const v = Math.sqrt(vx * vx + vy * vy);
      const slow = v > SPEED * 1.2 ? (SPEED * 1.2) / v : 1;
      step(i, x[i] + vx * slow * ms, y[i] + vy * slow * ms);
    }
    for (let k = 0; k < count; k++) show(list[k]);
  }

  /** On the others: only what is seen. */
  static clientTickAll(list, count) {
    for (let k = 0; k < count; k++) show(list[k]);
  }
}

/** Some go nearer than others before they stop, so that a crowd has ranks. */
const inRange = (i, j) => distance2(i, j) < (RANGE * (0.62 + ((i * 7) % 20) * 0.02) + (j < Hq.endIndex && j >= Hq.startIndex ? HQ_RADIUS : 0)) ** 2;

/** Moves it, round the two headquarters and inside the field. */
function step(i, x, y) {
  for (let h = Hq.startIndex; h < Hq.endIndex; h++) {
    if (Transform.active[h] !== 1) continue;
    const [dx, dy] = [x - Transform.x[h], (y - Transform.y[h]) * 1.35];
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d >= HQ_RADIUS || d === 0) continue;
    x = Transform.x[h] + (dx / d) * HQ_RADIUS;
    y = Transform.y[h] + ((dy / d) * HQ_RADIUS) / 1.35;
  }
  Transform.setPosition(i, Math.min(WORLD_WIDTH - 20, Math.max(20, x)), Math.min(WORLD_HEIGHT - 20, Math.max(40, y)));
}

/** What the engine finds for each: its own side's push, and the nearest of the other's within SIGHT. */
const finds = (own, enemy) => ({ list: false, separation: { radius: 17, floor: 3, falloff: 'linear', ofType: own }, nearest: { ofType: enemy, count: 1 } });

export class BlueSoldier extends Soldier {
  static side = 0;

  static get neighborAggregates() {
    return finds(BlueSoldier, RedSoldier);
  }
}

export class RedSoldier extends Soldier {
  static side = 1;

  static get neighborAggregates() {
    return finds(RedSoldier, BlueSoldier);
  }
}
const ARMY = [BlueSoldier, RedSoldier];

// ---- the headquarters ----

const hqX = (side) => WORLD_WIDTH * (side === 0 ? 0.09 : 0.91);
const HQ_Y = WORLD_HEIGHT * 0.5;

/** Side's headquarters, -1 when it fell. */
function hqOf(side) {
  for (let h = Hq.startIndex; h < Hq.endIndex; h++) if (Transform.active[h] === 1 && Unit.side[h] === side) return h;
  return -1;
}

export class Hq extends GameObject {
  static components = [SpriteRenderer, Unit];
  static networkSync = { Unit: ['health'] };

  onSpawned({ side }) {
    this.unit.side = side;
    this.unit.health = HQ_HEALTH;
    this.unit.cool = 0;
    this.setSprite(side === 0 ? 'hq_blue' : 'hq_red');
    this.setAnchor(0.5, 0.72);
    this.setScale(0.5);
    Bar.spawn({ parent: this, localX: 0, localY: -165, of: this.index });
  }

  /** On the host: one more soldier when it is time, sent to stand before it. */
  tick(dtRatio) {
    const { side, health } = this.unit;
    if (health === 0) {
      this.despawn();
      return;
    }
    const army = ARMY[side];
    this.unit.cool += dtRatio * 16.67;
    if (this.unit.cool < TRAINS || army.getAllActive().length >= MOST || hqOf(1 - side) < 0) return;
    this.unit.cool = 0;
    const ahead = side === 0 ? 1 : -1;
    army.spawn({ x: this.x + ahead * 60, y: this.y + 70, toX: this.x + ahead * (170 + rng() * 120), toY: this.y + (rng() - 0.5) * 420 });
  }

  /** On every page: it falls. */
  onDespawned() {
    if (Network.isCatchingUp) return;
    const { x, y } = this;
    ParticleEmitter.emitPreset(DUST, x, y - 40, 0, 90);
    ParticleEmitter.emitPreset(FIRE, x, y - 50, 0, 120);
    SoundManager.play('collapse', x, y);
  }
}

// ---- each page's own ----

/** Which unit a mark is of. */
export class Mark extends Component {
  static ARRAY_SCHEMA = { of: Int32Array, side: Uint8Array, ms: Float32Array };
}

/** Under each soldier that this page's player has taken. */
export class Ring extends GameObject {
  static components = [SpriteRenderer, Mark];

  onSpawned({ of }) {
    this.mark.of = of;
    this.setSprite('ring');
    this.setAnchor(0.5, 0.5);
    this.setScale(0.7);
    this.setTint(0xd8ffb0);
    this.setVisible(false);
  }

  static tickAll(list, count) {
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const on = Unit.chosen[Mark.of[i]];
      if (SpriteRenderer.renderVisible[i] === on) continue;
      SpriteRenderer.setVisible(i, on === 1);
    }
  }
}

/** Over each headquarters, what is left of it. */
export class Bar extends GameObject {
  static components = [SpriteRenderer, Mark];

  onSpawned({ of }) {
    this.mark.of = of;
    this.setSprite('_white');
    this.setAnchor(0.5, 0.5);
    this.setTint(COLORS[Unit.side[of]]);
  }

  tick() {
    this.setScale(Math.max(0.01, (Unit.health[this.mark.of] / HQ_HEALTH) * 18), 1);
  }
}

/** One that fell. */
export class Fallen extends GameObject {
  static components = [LpcAnimComponent, Mark];

  static onSpawned(i, { side, facing }) {
    Mark.ms[i] = 7000;
    LpcAnimComponent.setAsset(i, side === 0 ? 'blue' : 'red', ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'][i % 3], { scaleX: 0.6, scaleY: 0.6, loop: false });
    LpcAnimComponent.setFacing(i, facing);
    LpcAnimComponent.alpha[i] = 1;
    if (!Camera.isOnScreen(Transform.x[i], Transform.y[i], 40)) return;
    ParticleEmitter.emitPreset(BLOOD, Transform.x[i], Transform.y[i], 18, 14);
  }

  static tickAll(list, count, dtRatio) {
    fellNow = 0;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const left = (Mark.ms[i] -= dtRatio * 16.67);
      if (left < 1500) LpcAnimComponent.alpha[i] = Math.max(0, left / 1500);
      if (left <= 0) Fallen.despawn(i);
    }
  }
}

/** What a drag would take: the page puts it where it goes. */
export class Box extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('_white');
    this.setAnchor(0, 0);
    this.setAlpha(0.16);
    this.setTint(0xfff6b0);
    this.setVisible(false);
  }
}

// ---- the scene ----

export class BattleScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    physics: { enabled: false },
    spatial: { cellSize: 32, maxNeighbors: 128, maxEntitiesPerCell: 200, neighborTickInterval: EACH > 3000 ? 8 : 4, numberOfSpatialWorkers: 1 },
    logic: { numberOfLogicWorkers: 1 },
    lighting: { enabled: false },
    particle: { maxParticlesPerThread: 8192 },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'linear' },
    layers: {
      ground: { kind: enums.LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 },
      smoke: { kind: enums.LAYER_KIND.PARTICLES, maxParticlesPerThread: 2048, zIndex: 6 },
      shots: { kind: enums.LAYER_KIND.PARTICLES, maxParticlesPerThread: 8192, zIndex: 7, blendMode: enums.BLEND_MODES.ADD },
    },
    network: { maxKbps: number('kbps', 3000, 100, 1000000) },
  };

  static assets = {
    textures: { ground: '/demos/apcScene/assets/ground.png', hq_blue: '/demos/warScene/img/hq_blue.png', hq_red: '/demos/warScene/img/hq_red.png', ring: '/demos/warScene/img/ring_man.png' },
    LpcCharacters: { blue: { url: '/demos/warScene/lpc/blue-rifle.lpc' }, red: { url: '/demos/warScene/lpc/red-rifle.lpc' } },
  };

  static audios = {
    rifle: { src: '/demos/audios/ametralladora_disparo.mp3', volume: 0.35, pitch: [0.92, 1.08] },
    collapse: { src: '/demos/audios/explosion_larga.mp3', volume: 0.9 },
  };

  static entities = [[Hq, 2], [BlueSoldier, MOST], [RedSoldier, MOST], [Ring, MOST * 2], [Bar, 2], [Fallen, MOST_FALLEN + 8], [Box, 1]];

  create() {
    this.side = sideOf(Network.myPlayerId);
    this.pressed = null;
    this.machineAt = 0;
    this.saidAt = 0;
    this.muster();
    this.box = Box.spawn({ x: 0, y: 0 });
    Network.onMessage('order', (order, playerId) => this.obey(order, playerId));
    Network.onMessage('again', () => {
      if (this.winner() >= 0) this.again();
    });
    Camera.setFree(true);
    Camera.setZoom(Math.max(Camera.minZoom, 0.75));
    Camera.centerOn(hqX(this.side) + (this.side === 0 ? 200 : -200), HQ_Y);
    this.makeHud();
  }

  /** The two sides as a battle begins. In create() both pages make the same; after it, the host for all. */
  muster() {
    const files = Math.max(1, Math.round(Math.sqrt(EACH / 3)));
    for (const side of [0, 1]) {
      Hq.spawn({ side, x: hqX(side), y: HQ_Y });
      const ahead = side === 0 ? 1 : -1;
      for (let k = 0; k < EACH; k++) {
        const x = hqX(side) + ahead * (190 + (k % files) * 22);
        const y = HQ_Y + (Math.floor(k / files) - EACH / files / 2) * 22;
        ARMY[side].spawn({ x, y, toX: x, toY: y });
      }
    }
  }

  /** The host's: the field is cleared, and another battle begins. The others see it by themselves. */
  again() {
    for (const Type of [Hq, ...ARMY]) for (const i of [...Type.getAllActive()]) Type.despawn(i);
    this.musterAt = performance.now() + 600;
  }

  /** Whose side won, -1 while both headquarters stand. */
  winner() {
    const [blue, red] = [hqOf(0), hqOf(1)];
    return (blue < 0) === (red < 0) ? -1 : blue < 0 ? 1 : 0;
  }

  /** On every page. */
  update() {
    this.choose();
    if (Mouse.isButton2Pressed) this.order(Mouse.x, Mouse.y);
    if (Network.isHost) {
      if (this.musterAt && performance.now() > this.musterAt) {
        this.musterAt = 0;
        this.muster();
      }
      this.machine();
    }
    if (performance.now() > this.saidAt) {
      this.saidAt = performance.now() + 250;
      this.say();
    }
  }

  // --- This page's player ---

  /** A drag takes those of its own in the box; a click, the one under it; with shift, those too. E: all of them. */
  choose() {
    const { x, y } = Mouse;
    if (Keyboard.isPressed('e')) this.take(() => true);
    if (Mouse.isButton0Pressed) this.pressed = { x, y };
    if (this.pressed === null) return;
    const [left, right] = [Math.min(x, this.pressed.x), Math.max(x, this.pressed.x)];
    const [top, bottom] = [Math.min(y, this.pressed.y), Math.max(y, this.pressed.y)];
    const dragged = right - left + bottom - top > 14 / Camera.zoom;
    this.box.setVisible(dragged && Mouse.isButton0Down);
    this.box.setPosition(left, top);
    this.box.setScale(Math.max(0.01, (right - left) / 8), Math.max(0.01, (bottom - top) / 8));
    if (Mouse.isButton0Down) return;
    this.pressed = null;
    if (dragged) this.take((i) => Transform.x[i] >= left && Transform.x[i] <= right && Transform.y[i] >= top && Transform.y[i] - 30 <= bottom);
    else {
      const one = this.nearest(ARMY[this.side], x, y, 26);
      this.take((i) => i === one);
    }
  }

  take(which) {
    const adds = Keyboard.shift;
    for (const i of ARMY[this.side].getAllActive()) if (!adds || Unit.chosen[i] === 0) Unit.chosen[i] = which(i) ? 1 : 0;
  }

  /** The unit of `Type` within `reach` of (x, y), its feet or its head; -1 for none. */
  nearest(Type, x, y, reach) {
    let best = -1;
    let least = reach * reach;
    for (const i of Type.getAllActive()) {
      const d2 = (Transform.x[i] - x) ** 2 + (Transform.y[i] - 14 - y) ** 2;
      if (d2 >= least) continue;
      least = d2;
      best = i;
    }
    return best;
  }

  /** What it wants of those it has: there, or at the enemy that is there. */
  order(x, y) {
    const units = Int32Array.from(ARMY[this.side].getAllActive().filter((i) => Unit.chosen[i] === 1));
    if (units.length === 0) return;
    const hq = hqOf(1 - this.side);
    const atHq = hq >= 0 && Math.abs(Transform.x[hq] - x) < 95 && Transform.y[hq] - y > -60 && Transform.y[hq] - y < 160;
    Network.sendToHost('order', { units, x, y, aim: atHq ? hq : this.nearest(ARMY[1 - this.side], x, y, 26) });
  }

  // --- The host's ---

  /** An order as it came from a page, which may say anything: only its own soldiers, only an enemy, only inside the field. */
  obey(order, playerId) {
    const { units, x, y, aim } = order ?? {};
    if (!(units instanceof Int32Array) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const side = sideOf(playerId);
    const Own = ARMY[side];
    const mine = units.filter((i) => i >= Own.startIndex && i < Own.endIndex && isAlive(i));
    if (mine.length === 0) return;
    const Enemy = ARMY[1 - side];
    const isTheirs = Number.isInteger(aim) && ((aim >= Enemy.startIndex && aim < Enemy.endIndex) || aim === hqOf(1 - side)) && isAlive(aim);
    let [midX, midY] = [0, 0];
    for (const i of mine) {
      midX += Transform.x[i] / mine.length;
      midY += Transform.y[i] / mine.length;
    }
    // They go as they stand, closer together the more spread they were.
    let spread = 0;
    for (const i of mine) spread = Math.max(spread, Math.abs(Transform.x[i] - midX), Math.abs(Transform.y[i] - midY));
    const closer = Math.min(1, (Math.sqrt(mine.length) * 18 + 20) / Math.max(1, spread));
    for (const i of mine) {
      Unit.aim[i] = isTheirs ? aim : -1;
      Unit.toX[i] = Math.min(WORLD_WIDTH - 30, Math.max(30, x + (Transform.x[i] - midX) * closer));
      Unit.toY[i] = Math.min(WORLD_HEIGHT - 30, Math.max(50, y + (Transform.y[i] - midY) * closer));
      Unit.hurry[i] = HURRY;
    }
  }

  /** A side that nobody plays sends what it has at the other's headquarters, in waves. */
  machine() {
    const now = performance.now();
    if (now < this.machineAt) return;
    this.machineAt = now + 9000;
    for (const side of [0, 1]) {
      let played = false;
      for (const playerId of Network.playerIds) if (sideOf(playerId) === side) played = true;
      const hq = hqOf(1 - side);
      const army = ARMY[side].getAllActive();
      if (played || hq < 0 || army.length < EACH * 0.4) continue;
      const half = this.wave = !this.wave;
      this.obey({ units: Int32Array.from(army.filter((i) => (i % 2 === 0) === half)), x: Transform.x[hq], y: Transform.y[hq], aim: hq }, side);
    }
  }

  // --- The page's text ---

  makeHud() {
    const hud = (this.hud = document.createElement('div'));
    hud.style.cssText = 'position:fixed;left:50%;top:calc(var(--bar,0px) + 10px);transform:translateX(-50%);font:600 14px system-ui,sans-serif;color:#fff;text-align:center;pointer-events:none;text-shadow:0 1px 3px #000';
    hud.innerHTML = '<div class="score" style="display:flex;gap:18px;justify-content:center"><span style="color:#8cc6ff"></span><span style="color:#ff9b90"></span></div><div class="over" hidden style="margin-top:22vh"><div style="font-size:44px;font-weight:800"></div><button style="pointer-events:auto;margin-top:12px;padding:10px 22px;font:inherit;border:0;background:#161b23;color:#e9ecf1;border-radius:8px;cursor:pointer">Again</button></div>';
    hud.querySelector('button').onclick = () => Network.sendToHost('again');
    document.body.append(hud);
  }

  say() {
    const [blue, red] = this.hud.querySelectorAll('.score span');
    [blue, red].forEach((node, side) => {
      const hq = hqOf(side);
      node.textContent = `${SIDES[side]} ${ARMY[side].getAllActive().length} · HQ ${hq < 0 ? 'lost' : `${Math.ceil((Unit.health[hq] / HQ_HEALTH) * 100)}%`}`;
    });
    const over = this.hud.querySelector('.over');
    const winner = this.winner();
    over.hidden = winner < 0;
    if (winner >= 0) over.firstChild.textContent = winner === this.side ? 'You win' : 'You lose';
  }

  async destroy() {
    this.hud?.remove();
    await super.destroy();
  }
}
