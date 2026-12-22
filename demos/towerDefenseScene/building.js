// building.js: the player's side of the towers, all on the page: what is chosen, what stands, what it cost. The towers
// themselves work on the logic workers (tower.js).

import { flatten } from '../survivorsScene/crops.js';
import { fits } from './field.js';
import { Siege } from './siege.js';
import { Tower, TowerState } from './tower.js';
import { MAX_LEVEL, TOWERS, priceOf, sellPrice, upgradePrice } from './towers.js';

const { GameObject, SoundManager } = WEED;

export const MOST_TOWERS = 150;

export class Builder {
  constructor() {
    /** { index, k, level, x, y, spent } of each tower that stands. */
    this.towers = [];
    this.taken = [];
    /** What the next click does: { tower: k }, { power: k }, or null. */
    this.holding = null;
    this.selected = null;
    /** Whether a tower may stand where the pointer is. */
    this.free = true;
  }

  forget() {
    Tower.despawnAll();
    this.towers = [];
    this.holding = null;
    this.selected = null;
  }

  standing(k) {
    let n = 0;
    for (const tower of this.towers) if (tower.k === k) n++;
    return n;
  }

  price(k) {
    return priceOf(k, this.standing(k));
  }

  canPay(price) {
    return Siege.money.load() >= price;
  }

  fits(x, y) {
    return this.towers.length < MOST_TOWERS && fits(x, y, this.towers, this.taken);
  }

  /** Builds tower `k` at (x, y): it, or null when there is no room or no money. */
  build(k, x, y) {
    const price = this.price(k);
    if (!this.fits(x, y) || !this.canPay(price)) {
      SoundManager.play('empty');
      return null;
    }
    const entity = Tower.spawn({ x, y, kind: k, level: 1 });
    if (!entity) return null;
    Siege.money.add(-price);
    flatten(x, y, 34);
    const tower = { index: entity.index, k, level: 1, x, y, spent: price };
    this.towers.push(tower);
    SoundManager.play('build', x, y);
    return tower;
  }

  /** What its next level costs; 0 at the last. */
  nextPrice(tower) {
    return tower.level >= MAX_LEVEL ? 0 : upgradePrice(tower.k, tower.level);
  }

  upgrade(tower) {
    const price = this.nextPrice(tower);
    if (price === 0) return false;
    if (!this.canPay(price)) {
      SoundManager.play('empty');
      return false;
    }
    Siege.money.add(-price);
    tower.level++;
    tower.spent += price;
    TowerState.level[tower.index] = tower.level;
    SoundManager.play(tower.level === MAX_LEVEL ? 'evolve' : 'buy');
    return true;
  }

  sell(tower) {
    Siege.money.add(sellPrice(tower.spent));
    this.towers.splice(this.towers.indexOf(tower), 1);
    if (this.selected === tower) this.selected = null;
    GameObject.despawn(tower.index);
    SoundManager.play('buy');
  }

  /** The tower whose picture is at (x, y), the nearest one in front; null for none. */
  at(x, y) {
    let best = null;
    for (const tower of this.towers) {
      if (Math.abs(tower.x - x) > 42 || y > tower.y + 26 || y < tower.y - 98) continue;
      if (!best || tower.y > best.y) best = tower;
    }
    return best;
  }
}

/** Plays by itself (?bot=1): builds where the road is best covered, and puts some of the money in upgrades. */
export class Bot {
  constructor(builder) {
    this.builder = builder;
    this.inMs = 0;
    this.plan = 0;
    this.spots = null;
  }

  /** Every spot a tower could stand on, and how much of the road it sees within `range`. */
  look(LINES) {
    const spots = [];
    for (let y = 140; y < 2040; y += 30) {
      for (let x = 90; x < 2920; x += 30) {
        if (!fits(x, y, [], this.builder.taken)) continue;
        const sees = (range) => {
          let n = 0;
          for (const line of LINES) for (const p of line) if ((p.x - x) ** 2 + (p.y - y) ** 2 < range * range) n++;
          return n;
        };
        spots.push({ x, y, near: sees(210), far: sees(330) });
      }
    }
    this.spots = spots;
  }

  play(ms, LINES) {
    if ((this.inMs -= ms) > 0) return;
    this.inMs = 350;
    if (!this.spots) this.look(LINES);
    const { builder } = this;
    const money = Siege.money.load();
    const wave = Siege.wave[0];
    // By turns: a new tower off the list, and an upgrade.
    const list = ['scarecrow', 'scarecrow', 'grill', 'tank', 'silo', 'scarecrow', 'thresher', 'grill', 'pole', 'silo', 'windmill', 'tank', 'thresher', 'pole', 'windmill', 'silo', 'dish', 'grill', 'windmill', 'pole'];
    if (this.plan % 5 === 4) {
      const low = builder.towers.filter((t) => t.level < MAX_LEVEL).sort((a, b) => builder.nextPrice(a) - builder.nextPrice(b))[0];
      if (!low) this.plan++;
      else if (money >= builder.nextPrice(low)) {
        builder.upgrade(low);
        this.plan++;
      }
      return;
    }
    const key = list[(this.plan - Math.floor(this.plan / 5)) % list.length];
    const k = TOWERS.findIndex((tower) => tower.key === key);
    if (money < builder.price(k)) {
      if (builder.price(k) > 1500 + wave * 150) this.plan++;
      return;
    }
    const sight = TOWERS[k].range < 240 ? 'near' : 'far';
    let best = null;
    for (const spot of this.spots) {
      const worth = spot[sight] + Math.random() * 4;
      if ((!best || worth > best.worth) && builder.fits(spot.x, spot.y)) best = { ...spot, worth };
    }
    if (!best || !builder.build(k, best.x, best.y)) this.inMs = 3000;
    this.plan++;
  }
}
