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
const { Comisaria, Policia, Patrullero, POLICE_ACTIONS, CREW_BY_STAR, PATROLS_BY_STAR, MAX_OFFICERS, MAX_PATROLS } = await import('../buenosAiresGame/policia.js');
const { LAYER, PartidaState, STAR_RULES, MAX_STARS, starsOf } = await import('../buenosAiresGame/busqueda.js');
const { POLICE_CHARACTERS, PEOPLE, CivilFSM, CivilState } = await import('../buenosAiresGame/civil.js');
const { Poblacion, POPULATION_EVERY, FAR_PX, ON_SCREEN, peopleWanted } = await import('../buenosAiresGame/poblacion.js');
const { CIVIL_EVERY, STYLE, BURNT_TINT, SCARE } = await import('../buenosAiresGame/civil.js');
const { Llamas, ignite } = await import('../buenosAiresGame/quemados.js');
const { Vuelo, throwCivil } = await import('../buenosAiresGame/vuelos.js');
const { Plata, dropMoney } = await import('../buenosAiresGame/plata.js');
const { Central, Marcador, MISSION, MISSION_NAMES, MisionState, TALLER_COST } = await import('../buenosAiresGame/misiones.js');

test('the game keeps every pool of the demo, each as the game\'s class, and adds the player on foot and at the wheel', () => {
  const demo = new Map(BuenosAiresScene.entities);
  const game = new Map(BuenosAiresGameScene.entities);
  const demoTown = BuenosAiresScene.townClasses;
  const gameTown = BuenosAiresGameScene.townClasses;
  assert.deepEqual(Object.keys(gameTown).sort(), Object.keys(demoTown).sort());
  for (const name of Object.keys(demoTown)) {
    // The people are the game's own (Civil: a behaviour of their own, by index); the rest are the demo's, extended.
    if (name !== 'Persona') assert.ok(gameTown[name] === demoTown[name] || gameTown[name].prototype instanceof demoTown[name], `${name}: a subclass`);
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
  // The people's behaviour is a state machine run from a static tickAll, with no tick() of an instance.
  assert.equal(typeof Civil.tickAll, 'function');
  assert.equal(Civil.prototype.tick, WEED.GameObject.prototype.tick);
  assert.ok(Civil.components.includes(CivilFSM));
  assert.deepEqual(Object.keys(CivilFSM.states).sort(), ['AGACHARSE', 'HUIR', 'MIRAR', 'PASEAR', 'PELEAR', 'REFUGIARSE', 'RENDIRSE']);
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
      if (pose === POSE.THROW) assert.equal(action, 'throw');
      else if (pose === POSE.PUNCH) assert.equal(action, 'jab');
      else if (weapon.anim) assert.ok(action.startsWith(`${weapon.anim}_`), `${weapon.name}: ${action}`);
      else assert.ok(['idle', 'walk', 'run'].includes(action), `${weapon.name}: ${action}`);
      assert.ok(PLAYER_ACTIONS.includes(action), `the player loads ${action}`);
    }
  }
  assert.equal(actionOf('m16', POSE.RUN, out).action, 'm16_run');
  assert.equal(actionOf('m16', POSE.IDLE, out).hold, true);
  // The characters' own raise and lower (characters.lpc, 2026-12-15), played once, and the bazooka's own actions.
  assert.equal(actionOf('m16', POSE.RAISE, out).action, 'm16_raise');
  assert.equal(out.loop, false);
  assert.equal(actionOf('pistol', POSE.LOWER, out).action, 'pistol_lower');
  assert.equal(WEAPONS.find((weapon) => weapon.rocket).anim, 'bazooka');
});

test('eight weapons on the number keys: four guns, the bazooka\'s rocket, two things thrown and the flamethrower', () => {
  assert.equal(WEAPONS.length, 8);
  assert.ok(WEAPONS[7].flame && WEAPONS[7].pack > 0, 'key 8: the flamethrower, sold by the load');
  const game = new Map(BuenosAiresGameScene.entities);
  for (const weapon of WEAPONS) {
    assert.ok(weapon.everyMs > 0, weapon.name);
    if (weapon.thrown) continue;
    assert.ok(weapon.anim, `${weapon.name} has its actions`);
    if (weapon.rocket || weapon.flame) continue;
    assert.ok(weapon.pellets >= 1 && weapon.speed > 0, weapon.name);
    // Its bullet is one for each side that shoots: each flies through its own (armas.js's HITS).
    const sides = [LAYER.TOWN, LAYER.POLICE, LAYER.PLAYER].map((layer) => weapon.bullet[layer]);
    assert.ok(sides.every(Number.isInteger) && new Set(sides).size === 3, `${weapon.name}: ${sides}`);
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

test('the police: a station holding the game, officers (people who die as anyone) and patrol cars, by the stars', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.equal(game.get(Comisaria), 1, 'one station');
  assert.ok(Comisaria.components.includes(PartidaState));
  assert.equal(Comisaria.holdsPartida, true);
  assert.ok(game.get(Policia) >= MAX_OFFICERS);
  assert.ok(game.get(Patrullero) >= MAX_PATROLS);
  assert.ok(Policia.prototype instanceof Civil, 'an officer dies, bleeds and bursts as a civilian');
  assert.ok(Patrullero.prototype instanceof Auto);
  assert.ok(Patrullero.components.includes(DanoState), 'a patrol car burns and blows up as any car');
  // 0 to 6 stars, a group never more than the pools hold, bigger for more stars.
  assert.equal(MAX_STARS, 6);
  // facu, 2026-12-18: 1★ one car of 2, 2★ two of 3, 3★ four of 4 ... 6★ about 50 officers.
  assert.equal(CREW_BY_STAR.length, MAX_STARS + 1);
  assert.equal(PATROLS_BY_STAR.length, MAX_STARS + 1);
  assert.deepEqual([1, 2, 3].map((k) => [PATROLS_BY_STAR[k], CREW_BY_STAR[k]]), [[1, 2], [2, 3], [4, 4]]);
  assert.ok(PATROLS_BY_STAR[6] * CREW_BY_STAR[6] >= 50 && PATROLS_BY_STAR[6] * CREW_BY_STAR[6] <= MAX_OFFICERS);
  assert.ok(Math.max(...PATROLS_BY_STAR) <= MAX_PATROLS);
  for (let k = 1; k <= MAX_STARS; k++) assert.ok(PATROLS_BY_STAR[k] * CREW_BY_STAR[k] >= PATROLS_BY_STAR[k - 1] * CREW_BY_STAR[k - 1]);
  assert.equal(PATROLS_BY_STAR[0] + CREW_BY_STAR[0], 0, 'nobody comes for a player wanted by nobody');
  // facu's stars (2026-12-18): 1 from a crime, 2 after 3 more, 2 until an officer dies; 10 officers 4, 40 5, 90 6.
  assert.equal(STAR_RULES.length, MAX_STARS + 1);
  assert.equal(starsOf(0, 0), 0);
  assert.equal(starsOf(1, 0), 1);
  assert.equal(starsOf(3, 0), 1);
  assert.equal(starsOf(4, 0), 2);
  assert.equal(starsOf(500, 0), 2, 'no officer down: two stars at most');
  assert.equal(starsOf(4, 1), 3);
  assert.equal(starsOf(4, 9), 3);
  assert.equal(starsOf(4, 10), 4);
  assert.equal(starsOf(4, 39), 4);
  assert.equal(starsOf(4, 40), 5);
  assert.equal(starsOf(4, 90), 6);
  assert.equal(starsOf(9999, 9999), MAX_STARS);
  // Their characters, loaded with their pistol's poses and their deaths.
  const lpc = BuenosAiresGameScene.assets.LpcCharacters;
  for (const name of POLICE_CHARACTERS) {
    assert.ok(lpc[name], name);
    assert.ok(PEOPLE.includes(name));
    for (const action of ['pistol_run', 'pistol_aim', 'pistol_shoot', 'die_shot_gut']) {
      assert.ok(POLICE_ACTIONS.includes(action), action);
      assert.ok(!lpc[name].excludedActions.includes(action), `${name} keeps ${action}`);
    }
  }
  // The player dies too.
  assert.ok(PLAYER_ACTIONS.includes('die_shot_gut'));
  assert.ok(!lpc[PLAYER_CHARACTER].excludedActions.includes('die_shot_gut'));
});

test('one entity keeps the crowd round the camera, now and then, past the view', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.equal(game.get(Poblacion), 1);
  assert.equal(Poblacion.tickInterval, POPULATION_EVERY);
  assert.ok(POPULATION_EVERY >= 10, 'not every frame');
  assert.ok(FAR_PX >= 1500, 'well past any view at zoom 0.5 on a 1080p screen');
});

test('each person is born different (courage, top speed, strength, stamina) and feels the moment (fear, rage, health)', () => {
  for (const column of ['courage', 'maxSpeed', 'strength', 'stamina', 'looksBack', 'fear', 'rage', 'health', 'breath']) {
    assert.ok(CivilState.ARRAY_SCHEMA[column], column);
  }
  // What they play when scared or angry is in their atlas.
  for (const action of ['panic_run', 'run', 'run_look_left', 'run_look_right', '1h_slash']) assert.ok(CIVILIAN_ACTIONS.includes(action), action);
  // An officer runs the police's machine, not a civilian's.
  assert.equal(typeof Policia.tickAll, 'function');
  assert.equal(Policia.prototype.tick, WEED.GameObject.prototype.tick);
});

test('the people tick every CIVIL_EVERY frames, the officers every frame', () => {
  assert.equal(CIVIL_EVERY, 30);
  assert.equal(Civil.tickInterval, CIVIL_EVERY);
  assert.equal(Policia.tickInterval, 1);
});

test('terrified, each does what it was born to: run, hands up, cower or hide behind a car, all of it in their atlas', () => {
  assert.deepEqual(Object.values(STYLE).sort(), [0, 1, 2, 3]);
  for (const column of ['style', 'fleeField', 'coverCar', 'burning', 'burnt']) assert.ok(CivilState.ARRAY_SCHEMA[column], column);
  for (const action of ['hands_up', 'kneel_hands_up', 'cower', 'panic_run']) {
    assert.ok(CIVILIAN_ACTIONS.includes(action), action);
    assert.ok(allActionsBut([]).length === 0 || !allActionsBut(CIVILIAN_ACTIONS).includes(action), action);
  }
});

test('at least ON_SCREEN people in view, more as the camera zooms out', () => {
  assert.ok(ON_SCREEN >= 200);
  const near = peopleWanted(1280, 720, 1);
  const far = peopleWanted(2560, 1440, 0.5);
  assert.ok(near >= ON_SCREEN, `${near}`);
  assert.ok(far > near * 2, `${far} > 2 × ${near}`);
});

test('people catch fire: a fire rides each, the burnt are stamped dark', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.ok(game.get(Llamas) >= 16);
  assert.equal(typeof ignite, 'function');
  assert.ok(SCARE.BURNING);
  assert.ok((BURNT_TINT & 0xff) < 0x80, 'dark');
});

test('a blast throws people through the air on Transform.z, with LPC Blast\'s actions', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.ok(game.get(Vuelo) >= 16);
  assert.equal(typeof throwCivil, 'function');
  for (const action of ['blast_launch', 'blast_fly', 'blast_land']) assert.ok(CIVILIAN_ACTIONS.includes(action), action);
  for (const column of ['flying', 'vz']) assert.ok(CivilState.ARRAY_SCHEMA[column], column);
});

test('the dead leave money, the player has it', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.ok(game.get(Plata) >= 32);
  assert.equal(typeof dropMoney, 'function');
  assert.ok(PartidaState.ARRAY_SCHEMA.money);
  assert.ok(BuenosAiresGameScene.assets.textures.money);
});

// The player and an ally may reach the same bills at once, each on its own logic worker.
test('bills are paid once, to the one whose despawn ended them', async (t) => {
  const { GameObject, Transform } = WEED;
  const { PlataState } = await import('../buenosAiresGame/plata.js');
  const { AliadoFSM, AliadoState } = await import('../buenosAiresGame/aliados.js');
  const { ALLY_MODE } = await import('../buenosAiresGame/busqueda.js');
  const { AutoState } = await import('../buenosAiresScene/town.js');
  const PLAYER = 0;
  const ALLY = 1;
  const BILLS = 2;
  const STATION = 3;
  const ENTITIES = 4;
  for (const component of [Transform, AutoState, PartidaState, PlataState, AliadoState]) {
    component.initializeArrays(new SharedArrayBuffer(component.getBufferSize(ENTITIES)), ENTITIES);
  }
  const { classByType } = GameObject;
  const { entityType } = Plata;
  const { x, y } = Transform;
  t.after(() => {
    GameObject.classByType = classByType;
    Plata.entityType = entityType;
    Transform.x = x;
    Transform.y = y;
  });
  Transform.x = new Float32Array(ENTITIES); // all at one place
  Transform.y = new Float32Array(ENTITIES);
  GameObject.classByType = { [BILLS]: Plata, [STATION]: Comisaria };
  Plata.entityType = BILLS;
  Transform.active.fill(1);
  Transform.entityType.set([0, 0, BILLS, STATION]);
  PartidaState.player[STATION] = PLAYER;
  PartidaState.allyMode[STATION] = ALLY_MODE.LIBRE;
  PlataState.amount[BILLS] = 25;
  PlataState.goneAtMs[BILLS] = 1e9;
  AliadoState.target[ALLY] = BILLS;
  AliadoState.lookMs[ALLY] = 1e9;

  // Both are on the bills; `first` says whose despawn ended them.
  let first = null;
  let asking = null;
  t.mock.method(Plata, 'despawn', (i) => i === BILLS && asking === first);
  const takers = {
    player: () => Plata.prototype.tick.call({ index: BILLS, x: 0, y: 0, alpha: 1 }),
    ally: () => AliadoFSM.states.PLATA.onUpdate.call({ fsm: { states: {}, changeState() {} } }, ALLY),
  };
  for (first of ['player', 'ally']) {
    PartidaState.money[STATION] = 100;
    for (asking of ['player', 'ally']) takers[asking]();
    assert.equal(PartidaState.money[STATION], 125, `the ${first} was first`);
  }
});

test('one entity runs the garage and four missions, each with a name, and their lights', () => {
  const game = new Map(BuenosAiresGameScene.entities);
  assert.equal(game.get(Central), 1);
  assert.ok(game.get(Marcador) >= 4);
  assert.equal(Central.holdsMisiones, true);
  assert.deepEqual(Object.keys(MISSION), ['NONE', 'LLEVAR', 'ROBAR', 'ESCAPAR', 'AJUSTE']);
  for (let kind = 1; kind <= 4; kind++) assert.ok(MISSION_NAMES[kind], `mission ${kind} has a name`);
  for (const column of ['tallerX', 'kind', 'offerX', 'goalX', 'target', 'endsAtMs', 'notice']) assert.ok(MisionState.ARRAY_SCHEMA[column], column);
  assert.ok(TALLER_COST > 0);
  assert.ok(CivilState.ARRAY_SCHEMA.keep, 'a mission\'s person is not sent home by the crowd');
});

test('the shop after dying: weapons with a pack, bullets by the pack, allies by weapon up to 999, never past the money', async () => {
  const { buyWeapon, buyAmmo, buyAllies, buyAllyAmmo, allyPrice, packPrice, squadSize } = await import('../buenosAiresGame/tienda.js');
  const { FISTS, ALLY_WEAPONS, ALLY_PRICE, MAX_ALLIES } = await import('../buenosAiresGame/armas.js');
  const { PartidaState: P } = await import('../buenosAiresGame/busqueda.js');
  const saved = {};
  for (const key of Object.keys(P.ARRAY_SCHEMA)) {
    saved[key] = P[key];
    P[key] = new P.ARRAY_SCHEMA[key](1);
  }
  try {
    P.money[0] = 1000;
    assert.equal(buyAmmo(0, 1), false, 'no bullets for a gun it lacks');
    assert.ok(buyWeapon(0, 1), 'the AK-47');
    assert.equal(P.ammo1[0], WEAPONS[1].pack);
    assert.equal(P.money[0], 1000 - WEAPONS[1].price);
    assert.equal(buyWeapon(0, 1), false, 'not twice');
    assert.ok(buyAmmo(0, 5), 'a grenade, the weapon with it');
    assert.ok((P.owned[0] & (1 << 5)) !== 0);
    assert.equal(buyWeapon(0, 4), false, 'the bazooka costs more than is left');
    const left = P.money[0];
    assert.ok(buyAllies(0, FISTS, 1));
    assert.equal(P.money[0], left - ALLY_PRICE);
    assert.equal(allyPrice(0), ALLY_PRICE + Math.round((WEAPONS[0].price + packPrice(0)) / 2), 'an armed ally: half its gun and pack more');
    assert.ok(allyPrice(1) <= (250 + 600 + 60) / 4, 'a quarter of the first prices (facu, 2026-12-17)');
    P.money[0] = 10_000_000;
    assert.ok(buyAllies(0, 0, 10));
    assert.equal(P.squad0[0], 10);
    assert.equal(P.squadAmmo0[0], WEAPONS[0].pack);
    assert.ok(buyAllyAmmo(0, 0));
    assert.equal(P.squadAmmo0[0], WEAPONS[0].pack * 2, 'a pack more each');
    assert.ok(buyAllies(0, ALLY_WEAPONS - 1, 5000), 'as many as fit');
    assert.equal(squadSize(0), MAX_ALLIES);
    assert.equal(buyAllies(0, FISTS, 1), false, 'no more than 999');
  } finally {
    for (const key of Object.keys(saved)) P[key] = saved[key];
  }
});

test('the allies: their own class and state machine, on the player\'s side, with the guns\' poses and the punches', async () => {
  const { Aliado, AliadoFSM, ALLY_ACTIONS, ALLY_ASSETS } = await import('../buenosAiresGame/aliados.js');
  const { BandoState } = await import('../buenosAiresGame/busqueda.js');
  const { MAX_ALLIES } = await import('../buenosAiresGame/armas.js');
  assert.deepEqual(Object.keys(AliadoFSM.states).sort(), ['DEFENDER', 'PELEAR', 'PLATA', 'SEGUIR', 'VOLVER']);
  assert.ok(Aliado.components.includes(AliadoFSM) && Aliado.components.includes(BandoState));
  assert.equal(typeof Aliado.tickAll, 'function');
  assert.equal(new Map(BuenosAiresGameScene.entities).get(Aliado), MAX_ALLIES);
  for (const action of ['jab', 'cross', 'pistol_aim', 'ak47_shoot', 'bazooka_run', 'die_shot_gut']) assert.ok(ALLY_ACTIONS.includes(action), action);
  for (const asset of ALLY_ASSETS) {
    assert.ok(BuenosAiresGameScene.assets.LpcCharacters[asset], asset);
    assert.ok(PEOPLE.includes(asset), `${asset}'s body is one of PEOPLE`);
  }
  assert.ok(PLAYER_ACTIONS.includes('jab') && PLAYER_ACTIONS.includes('cross'), 'the player punches');
});

test('the police are better armed the more wanted the player is; the dead drop their guns', async () => {
  const { GUNS_BY_STAR, officerGun, RIOT_STARS, GRENADE_STARS } = await import('../buenosAiresGame/policia.js');
  const { WEAPONS } = await import('../buenosAiresGame/armas.js');
  const { ArmaTirada } = await import('../buenosAiresGame/armasTiradas.js');
  const { ARMED_SHARE } = await import('../buenosAiresGame/civil.js');
  for (const table of GUNS_BY_STAR) assert.ok(Math.abs(table.reduce((sum, [, chance]) => sum + chance, 0) - 1) < 1e-9);
  assert.equal(officerGun(1, 0.99), 0, 'one star: a pistol');
  // facu, 2026-12-18: no bazooka, flamethrower nor molotov for the police; grenades from 4 stars.
  for (const table of GUNS_BY_STAR) for (const [w] of table) assert.ok(!WEAPONS[w].rocket && !WEAPONS[w].flame && !WEAPONS[w].thrown, WEAPONS[w].name);
  assert.equal(GRENADE_STARS, 4);
  assert.ok(RIOT_STARS >= 3 && RIOT_STARS <= 5);
  assert.equal(ARMED_SHARE, 0, 'facu, 2026-12-18: no armed civilians');
  assert.ok(new Map(BuenosAiresGameScene.entities).get(ArmaTirada) > 0);
  for (const texture of ['gun_pistol', 'gun_ak47', 'gun_shotgun']) assert.ok(BuenosAiresGameScene.assets.textures[texture], texture);
});

test('what covers the player fades (key T: on or off); one manager', async () => {
  const { Transparencia, SEE_THROUGH, SEE_THROUGH_NAMES } = await import('../buenosAiresGame/transparencia.js');
  const { PartidaState } = await import('../buenosAiresGame/busqueda.js');
  assert.deepEqual(Object.values(SEE_THROUGH), [0, 1]);
  assert.equal(SEE_THROUGH_NAMES.length, 2);
  assert.ok(PartidaState.ARRAY_SCHEMA.seeThrough);
  assert.equal(BuenosAiresGameScene.config.layers.tapan, undefined, 'facu, 2026-12-18: no hole, no layer of its own');
  assert.equal(new Map(BuenosAiresGameScene.entities).get(Transparencia), 1);
});

test('every house of Parque Chas gets its footprint as one Box2D polygon (no repeated corners, convex, 3 to 8)', async () => {
  const { readFileSync } = await import('node:fs');
  const { footprintPolygon } = await import('../buenosAiresScene/townObjects.js');
  const doc = JSON.parse(readFileSync(new URL('../buenosAiresScene/barrio/parquechas.scene.json', import.meta.url), 'utf8'));
  const prefabs = doc.prefabs || {};
  let houses = 0;
  for (const entity of doc.entities) {
    const prefab = entity.prefab ? prefabs[entity.prefab] : null;
    if ((entity.class || prefab?.class) !== 'Casa') continue;
    const config = { ...(prefab?.config || {}), ...(entity.config || {}) };
    if (config.k === 'poste' || !Array.isArray(config.col)) continue;
    houses++;
    const points = footprintPolygon(config.col);
    assert.ok(points.length >= 3 && points.length <= 8, `${entity.name}: ${points.length} corners`);
    let left = 0;
    let right = 0;
    for (let k = 0; k < points.length; k++) {
      const a = points[k];
      const b = points[(k + 1) % points.length];
      const c = points[(k + 2) % points.length];
      assert.ok(Math.fround(a[0]) !== Math.fround(b[0]) || Math.fround(a[1]) !== Math.fround(b[1]), `${entity.name}: an edge of no length`);
      const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (turn > 0) left++;
      else if (turn < 0) right++;
    }
    assert.ok(left === 0 || right === 0, `${entity.name}: concave`);
  }
  assert.ok(houses > 7000);
});

test('the tuning panel: each tunable a column of the station, a default inside its range, read through TUNE', async () => {
  const { TUNING, TUNE, AjustesState, tuneByStar } = await import('../buenosAiresGame/ajustes.js');
  const keys = new Set();
  for (const entry of TUNING) {
    assert.ok(!keys.has(entry.key), entry.key);
    keys.add(entry.key);
    assert.ok(entry.min <= entry.value && entry.value <= entry.max, entry.key);
    assert.ok(AjustesState.ARRAY_SCHEMA[entry.key], entry.key);
    assert.equal(TUNE[entry.key], entry.value, 'the default before the station is up');
  }
  assert.ok(Comisaria.components.includes(AjustesState));
  assert.equal(tuneByStar('patrols', 0), 0);
  assert.equal(tuneByStar('crew', 9), TUNE.crew6);
  for (const key of ['onScreen', 'fightRage', 'cowardice', 'officerSpeed', 'carToughness', 'wallAlpha']) assert.ok(keys.has(key), key);
});
