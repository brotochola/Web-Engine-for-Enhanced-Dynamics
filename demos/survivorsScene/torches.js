// torches.js: the lights of the night that move: the hero's torch, which points where the hero aims and throws the
// crowd's shadows, and the torches some of the police carry.

import { Cop, CopState } from './cops.js';
import { FLOOR_Y } from './params.js';
import { Run, heroIndex } from './run.js';

const { Camera, GameObject, LightEmitter, LpcAnimComponent, Sun, Transform, rng } = WEED;

const DEG = Math.PI / 180;
/** Torches the police carry at once. */
export const COP_TORCHES = 26;

/** A light in someone's hand: number 0 the hero's, the others the cops'. All on the hero's thread. */
export class Torch extends GameObject {
  static components = [LightEmitter];
  static forceProcessOnLogicWorker = 0;

  number = 0;
  cop = -1;
  lookIn = 0;

  onSpawned({ number = 0 } = {}) {
    const i = this.index;
    this.number = number;
    this.cop = -1;
    this.lookIn = number;
    const hero = number === 0;
    LightEmitter.color[i] = hero ? 0xfff0d0 : 0xcfe0ff;
    LightEmitter.radius[i] = hero ? 700 : 240;
    LightEmitter.elevation[i] = hero ? 34 : 22;
    LightEmitter.shadowRange[i] = hero ? 420 : 0;
    LightEmitter.castShadows[i] = hero ? 1 : 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.setConeAngle(i, (hero ? 58 : 44) * DEG);
    LightEmitter.setConeSoftness(i, 0.6);
    LightEmitter.active[i] = 1;
  }

  tick() {
    const i = this.index;
    const dark = Math.min(1, Sun.nightFactor * 1.6);
    if (dark < 0.03) {
      LightEmitter.brightness[i] = 0;
      return;
    }
    if (this.number === 0) this.followHero(i, dark);
    else this.followCop(i, dark);
  }

  followHero(i, dark) {
    const hero = heroIndex();
    if (hero < 0) return;
    Transform.setPosition(i, Transform.x[hero] + Run.aimX[0] * 7, Transform.y[hero] + Run.aimY[0] * 7);
    LightEmitter.setDirection(i, Math.atan2(Run.aimY[0] / FLOOR_Y, Run.aimX[0]));
    LightEmitter.brightness[i] = 3.2 * dark;
  }

  followCop(i, dark) {
    const cop = this.cop;
    if (cop < 0 || CopState.alive[cop] !== 1 || !Camera.isOnScreen(Transform.x[cop], Transform.y[cop], 160)) {
      LightEmitter.brightness[i] = 0;
      // Now and then it looks for another hand.
      if (--this.lookIn > 0) return;
      this.lookIn = 12;
      this.cop = -1;
      const all = Cop.getAllActive();
      for (let tries = 0; tries < 8 && all.length > 0; tries++) {
        const other = all[Math.floor(rng() * all.length)];
        if (CopState.alive[other] === 1 && Camera.isOnScreen(Transform.x[other], Transform.y[other], 140)) {
          this.cop = other;
          return;
        }
      }
      return;
    }
    const angle = LpcAnimComponent.facing[cop];
    Transform.setPosition(i, Transform.x[cop] + Math.cos(angle) * 6, Transform.y[cop] + Math.sin(angle) * 5);
    LightEmitter.setDirection(i, angle);
    LightEmitter.brightness[i] = 1.7 * dark;
  }
}
