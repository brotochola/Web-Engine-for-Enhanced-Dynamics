// The entities of tickBucketChurnScene.js.

const { GameObject, SpriteRenderer } = WEED;

const param = (name, fallback) => {
  const raw = WEED.params?.get(name) ?? null;
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

/** `?interval=`: the plants' tickInterval. */
export const INTERVAL = Math.max(1, Math.round(param('interval', 200)));

/** Ticks through the interval buckets, one tickAll a frame. */
export class Plant extends GameObject {
  static components = [SpriteRenderer];
  static tickInterval = INTERVAL;

  static onSpawned(i) {
    SpriteRenderer.renderVisible[i] = 0;
  }

  static tickAll(list, count, dtRatio) {
    const alpha = SpriteRenderer.alpha;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const grown = alpha[i] + 0.001 * dtRatio * INTERVAL;
      alpha[i] = grown > 1 ? 0.2 : grown;
    }
  }
}

/** The same, through tick(): `?mode=tick`. */
export class TickPlant extends GameObject {
  static components = [SpriteRenderer];
  static tickInterval = INTERVAL;

  static onSpawned(i) {
    SpriteRenderer.renderVisible[i] = 0;
  }

  tick(dtRatio) {
    const alpha = SpriteRenderer.alpha;
    const grown = alpha[this.index] + 0.001 * dtRatio * INTERVAL;
    alpha[this.index] = grown > 1 ? 0.2 : grown;
  }
}

/**
 * Every frame, `churn` random living plants despawn and as many spawn: the free slots stay strewn over the pool, and
 * the plants' own list changes on every frame.
 */
export class Reaper extends GameObject {
  static components = [];

  onSpawned({ churn = 0, ids = null, tick = false } = {}) {
    this.churn = churn | 0;
    this.ids = ids;
    this.plants = tick ? TickPlant : Plant;
  }

  tick() {
    const { ids, plants, churn } = this;
    const rng = globalThis.rng;
    for (let k = 0; k < churn; k++) {
      const at = (rng() * ids.length) | 0;
      plants.despawn(ids[at]);
      const born = plants.spawnIndex({ x: 100, y: 100 });
      if (born >= 0) ids[at] = born;
    }
  }
}
