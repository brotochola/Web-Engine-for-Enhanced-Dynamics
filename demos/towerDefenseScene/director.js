// director.js: brings the waves in and carries out what the player threw: one entity on logic worker 0. waves.js has the
// numbers.

import { Cop, CopState } from './cops.js';
import { FLOOR_Y, MAX_COPS } from './params.js';
import { BARN, LINES, ROAD_HALF, WAY_X, WAY_Y, cellAt } from './route.js';
import { explode, setFire } from './shots.js';
import { ORDERS, Siege, playing } from './siege.js';
import { POWERS } from './towers.js';
import { FIRST_S, LATER_S, REST_S, bonusOf, kindOf, waveOf } from './waves.js';

const { Camera, Flash, GameObject, ParticleEmitter, SoundManager, Transform, rng } = WEED;

const BIG_FLASH = Flash.define({ lifespan: 700, color: 0xfff0c0, radius: 1500, glow: 0.8, elevation: 120 });
/** What a wave called early pays for each second it saves. */
const PER_SECOND_SAVED = 3;

export class Director extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  round = -1;
  coming = [];
  falling = [];
  done = 0;
  shareLeft = 0;

  tick(dtRatio, deltaTimeMs) {
    if (this.round !== Siege.round[0]) this.begin();
    const ms = Math.min(deltaTimeMs || 16.67, 200);
    this.drop(ms);
    if (!playing()) return;
    Siege.timeMs[0] += ms;
    for (let k = 0; k < POWERS.length; k++) if (Siege.loadMs[k] > 0) Siege.loadMs[k] -= ms;
    this.carryOut();
    Siege.nextMs[0] -= ms;
    const called = Siege.call.load() > 0 && Siege.call.exchange(0) > 0;
    if (called && Siege.nextMs[0] > 0) {
      Siege.money.add(Math.round((Siege.nextMs[0] / 1000) * PER_SECOND_SAVED));
      Siege.nextMs[0] = 0;
    }
    if (Siege.nextMs[0] <= 0) this.sound();
    this.bring(ms);
  }

  begin() {
    this.round = Siege.round[0];
    this.coming = [];
    this.falling = [];
    this.done = Siege.ordered.load();
    Siege.wave[0] = Math.max(1, Siege.first[0]) - 1;
    Siege.nextMs[0] = (Siege.first[0] > 1 ? LATER_S : FIRST_S) * 1000;
    Siege.toCome[0] = 0;
    Siege.timeMs[0] = 0;
    Siege.loadMs.fill(0);
  }

  /** The next wave starts to come in. */
  sound() {
    const n = ++Siege.wave[0];
    const wave = waveOf(n);
    if (n > Siege.first[0]) Siege.money.add(bonusOf(n - 1));
    this.coming.push({ n, wave, left: wave.count, due: 0 });
    Siege.nextMs[0] = (wave.seconds + REST_S) * 1000;
    SoundManager.play('horn');
  }

  /** Each wave here lets in its share of cops, while the roads and the field have room. */
  bring(ms) {
    let room = MAX_COPS - Cop.activeCount;
    let toCome = 0;
    // What the roads let in this frame, all waves together.
    const last = this.coming[this.coming.length - 1];
    if (last) this.shareLeft = Math.min(this.shareLeft + (last.wave.perSecond * ms) / 1000, 60);
    for (const it of this.coming) {
      it.due = Math.min(it.due + (it.wave.count / it.wave.seconds) * (ms / 1000), it.left);
      while (it.due >= 1 && room > 0 && this.shareLeft >= 1) {
        const kind = it.wave.kind >= 0 ? it.wave.kind : kindOf(it.n, rng());
        const road = rng() < it.wave.road2 ? 1 : 0;
        const y = LINES[road][0].y + (rng() * 2 - 1) * (ROAD_HALF - 14);
        if (!Cop.spawn({ x: 3 + rng() * 14, y, kind, tough: it.wave.tough })) break;
        it.due--;
        it.left--;
        room--;
        this.shareLeft--;
      }
      toCome += it.left;
    }
    if (this.coming.length > 0 && this.coming[0].left <= 0) this.coming.shift();
    Siege.toCome[0] = toCome;
  }

  // ---- what the player throws ----

  carryOut() {
    while (this.done < Siege.ordered.load()) {
      const slot = this.done++ % ORDERS;
      const k = Siege.orderKind[slot];
      if (Siege.loadMs[k] > 0) continue;
      Siege.loadMs[k] = POWERS[k].loadS * 1000;
      this.order(POWERS[k].key, Siege.orderX[slot], Siege.orderY[slot]);
    }
  }

  order(key, x, y) {
    const cell = cellAt(x, y);
    const ux = WAY_X[cell];
    const uy = WAY_Y[cell];
    // They get tougher: so does what falls on them.
    const hard = waveOf(Math.max(1, Siege.wave[0])).tough;
    if (key === 'napalm') {
      // Across the road.
      for (let k = -2; k <= 2; k++) this.falling.push({ kind: key, inMs: 60 * (k + 2), x: x - uy * k * 48, y: y + ux * k * 48 * FLOOR_Y, damage: 5 * hard });
    } else if (key === 'strike') {
      // Along it.
      for (let k = 0; k < 11; k++) {
        const along = (k - 5) * 50;
        this.falling.push({ kind: key, inMs: 350 + k * 75, x: x + ux * along + (rng() - 0.5) * 60, y: y + uy * along + (rng() - 0.5) * 60, area: 34, damage: 30 * hard });
      }
    } else this.falling.push({ kind: key, inMs: 700, x, y, area: 120, damage: 200 * hard });
  }

  drop(ms) {
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const it = this.falling[k];
      if ((it.inMs -= ms) > 0) continue;
      this.falling.splice(k, 1);
      if (it.kind === 'napalm') {
        explode(it.x, it.y, 20, it.damage * 2);
        setFire(it.x, it.y, 56, it.damage, 8000);
        continue;
      }
      explode(it.x, it.y, it.area, it.damage);
      if (it.kind !== 'big') continue;
      Flash.spawnPreset(BIG_FLASH, it.x, it.y, 60);
      Camera.shake(16, 700);
      SoundManager.play('explosion', it.x, it.y);
      for (let n = 0; n < 7; n++) {
        const angle = (n / 7) * Math.PI * 2;
        setFire(it.x + Math.cos(angle) * 130, it.y + Math.sin(angle) * 130 * FLOOR_Y, 34, it.damage * 0.02, 5000);
      }
    }
  }
}
