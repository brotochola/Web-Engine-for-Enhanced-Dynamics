// predatorLpcScene.js – Predator's world (its map, houses, trees, lamps, barrels and day) with .lpc people (N-491).
//
// Civilians stroll and run; police hunt them with pistols. Whoever is shot falls with one of the .lpc deaths and stays
// on the floor as an entity, so its body keeps casting the short, lying shadow the .lpc frames give (their tilt), under
// the sun and under each lamp. Predator's own people are whole-frame sprites with no floor row: Predator stays as it is.
//
// Query parameters:
//   ?civilians=<n>   how many civilians (default 400)
//   ?police=<n>      how many police (default 16)
//   ?characters=<n>  how many of the 43 civilian characters the crowd draws from (default 12: a smaller atlas)
//   ?zoom=<z>        the camera's zoom (default 1.5)
//   ?footLength=<n>  the people's foot length for their standing shadow (default 3, as LPC Light Lab's)
//   Predator's own (?hour=, ?light3d=1, ...) work as there.
//
// The camera is free: drag or use the arrows to look around, the wheel to zoom.

import WEED from '/src/index.js';
import { PredatorScene } from '../predatorScene/predatorScene.js';
import { Civilian } from '../predatorScene/gameObjects/civilian.js';
import { MySoldier } from '../predatorScene/gameObjects/mySoldier.js';
import { Destination } from '../predatorScene/gameObjects/destination.js';
import {
  LpcCivilian, LpcPolice, lpcCharacterAssets, randomCivilianCharacter, randomPoliceCharacter,
} from './lpcPeople.js';

const { Camera } = WEED;

function numberParam(name, fallback) {
  const value = parseFloat(WEED.params?.get(name) ?? '');
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const CIVILIANS = Math.round(numberParam('civilians', 400));
const POLICE = Math.round(numberParam('police', 16));
const CHARACTERS = Math.min(43, Math.round(numberParam('characters', 12)));
const ZOOM = numberParam('zoom', 1.5);
/** Where the people start: a disc as big as the crowd needs, on the open sand north-west of the map's middle. */
const CROWD_RADIUS = Math.sqrt(CIVILIANS + POLICE) * 25;
const CROWD_OFFSET_X = -1100;
const CROWD_OFFSET_Y = -650;

/** Predator's assets without its baked atlas (which has no .lpc characters: this scene packs its own on load). */
const { bigAtlas: _predatorsBakedAtlas, ...PREDATOR_ASSETS } = PredatorScene.assets;

/** Predator's entities, its people and their rally point taken out. */
const PREDATOR_WORLD = PredatorScene.entities.filter(([EntityClass]) => ![Civilian, MySoldier, Destination].includes(EntityClass));

export class PredatorLpcScene extends PredatorScene {
  static assets = { ...PREDATOR_ASSETS, LpcCharacters: lpcCharacterAssets(CHARACTERS) };

  static entities = [...PREDATOR_WORLD, [LpcCivilian, CIVILIANS], [LpcPolice, POLICE]];

  create() {
    super.create();
    this.pinFreeCamera(this.config.worldWidth / 2 + CROWD_OFFSET_X, this.config.worldHeight / 2 + CROWD_OFFSET_Y);
    Camera.setZoom(ZOOM);
  }

  /** Predator's world, then the people around its middle. */
  async createNewGame() {
    this.spawnBarrels(this.numberOfBarrels);
    const map = this.spawnRocksTreesAndHouses();
    this.spawnLights(100);
    this.spawnTrash(100);
    this.spawnPeople();
    await map;
  }

  spawnPeople() {
    const middleX = this.config.worldWidth / 2 + CROWD_OFFSET_X;
    const middleY = this.config.worldHeight / 2 + CROWD_OFFSET_Y;
    const footLength = numberParam('footLength', 3);
    const placeAround = () => {
      const angle = this.rng() * 2 * Math.PI;
      const r = Math.sqrt(this.rng()) * CROWD_RADIUS;
      return { x: middleX + r * Math.cos(angle), y: middleY + r * Math.sin(angle) };
    };
    for (let k = 0; k < CIVILIANS; k++) {
      LpcCivilian.spawnIndex({ ...placeAround(), character: randomCivilianCharacter(CHARACTERS), footLength });
    }
    for (let k = 0; k < POLICE; k++) {
      LpcPolice.spawnIndex({ ...placeAround(), character: randomPoliceCharacter(), footLength });
    }
  }

  /** The camera stays free (Predator's follows its squad, which this scene has not). */
  update() {}

  _createFreeCamButton() {}
}
