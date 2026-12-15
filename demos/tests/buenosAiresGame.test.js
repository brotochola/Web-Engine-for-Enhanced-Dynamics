// Buenos Aires: el juego (demos/buenosAiresGame): the Buenos Aires demo's barrio with a player in it. What the scene asks
// of the engine beside the demo's: the people as Civil (a bullet kills them), the player's pools, the LPC rows a dead
// body and a shot need, and the bullets, particles and decals that draw them.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const { BuenosAiresScene } = await import('../buenosAiresScene/buenosAiresScene.js');
const { BuenosAiresGameScene } = await import('../buenosAiresGame/buenosAiresGameScene.js');
const { Caminante, PEOPLE_SHEETS } = await import('../buenosAiresScene/walkers.js');
const { Civil, CIVILIANS, CIVILIAN_ACTIONS } = await import('../buenosAiresGame/civil.js');
const { POSE, actionOf } = await import('../buenosAiresGame/animacion.js');
const { Jugador, AutoJugador, PLAYER_CHARACTER, PLAYER_ACTIONS } = await import('../buenosAiresGame/jugador.js');
const { WEAPONS, Cohete } = await import('../buenosAiresGame/armas.js');
const { Arrojable, Granada, Molotov, Fuego } = await import('../buenosAiresGame/arrojables.js');
const { allActionsBut } = await import('../img/lpc/fileActions.js');
const { AutoQuemado, WRECK_SHEETS, wreckOf, crashDamage } = await import('../buenosAiresGame/danos.js');
const { DanoState } = await import('../buenosAiresGame/vidaAuto.js');
const { AutoIAJuego, AutoEstacionadoJuego } = await import('../buenosAiresGame/targets.js');
const { Auto } = await import('../buenosAiresScene/cars.js');

test('the game keeps every pool of the demo, each as the game\'s class, and adds the player on foot and at the wheel', () => {
  const demo = new Map(BuenosAiresScene.entities);
  const game = new Map(BuenosAiresGameScene.entities);
  const demoTown = BuenosAiresScene.townClasses;
  const gameTown = BuenosAiresGameScene.townClasses;
  assert.deepEqual(Object.keys(gameTown).sort(), Object.keys(demoTown).sort());
  for (const name of Object.keys(demoTown)) {
    // The people walk as the demo's (Caminante) and look their own way; the rest are the demo's classes, extended.
    const Base = name === 'Persona' ? Caminante : demoTown[name];
    assert.ok(gameTown[name] === Base || gameTown[name].prototype instanceof Base, `${name}: a subclass`);
    assert.ok(!game.has(demoTown[name]) || gameTown[name] === demoTown[name], `${name}: no pool of the demo's own class`);
    assert.equal(game.get(gameTown[name]), demo.get(demoTown[name]), `${name}: the demo's pool size`);
    if (name !== 'Persona') assert.equal(typeof gameTown[name].onGotShot, 'function', `${name} reacts to a bullet`);
  }
  for (const [EntityClass, count] of demo) {
    if (!Object.values(demoTown).includes(EntityClass)) assert.equal(game.get(EntityClass), count, EntityClass.name);
  }
  assert.equal(gameTown.Persona, Civil);
  assert.ok(game.get(Jugador) >= 1);
  assert.ok(game.get(AutoJugador) >= 1);
  assert.ok(Civil.prototype instanceof Caminante);
  assert.ok(AutoJugador.prototype instanceof Auto, 'the player\'s car is the barrio\'s car: its body, lights and beacon');
  assert.equal(typeof Civil.prototype.onGotShot, 'function');
});

test('the people and the player are .lpc characters with every action they play; a death is one of them', () => {
  const sheets = BuenosAiresGameScene.assets.spritesheets;
  for (const name of PEOPLE_SHEETS) assert.equal(sheets[name], undefined, `${name}: the demo's sheet is not loaded`);
  const characters = BuenosAiresGameScene.assets.LpcCharacters;
  const fileActions = allActionsBut([]);
  for (const name of [...CIVILIANS, PLAYER_CHARACTER]) {
    assert.match(characters[name].url, /^\/demos\/img\/lpc\/.+\.lpc$/, name);
  }
  for (const [name, actions] of [[CIVILIANS[0], CIVILIAN_ACTIONS], [PLAYER_CHARACTER, PLAYER_ACTIONS]]) {
    for (const action of actions) {
      assert.ok(fileActions.includes(action), `${action}: an action of the .lpc files`);
      assert.ok(!characters[name].excludedActions.includes(action), `${name} loads ${action}`);
    }
  }
  for (const death of ['die_shot_gut', 'fall_backward', 'fall_forward']) assert.ok(CIVILIAN_ACTIONS.includes(death), death);
  assert.ok(!Civil.components.includes(WEED.DirectionalSprite) && Civil.components.includes(WEED.LpcAnimComponent));
  for (const texture of ['blood', 'square', 'smoke', 'smokePuff']) assert.ok(BuenosAiresGameScene.assets.textures[texture], texture);
});

test('with a gun every pose plays that gun\'s action; with empty hands, the plain ones', () => {
  const out = {};
  for (const weapon of WEAPONS) {
    for (const pose of Object.values(POSE)) {
      const { action } = actionOf(weapon.anim, pose, out);
      if (pose === POSE.THROW) assert.equal(action, '1h_slash');
      else if (weapon.anim) assert.ok(action.startsWith(`${weapon.anim}_`), `${weapon.name}: ${action}`);
      else assert.ok(['idle', 'walk', 'run'].includes(action), `${weapon.name}: ${action}`);
      assert.ok(PLAYER_ACTIONS.includes(action), `the player loads ${action}`);
    }
  }
  assert.equal(actionOf('m16', POSE.RUN, out).action, 'm16_run');
  assert.equal(actionOf('m16', POSE.IDLE, out).hold, true);
});

test('seven weapons on the number keys: four guns, the bazooka\'s rocket, and two things thrown', () => {
  assert.equal(WEAPONS.length, 7);
  const game = new Map(BuenosAiresGameScene.entities);
  for (const weapon of WEAPONS) {
    assert.ok(weapon.everyMs > 0, weapon.name);
    if (weapon.thrown) continue;
    assert.ok(weapon.anim, `${weapon.name} has its actions`);
    if (!weapon.rocket) assert.ok(weapon.pellets >= 1 && weapon.speed > 0 && weapon.bullet !== undefined, weapon.name);
  }
  assert.ok(WEAPONS.find((weapon) => weapon.name === 'escopeta').pellets > 1);
  for (const EntityClass of [Cohete, Granada, Molotov, Fuego]) assert.ok(game.get(EntityClass) > 0, EntityClass.name);
  // Grenades and molotovs fly alike and differ on the floor.
  assert.ok(Granada.prototype instanceof Arrojable && Molotov.prototype instanceof Arrojable);
  assert.notEqual(Granada.prototype.onFloor, Molotov.prototype.onFloor);
  // Big Blast's layers, for the blasts, beside the demo's own.
  const layers = Object.keys(BuenosAiresGameScene.config.layers);
  for (const name of Object.keys(BuenosAiresScene.config.layers)) assert.ok(layers.includes(name), name);
  for (const name of ['blastFire', 'blastSmoke', 'blastDirt']) assert.ok(layers.includes(name), name);
  // LPC Blast's gore, for the people a blast tears apart.
  assert.equal(BuenosAiresGameScene.config.layers.gore?.sortWithEntities, true);
});

test('the game turns on bullets, particles (at least four a bullet), flashes and the floor\'s decals', () => {
  const { particle, bullet, lighting } = BuenosAiresGameScene.config;
  assert.ok(bullet.maxBullets > 0);
  assert.ok(particle.maxParticlesPerThread >= 4 * bullet.maxBullets);
  assert.equal(particle.decals, true);
  assert.ok(particle.decalsResolution > 0 && particle.decalsResolution <= 1);
  assert.ok(lighting.maxFlashes > 0);
  // The rest of the demo's light is the demo's.
  assert.equal(lighting.shadows, BuenosAiresScene.config.lighting.shadows);
  assert.equal(BuenosAiresGameScene.config.worldWidth, BuenosAiresScene.config.worldWidth);
});

test('every car has its health, and a burnt wreck to become', () => {
  for (const Car of [AutoIAJuego, AutoEstacionadoJuego, AutoJugador]) assert.ok(Car.components.includes(DanoState), Car.name);
  const game = new Map(BuenosAiresGameScene.entities);
  assert.ok(game.get(AutoQuemado) > 0);
  const sheets = BuenosAiresGameScene.assets.spritesheets;
  for (const name of WRECK_SHEETS) assert.ok(sheets[name], `${name} is loaded`);
  for (const name of Object.keys(sheets)) {
    if (/^(hatch|sedan|pickup|suv|taxi|camion|colectivo|policia)/.test(name)) assert.ok(WRECK_SHEETS.includes(wreckOf(name)), name);
  }
  assert.equal(crashDamage(50), 0, 'a nudge does nothing');
  assert.ok(crashDamage(600) > crashDamage(300));
});
