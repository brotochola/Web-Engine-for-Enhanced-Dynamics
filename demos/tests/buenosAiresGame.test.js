// Buenos Aires: el juego (demos/buenosAiresGame): the Buenos Aires demo's barrio with a player in it. What the scene asks
// of the engine beside the demo's: the people as Civil (a bullet kills them), the player's pools, the LPC rows a dead
// body and a shot need, and the bullets, particles and decals that draw them.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const { BuenosAiresScene } = await import('../buenosAiresScene/buenosAiresScene.js');
const { BuenosAiresGameScene } = await import('../buenosAiresGame/buenosAiresGameScene.js');
const { Persona, PEOPLE_SHEETS } = await import('../buenosAiresScene/walkers.js');
const { Civil } = await import('../buenosAiresGame/civil.js');
const { Jugador, AutoJugador, PLAYER_SHEET } = await import('../buenosAiresGame/jugador.js');
const { Auto } = await import('../buenosAiresScene/cars.js');

test('the game keeps every pool of the demo, the people as Civil, and adds the player on foot and at the wheel', () => {
  const demo = new Map(BuenosAiresScene.entities);
  const game = new Map(BuenosAiresGameScene.entities);
  assert.ok(!game.has(Persona), 'no plain Persona: a shot person must die');
  assert.equal(game.get(Civil), demo.get(Persona));
  for (const [EntityClass, count] of demo) if (EntityClass !== Persona) assert.equal(game.get(EntityClass), count, EntityClass.name);
  assert.ok(game.get(Jugador) >= 1);
  assert.ok(game.get(AutoJugador) >= 1);
  assert.ok(Civil.prototype instanceof Persona);
  assert.ok(AutoJugador.prototype instanceof Auto, 'the player\'s car is the barrio\'s car: its body, lights and beacon');
  assert.equal(typeof Civil.prototype.onGotShot, 'function');
});

test('a dead person\'s body (hurt) is in the people\'s atlas, and the player\'s shot (shoot) in its own', () => {
  const sheets = BuenosAiresGameScene.assets.spritesheets;
  for (const name of PEOPLE_SHEETS) {
    assert.ok(!sheets[name].excludeAnimations.includes('hurt'), `${name} keeps hurt`);
    assert.ok(sheets[name].excludeAnimations.includes('shoot_down'), `${name} leaves the shot out`);
  }
  const player = sheets[PLAYER_SHEET];
  assert.ok(player, 'the player\'s sheet');
  assert.ok(!player.excludeAnimations.includes('hurt'));
  for (const side of ['up', 'left', 'down', 'right']) assert.ok(!player.excludeAnimations.includes(`shoot_${side}`), `shoot_${side}`);
  assert.ok(BuenosAiresGameScene.assets.textures.blood, 'the blood\'s texture');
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
