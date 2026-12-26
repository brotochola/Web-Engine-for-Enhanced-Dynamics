// things.js: what stands on the farm: the house and the rest, the lamps, Mara, and what one puts in the field.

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

/** What one puts on a plot: what Soil.placed says. */
export class Placed extends Thing {
  static byPlot = new Map();

  static set(plot) {
    this.byPlot.set(plot, this.spawnIndex({ x: plotX(plot), y: plotY(plot) + 4, picture: [null, 'sprinkler', 'scarecrow'][Soil.placed[plot]] }));
  }

  static clear(plot) {
    if (this.byPlot.has(plot)) this.despawn(this.byPlot.get(plot));
    this.byPlot.delete(plot);
  }
}

/** What is lit by night: a lamp's glass, or the panes of the house. By day it is not there. */
export class Lamp extends GameObject {
  static components = [SpriteRenderer, LightEmitter];
  static isStatic = true;
  static tickInterval = 20;

  onSpawned({ picture = 'bulb', radius = 360, up = 50, at = 0.3, out = 0 } = {}) {
    const i = this.index;
    this.at = at;
    this.lit = false;
    SpriteRenderer.setAnchor(i, 0.5, 0.9);
    SpriteRenderer.setSprite(i, `farmstead_${picture}`);
    SpriteRenderer.setUnshaded(i, true);
    SpriteRenderer.setAlpha(i, 0);
    LightEmitter.color[i] = 0xffc070;
    LightEmitter.radius[i] = radius;
    LightEmitter.elevation[i] = up;
    LightEmitter.offsetY[i] = out;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.glow[i] = picture === 'bulb' ? 0.55 : 0;
    LightEmitter.glowRadius[i] = 30;
    LightEmitter.glowOffsetY[i] = -up;
    LightEmitter.brightness[i] = 2.6;
    LightEmitter.active[i] = 0;
  }

  tick() {
    const lit = Sun.nightFactor > this.at;
    if (lit === this.lit) return;
    this.lit = lit;
    SpriteRenderer.setAlpha(this.index, lit ? 1 : 0);
    LightEmitter.active[this.index] = lit ? 1 : 0;
  }
}

/** Who is there all day. */
export class Villager extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ who = 'mara' } = {}) {
    this.who = who;
    this.ms = 0;
    this.shown = 0;
    SpriteRenderer.setSprite(this.index, 'people', `${who}_idle_down`, 0);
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

/** Puts it all there (on the worker, where what one puts is known by its plot). */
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
      Thing.spawnIndex({ x, y, picture: 'lamp' });
      Lamp.spawnIndex({ x, y: y + 0.5, at: 0.22 + 0.05 * (at[0] % 2) });
    }
    const [x, y] = placeAt(home, THINGS[0].at);
    Lamp.spawnIndex({ x, y: y + 0.5, picture: 'panes', radius: 300, up: 40, at: 0.4, out: 34 });
    for (const { who, at } of FOLK) {
      const [x, y] = placeAt(home, at);
      Villager.spawnIndex({ x, y, who });
    }
    for (let plot = 0; plot < PLOTS; plot++) if (Soil.placed[plot] > 0) Placed.set(plot);
    this.despawn();
  }
}
