// crew.js: the friends who fight beside you. They keep a few steps from the hero, shoot the cop nearest to them and are
// never hurt: the police only have eyes for you.

import { allActionsBut } from '../img/lpc/fileActions.js';
import { FLOOR_Y, LAYER, PERSON_RADIUS } from './params.js';
import { heroIndex, playing } from './run.js';

const { Collider, Component, GameObject, LpcAnimComponent, RigidBody, ShadowCaster, Transform, rng } = WEED;

export const CREW_MOST = 12;
const CHARACTERS = ['red01', 'red02', 'red03', 'red04'];
const GUN = 'm16';
const POSE = { AIM: 0, SHOOT: 1, RUN: 2, AIM_WALK: 3 };
const ACTIONS = [`${GUN}_aim`, `${GUN}_shoot`, `${GUN}_run`, `${GUN}_aim_walk`];
export const crewAssets = Object.fromEntries(CHARACTERS.map((name) => [
  name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut([...ACTIONS, 'idle']) },
]));

export class MateState extends Component {
  static ARRAY_SCHEMA = { place: Uint8Array, pose: Int8Array, target: Int32Array, aimMs: Float32Array };
}

export class Mate extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, MateState];
  static forceProcessOnLogicWorker = 0;

  onSpawned({ place = 0 } = {}) {
    const i = this.index;
    MateState.place[i] = place;
    MateState.pose[i] = -1;
    MateState.target[i] = -1;
    MateState.aimMs[i] = 0;
    LpcAnimComponent.setAsset(i, CHARACTERS[place % CHARACTERS.length], 'idle');
    LpcAnimComponent.setFacingFrom(i, 'manual');
    const size = 0.58 + rng() * 0.05;
    this.setScale(size, size);
    ShadowCaster.setFootLength(i, 3);
    RigidBody.setLinearDamping(i, 0);
    RigidBody.setFixedRotation(i, 1);
    Collider.setRadius(i, PERSON_RADIUS);
    Collider.visualRange[i] = 0;
    // Only the walls stop them: they slip through the crowd.
    Collider.setCollisionLayer(i, LAYER.HERO);
    Collider.setCollisionMask(i, 1 << LAYER.SOLID);
  }

  static tickAll(list, count, dtRatio) {
    const hero = heroIndex();
    if (hero < 0) return;
    const ms = dtRatio * 16.667;
    const share = Math.min(1, ms / 130);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const angle = MateState.place[i] * 2.4 + 0.6;
      const away = 26 + 5 * MateState.place[i];
      const dx = Transform.x[hero] + Math.cos(angle) * away - Transform.x[i];
      const dy = Transform.y[hero] + Math.sin(angle) * away * FLOOR_Y - Transform.y[i];
      const d = Math.sqrt(dx * dx + dy * dy);
      const top = d < 7 || !playing() ? 0 : Math.min(210, 40 + d * 3.2);
      const vx = d > 0 ? (dx / d) * top : 0;
      const vy = d > 0 ? (dy / d) * top : 0;
      RigidBody.setVelocity(i, RigidBody.vx[i] + (vx - RigidBody.vx[i]) * share, RigidBody.vy[i] + (vy - RigidBody.vy[i]) * share);
      const moving = top > 0;
      const target = MateState.target[i];
      const aiming = (MateState.aimMs[i] -= ms) > 0 && target >= 0;
      if (aiming) LpcAnimComponent.setFacing(i, Math.atan2((Transform.y[target] - Transform.y[i]) / FLOOR_Y, Transform.x[target] - Transform.x[i]));
      else if (moving) LpcAnimComponent.setFacing(i, Math.atan2(vy, vx));
      const pose = moving ? (aiming ? POSE.AIM_WALK : POSE.RUN) : aiming ? POSE.SHOOT : POSE.AIM;
      if (pose === MateState.pose[i]) continue;
      MateState.pose[i] = pose;
      LpcAnimComponent.play(i, ACTIONS[pose], true);
      LpcAnimComponent.setPlaybackRate(i, pose === POSE.AIM_WALK ? 1.7 : 1);
    }
  }
}

/** Mate `i` shoots at cop `target`: it turns to it and keeps the gun up a while. */
export function mateAims(i, target) {
  MateState.target[i] = target;
  MateState.aimMs[i] = 500;
}
