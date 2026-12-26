// things.js: what stands on the farm: the house and the rest, the lamps, Mara, and the sprinklers one puts.

import { Farm } from './farm.js';
import { FOLK, LAMPS, THINGS, placeAt } from './place.js';
import { PLOTS, Soil, plotX, plotY } from './soil.js';

const { GameObject, LightEmitter, SpriteRenderer, Sun } = WEED;

/** A picture of the farmstead's sheet that never moves. */
export class Thing extends GameObject {
  static components = [SpriteRenderer];
  static isStatic = true;

  onSpawned({ picture = 'crate' } = {}) {
    SpriteRenderer.setAnchor(this.index, 0.5, 0.9);
    SpriteRenderer.setSprite(this.index, `farmstead_${picture}`);
  }
}

/** The sprinklers: one for each plot that Soil.placed says. */
export class Placed extends Thing {
  static byPlot = new Map();

  static set(plot) {
    this.byPlot.set(plot, this.spawnIndex({ x: plotX(plot), y: plotY(plot) + 4, picture: 'sprinkler' }));
  }

  static clear(plot) {
    if (this.byPlot.has(plot)) this.despawn(this.byPlot.get(plot));
    this.byPlot.delete(plot);
  }
}

/** A light that is on by night: a lamp's, or a window's. */
export class Lamp extends GameObject {
  static components = [SpriteRenderer, LightEmitter];
  static isStatic = true;

  onSpawned({ picture = 'lamp', radius = 230, up = 60 } = {}) {
    const i = this.index;
    SpriteRenderer.setAnchor(i, 0.5, 0.9);
    if (picture === '') SpriteRenderer.setAlpha(i, 0);
    else SpriteRenderer.setAlpha(i, 1);
    SpriteRenderer.setSprite(i, `farmstead_${picture || 'lamp'}`);
    LightEmitter.color[i] = 0xffcf82;
    LightEmitter.radius[i] = radius;
    LightEmitter.elevation[i] = up;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
  }

  tick() {
    LightEmitter.brightness[this.index] = 1.15 * Sun.nightFactor;
  }
}

/** Who is there all day. */
export class Villager extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ who = 'mara' } = {}) {
    this.who = who;
    this.ms = 0;
    this.shown = -1;
    SpriteRenderer.setSpritesheet(this.index, 'people');
    SpriteRenderer.setAnchor(this.index, 0.5, 0.9);
  }

  tick(dtRatio, ms) {
    this.ms += ms;
    const k = this.ms % 1300 < 950 ? 0 : 1;
    if (k === this.shown) return;
    this.shown = k;
    SpriteRenderer.setSprite(this.index, 'people', `${this.who}_idle_down`, k);
  }
}

/** Puts it all there (on the worker, for the sprinklers to know where they are). */
export class Builder extends GameObject {
  static components = [];

  tick() {
    const home = Farm.home[0];
    for (const { at, picture } of THINGS) {
      const [x, y] = placeAt(home, at);
      Thing.spawnIndex({ x, y, picture });
    }
    for (const at of LAMPS) {
      const [x, y] = placeAt(home, at);
      Lamp.spawnIndex({ x, y });
    }
    for (const side of [-1.4, 1.4]) {
      const [x, y] = placeAt(home, [side, 0.1]);
      Lamp.spawnIndex({ x, y, picture: '', radius: 150, up: 30 });
    }
    for (const { who, at } of FOLK) {
      const [x, y] = placeAt(home, at);
      Villager.spawnIndex({ x, y, who });
    }
    for (let plot = 0; plot < PLOTS; plot++) if (Soil.placed[plot] === 1) Placed.set(plot);
    this.despawn();
  }
}
