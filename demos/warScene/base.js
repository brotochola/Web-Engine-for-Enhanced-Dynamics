// base.js: the buildings: they go up, burn, fall, and some shoot; the pumps bring the oil up. The page decides what is built and
// where (commander.js); each stands for itself here.

import { Fog, shown, watched } from './fog.js';
import { flatten } from '../survivorsScene/crops.js';
import { ROCKET_SMOKE } from '../survivorsScene/effects.js';
import { ROLL, barrier, line, pick } from './aim.js';
import { SHOT, cannonFire, explode, fireStraight, lightning, setFire, shoot, takeBullet } from './arms.js';
import { BUILDINGS } from './buildings.js';
import { feedFire } from './flames.js';
import { heedKnobs } from './knobs.js';
import { BLUE, HEIGHT_Y, SIDE_NAMES, baseLayer } from './params.js';
import { mark } from './watch.js';
import { ORDER, Unit, enlist, gapTo, isEnemy } from './unit.js';
import { ARM, ARMOR, FIRST_BUILDING, GOODS, OIL } from './units.js';
import { Turret } from './vehicle.js';
import { Nodes, War, playing } from './war.js';

const {
  Camera, Collider, Component, Decal, DirectionalSprite, GameObject, LightEmitter, ParticleEmitter, ShadowCaster, ShapeType, SoundManager,
  SpriteRenderer, Sun, Transform, rng,
} = WEED;

const RISES_MS = 1500;
const LOOKS_MS = 260;
/** From so high up it shoots over the walls that are nearer than this, px. */
const LEANS = 190;

export class BaseState extends Component {
  static ARRAY_SCHEMA = {
    /** ms since it was put there: it rises for the first of them. */
    ms: Float32Array,
    up: Uint8Array,
    coolMs: Float32Array,
    lookMs: Float32Array,
    turret: Int32Array,
    aim: Float32Array,
    recoilMs: Float32Array,
    lampAt: Float32Array,
    /** The seep it stands on, -1. */
    node: Int32Array,
    /** Where what comes out of it goes: the page's. */
    rallyX: Float32Array,
    rallyY: Float32Array,
    /** The node its workers go to, -1. */
    rallyNode: Int32Array,
    /** 1: the player has seen it: it stays on the map till seen gone. */
    known: Uint8Array,
    /** The page's: how far what it makes is, 0 to 1; 0 for nothing. */
    makes: Float32Array,
  };
}
const is = (i) => BUILDINGS[Unit.kind[i] - FIRST_BUILDING];

export class Building extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, Collider, LightEmitter, Unit, BaseState];

  static onSpawned(i, { side = BLUE, building = 0, node = -1, ready = 0 } = {}) {
    heedKnobs();
    const b = BUILDINGS[building];
    enlist(i, side, FIRST_BUILDING + building, ARMOR.BASE, b.health, (b.wide + b.deep) * 0.27);
    Unit.order[i] = ORDER.HOLD;
    BaseState.ms[i] = ready ? RISES_MS : 0;
    BaseState.up[i] = ready ? 1 : 0;
    BaseState.coolMs[i] = 600;
    BaseState.lookMs[i] = rng() * LOOKS_MS;
    BaseState.recoilMs[i] = 0;
    BaseState.turret[i] = -1;
    BaseState.aim[i] = side === BLUE ? -0.8 : 2.4;
    BaseState.lampAt[i] = 0.12 + rng() * 0.2;
    BaseState.node[i] = node;
    BaseState.rallyX[i] = Transform.x[i];
    BaseState.rallyY[i] = Transform.y[i] + b.deep * 0.5 + 70;
    BaseState.rallyNode[i] = -1;
    BaseState.makes[i] = 0;
    BaseState.known[i] = side === Fog.mine[0] ? 1 : 0;
    SpriteRenderer.setVisible(i, BaseState.known[i] === 1);
    if (node >= 0) Nodes.entity[node] = i;
    SpriteRenderer.setSprite(i, `${b.key}_${SIDE_NAMES[side]}`);
    SpriteRenderer.setAnchor(i, 0.5, (b.size[1] - b.rise) / b.size[1]);
    SpriteRenderer.setScale(i, b.scale, ready ? b.scale : b.scale * 0.05);
    SpriteRenderer.setTint(i, 0xffffff);
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, b.wide, b.deep);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, baseLayer(side));
    LightEmitter.color[i] = 0xffc070;
    LightEmitter.radius[i] = 360;
    LightEmitter.elevation[i] = 60;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
    if (b.turret && ready) mount(i, b);
  }

  static onGotShot(i, damage, x, y, shooter) {
    takeBullet(i, damage, x, y, shooter);
  }

  static onDespawned(i) {
    Unit.alive[i] = 0;
    Unit.chosen[i] = 0;
    if (BaseState.turret[i] >= 0) GameObject.despawn(BaseState.turret[i]);
    BaseState.turret[i] = -1;
    if (BaseState.node[i] >= 0) Nodes.entity[BaseState.node[i]] = -1;
    BaseState.node[i] = -1;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const go = playing();
    heedKnobs();
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Unit.alive[i] !== 1) continue;
      const b = is(i);
      if (Unit.health[i] <= 0) {
        fall(i, b);
        continue;
      }
      if (Unit.flashMs[i] > 0) {
        Unit.kickX[i] = Unit.kickY[i] = 0;
        SpriteRenderer.setTint(i, (Unit.flashMs[i] -= ms) > 0 ? 0xffd8cc : 0xffffff);
      }
      BaseState.ms[i] += ms;
      if (BaseState.known[i] === 0 && shown(Transform.x[i], Transform.y[i])) {
        BaseState.known[i] = 1;
        SpriteRenderer.setVisible(i, true);
        if (BaseState.turret[i] >= 0) SpriteRenderer.setVisible(BaseState.turret[i], true);
      }
      if (BaseState.up[i] === 0) {
        rise(i, b);
        continue;
      }
      LightEmitter.brightness[i] = BaseState.known[i] === 1 && Sun.nightFactor > BaseState.lampAt[i] ? 2.4 : 0;
      smoke(i, b);
      if (!go) continue;
      if (b.pumps && Math.floor(BaseState.ms[i] / 1000) !== Math.floor((BaseState.ms[i] - ms) / 1000)) {
        const n = hasPower(Unit.side[i]) ? b.pumps : Math.ceil(b.pumps / 2);
        War.stock.add(n, Unit.side[i] * GOODS.length + OIL);
        War.earned.add(n, Unit.side[i] * GOODS.length + OIL);
      }
      if (b.weapon) defend(i, b, ms);
    }
  }

  // ---- for the others ----

  static shoots(i) {
    return is(i).weapon !== undefined;
  }
  static doorX(i) {
    return Transform.x[i];
  }
  static doorY(i) {
    return Transform.y[i] + is(i).deep * 0.5 + 20;
  }
  static wide(i) {
    return is(i).wide;
  }
  /** The nearest of `side`'s that takes the harvest in, from (x, y); -1 for none. */
  static nearestDepot(side, x, y) {
    const all = Building.getAllActive();
    let best = -1;
    let least = Infinity;
    for (let k = 0; k < all.length; k++) {
      const i = all[k];
      if (Unit.side[i] !== side || Unit.alive[i] !== 1 || BaseState.up[i] === 0 || !is(i).depot) continue;
      const d = (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2;
      if (d < least) {
        least = d;
        best = i;
      }
    }
    return best;
  }
}
ROLL.buildings = Building;

export const hasPower = (side) => War.power[side * 2] >= War.power[side * 2 + 1];

/** It comes up out of a cloud of dust. */
function rise(i, b) {
  const part = Math.min(1, BaseState.ms[i] / RISES_MS);
  const eased = 1 - (1 - part) ** 3;
  SpriteRenderer.setScaleY(i, b.scale * Math.max(0.05, eased * (1 + 0.06 * Math.sin(part * Math.PI))));
  const x = Transform.x[i];
  const y = Transform.y[i];
  if (rng() < 0.5 && watched(x, y, 200)) {
    ParticleEmitter.withScaleFactor(1.3).emitPreset(ROCKET_SMOKE, x + (rng() - 0.5) * b.wide * 1.1, y + (rng() - 0.3) * b.deep, 4, 2, 0, -0.4);
  }
  if (part < 1) return;
  BaseState.up[i] = 1;
  SpriteRenderer.setScaleY(i, b.scale);
  if (b.turret) mount(i, b);
}

function mount(i, b) {
  const turret = Turret.spawn({
    x: Transform.x[i], y: Transform.y[i] + 2, sheet: `turret_${b.turret}_${SIDE_NAMES[Unit.side[i]]}`, size: 0.95, facing: BaseState.aim[i],
  });
  if (!turret) return;
  BaseState.turret[i] = turret.index;
  SpriteRenderer.setVisible(turret.index, BaseState.known[i] === 1);
  // On the roof: the turret's own picture stands 29 px over its point already.
  Transform.setZ(turret.index, b.muzzle[1] - 29);
}

/** Where a building burns, shares of its width and of its height over its foot: one place more as it gets worse. */
const BURNS = [[0.1, 0.5], [-0.27, 0.36], [0.31, 0.28]];
/** Out of the power plant's towers; and, once it is hurt, out of the roof, then with flames. */
function smoke(i, b) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const worn = Unit.health[i] / Unit.full[i];
  if (worn < 0.36 && rng() < 0.45 && watched(x, y, 220)) {
    const [across, up] = BURNS[Math.floor(rng() * Math.ceil((0.36 - worn) / 0.12))];
    feedFire(x + across * b.wide + (rng() - 0.5) * 16, y + 4, (up * (b.size[1] - b.rise) * b.scale) / HEIGHT_Y, 0.75 + b.wide / 400, 0.12);
  }
  if (b.key !== 'power' && worn > 0.62) return;
  if (rng() > 0.12 || !watched(x, y, 220)) return;
  if (b.key === 'power') {
    const tower = rng() < 0.5 ? -4 : 38;
    ParticleEmitter.withScaleFactor(1.4).emitPreset(ROCKET_SMOKE, x + tower + (rng() - 0.5) * 12, y, 158, 1, 0.25, -0.2);
  }
  if (worn > 0.62 || worn < 0.36) return;
  const fx = x + (rng() - 0.5) * b.wide * 0.8;
  const fy = y + (rng() - 0.5) * b.deep * 0.5;
  ParticleEmitter.withScaleFactor(1.5).emitPreset(ROCKET_SMOKE, fx, fy, 60, 1, 0.2, -0.3);
}

function defend(i, b, ms) {
  const { weapon } = b;
  const side = Unit.side[i];
  const x = Transform.x[i];
  const y = Transform.y[i];
  if (BaseState.coolMs[i] > 0) BaseState.coolMs[i] -= ms;
  if ((BaseState.lookMs[i] -= ms) <= 0) {
    BaseState.lookMs[i] = LOOKS_MS;
    mark(side, x, y);
    const now = Unit.target[i];
    if (!isEnemy(now, side) || gapTo(now, x, y) > weapon.range || rng() < 0.2) Unit.target[i] = pick(i, weapon, weapon.range);
  }
  const turret = BaseState.turret[i];
  if (BaseState.recoilMs[i] > 0 && (BaseState.recoilMs[i] -= ms) <= 0 && turret >= 0) SpriteRenderer.setAnimation(turret, 'aim');
  const target = Unit.target[i];
  if (!isEnemy(target, side)) return;
  const tx = Transform.x[target];
  const ty = Transform.y[target];
  if (turret >= 0) {
    const wants = Math.atan2(ty - y, tx - x);
    const off = Math.atan2(Math.sin(wants - BaseState.aim[i]), Math.cos(wants - BaseState.aim[i]));
    const turn = 0.0032 * ms;
    BaseState.aim[i] += off > turn ? turn : off < -turn ? -turn : off;
    DirectionalSprite.setFacing(turret, BaseState.aim[i]);
    if (Math.abs(off) > 0.2) return;
  }
  // A coil without power is a mast.
  if (BaseState.coolMs[i] > 0 || (weapon.arm === ARM.BOLT && !hasPower(side))) return;
  if (weapon.arm === ARM.GUN && barrier(i, target, LEANS) >= 0) {
    BaseState.coolMs[i] = 140;
    if (rng() < 0.3) Unit.target[i] = -1;
    return;
  }
  BaseState.coolMs[i] = weapon.every * (0.9 + rng() * 0.2);
  const height = b.muzzle[1];
  if (weapon.arm === ARM.BOLT) {
    lightning(x, y - height * 1.12, target, weapon, side);
    return;
  }
  const d = Math.sqrt((tx - x) ** 2 + (ty - y) ** 2) || 1;
  const ux = (tx - x) / d;
  const uy = (ty - y) / d;
  if (weapon.arm === ARM.GUN) {
    // From the floor under its rail: the bullet flies level, and is drawn at people's height.
    const from = Math.max(12, line.from);
    shoot(x + ux * from, y + uy * from, Math.min(height, 34), i, target, weapon, 0.09);
    return;
  }
  const mx = x + ux * 58;
  const my = y + uy * 30;
  const wide = d * 0.03;
  fireStraight(SHOT.SHELL, mx, my, height + 6, target, tx + (rng() - 0.5) * wide, ty + (rng() - 0.5) * wide, weapon, side);
  cannonFire(mx, my, height + 6, ux, uy, 1.1);
  BaseState.recoilMs[i] = 140;
  if (turret >= 0) SpriteRenderer.setAnimation(turret, 'fire');
}

const RUBBLE = ['z_office_102_290', 'z_rock_pile_14_beige_big', 'z_rock_pile_15_azure_big'];
const SCAR = { texture: '_metaball', x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0x1c1712, alpha: 0.75 };
/** Its end: blasts all over it, a black floor, rubble, and fires for a while. */
function fall(i, b) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
  Unit.alive[i] = 0;
  War.lostBase.add(1, side);
  War.solids.add(1);
  const blasts = b.wide > 120 ? 6 : 3;
  for (let k = 0; k < blasts; k++) {
    const bx = x + (k / (blasts - 1) - 0.5) * b.wide * 0.9;
    explode(bx, y + (rng() - 0.6) * b.deep, 24 + rng() * 14, 0, side);
  }
  for (let k = 0; k < 9; k++) {
    SCAR.x = x + (rng() - 0.5) * b.wide;
    SCAR.y = y + (rng() - 0.5) * b.deep * 1.2;
    SCAR.scaleX = 0.9 + rng() * 0.8;
    SCAR.scaleY = SCAR.scaleX * 0.65;
    Decal.stamp(SCAR);
  }
  setFire(x, y, b.wide * 0.32, 0, 9000, side);
  flatten(x, y, b.wide * 0.7, true);
  SoundManager.play('explosion', x, y);
  if (watched(x, y, 300)) Camera.shake(9, 500);
  GameObject.despawn(i);
}
export { RUBBLE };
