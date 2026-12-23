// plant.js: the plants. One stands on a plot of soil and lives off it: it grows while the soil gives more than it needs to
// stay alive, throws seeds when it is big, and dies when the soil is spent or an animal eats it whole.
//
// Each thinks once in 200 frames, about 3 seconds. An animal's bite does not wait for that: bitePlant takes the life there
// and then. One bitten to nothing has no size and nobody looks at it; it despawns in its own tick, so nothing else ever
// removes a plant.

import { Census } from './census.js';
import { WORLD } from './land.js';
import { MAX_PLANTS } from './params.js';
import { ANIMAL_RULES, PLANT_RULES } from './rules.js';
import { PLOT_SIDE, feed, leavePlot, plotAt, richness, setSpent, spentAt, takePlot } from './soil.js';

const { GameObject, Component, SpriteRenderer, Time, Transform, rng } = WEED;

const TICK_EVERY = 200;
/** px across, full grown. */
const LEAST_SIZE = 9;
const MORE_SIZE = 7;
/** Life a second: what the best fresh soil gives, and what living costs; and the share of its plot a full-grown one spends. */
const GROWS = 1 / PLANT_RULES.growsIn;
const LIVING = 1 / PLANT_RULES.starvesIn;
const SPENDS = 1 / PLANT_RULES.spendsIn;
const {
  returns: RETURNS, poor: POOR, seedLife: SEED_LIFE, adult: ADULT, seeds: SEEDS, near: NEAR, far: FAR, carried: CARRIED,
  windEvery: WIND,
} = PLANT_RULES;
const DUNG = ANIMAL_RULES.dung;

export class PlantState extends Component {
  static ARRAY_SCHEMA = {
    life: Float32Array, // 0 to 1: its size, and what it is worth to who eats it
    full: Float32Array, // its scale full grown
    needs: Float32Array, // how fast it spends its plot, about 1: those of one age do not all die at once
    plot: Int32Array, // the plot it stands on (soil.js)
  };
}

export class Plant extends GameObject {
  // No Collider: it has no neighbour list, for it looks at nobody. Its sprite puts it on the animals'.
  static components = [SpriteRenderer, PlantState];
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** Whoever spawns one has taken its plot already (sow). */
  static onSpawned(i, { life = SEED_LIFE } = {}) {
    const plot = plotAt(Transform.x[i], Transform.y[i]);
    const soil = richness(plot);
    PlantState.plot[i] = plot;
    PlantState.life[i] = life;
    PlantState.needs[i] = 0.55 + rng() * 0.9;
    SpriteRenderer.setSprite(i, '_whiteCircle_64x64');
    SpriteRenderer.setDisplaySize(i, LEAST_SIZE + soil * MORE_SIZE);
    PlantState.full[i] = SpriteRenderer.scaleX[i];
    // From straw to a deep green.
    const green = Math.round(150 - soil * 45 + rng() * 25);
    SpriteRenderer.setTint(i, (Math.round(130 - soil * 100) << 16) | (green << 8) | 40);
    draw(i, life);
  }

  static onDespawned(i) {
    leavePlot(PlantState.plot[i]);
  }

  static tickAll(list, count, dtRatio) {
    const { life, needs, plot } = PlantState;
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (this.pace * TICK_EVERY) / 60;
    const now = (Time.simNowMs / 1000) | 0;
    // A full pool takes no more seeds (it would only warn).
    const room = this.activeCount < MAX_PLANTS - 64;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const had = life[i];
      const p = plot[i];
      const spent = spentAt(p, now) + SPENDS * s * had * needs[i];
      if (had <= 0) {
        setSpent(p, spent, now);
        Census.eaten.add(1);
        this.despawn(i);
        continue;
      }
      const has = Math.min(1, had + (GROWS * richness(p) * (1 - spent) - LIVING) * s);
      if (has <= 0) {
        setSpent(p, spent - RETURNS, now);
        Census.withered.add(1);
        this.despawn(i);
        continue;
      }
      setSpent(p, spent, now);
      life[i] = has;
      draw(i, has);
      if (room && has > ADULT && rng() < SEEDS) scatter(Transform.x[i], Transform.y[i]);
    }
  }
}

/** The wind: a few seeds a frame, anywhere. It is what brings the green back to a land that was eaten bare. */
export class Wind extends GameObject {
  static components = [];

  tick(dtRatio) {
    const seeds = ((PLOT_SIDE * PLOT_SIDE) / WIND / 60) * dtRatio;
    if (Plant.activeCount > MAX_PLANTS - 64) return;
    for (let n = Math.floor(seeds + rng()); n > 0; n--) sow(rng() * WORLD, rng() * WORLD);
  }
}

/** Throws a seed from (x, y). */
function scatter(x, y) {
  const reach = rng() < CARRIED ? FAR : NEAR;
  const a = rng() * Math.PI * 2;
  const d = Math.sqrt(rng()) * reach;
  sow(x + Math.cos(a) * d, y + Math.sin(a) * d);
}

/** A plant at (x, y), if the soil there can keep one and none stands on it. */
export function sow(x, y, life = SEED_LIFE) {
  if (!(x > 0 && y > 0 && x < WORLD - 1 && y < WORLD - 1)) return false;
  // Rounded as its columns are, so the plant finds the same plot from its own place.
  const plot = plotAt(Math.fround(x), Math.fround(y));
  const now = (Time.simNowMs / 1000) | 0;
  // Nothing sprouts on soil that is still tired: that lets it rest.
  if (richness(plot) * (1 - spentAt(plot, now)) < POOR + rng() * 0.2 || !takePlot(plot, now)) return false;
  if (Plant.spawnIndex({ x, y, life }) >= 0) {
    Census.sprouted.add(1);
    return true;
  }
  leavePlot(plot);
  return false;
}

/** An animal's dung at (x, y), with a seed in it: it feeds the plot, if nothing stands there. Whether the seed sprouted. */
export function drop(x, y) {
  const plot = plotAt(Math.fround(x), Math.fround(y));
  if (plot >= 0) feed(plot, DUNG, (Time.simNowMs / 1000) | 0);
  return sow(x, y);
}

/**
 * An animal's bite: takes up to `bite` of plant i's life and returns what it got. From any logic worker; two bites of the
 * same instant on two workers may count as one.
 */
export function bitePlant(i, bite) {
  const life = PlantState.life[i];
  if (life <= 0) return 0;
  const got = life < bite ? life : bite;
  PlantState.life[i] = life - got;
  draw(i, life - got);
  return got;
}

/** Shows its life: the circle's area goes with it. */
function draw(i, life) {
  const scale = life > 0 ? PlantState.full[i] * (0.2 + 0.8 * Math.sqrt(life)) : 0;
  SpriteRenderer.scaleX[i] = scale;
  SpriteRenderer.scaleY[i] = scale;
  SpriteRenderer.renderDirty[i] = 1;
  SpriteRenderer.keyedDirty[i] = 1;
}
