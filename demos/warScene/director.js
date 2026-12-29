// director.js: what nobody commands: the fields that grow back, who is where (watch.js), and what the players ask of the sky. One
// entity, on one logic worker. Each page of a war for two has its own: the bombs it drops are for that page to see, and only the
// host's hurt anybody.

import { feedFire, lightFireflies } from '../mistyFieldScene/mist.js';
import { SHOT, Shot, explode, setFire } from './arms.js';
import { ROLL } from './aim.js';
import { POWERS } from './buildings.js';
import { regrow } from './map.js';
import { FLOOR_Y, WORLD_H, WORLD_W } from './params.js';
import { Unit } from './unit.js';
import { lookRound } from './fog.js';
import { ARM, FOOD } from './units.js';
import { Nodes, ORDERS, War, playing } from './war.js';
import { CELLS, MOST_STEEL, Watch, gather, showSteel } from './watch.js';

const { GameObject, Network, SoundManager, Sun, Transform, rng } = WEED;

/** Ms between two rounds of the watch: more than a soldier takes from one thought to the next. */
const ROUND_MS = 240;

const BIG = { arm: ARM.MISSILE, damage: 900, area: 125 };
const STRIKE = { arm: ARM.MISSILE, damage: 190, area: 38 };

export class Director extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  growsIn = 0;
  done = 0;
  round = 0;
  falling = [];
  fliesIn = 0;
  watchIn = 0;
  /** Rounds since somebody of each side stood in a cell of the watch, counted down. */
  seen = new Uint8Array(2 * CELLS);

  tick(dtRatio, deltaTimeMs) {
    // Who comes in the middle does not see again the bombs that fell before.
    if (this.round !== War.round[0] || Network.isCatchingUp) {
      this.round = War.round[0];
      this.done = War.asked.load();
      this.falling.length = 0;
    }
    if ((this.fliesIn -= deltaTimeMs) <= 0) {
      this.fliesIn = 160;
      if (Sun.nightFactor > 0.4) lightFireflies(5, WORLD_W, WORLD_H);
    }
    if (!playing()) return;
    if ((this.growsIn -= deltaTimeMs) <= 0) {
      this.growsIn += 500;
      this.grow(500);
    }
    if ((this.watchIn -= deltaTimeMs) <= 0) {
      this.watchIn = ROUND_MS;
      this.watch();
    }
    while (this.done < War.asked.load()) this.order(this.done++ % ORDERS);
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const it = this.falling[k];
      if ((it.inMs -= deltaTimeMs) > 0) continue;
      this.falling.splice(k, 1);
      if (it.fire) {
        explode(it.x, it.y, 20, 30, it.side, ARM.FLAME);
        setFire(it.x, it.y, 54, 11, 8000, it.side);
      } else this.drop(it);
    }
  }

  /** Who is where, for the fog; and where the vehicles and the buildings are seen from. */
  watch() {
    gather(this.seen);
    const count = [0, 0];
    for (const kind of [ROLL.vehicles, ROLL.buildings]) {
      for (const i of kind.getAllActive()) {
        if (Unit.alive[i] !== 1) continue;
        const side = Unit.side[i];
        showSteel(side, Transform.x[i], Transform.y[i]);
        Watch.steelList[side * MOST_STEEL + count[side]++] = i;
      }
    }
    Watch.steelCount[0] = count[0];
    Watch.steelCount[1] = count[1];
    lookRound(this.seen, MOST_STEEL);
  }

  grow(ms) {
    const n = Nodes.count[0];
    for (let k = 0; k < n; k++) {
      if (Nodes.good[k] !== FOOD || Nodes.backMs[k] <= 0) continue;
      if ((Nodes.backMs[k] -= ms) > 0) continue;
      Nodes.backMs[k] = 0;
      Nodes.left.store(Nodes.full[k], k);
      regrow(k);
    }
  }

  order(slot) {
    const { key } = POWERS[War.askKind[slot]];
    const side = War.askSide[slot];
    const x = War.askX[slot];
    const y = War.askY[slot];
    // The planes come from their side's corner.
    const angle = side === 0 ? -0.7 : 2.44;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle) * FLOOR_Y;
    SoundManager.play('plane', x, y);
    if (key === 'napalm') {
      for (let k = 0; k < 9; k++) this.falling.push({ fire: true, side, inMs: 900 + k * 85, x: x + ux * (k - 4) * 50, y: y + uy * (k - 4) * 50 });
    } else if (key === 'strike') {
      for (let k = 0; k < 11; k++) {
        this.falling.push({ side, weapon: STRIKE, inMs: 500 + k * 90, x: x + ux * (k - 5) * 48 + (rng() - 0.5) * 50, y: y + uy * (k - 5) * 48 + (rng() - 0.5) * 50 });
      }
    } else this.falling.push({ side, weapon: BIG, inMs: 900, x, y });
  }

  /** A bomb, from high up. */
  drop({ side, weapon, x, y }) {
    const seconds = 0.7;
    Shot.spawn({
      kind: SHOT.BOMB, side, arm: weapon.arm, x: x - 30, y, toX: x, toY: y, vx: 30 / seconds, vy: 0, vz: -300, height: 380, ms: seconds * 1000,
      damage: weapon.damage, area: weapon.area,
    });
  }
}
export { feedFire };
