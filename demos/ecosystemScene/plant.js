// plant.js: the plants. One stands on a plot of soil and lives off it: it grows while the soil and the climate give more than it
// needs to stay alive, throws seeds when it is adult, and dies when the soil is spent or an animal eats it whole. What each is
// like comes from its genes (plantBody.js), read once, as it sprouts.
//
// Each thinks once in 200 frames, about 3 seconds. An animal's bite does not wait for that: bitePlant takes the life there
// and then. One bitten to nothing has no size and nobody looks at it; it despawns in its own tick, so nothing else ever
// removes a plant.

import { Census } from './census.js';
import { Genomes, PLANT_GENES, apart, cross, founder, mutate } from './genes.js';
import { WORLD } from './land.js';
import { MAX_PLANTS, SEED } from './params.js';
import { plantBody, suits } from './plantBody.js';
import { ANIMAL_RULES, GENE_RULES, PLANT_RULES as R } from './rules.js';
import { PLOT, PLOT_SIDE, feed, leavePlot, plantOn, plotAt, richness, setSpent, spentAt, standOn, takePlot } from './soil.js';

const { GameObject, Component, SpriteRenderer, Time, Transform, rng } = WEED;

const TICK_EVERY = 200;
/** Life a second: what the best fresh soil gives, and what living costs; and the share of its plot a full-grown one spends. */
const GROWS = 1 / R.growsIn;
const LIVING = 1 / R.starvesIn;
const SPENDS = 1 / R.spendsIn;

export class PlantState extends Component {
  static ARRAY_SCHEMA = {
    life: Float32Array, // 0 to 1: how much of its full size it has
    full: Float32Array, // its picture's scale full grown
    plot: Int32Array, // the plot it stands on (soil.js)
    // From its genes, where it stands:
    gains: Float32Array, // life a second, if its plot is fresh
    lives: Float32Array, // life a second that living costs it
    spends: Float32Array, // of its plot a second, full grown
    size: Float32Array, // about 1
    defence: Float32Array, // 0 to 1: how little it feeds one that does not resist it
    seedLife: Float32Array, // the life its seeds start with
    seeds: Uint8Array, // how many it throws at a time
    reach: Float32Array, // how far most of them go, px
    adult: Float32Array, // the life it throws them from
  };
}

/** The genome of the next plant to spawn on this thread, and the body it makes. */
const next = new Uint8Array(PLANT_GENES);
const body = {};

export class Plant extends GameObject {
  // No Collider: it has no neighbour list, for it looks at nobody. Its sprite puts it on the animals'.
  static components = [SpriteRenderer, PlantState];
  static tickInterval = TICK_EVERY;
  // It never moves once it stands: the engine looks at the ones that sprout and die on a frame, not at all of them.
  static isStatic = true;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** Its plot is taken already (sprout, settle). `kind`: one of the species of the start, else the genome is in `next`. */
  static onSpawned(i, { life = 0.1, kind = -1 } = {}) {
    if (kind >= 0) mutate(founder(kind, SEED + 1, next));
    const row = (i - this.startIndex) * PLANT_GENES;
    Genomes.plants.set(next, row);
    plantBody(next, 0, body);
    const x = Transform.x[i];
    const y = Transform.y[i];
    const plot = plotAt(x, y);
    standOn(plot, i);
    PlantState.plot[i] = plot;
    PlantState.life[i] = life;
    PlantState.gains[i] = GROWS * body.vigour * suits(body, x, y) * richness(plot);
    PlantState.lives[i] = LIVING * body.lives;
    // By chance too: those of one age do not all die at once.
    PlantState.spends[i] = SPENDS * body.spends * (0.8 + rng() * 0.4);
    PlantState.size[i] = body.size;
    PlantState.defence[i] = body.defence;
    PlantState.seedLife[i] = body.seedLife;
    PlantState.seeds[i] = body.seeds;
    PlantState.reach[i] = body.reach;
    PlantState.adult[i] = body.adult;
    const { pictures, scale, foot } = body.form;
    const full = scale * body.size * (0.9 + rng() * 0.2);
    PlantState.full[i] = full;
    SpriteRenderer.setSprite(i, pictures[(rng() * pictures.length) | 0]);
    SpriteRenderer.setAnchor(i, 0.5, foot);
    SpriteRenderer.setScale(i, full);
    SpriteRenderer.setFlip(i, rng() < 0.5);
    SpriteRenderer.setTint(i, body.tint);
    draw(i, life);
  }

  static onDespawned(i) {
    leavePlot(PlantState.plot[i]);
  }

  static tickAll(list, count, dtRatio) {
    const { life, plot, gains, lives, spends, adult } = PlantState;
    this.pace += (dtRatio - this.pace) * 0.05;
    const s = (this.pace * TICK_EVERY) / 60;
    const now = clock();
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const had = life[i];
      const p = plot[i];
      const spent = spentAt(p, now) + spends[i] * s * had;
      if (had <= 0) {
        setSpent(p, spent, now);
        Census.eaten.add(1);
        this.despawn(i);
        continue;
      }
      const has = Math.min(1, had + (gains[i] * Math.max(0, 1 - spent) - lives[i]) * s);
      if (has <= 0) {
        setSpent(p, spent - R.returns, now);
        Census.withered.add(1);
        this.despawn(i);
        continue;
      }
      setSpent(p, spent, now);
      life[i] = has > adult[i] && rng() < R.seeds ? has - scatter(i) : has;
      draw(i, life[i]);
    }
  }
}

const clock = () => (Time.simNowMs / 1000) | 0;

/** The wind: a few seeds a frame, anywhere. It is what brings the green back to a land that was eaten bare. */
export class Wind extends GameObject {
  static components = [];

  tick(dtRatio) {
    const seeds = ((PLOT_SIDE * PLOT_SIDE) / R.windEvery / 60) * dtRatio;
    for (let n = Math.floor(seeds + rng()); n > 0; n--) {
      const plants = Plant.getAllActive();
      if (plants.length === 0 || rng() < R.strangers) founder(Math.floor(rng() * GENE_RULES.plants), SEED + 1, next);
      else next.set(genomeOf(plants[Math.floor(rng() * plants.length)]));
      mutate(next);
      sprout(rng() * WORLD, rng() * WORLD);
    }
  }
}

const genomeOf = (i) => {
  const row = (i - Plant.startIndex) * PLANT_GENES;
  return Genomes.plants.subarray(row, row + PLANT_GENES);
};

/** Plant i throws its seeds, each a cross with a neighbour of its species if there is one. Returns the life they cost it. */
function scatter(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const mine = (i - Plant.startIndex) * PLANT_GENES;
  const n = PlantState.seeds[i];
  for (let k = 0; k < n; k++) {
    // Pollen from one of the plots round it.
    const near = plotAt(x + (rng() - 0.5) * 6 * PLOT, y + (rng() - 0.5) * 6 * PLOT);
    const other = near >= 0 ? plantOn(near) : -1;
    const row = other >= 0 && other !== i ? (other - Plant.startIndex) * PLANT_GENES : mine;
    const kin = apart(Genomes.plants, mine, Genomes.plants, row, PLANT_GENES) < GENE_RULES.species;
    mutate(cross(Genomes.plants, mine, Genomes.plants, kin ? row : mine, next));
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * (rng() < R.carried ? R.far : PlantState.reach[i]);
    sprout(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  return Math.min(PlantState.life[i] * 0.5, (n * PlantState.seedLife[i] * R.seedCost) / PlantState.size[i]);
}

/** A seed with the genome in `next` falls at (x, y): it sprouts if the plot is free and suits it. Whether it did. */
function sprout(x, y) {
  // A full pool takes no more (it would only warn).
  if (!(x > 0 && y > 0 && x < WORLD - 1 && y < WORLD - 1) || Plant.activeCount > MAX_PLANTS - 256) return false;
  // Rounded as its columns are, so the plant finds the same plot from its own place.
  const plot = plotAt(Math.fround(x), Math.fround(y));
  if (richness(plot) < R.poor || plantOn(plot) >= 0) return false;
  plantBody(next, 0, body);
  const now = clock();
  if (richness(plot) * suits(body, x, y) * (1 - spentAt(plot, now)) < R.poor + rng() * 0.2 || !takePlot(plot, now)) return false;
  if (Plant.spawnIndex({ x, y, life: body.seedLife }) < 0) {
    leavePlot(plot);
    return false;
  }
  Census.sprouted.add(1);
  return true;
}

/** As the scene starts, on the page: a grown plant at (x, y), of the species of the start that suits the place best. */
export function plantFounder(x, y) {
  if (!(x > 0 && y > 0 && x < WORLD - 1 && y < WORLD - 1)) return false;
  const plot = plotAt(Math.fround(x), Math.fround(y));
  let kind = -1;
  let best = R.poor + 0.1;
  for (let k = 0; k < GENE_RULES.plants; k++) {
    plantBody(founder(k, SEED + 1, next), 0, body);
    // By chance too, so that a place is not one species' alone.
    const fits = richness(plot) * suits(body, x, y) * (0.6 + rng() * 0.8);
    if (fits > best) {
      best = fits;
      kind = k;
    }
  }
  if (kind < 0 || !takePlot(plot, 0)) return false;
  if (Plant.spawnIndex({ x, y, life: 0.3 + rng() * 0.7, kind }) >= 0) return true;
  leavePlot(plot);
  return false;
}

/** An animal's dung at (x, y), with a seed in it: it feeds the plot, if nothing stands there. Whether the seed sprouted. */
export function drop(x, y, seeds, row) {
  const plot = plotAt(Math.fround(x), Math.fround(y));
  if (plot >= 0) feed(plot, ANIMAL_RULES.dung, clock());
  mutate(cross(seeds, row, seeds, row, next));
  return sprout(x, y);
}

/**
 * An animal's bite: takes up to `bite` of plant i's life and returns what it is worth, in whole plants: the square of the life
 * counts, for a young one is poor food. From any logic worker; two bites of the same instant on two workers may count as one.
 */
export function bitePlant(i, bite) {
  const life = PlantState.life[i];
  if (life <= 0) return 0;
  const got = life < bite ? life : bite;
  PlantState.life[i] = life - got;
  draw(i, life - got);
  return got * (2 * life - got) * PlantState.size[i];
}

/** Shows its life by its size. */
function draw(i, life) {
  const scale = life > 0 ? PlantState.full[i] * (0.2 + 0.8 * Math.sqrt(life)) : 0;
  SpriteRenderer.scaleX[i] = scale;
  SpriteRenderer.scaleY[i] = scale;
  SpriteRenderer.renderDirty[i] = 1;
  SpriteRenderer.keyedDirty[i] = 1;
}
