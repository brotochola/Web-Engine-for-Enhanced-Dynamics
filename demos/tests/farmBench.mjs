// farmBench.mjs: the farm's soil and plants with no browser: the scene's own code, on a land that is the same everywhere.
import '../../tests/helpers/registerWebRoot.mjs';

const { Land } = await import('../farmScene/land.js');
const soil = await import('../farmScene/soil.js');
const nutrients = await import('../farmScene/nutrients.js');
const { Genomes } = await import('../farmScene/genes.js');
const clock = await import('../farmScene/clock.js');
const { Weather } = await import('../farmScene/weather.js');
const plants = await import('../farmScene/plant.js');
const { FLORA, speciesOf } = await import('../farmScene/crops.js');

const { Clock, HOUR } = clock;
const { Soil, PLOT_SIDE, PLOTS } = soil;
const { Plant, PlantState, Fruits, next, pass } = plants;
const { NUMBERS, N, P, K, OLD_N, OLD_P, OLD_K, PH, ROCK } = nutrients;
const { SpriteRenderer, Decoration, SpriteSheetRegistry, Transform } = globalThis.WEED;

/** Plants there may be at once here. */
const ROOM = 6000;
for (const Class of [Land, Soil, Clock, Weather, Genomes, Fruits]) {
  for (const [key, { type, length }] of Object.entries(Class.schema)) Class[key] = new type(length);
}
for (const [key, type] of Object.entries(PlantState.ARRAY_SCHEMA)) PlantState[key] = new type(ROOM);
for (const key of ['setAnchor', 'setScale', 'setTint', 'setAlpha', 'setSprite']) SpriteRenderer[key] = () => {};
for (const key of ['despawn', 'setTextureId', 'setTint']) Decoration[key] = () => {};
let hung = 0;
Decoration.spawn = () => hung++;
SpriteSheetRegistry.getTextureId = () => 1;
Transform.x = new Float32Array(ROOM);
Transform.y = new Float32Array(ROOM);
Plant.startIndex = 0;
Plant.endIndex = ROOM;
export const alive = new Set();
const free = Array.from({ length: ROOM }, (_, k) => ROOM - 1 - k);
Plant.spawnIndex = (options) => {
  if (free.length === 0) return -1;
  const i = free.pop();
  Transform.x[i] = options.x;
  Transform.y[i] = options.y;
  Plant.onSpawned(i, options);
  alive.add(i);
  return i;
};
Plant.despawn = (i) => {
  Plant.onDespawned(i);
  alive.delete(i);
  free.push(i);
};

/** Some plots with room round them. */
export const spots = (many) => Array.from({ length: many }, (_, k) => (40 + Math.floor(k / 8) * 7) * PLOT_SIDE + 40 + (k % 8) * 7);

/** A land with nobody on it, on the first morning of that day of the year (from 1). */
export function fresh({ day = 1, warm = 0.55, wet = 0.55 } = {}) {
  for (const i of [...alive]) Plant.despawn(i);
  const { cells } = Land;
  for (let c = 0; c < cells.length; c += 4) cells.set([150, wet * 255, warm * 255, 200], c);
  Clock.seasons[0] = 1;
  Clock.mutation[0] = 0;
  Clock.runs[0] = 1;
  Clock.year[0] = 0;
  clock.turnClock((day - 1 + 0.25) * clock.DAY);
  Weather.falls[0] = 0;
  Soil.ground.fill(0);
  for (const key of ['who', 'tilled', 'shade', 'seed', 'was', 'trodden']) Soil[key].fill(0);
  Soil.damp.fill(wet);
}

export function lay(plot, { n = 0.45, p = 0.45, k = 0.45, old = 0.1, ph = 6.4, tilled = true } = {}) {
  const at = plot * NUMBERS;
  const { ground } = Soil;
  [[N, n], [P, p], [K, k], [OLD_N, old], [OLD_P, old], [OLD_K, old], [PH, ph], [ROCK, ph]].forEach(([e, v]) => { ground[at + e] = v; });
  Soil.tilled[plot] = tilled ? 1 : 0;
}

export function sow(plot, name, age = 0) {
  next.fill(128);
  return plants.plantAt(plot, speciesOf(name), age, 0);
}

/** An hour goes by on everybody, and on those plots. */
export function hour(plots, hours = 1) {
  clock.turnClock(HOUR * hours);
  const list = [...alive];
  Plant.tickAll(list, list.length, 1);
  for (const plot of plots) pass(plot, HOUR * hours);
}

export { Clock, FLORA, PLOTS, PLOT_SIDE, PlantState, Soil, Weather, clock, nutrients, plants, soil, speciesOf };
