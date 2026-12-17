// The barrio's places and missions (one entity, Central, that every thread finds once, as the police station).
//
// Places: the garage (Taller), on a street some blocks from home: drive in and stop, and for TALLER_COST it mends and
// repaints the car; if no officer sees the player then, the stars go to 0. The hospital is home: the player comes back
// there after dying and the shop (tienda.js), with the money and nothing else (busqueda.js's startOver).
//
// Missions: one is on offer at a time, a yellow light on a sidewalk near the player; walking or driving into it starts
// it. Each has an objective, a time and a reward:
//   LLEVAR   take the package to the other light, across the barrio, in time.
//   ROBAR    a parked car is marked (red): get in it (E) and drive it to the garage, not too broken.
//   ESCAPAR  three stars at once: lose them all in time.
//   AJUSTE   a man is marked (red), with three bodyguards that fight: kill him in time.
// The HUD (hud.js) and the minimap (minimapa.js) read MisionState on the main thread.

import { META, AutoState, PersonaState } from '../buenosAiresScene/town.js';
import { PartidaState, STAR_HEAT, addMoney, partida, playerHealth, playerIndex, starsOf } from './busqueda.js';
import { Civil, CivilState, STYLE } from './civil.js';
import { DanoState } from './vidaAuto.js';
import { AutoEstacionadoJuego } from './targets.js';

const {
  Component, GameObject, LightEmitter, LpcAnimComponent, NavGrid, ParticleEmitter, RigidBody, SpriteRenderer, Time, Transform, rng,
} = WEED;

/** The missions (MisionState.kind). */
export const MISSION = Object.freeze({ NONE: 0, LLEVAR: 1, ROBAR: 2, ESCAPAR: 3, AJUSTE: 4 });
export const MISSION_NAMES = ['', 'Llevar el paquete', 'Robar el auto marcado', 'Escapar de la policía', 'Ajuste de cuentas'];
/** What each pays ($). */
const REWARD = [0, 300, 500, 400, 600];
/** Notices the HUD shows a while (MisionState.notice). */
export const NOTICE = Object.freeze({ NONE: 0, WON: 1, LOST: 2, TALLER: 3, TALLER_POOR: 4, TALLER_CLEAN: 5, STARTED: 6 });
export const NOTICE_MS = 3500;

/** The garage's work ($) and how near (px) and slow (px/s) the car must be; once every TALLER_AGAIN_MS. */
export const TALLER_COST = 150;
const TALLER_PX = 46;
const TALLER_SLOW = 40;
const TALLER_AGAIN_MS = 8000;
/** A mission's light is reached this near (px; in a car this). */
const REACH_PX = 26;
const REACH_CAR_PX = 44;
/** The offer: between these from the player (px); a new one past OFFER_FAR away. */
const OFFER_NEAR = 300;
const OFFER_MORE = 400;
const OFFER_FAR = 2600;
/** After a mission, the next is offered this much later (ms). */
const NEXT_OFFER_MS = 4000;

/** The state of the places and the mission (on Central's entity). */
export class MisionState extends Component {
  static ARRAY_SCHEMA = {
    tallerX: Float32Array,
    tallerY: Float32Array,
    tallerAtMs: Float32Array,
    /** The mission on: MISSION (NONE: one on offer at offerX/Y, or none yet while nextOfferMs is ahead). */
    kind: Uint8Array,
    nextKind: Uint8Array,
    offerX: Float32Array,
    offerY: Float32Array,
    nextOfferMs: Float32Array,
    /** Where to go now (NaN: nowhere: follow `target`), the marked entity (-1 none), when time is up. */
    goalX: Float32Array,
    goalY: Float32Array,
    target: Float32Array,
    targetX: Float32Array,
    targetY: Float32Array,
    endsAtMs: Float32Array,
    /** The bodyguards (AJUSTE), and what the HUD says a while. */
    guard0: Float32Array,
    guard1: Float32Array,
    guard2: Float32Array,
    notice: Uint8Array,
    noticeMs: Float32Array,
    noticeAmount: Float32Array,
  };
}

let central = -1;
let centralType = -1;

/** The entity holding MisionState (Central), -1 until it is spawned. Found once a thread. */
export function misiones() {
  if (central >= 0 && Transform.active[central] === 1 && Transform.entityType[central] === centralType) return central;
  central = -1;
  const types = Transform.entityType;
  const active = Transform.active;
  for (let i = 0; i < types.length; i++) {
    if (active[i] !== 1) continue;
    const C = GameObject.classByType[types[i]];
    if (C !== undefined && C.holdsMisiones === true) {
      central = i;
      centralType = types[i];
      break;
    }
  }
  return central;
}

const _way = { x: 0, y: 0 };
const _spot = { x: 0, y: 0 };

/** A spot on `field` ('veredas', 'calles') between `near` and near + `more` px of (x, y), in _spot; false if none found. */
function spotNear(x, y, near, more, field) {
  for (let tries = 0; tries < 40; tries++) {
    const angle = rng() * Math.PI * 2;
    const reach = near + rng() * more;
    const sx = x + Math.cos(angle) * reach;
    const sy = y + Math.sin(angle) * reach * META.SYN;
    if (sx < 60 || sy < 60 || sx > META.WW - 60 || sy > META.WH - 60) continue;
    NavGrid.requestVectorFromStaticFlowfield(field, sx, sy, _way);
    if (_way.x === 0 && _way.y === 0) continue;
    if (field === 'veredas' && !NavGrid.isPositionWalkable(sx, sy)) continue;
    _spot.x = sx;
    _spot.y = sy;
    return true;
  }
  return false;
}

/** The marked parked car nearest a ring round (x, y), -1 none. */
function parkedCarNear(x, y, near, far, ParkedClass) {
  let best = -1;
  let bestScore = Infinity;
  const types = Transform.entityType;
  const type = ParkedClass.entityType;
  const middle = (near + far) / 2;
  for (let i = 0; i < types.length; i++) {
    if (Transform.active[i] !== 1 || types[i] !== type) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < near || distance > far) continue;
    const score = Math.abs(distance - middle) + rng() * 200;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

function notify(m, notice, amount = 0) {
  MisionState.notice[m] = notice;
  MisionState.noticeMs[m] = Time.simNowMs + NOTICE_MS;
  MisionState.noticeAmount[m] = amount;
}

/** How near the player is to (x, y), px. */
function playerDistance(player, x, y) {
  const dx = Transform.x[player] - x;
  const dy = Transform.y[player] - y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** A light on the floor that marks a place or a mission (Marcador): which (MARK) and what it follows, if anything. */
export const MARK = Object.freeze({ TALLER: 0, OFFER: 1, GOAL: 2, TARGET: 3 });
const MARK_COLORS = [0xff9a2a, 0xffe14a, 0xffe14a, 0xff3a3a];

export class MarcaState extends Component {
  static ARRAY_SCHEMA = {
    mark: Uint8Array,
  };
}

/** A mark's light: where Central's state says, on when it means something now. */
export class Marcador extends GameObject {
  static components = [LightEmitter, MarcaState];

  onSpawned({ mark = MARK.TALLER } = {}) {
    const i = this.index;
    MarcaState.mark[i] = mark;
    LightEmitter.active[i] = 0;
    LightEmitter.color[i] = MARK_COLORS[mark];
    LightEmitter.radius[i] = mark === MARK.TARGET ? 90 : 140;
    LightEmitter.brightness[i] = 1.2;
    LightEmitter.elevation[i] = 30;
    LightEmitter.castShadows[i] = 0;
  }

  tick() {
    const i = this.index;
    const m = misiones();
    if (m < 0) return;
    let x = NaN;
    let y = NaN;
    const mark = MarcaState.mark[i];
    const kind = MisionState.kind[m];
    if (mark === MARK.TALLER) {
      x = MisionState.tallerX[m];
      y = MisionState.tallerY[m];
    } else if (mark === MARK.OFFER) {
      if (kind === MISSION.NONE) {
        x = MisionState.offerX[m];
        y = MisionState.offerY[m];
      }
    } else if (mark === MARK.GOAL) {
      if (kind !== MISSION.NONE) {
        x = MisionState.goalX[m];
        y = MisionState.goalY[m];
      }
    } else if (kind !== MISSION.NONE) {
      const target = MisionState.target[m];
      if (target >= 0 && Transform.active[target] === 1) {
        x = Transform.x[target];
        y = Transform.y[target];
      }
    }
    const on = Number.isFinite(x) && Number.isFinite(y);
    LightEmitter.active[i] = on ? 1 : 0;
    if (!on) return;
    this.x = x;
    this.y = y;
    LightEmitter.brightness[i] = 1 + Math.sin(Time.simNowMs / 180) * 0.35;
    if (rng() < 0.5) {
      const color = MARK_COLORS[mark];
      ParticleEmitter.emit({ ...MOTES_CONFIG, x: x + (rng() - 0.5) * 20, y: y + (rng() - 0.5) * 10, tint: color });
    }
  }
}
const MOTES_CONFIG = {
  count: 1,
  texture: 'smoke',
  z: 2,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 8 },
  vz: { min: 25, max: 55 },
  gravity: 0,
  lifespan: { min: 600, max: 1100 },
  scale: { from: { min: 0.03, max: 0.05 }, to: 0.01 },
  alpha: { from: 0.9, to: 0 },
  unshaded: true,
};

/** The places and the missions: one, spawned at home with the police station. */
export class Central extends GameObject {
  static components = [MisionState];
  static tickInterval = 6;
  static holdsMisiones = true;
  /** The barrio's parked cars (ROBAR marks one). */
  static ParkedClass = AutoEstacionadoJuego;

  onSpawned({ x = 0, y = 0 } = {}) {
    const m = this.index;
    MisionState.kind[m] = MISSION.NONE;
    MisionState.nextKind[m] = MISSION.LLEVAR;
    MisionState.offerX[m] = NaN;
    MisionState.offerY[m] = NaN;
    MisionState.nextOfferMs[m] = 0;
    MisionState.goalX[m] = NaN;
    MisionState.goalY[m] = NaN;
    MisionState.target[m] = -1;
    MisionState.notice[m] = NOTICE.NONE;
    MisionState.tallerAtMs[m] = 0;
    for (const column of ['guard0', 'guard1', 'guard2']) MisionState[column][m] = -1;
    // The garage: on a street, some blocks from home.
    if (spotNear(x, y, 500, 500, 'calles')) {
      MisionState.tallerX[m] = _spot.x;
      MisionState.tallerY[m] = _spot.y;
    } else {
      MisionState.tallerX[m] = NaN;
      MisionState.tallerY[m] = NaN;
    }
    for (const mark of [MARK.TALLER, MARK.OFFER, MARK.GOAL, MARK.TARGET]) Marcador.spawn({ x, y, mark });
  }

  tick() {
    const m = this.index;
    const player = playerIndex();
    if (player < 0) return;
    this.garage(m, player);
    if (MisionState.kind[m] === MISSION.NONE) this.offer(m, player);
    else this.follow(m, player);
  }

  /** The garage: a car stopped in it is mended and repainted (and the stars go if nobody sees). */
  garage(m, player) {
    if (AutoState.car[player] !== 1) return;
    const now = Time.simNowMs;
    if (now < MisionState.tallerAtMs[m]) return;
    if (playerDistance(player, MisionState.tallerX[m], MisionState.tallerY[m]) > TALLER_PX) return;
    if (speedOf(player) > TALLER_SLOW) return;
    MisionState.tallerAtMs[m] = now + TALLER_AGAIN_MS;
    const p = partida();
    if (p < 0) return;
    if (PartidaState.money[p] < TALLER_COST) {
      notify(m, NOTICE.TALLER_POOR, TALLER_COST);
      return;
    }
    addMoney(-TALLER_COST);
    DanoState.health[player] = 1;
    DanoState.burning[player] = 0;
    SpriteRenderer.setTint(player, REPAINTS[Math.floor(rng() * REPAINTS.length)]);
    // A new colour: if no officer sees the player now, nobody knows the car.
    if (PartidaState.stars[p] > 0 && PartidaState.unseenMs[p] > 0) {
      PartidaState.heat[p] = 0;
      PartidaState.stars[p] = 0;
      notify(m, NOTICE.TALLER_CLEAN, TALLER_COST);
    } else {
      notify(m, NOTICE.TALLER, TALLER_COST);
    }
  }

  /** No mission on: one is offered near the player; the player reaching it starts it. */
  offer(m, player) {
    const now = Time.simNowMs;
    if (now < MisionState.nextOfferMs[m]) return;
    const px = Transform.x[player];
    const py = Transform.y[player];
    let ox = MisionState.offerX[m];
    let oy = MisionState.offerY[m];
    if (!Number.isFinite(ox) || playerDistance(player, ox, oy) > OFFER_FAR) {
      if (!spotNear(px, py, OFFER_NEAR, OFFER_MORE, 'veredas')) return;
      MisionState.offerX[m] = ox = _spot.x;
      MisionState.offerY[m] = oy = _spot.y;
    }
    if (playerDistance(player, ox, oy) > (AutoState.car[player] === 1 ? REACH_CAR_PX : REACH_PX)) return;
    this.start(m, player, MisionState.nextKind[m]);
  }

  /** Mission `kind` starts where the player is. */
  start(m, player, kind) {
    const now = Time.simNowMs;
    const px = Transform.x[player];
    const py = Transform.y[player];
    MisionState.goalX[m] = NaN;
    MisionState.goalY[m] = NaN;
    MisionState.target[m] = -1;
    let seconds = 90;
    if (kind === MISSION.LLEVAR) {
      if (!spotNear(px, py, 1400, 900, 'veredas')) return this.skip(m);
      MisionState.goalX[m] = _spot.x;
      MisionState.goalY[m] = _spot.y;
      seconds = 25 + playerDistance(player, _spot.x, _spot.y) / 70;
    } else if (kind === MISSION.ROBAR) {
      const car = Central.ParkedClass ? parkedCarNear(px, py, 500, 1300, Central.ParkedClass) : -1;
      if (car < 0) return this.skip(m);
      MisionState.target[m] = car;
      MisionState.targetX[m] = Transform.x[car];
      MisionState.targetY[m] = Transform.y[car];
      seconds = 150;
    } else if (kind === MISSION.ESCAPAR) {
      const p = partida();
      if (p >= 0 && PartidaState.stars[p] < 3) {
        PartidaState.heat[p] = STAR_HEAT[2];
        PartidaState.stars[p] = starsOf(STAR_HEAT[2]);
        PartidaState.unseenMs[p] = 0;
      }
      seconds = 120;
    } else if (kind === MISSION.AJUSTE) {
      if (!spotNear(px, py, 800, 600, 'veredas')) return this.skip(m);
      const boss = Civil.spawn({ x: _spot.x, y: _spot.y });
      if (!boss) return this.skip(m);
      markPerson(boss.index, 0xff9090);
      CivilState.style[boss.index] = STYLE.RUN;
      MisionState.target[m] = boss.index;
      const guards = ['guard0', 'guard1', 'guard2'];
      for (let k = 0; k < guards.length; k++) {
        const angle = (k / guards.length) * Math.PI * 2;
        const guard = Civil.spawn({ x: _spot.x + Math.cos(angle) * 18, y: _spot.y + Math.sin(angle) * 9 });
        MisionState[guards[k]][m] = guard ? guard.index : -1;
        if (!guard) continue;
        markPerson(guard.index, 0xffffff);
        CivilState.courage[guard.index] = 1;
        CivilState.strength[guard.index] = 1.4;
      }
      seconds = 150;
    }
    MisionState.kind[m] = kind;
    MisionState.endsAtMs[m] = now + seconds * 1000;
    MisionState.nextKind[m] = kind >= MISSION.AJUSTE ? MISSION.LLEVAR : kind + 1;
    notify(m, NOTICE.STARTED, REWARD[kind]);
  }

  /** A mission that found no place this time: the next kind is offered instead. */
  skip(m) {
    MisionState.nextKind[m] = MisionState.nextKind[m] >= MISSION.AJUSTE ? MISSION.LLEVAR : MisionState.nextKind[m] + 1;
  }

  /** The mission on: done, lost, or on. */
  follow(m, player) {
    const kind = MisionState.kind[m];
    if (playerHealth() <= 0 || Time.simNowMs > MisionState.endsAtMs[m]) return this.end(m, false);
    const reach = AutoState.car[player] === 1 ? REACH_CAR_PX : REACH_PX;
    if (kind === MISSION.LLEVAR) {
      if (playerDistance(player, MisionState.goalX[m], MisionState.goalY[m]) < reach) this.end(m, true);
    } else if (kind === MISSION.ROBAR) {
      const car = MisionState.target[m];
      if (car === player) {
        // At the wheel of it: to the garage, not too broken.
        if (DanoState.health[car] < 0.3) return this.end(m, false);
        if (playerDistance(player, MisionState.goalX[m], MisionState.goalY[m]) < REACH_CAR_PX) this.end(m, true);
        return;
      }
      if (Transform.active[car] === 1 && AutoState.car[car] === 1) {
        // Parked still, or the player left it: it waits.
        MisionState.targetX[m] = Transform.x[car];
        MisionState.targetY[m] = Transform.y[car];
        return;
      }
      if (AutoState.car[player] === 1 && playerDistance(player, MisionState.targetX[m], MisionState.targetY[m]) < 60) {
        // Gone where the player now drives: the player got in it (E: the parked car became the player's).
        MisionState.target[m] = player;
        MisionState.goalX[m] = MisionState.tallerX[m];
        MisionState.goalY[m] = MisionState.tallerY[m];
        return;
      }
      this.end(m, false);
    } else if (kind === MISSION.ESCAPAR) {
      const p = partida();
      if (p >= 0 && PartidaState.stars[p] < 3) {
        PartidaState.heat[p] = STAR_HEAT[2];
        PartidaState.stars[p] = starsOf(STAR_HEAT[2]);
        PartidaState.unseenMs[p] = 0;
      }
      seconds = 120;
    } else if (kind === MISSION.AJUSTE) {
      if (!spotNear(px, py, 800, 600, 'veredas')) return this.skip(m);
      const boss = Civil.spawn({ x: _spot.x, y: _spot.y });
      if (!boss) return this.skip(m);
      markPerson(boss.index, 0xff9090);
      CivilState.style[boss.index] = STYLE.RUN;
      MisionState.target[m] = boss.index;
      const guards = ['guard0', 'guard1', 'guard2'];
      for (let k = 0; k < guards.length; k++) {
        const angle = (k / guards.length) * Math.PI * 2;
        const guard = Civil.spawn({ x: _spot.x + Math.cos(angle) * 18, y: _spot.y + Math.sin(angle) * 9 });
        MisionState[guards[k]][m] = guard ? guard.index : -1;
        if (!guard) continue;
        markPerson(guard.index, 0xffffff);
        CivilState.courage[guard.index] = 1;
        CivilState.strength[guard.index] = 1.4;
      }
      seconds = 150;
    }
    MisionState.kind[m] = kind;
    MisionState.endsAtMs[m] = now + seconds * 1000;
    MisionState.nextKind[m] = kind >= MISSION.AJUSTE ? MISSION.LLEVAR : kind + 1;
    notify(m, NOTICE.STARTED, REWARD[kind]);
  }

  /** A mission that found no place this time: the next kind is offered instead. */
  skip(m) {
    MisionState.nextKind[m] = MisionState.nextKind[m] >= MISSION.AJUSTE ? MISSION.LLEVAR : MisionState.nextKind[m] + 1;
  }

  /** The mission on: done, lost, or on. */
  follow(m, player) {
    const kind = MisionState.kind[m];
    if (playerHealth() <= 0 || Time.simNowMs > MisionState.endsAtMs[m]) return this.end(m, false);
    const reach = AutoState.car[player] === 1 ? REACH_CAR_PX : REACH_PX;
    if (kind === MISSION.LLEVAR) {
      if (playerDistance(player, MisionState.goalX[m], MisionState.goalY[m]) < reach) this.end(m, true);
    } else if (kind === MISSION.ROBAR) {
      let car = MisionState.target[m];
      if (car !== player) {
        if (Transform.active[car] === 1 && GameObject.is(car, Central.ParkedClass)) {
          MisionState.targetX[m] = Transform.x[car];
          MisionState.targetY[m] = Transform.y[car];
        } else if (AutoState.car[player] === 1 &&
          playerDistance(player, MisionState.targetX[m], MisionState.targetY[m]) < 40) {
          // The player got in it (E: the parked car became the player's).
          MisionState.target[m] = car = player;
          MisionState.goalX[m] = MisionState.tallerX[m];
          MisionState.goalY[m] = MisionState.tallerY[m];
        } else {
          return this.end(m, false);
        }
      }
      if (car === player) {
        if (DanoState.health[car] < 0.3) return this.end(m, false);
        if (playerDistance(player, MisionState.goalX[m], MisionState.goalY[m]) < REACH_CAR_PX) this.end(m, true);
      } else if (Transform.active[car] !== 1 && MisionState.target[m] !== player) {
        this.end(m, false);
      }
    } else if (kind === MISSION.ESCAPAR) {
      const p = partida();
      if (p >= 0 && PartidaState.stars[p] === 0) this.end(m, true);
    } else if (kind === MISSION.AJUSTE) {
      const boss = MisionState.target[m];
      if (Transform.active[boss] !== 1 || PersonaState.person[boss] !== 1) return this.end(m, true);
      // Near him, the bodyguards come for the player.
      if (playerDistance(player, Transform.x[boss], Transform.y[boss]) < 220) {
        for (const column of ['guard0', 'guard1', 'guard2']) {
          const guard = MisionState[column][m];
          if (guard >= 0 && Transform.active[guard] === 1 && PersonaState.person[guard] === 1) CivilState.rage[guard] = 1;
        }
      }
    }
  }

  /** The mission ends, won (its reward paid) or lost; the next is offered a little later. */
  end(m, won) {
    const kind = MisionState.kind[m];
    if (won) addMoney(REWARD[kind]);
    notify(m, won ? NOTICE.WON : NOTICE.LOST, won ? REWARD[kind] : 0);
    for (const column of ['target', 'guard0', 'guard1', 'guard2']) {
      const i = MisionState[column][m];
      if (i >= 0 && Transform.active[i] === 1 && GameObject.is(i, Civil)) CivilState.keep[i] = 0;
      MisionState[column][m] = -1;
    }
    MisionState.kind[m] = MISSION.NONE;
    MisionState.goalX[m] = NaN;
    MisionState.goalY[m] = NaN;
    MisionState.offerX[m] = NaN;
    MisionState.offerY[m] = NaN;
    MisionState.nextOfferMs[m] = Time.simNowMs + NEXT_OFFER_MS;
  }
}

/** A mission's person: kept (the crowd does not send it home), tinted. */
function markPerson(i, tint) {
  CivilState.keep[i] = 1;
  LpcAnimComponent.tint[i] = tint;
}

/** The garage's new colours. */
const REPAINTS = [0xffffff, 0xff9a9a, 0x9ac8ff, 0xa8f0a0, 0xfff09a, 0xd0a8ff];

function speedOf(i) {
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  return Math.sqrt(vx * vx + vy * vy);
}
