// saves.js: the worlds that were put away, in this browser. The engine keeps each (WEED.SaveStore), and a note goes with it of
// what the menu tells of it and of the address its land is made at: a save only fits a land of its own size. The address with
// ?save=<its id> opens it (demos/menu.js), so a page that is loaded again comes back to where it was last saved.

import { Animal, AnimalState } from './animal.js';
import { Clock, SEASONS, seasonNow } from './clock.js';
import { FAUNA } from './fauna.js';
import { FLORA } from './herbarium.js';
import { SIZES } from './options.js';
import { LAND_SIDE } from './params.js';
import { Plant } from './plant.js';

const { SaveStore, decodeSave } = WEED;

/** Whether a world like this one can be saved: the widest land takes more memory than a page may have, and the page would go down with it. */
export const SAVES = LAND_SIDE <= 4096;
const NOTES = 'ecosystem.saves';
const SCENE = 'EcosystemScene';
/** Who there can be: a save of a page with other species is not one of this one's. */
export const CAST = [...FAUNA, ...FLORA].map(({ name }) => name).join();

function notes() {
  try {
    return JSON.parse(localStorage.getItem(NOTES)) ?? {};
  } catch {
    return {};
  }
}
const write = (all) => localStorage.setItem(NOTES, JSON.stringify(all));

/** A new one's id. */
export const newSlot = () => `ecosystem-${Date.now().toString(36)}`;

/** What is told of the world as it is now. */
export function noteOf() {
  const address = new URLSearchParams(location.search);
  for (const key of ['save', 'menu']) address.delete(key);
  let animals = 0;
  for (const i of Animal.getAllActive()) if (AnimalState.dead[i] === 0) animals++;
  return {
    when: `Year ${Math.floor(Clock.year[0] + 0.125) + 1}, ${SEASONS[seasonNow()].toLowerCase()}`, animals, plants: Plant.getAllActive().length,
    side: LAND_SIDE, address: address.toString(), cast: CAST,
  };
}

/** Saves the scene's world, and leaves its address in the page's. */
export async function save(scene, slot) {
  await scene.saveGame(slot);
  write({ ...notes(), [slot]: scene.note });
  const url = new URL(location.href);
  url.searchParams.set('save', slot);
  url.searchParams.delete('menu');
  history.replaceState(null, '', url);
}

/** All there are, the last first: { id, savedAt, bytes, …its note, size, fits }. */
export async function saved() {
  const all = notes();
  return (await SaveStore.listForScene(SCENE)).filter(({ id }) => all[id] !== undefined).map((meta) => ({
    ...meta, ...all[meta.id], size: SIZES.find(([, side]) => side === all[meta.id].side)?.[0] ?? '', fits: all[meta.id].cast === CAST,
  }));
}

export async function forget(slot) {
  await SaveStore.remove(slot);
  const { [slot]: _, ...rest } = notes();
  write(rest);
}

/** Goes to a world that was saved. */
export function open(slot) {
  const url = new URL(location.href);
  url.search = notes()[slot].address;
  url.searchParams.set('save', slot);
  location.assign(url);
}

/** Leaves the world for the menu, with all it began with. */
export function leave() {
  const url = new URL(location.href);
  for (const key of ['save', 'menu']) url.searchParams.delete(key);
  location.replace(url);
}

/** Hands it over as a file: another browser, or another address of this page, does not see what is kept in this one. */
export async function download({ id, when }) {
  const bytes = await SaveStore.get(id);
  if (bytes) SaveStore.downloadSave(bytes, `ecosystem ${when.toLowerCase().replace(',', '')}.weedsave`);
}

/** Takes one in. Returns its id, or null if it is not one of these. */
export async function upload(file) {
  let world;
  const bytes = await SaveStore.parseUploadedFile(file);
  try {
    world = await decodeSave(bytes);
  } catch {
    return null;
  }
  const { sceneName, engineVersion, custom } = world;
  if (sceneName !== SCENE || custom?.note?.cast !== CAST) return null;
  const slot = newSlot();
  await SaveStore.put(slot, bytes, { scene: SCENE, engineVersion });
  write({ ...notes(), [slot]: custom.note });
  return slot;
}
