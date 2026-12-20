import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// N-705: the Buenos Aires barrio's Prop pool holds the objects that become Prop entities (the solid ones, not the
// traffic lights and fountains, which have pools of their own), not every object the barrio places: sized to all 32 285
// of Parque Chas's, its idle slots grew the engine's block. The real package is loaded through the scene's own classes
// (entityClasses, spawnProp), with each class's spawn counted instead of made.

const scene = await import('../buenosAiresScene/buenosAiresScene.js');
const town = await import('../buenosAiresScene/townObjects.js');
const { loadBarrio, parseBarrioScene } = await import('../buenosAiresScene/barrioLoader.js');
const { META } = await import('../buenosAiresScene/barrio/meta.js');

const { BuenosAiresScene, DECORATION_CLASSES } = scene;
const SCENE_FILE = new URL('../buenosAiresScene/barrio/parquechas.scene.json', import.meta.url);

/** How many entities of each class the scene's loading spawns from the package. */
async function spawnedByClass() {
  const counted = { Casa: 0, Arbol: 0, Prop: 0, Semaforo: 0, Fuente: 0 };
  const saved = {};
  let next = 0;
  for (const name of Object.keys(counted)) {
    saved[name] = town[name].spawn;
    town[name].spawn = () => {
      counted[name]++;
      return { index: next++ };
    };
  }
  try {
    const host = Object.create(BuenosAiresScene.prototype);
    host.carPlaces = [];
    host.solidProps = [];
    await loadBarrio(parseBarrioScene(readFileSync(SCENE_FILE, 'utf8'), 'parquechas.scene.json'), {
      where: 'parquechas.scene.json',
      classes: host.entityClasses(),
      decorations: DECORATION_CLASSES,
      spawnDecorations: (config) => config.x.length,
      spawnDecoration: () => 0,
      random: Math.random,
      pause: () => Promise.resolve(),
    });
  } finally {
    for (const name of Object.keys(counted)) town[name].spawn = saved[name];
  }
  return counted;
}

const poolOf = (EntityClass) => BuenosAiresScene.entities.find(([type]) => type === EntityClass)[1];

test('the Prop pool holds every solid object the barrio spawns, and is sized to them, not to every object placed', async () => {
  const spawned = await spawnedByClass();
  const pool = poolOf(town.Prop);
  assert.equal(spawned.Prop, META.nPropsSolidos, 'meta.js counts the objects the scene makes Props');
  assert.ok(spawned.Prop <= pool, `${spawned.Prop} Props spawned, a pool of ${pool}`);
  assert.ok(pool < META.nProps / 2, `a pool of ${pool} for ${META.nProps} objects placed`);
  assert.ok(spawned.Semaforo <= poolOf(town.Semaforo) && spawned.Fuente <= poolOf(town.Fuente));
});
