// Buenos Aires: el juego. Parque Chas as the Buenos Aires demo shows it (the same package, houses, trees, cars, traffic,
// people, light), and a player in it: an LPC character that walks with WASD and shoots where the mouse points; the
// people it shoots or runs over fall dead as a stain on the floor (decals, as in Predators). E next to any car gets in
// and drives it, as Car Scene's car drives; E again gets out. The first step of the plan in docs: nothing of the engine changes, everything here is the demo's.
//
//   jugador.js   the player on foot (Jugador) and at the wheel (AutoJugador), getting in and out
//   civil.js     the barrio's people (walkers.js's Persona), killed by a bullet or a car
//   targets.js   the barrio's houses, trees, cars and objects, with what flies off them when shot
//   effects.js   the shot, its flash, the blood
//   policia.js   the police after the player by its stars (busqueda.js: the game's state)
//   hud.js       the stars, the health, the weapon and the kills on the screen
//   tienda.js    the shop after dying: weapons, bullets and allies, bought with the money (all that a death leaves)
//   aliados.js   the allies (Aliado), near the player: money first, then the police, then the people (Z close, X free)
//   poblacion.js people and cars far from the view go, new ones come in just out of view
//
// URL: what the Buenos Aires demo reads (?hour, ?people, ?resolution, ?backend=webgpu, ?focus=x,y: where the player
// starts, ...), and ?zoom (2 by default, 0.5 to 2),
// ?decalResolution (0.5: the stains' pixels a world px; the barrio is 18 540 x 8 550 px, so 0.5 keeps about 160 MB of
// them, 0.25 about 40 MB).

import { BuenosAiresScene } from '../buenosAiresScene/buenosAiresScene.js';
import { META, param } from '../buenosAiresScene/town.js';
import { PEOPLE_SHEETS } from '../buenosAiresScene/walkers.js';
import { Llamas } from './quemados.js';
import { Plata } from './plata.js';
import { Flama } from './flamas.js';
import { Vuelo } from './vuelos.js';
import { Central, Marcador } from './misiones.js';
import { Civil, CIVILIANS, CIVILIAN_ACTIONS, GUN_ASSETS, GUN_CHARACTERS, GUN_PEOPLE_ACTIONS, POLICE_CHARACTERS, RIOT_CHARACTERS } from './civil.js';
import { BalizaJuego, Comisaria, Policia, Patrullero, POLICE_ACTIONS, MAX_OFFICERS, MAX_PATROLS } from './policia.js';
import { CasaJuego, ArbolJuego, PropJuego, SemaforoJuego, FuenteJuego, AutoIAJuego, AutoEstacionadoJuego } from './targets.js';
import { Jugador, AutoJugador, PLAYER_CHARACTER, PLAYER_ACTIONS } from './jugador.js';
import { Cohete } from './armas.js';
import { AutoQuemado, WRECK_SHEETS } from './danos.js';
import { CAR_DIR } from '../buenosAiresScene/carModels.js';
import { Granada, Molotov, Fuego } from './arrojables.js';
import { bigBlastLayers, bigBlastTextures } from '../bigBlastScene/bigBlast.js';
import { goreLayers } from '../lpcBlastScene/gore.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { Hud } from './hud.js';
import { Tienda } from './tienda.js';
import { PanelAjustes } from './panelAjustes.js';
import { Aliado, ALLY_ACTIONS, ALLY_ASSETS, ALLY_CHARACTERS } from './aliados.js';
import { MAX_ALLIES } from './armas.js';
import { ArmaTirada, GUN_TEXTURES } from './armasTiradas.js';
import { Minimapa } from './minimapa.js';
import { Poblacion } from './poblacion.js';
import { Transparencia } from './transparencia.js';

const { Camera, Mouse, NavGrid } = WEED;

const BASE = BuenosAiresScene.config;
/** The player's own cars: one it drives and the ones it left in the street. */
const PLAYER_CARS = 24;
const START_ZOOM = Math.min(2, Math.max(0.5, param('zoom', 2)));
const DECAL_RESOLUTION = [0.125, 0.25, 0.5, 1].includes(param('decalResolution', 0.5)) ? param('decalResolution', 0.5) : 0.5;
/** The wheel zooms between these. */
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;

/** The demo's sheets but its people's: the game's people are .lpc characters (civil.js). */
const SHEETS = Object.fromEntries(
  Object.entries(BuenosAiresScene.assets.spritesheets).filter(([name]) => !PEOPLE_SHEETS.includes(name)),
);
// The burnt cars a car becomes when it blows up (danos.js).
SHEETS.fire = { json: '/demos/img/fuego/fuego.json', png: '/demos/img/fuego/fuego.png' };
for (const name of WRECK_SHEETS) SHEETS[name] = { json: `${CAR_DIR}${name}.json`, png: `${CAR_DIR}${name}.png`, heightMap: `${CAR_DIR}${name}_h.png` };
/** The people's characters, with only the actions they play. */
const CIVILIAN_ASSETS = Object.fromEntries(
  CIVILIANS.map((name) => [name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(CIVILIAN_ACTIONS) }]),
);
/** The police's characters, with their pistol's poses too. */
const POLICE_ASSETS = Object.fromEntries(
  [...POLICE_CHARACTERS, ...RIOT_CHARACTERS].map((name) => [name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(POLICE_ACTIONS) }]),
);

/** The armed civilians' characters, with the guns' poses (civil.js). */
const ARMED_LPC = Object.fromEntries(
  GUN_CHARACTERS.map((name, k) => [GUN_ASSETS[k], { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(GUN_PEOPLE_ACTIONS) }]),
);

/** The allies' characters, with the guns' poses and the punches (aliados.js). */
const ALLY_LPC = Object.fromEntries(
  ALLY_CHARACTERS.map((name, k) => [ALLY_ASSETS[k], { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(ALLY_ACTIONS) }]),
);

/** The player's .lpc character (demos/img/lpc): ?personaje=m01 to w21, or a police one. */
const PLAYER_ASKED = String(WEED.params?.get('personaje') ?? '');
// In red, as the allies (facu, 2026-12-17): player-red, made for the game.
const PLAYER_FILE = /^(m\d\d|w\d\d|c\d\d|red\d\d|riot-(man|woman)|police(-classic)?-(man|woman))$/.test(PLAYER_ASKED) ? PLAYER_ASKED : 'player-red';
/** Particles the blasts (rockets, grenades) hold at once, between their three layers. */
const BLAST_PARTICLES = 6000;

/** The navigation grid's cell (px): the houses block the cells they touch (blockHouses). */
const NAV_CELL = 32;
/** Gore particles drawn at once: about 1 000 a body torn apart, 30 bodies' worth. */
const GORE_PARTICLES = 32768;

/** How the game's help line reads. */
const HELP = 'WASD caminar · Shift correr · clic disparar, tirar o pegar · 0 piñas 1 pistola 2 AK-47 3 M16 4 escopeta 5 bazooka 6 granada 7 molotov 8 lanzallamas (las que compraste) · Z aliados cerca · X aliados libres · E auto · Espacio freno de mano · rueda zoom · T casas transparentes (sí / no) · P ajustes · M +$1.000.000 (debug)';

const _way = { x: 0, y: 0 };

/** The barrio as the game's classes: the same, and they react to a bullet (targets.js, civil.js). */
const GAME_CLASSES = {
  Casa: CasaJuego, Arbol: ArbolJuego, Prop: PropJuego, Semaforo: SemaforoJuego, Fuente: FuenteJuego,
  AutoIA: AutoIAJuego, AutoEstacionado: AutoEstacionadoJuego, Persona: Civil,
};

/** The game's class for one of the demo's (BuenosAiresScene.townClasses), or the demo's own. */
function gameClassOf(EntityClass) {
  const demo = BuenosAiresScene.townClasses;
  for (const name of Object.keys(demo)) if (demo[name] === EntityClass) return GAME_CLASSES[name];
  return EntityClass;
}

/** Big Blast's layers, its fire's ring bigger: the flamethrower and whatever burns draw their glowing fire there too. */
const FIRE_PARTICLES = 16384;
function blastLayers() {
  const layers = bigBlastLayers(BLAST_PARTICLES);
  layers.blastFire = { ...layers.blastFire, maxParticlesPerThread: Math.max(layers.blastFire.maxParticlesPerThread, FIRE_PARTICLES) };
  return layers;
}

export class BuenosAiresGameScene extends BuenosAiresScene {
  static config = {
    ...BASE,
    // Shots, blood and the stains they leave. Particles: the fountain's water layer keeps its own.
    particle: { maxParticlesPerThread: 16384, decals: true, decalsTileSize: 256, decalsResolution: DECAL_RESOLUTION },
    bullet: { maxBullets: 512, maxImpactsPerFrame: 128 },
    // The dots over the heads (marcas.js): one an ally, one an officer, and the angry civilians'.
    decoration: { ...BASE.decoration, maxDecorations: BASE.decoration.maxDecorations + MAX_ALLIES + MAX_OFFICERS + 1024 },
    // The police find their way round the houses (policia.js): cells small enough to leave the sidewalks open.
    navigation: { ...BASE.navigation, cellSize: NAV_CELL },
    // particleLights: the fire's particles light the floor round them (flamas.js, armas.js flamethrower).
    lighting: { ...BASE.lighting, maxFlashes: 16, particleLights: true },
    // Big Blast's fire, smoke and clods, for the rockets and the grenades.
    // and the gore of the people a blast tears apart (LPC Blast's), sorted with the entities.
    layers: { ...BASE.layers, ...blastLayers(), ...goreLayers({ zIndex: 3.3, maxParticlesPerThread: GORE_PARTICLES }) },
  };

  static assets = {
    ...BuenosAiresScene.assets,
    spritesheets: SHEETS,
    textures: {
      ...(BuenosAiresScene.assets.textures || {}),
      blood: '/demos/img/blood.png',
      money: '/demos/img/drops/money.png',
      square: '/demos/img/10_10_square.png',
      smoke: '/demos/img/smoke.png',
      ...GUN_TEXTURES,
      ...bigBlastTextures,
    },
    LpcCharacters: {
      ...CIVILIAN_ASSETS,
      ...POLICE_ASSETS,
      ...ARMED_LPC,
      ...ALLY_LPC,
      [PLAYER_CHARACTER]: { url: `/demos/img/lpc/${PLAYER_FILE}.lpc`, excludedActions: allActionsBut(PLAYER_ACTIONS) },
    },
  };

  /** The barrio is spawned as these (BuenosAiresScene's spawns read them). */
  static townClasses = GAME_CLASSES;

  /** No officers on foot from the start: the police come by the player's stars (policia.js). */
  static officersOnFoot = 0;

  // The demo's pools as the game's classes, and the player.
  static entities = [
    ...BuenosAiresScene.entities.map(([EntityClass, count]) => [gameClassOf(EntityClass), count]),
    [Jugador, 2],
    [AutoJugador, PLAYER_CARS],
    [Cohete, 16],
    [Granada, 16],
    [Molotov, 16],
    [Fuego, 24],
    // Drawn flames (flamas.js): on the floor, on people and cars that burn.
    [Flama, 160],
    // People on fire (quemados.js): a fire each.
    [Llamas, 48],
    // Money the dead leave (plata.js), and their guns (armasTiradas.js).
    [Plata, 160],
    [ArmaTirada, 64],
    // People a blast throws through the air (vuelos.js): a flight each.
    [Vuelo, 64],
    // The garage and the missions (misiones.js), and their lights.
    [Central, 1],
    [Marcador, 4],
    [AutoQuemado, 64],
    // The police (policia.js): the station that runs them, officers on foot, patrol cars.
    [Comisaria, 1],
    [Policia, MAX_OFFICERS],
    [Patrullero, MAX_PATROLS],
    [BalizaJuego, 2 * MAX_PATROLS + 4],
    // The crowd round the camera (poblacion.js).
    [Poblacion, 1],
    // What stands in front of the player stops hiding it (transparencia.js).
    [Transparencia, 1],
    // The allies hired in the shop (aliados.js, tienda.js).
    [Aliado, MAX_ALLIES],
  ];

  zoomTarget = START_ZOOM;
  /** blockHouses(): how many houses the last frame saw, and whether they block the grid yet. */
  housesSeen = 0;
  housesBlocked = false;
  help = null;
  /** The HUD (hud.js), null until create(); and when it next reads the game's state. */
  hud = null;
  nextHud = 0;
  /** The shop (tienda.js), null until create(). */
  tienda = null;
  /** The minimap (minimapa.js), null until create(); drawn once the houses block the grid. */
  minimap = null;
  /** The page's own keydown listener for Shift+S (shiftS), null until create(). */
  shiftKeys = null;

  /**
   * The player in the street nearest where the barrio starts the camera (meta.js's inicio, or ?focus=x,y): in the
   * street, not on a sidewalk, where a house's roof (drawn up the screen from its walls) could hide it.
   */
  spawnPlayer() {
    const startX = this.focusX;
    const startY = this.focusY;
    let x = startX;
    let y = startY;
    search: for (let ring = 0; ring < 60; ring++) {
      const radius = ring * 8;
      const steps = Math.max(1, ring * 6);
      for (let step = 0; step < steps; step++) {
        const angle = (step / steps) * Math.PI * 2;
        const px = startX + Math.cos(angle) * radius;
        const py = startY + Math.sin(angle) * radius * META.SYN;
        NavGrid.requestVectorFromStaticFlowfield('calles', px, py, _way);
        if (_way.x !== 0 || _way.y !== 0) {
          x = px;
          y = py;
          break search;
        }
      }
    }
    this.focusX = x;
    this.focusY = y;
    // The station first: the player's home and state are in it.
    Comisaria.spawn({ x, y });
    Central.spawn({ x, y });
    Poblacion.spawn({ x, y });
    Transparencia.spawn({ x, y });
    Jugador.spawn({ x, y });
  }

  /** The barrio (the base scene's create), then the player and the game's camera, HUD and panels. */
  async create() {
    await super.create();
    // The player's entities move the camera (Camera.followEntity, from the player's first drawn frame); the demo's free
    // camera and its drag are off.
    Camera.setFree(false);
    Camera.setZoom(this.zoomTarget);
    this.spawnPlayer();
    // The demo's panel stays (H shows it), hidden from the start.
    this.panel?.toggle();
    this.showHelp();
    if (typeof document !== 'undefined') {
      this.hud = new Hud();
      this.tienda = new Tienda();
      this.minimap = new Minimapa();
      this.ajustes = new PanelAjustes();
    }
    this.letShiftSThrough();
  }

  update(dtRatio = 1) {
    super.update(dtRatio);
    this.blockHouses();
    const now = performance.now();
    if (this.hud && now >= this.nextHud) {
      this.nextHud = now + 100;
      this.hud.update();
      this.tienda?.update();
      this.ajustes?.update();
      if (this.minimap) {
        if (!this.minimap.base && this.housesBlocked) this.minimap.build();
        this.minimap.update();
      }
    }
  }

  /**
   * Once the houses are all up (as many as the frame before), they block the navigation grid's cells they touch: the
   * police's flowfields go round them (policia.js). Once.
   */
  blockHouses() {
    if (this.housesBlocked) return;
    const count = CasaJuego.getAllActive().length;
    if (count > 0 && count === this.housesSeen) {
      NavGrid.updateNavGrid([...CasaJuego.getAllActive()]);
      this.housesBlocked = true;
    }
    this.housesSeen = count;
  }

  /**
   * Shift runs, and S walks down: with the engine's debug UI on (the demo page's default), GameEngine keeps Shift+S from
   * the scene (one of the keys it saves for its own Shift shortcuts), so running down would stop. This passes that one
   * press on; its key-up reaches the scene as usual.
   */
  letShiftSThrough() {
    if (typeof window === 'undefined') return;
    this.shiftKeys = (event) => {
      if (event.shiftKey && !event.repeat && event.key?.toLowerCase() === 's') this.onKeyDown('s');
    };
    window.addEventListener('keydown', this.shiftKeys);
  }

  /** The demo's keys that do not fight the game's: Space (the clock), C and P (cars and people stopped), Z and X are the game's or off. */
  readKeys() {
    const keys = WEED.Keyboard;
    if (keys.isPressed('j')) this.jumpHour();
    if (keys.isPressed('n')) this.toggleNight();
    if (keys.isPressed('h')) this.panel.toggle();
    if (keys.isPressed('p')) this.ajustes?.toggle();
  }

  /** No drag: the mouse aims. The wheel zooms. */
  dragCamera() {
    const wheel = Mouse.wheel;
    if (wheel !== 0) {
      Camera.targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Camera.targetZoom * Math.exp(-wheel * 0.0015)));
      Mouse.wheel = 0;
    }
  }

  showHelp() {
    if (typeof document === 'undefined') return;
    const help = document.createElement('div');
    help.textContent = HELP;
    Object.assign(help.style, {
      position: 'fixed', left: '50%', bottom: '12px', transform: 'translateX(-50%)', padding: '6px 12px',
      font: '13px system-ui, sans-serif', color: '#fff', background: 'rgba(0,0,0,0.55)', borderRadius: '6px',
      pointerEvents: 'none', zIndex: 10, whiteSpace: 'nowrap',
    });
    document.body.appendChild(help);
    this.help = help;
  }

  async destroy() {
    this.help?.remove();
    this.help = null;
    this.hud?.remove();
    this.hud = null;
    this.tienda?.remove();
    this.tienda = null;
    this.minimap?.remove();
    this.minimap = null;
    this.ajustes?.remove();
    this.ajustes = null;
    if (this.shiftKeys) window.removeEventListener('keydown', this.shiftKeys);
    this.shiftKeys = null;
    await super.destroy();
  }
}
