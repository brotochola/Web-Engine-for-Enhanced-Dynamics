// The entities of slowMoversStressScene.js.

const { GameObject, Component, Collider, SpriteRenderer, Transform, rng } = WEED;

/** A sprite that never moves: a point in the grid without a neighbour list. `?static=1`: it says so (static scenery). */
export class StillThing extends GameObject {
  static components = [SpriteRenderer];
  static isStatic = WEED.params?.get('static') === '1';

  onSpawned({ x = 0, y = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.setSprite('ball');
  }
}

export class SlowMotion extends Component {
  static ARRAY_SCHEMA = { vx: Float32Array, vy: Float32Array }; // px/s
}

/** Moves every frame at its velocity and turns back at the world's edge. */
export class SlowMover extends GameObject {
  static components = [SpriteRenderer, Collider, SlowMotion];

  onSpawned({ x = 0, y = 0, vx = 0, vy = 0, sight = 100, radius = 0 } = {}) {
    const i = this.index;
    this.x = x;
    this.y = y;
    SlowMotion.vx[i] = vx;
    SlowMotion.vy[i] = vy;
    this.setSprite('ball');
    if (radius > 0) this.collider.radius = radius;
    else Collider.active[i] = 0;
    this.collider.visualRange = sight;
  }

  static tickAll(list, count, dtRatio) {
    const { vx, vy } = SlowMotion;
    const { x, y } = Transform;
    const { worldWidth, worldHeight } = this.config;
    const s = dtRatio / 60;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const nx = x[i] + vx[i] * s;
      const ny = y[i] + vy[i] * s;
      if (nx < 0 || nx > worldWidth) vx[i] = nx < 0 ? Math.abs(vx[i]) : -Math.abs(vx[i]);
      if (ny < 0 || ny > worldHeight) vy[i] = ny < 0 ? Math.abs(vy[i]) : -Math.abs(vy[i]);
      Transform.moveBy(i, vx[i] * s, vy[i] * s);
    }
  }
}

/** Each second `rate` still things die, whichever, and as many are born anywhere: a few on every frame. */
export class Churn extends GameObject {
  static components = [];

  onSpawned({ rate = 0 } = {}) {
    this.rate = rate;
    this.due = 0;
  }

  tick(dtRatio) {
    this.due += (this.rate * dtRatio) / 60;
    const { worldWidth, worldHeight } = this.config;
    for (; this.due >= 1; this.due--) {
      const things = StillThing.getAllActive();
      if (things.length === 0) return;
      StillThing.despawn(things[(rng() * things.length) | 0]);
      StillThing.spawnIndex({ x: rng() * worldWidth, y: rng() * worldHeight });
    }
  }
}
