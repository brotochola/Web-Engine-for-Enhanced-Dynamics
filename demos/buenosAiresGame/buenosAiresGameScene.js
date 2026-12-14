// Buenos Aires: el juego. Parque Chas as the Buenos Aires demo shows it (the same package, houses, trees, cars, traffic,
// people, light), and a player in it: an LPC character that walks with WASD and shoots where the mouse points; the
// people it shoots or runs over fall dead as a stain on the floor (decals, as in Predators). E next to any car gets in
// and drives it, as Car Scene's car drives; E again gets out. The first step of the plan in docs: nothing of the engine changes, everything here is the demo's.
//
//   jugador.js   the player on foot (Jugador) and at the wheel (AutoJugador), getting in and out
//   civil.js     the barrio's people (walkers.js's Persona), killed by a bullet
//   effects.js   the shot, its flash, the blood
//
// URL: what the Buenos Aires demo reads (?hour, ?people, ?resolution, ?backend=webgpu, ?focus=x,y: where the player
// starts, ...), and ?zoom (2.5 by default),
// ?decalResolution (0.5: the stains' pixels a world px; the barrio is 18 540 x 8 550 px, so 0.5 keeps about 160 MB of
// them, 0.25 about 40 MB).

import { BuenosAiresScene } from '../buenosAiresScene/buenosAiresScene.js';
import { META, param } from '../buenosAiresScene/town.js';
import { PEOPLE_SHEETS, LPC_UNUSED } from '../buenosAiresScene/walkers.js';
import { Persona } from '../buenosAiresScene/walkers.js';
import { Civil } from './civil.js';
import { Jugador, AutoJugador, PLAYER_SHEET } from './jugador.js';

const { Camera, Mouse, NavGrid, rng } = WEED;

const BASE = BuenosAiresScene.config;
/** The player's own cars: one it drives and the ones it left in the street. */
const PLAYER_CARS = 24;
const START_ZOOM = param('zoom', 2.5);
const DECAL_RESOLUTION = [0.125, 0.25, 0.5, 1].includes(param('decalResolution', 0.5)) ? param('decalResolution', 0.5) : 0.5;
/** The wheel zooms between these. */
const MIN_ZOOM = 0.8;
const MAX_ZOOM = 5;

/** The people's sheets keep `hurt` (a dead one's body, stamped on the floor); the player's also `shoot`. */
const KEEP_FOR_PEOPLE = new Set(['hurt']);
const PEOPLE_EXCLUDE = LPC_UNUSED.filter((name) => !KEEP_FOR_PEOPLE.has(name));
const PLAYER_EXCLUDE = PEOPLE_EXCLUDE.filter((name) => !name.startsWith('shoot_'));

const SHEETS = { ...BuenosAiresScene.assets.spritesheets };
for (const name of PEOPLE_SHEETS) SHEETS[name] = { ...SHEETS[name], excludeAnimations: PEOPLE_EXCLUDE };
SHEETS[PLAYER_SHEET] = {
  json: '/demos/img/civil1.json', png: '/demos/img/civil4.png', heightMap: '/demos/img/civil4_h.png', excludeAnimations: PLAYER_EXCLUDE,
};

/** How the game's help line reads. */
const HELP = 'WASD caminar · clic disparar · E subir o bajar de un auto · WASD o flechas manejar · Espacio freno de mano · rueda zoom';

const _way = { x: 0, y: 0 };

export class BuenosAiresGameScene extends BuenosAiresScene {
  static config = {
    ...BASE,
    // Shots, blood and the stains they leave. Particles: the fountain's water layer keeps its own.
    particle: { maxParticlesPerThread: 16384, decals: true, decalsTileSize: 256, decalsResolution: DECAL_RESOLUTION },
    bullet: { maxBullets: 512, maxImpactsPerFrame: 128 },
    lighting: { ...BASE.lighting, maxFlashes: 16 },
  };

  static assets = {
    ...BuenosAiresScene.assets,
    spritesheets: SHEETS,
    textures: { ...(BuenosAiresScene.assets.textures || {}), blood: '/demos/img/blood.png' },
  };

  // The demo's pools, the people as Civil, and the player.
  static entities = [
    ...BuenosAiresScene.entities.map(([EntityClass, count]) => [EntityClass === Persona ? Civil : EntityClass, count]),
    [Jugador, 2],
    [AutoJugador, PLAYER_CARS],
  ];

  zoomTarget = START_ZOOM;
  help = null;

  async preload() {
    await super.preload();
    this.spawnPlayer();
  }

  /** The people as Civil (the demo spawns Persona), at random points of the sidewalks. */
  spawnPeople() {
    const wanted = BuenosAiresScene.entities.find(([EntityClass]) => EntityClass === Persona)?.[1] - 16 || 0;
    for (let tries = 0; tries < wanted * 60 && this.people < wanted; tries++) {
      const x = rng() * META.WW;
      const y = rng() * META.WH;
      NavGrid.requestVectorFromStaticFlowfield('veredas', x, y, _way);
      if ((_way.x !== 0 || _way.y !== 0) && Civil.spawn({ x, y })) this.people++;
    }
  }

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
    Jugador.spawn({ x, y });
  }

  create() {
    super.create();
    // The player's entities move the camera (Camera.followEntity); the demo's free camera and its drag are off.
    Camera.setFree(false);
    Camera.setZoom(this.zoomTarget);
    Camera.targetZoom = this.zoomTarget;
    Camera.centerOn(this.focusX, this.focusY);
    // The demo's panel stays (H shows it), hidden from the start.
    this.panel?.toggle();
    this.showHelp();
  }

  /** The demo's keys that do not fight the game's: Space (the clock), C and P (cars and people stopped), Z and X are the game's or off. */
  readKeys() {
    const keys = WEED.Keyboard;
    if (keys.isPressed('j')) this.jumpHour();
    if (keys.isPressed('n')) this.toggleNight();
    if (keys.isPressed('h')) this.panel.toggle();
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
    await super.destroy();
  }
}
