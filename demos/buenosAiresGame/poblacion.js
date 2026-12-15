// The barrio's crowd round the camera (Poblacion, one entity): every POPULATION_EVERY frames it sends home the people,
// the driving cars and the wrecks farther than FAR_PX from the middle of the view (out of view, left behind), and
// brings new people and cars in just out of view, so that wherever the player goes the streets look as busy as where
// it started, while the rest of the barrio costs nothing.
//
// How busy: as busy as the first look found it (the people and the driving cars within FAR_PX of the view's middle when
// the game starts), or ?gente= and ?autos= (people and driving cars within FAR_PX). People come onto the sidewalks
// (the `veredas` flowfield), cars onto a lane (`calles`), facing the lane's way, apart from any other car.

import { AutoState, PersonaState, param } from '../buenosAiresScene/town.js';
import { CAR_MODELS } from '../buenosAiresScene/carModels.js';
import { Civil, CivilState } from './civil.js';
import { AutoIAJuego } from './targets.js';
import { AutoQuemado } from './danos.js';
import { playerIndex } from './busqueda.js';

const { Camera, Component, GameObject, Grid, NavGrid, Transform, rng } = WEED;

/** The crowd is looked after this often (frames). */
export const POPULATION_EVERY = 30;
/** What is this far from the view's middle (px) is gone. */
export const FAR_PX = 2000;
/** New ones come in at least this far past the view's edge (px). */
const IN_MARGIN = 80;
/** At most this many people and cars come in a look (the rest the next one). */
const PEOPLE_A_LOOK = 40;
const CARS_A_LOOK = 4;
/** A new car keeps this far from any other car (px). */
const CAR_ROOM = 46;
/** The fewest it keeps (the first look may find a quiet corner). */
const LEAST_PEOPLE = 80;
const LEAST_CARS = 12;
const ASKED_PEOPLE = param('gente', 0);
const ASKED_CARS = param('autos', 0);

/** The sheets a new car may be, each as often as the barrio's models say (weight), with its model's drive. */
const CAR_CHOICES = [];
let CAR_WEIGHTS = 0;
for (const model of Object.values(CAR_MODELS)) {
  for (const sheet of model.sheets) {
    const weight = model.weight / model.sheets.length;
    CAR_CHOICES.push({ sheet, driveForce: model.driveForce || 340, weight });
    CAR_WEIGHTS += weight;
  }
}
function pickCar() {
  let left = rng() * CAR_WEIGHTS;
  for (const choice of CAR_CHOICES) {
    left -= choice.weight;
    if (left <= 0) return choice;
  }
  return CAR_CHOICES[CAR_CHOICES.length - 1];
}

/** How many people and cars to keep round the view (0 until the first look). */
export class PoblacionState extends Component {
  static ARRAY_SCHEMA = {
    people: Uint16Array,
    cars: Uint16Array,
  };
}

const _way = { x: 0, y: 0 };

export class Poblacion extends GameObject {
  static components = [PoblacionState];
  static tickInterval = POPULATION_EVERY;

  onSpawned() {
    PoblacionState.people[this.index] = 0;
    PoblacionState.cars[this.index] = 0;
  }

  tick() {
    const index = this.index;
    // The view's middle (the player's place before the camera has one).
    let cx = (Camera.minX + Camera.maxX) * 0.5;
    let cy = (Camera.minY + Camera.maxY) * 0.5;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || (cx === 0 && cy === 0)) {
      const player = playerIndex();
      if (player < 0) return;
      cx = Transform.x[player];
      cy = Transform.y[player];
    }
    const farSq = FAR_PX * FAR_PX;
    const civilType = Civil.entityType;
    const carType = AutoIAJuego.entityType;
    const wreckType = AutoQuemado.entityType;
    const types = Transform.entityType;
    const active = Transform.active;
    let people = 0;
    let cars = 0;
    for (let i = 0; i < types.length; i++) {
      if (active[i] !== 1) continue;
      const type = types[i];
      if (type !== civilType && type !== carType && type !== wreckType) continue;
      const dx = Transform.x[i] - cx;
      const dy = Transform.y[i] - cy;
      if (dx * dx + dy * dy > farSq) {
        // A dying person ends its death first (its body is stamped then).
        if (type !== civilType || CivilState.dying[i] !== 1) GameObject.despawn(i);
        continue;
      }
      if (type === civilType) {
        if (PersonaState.person[i] === 1) people++;
      } else if (type === carType) {
        cars++;
      }
    }

    // The first look: as busy as here.
    if (PoblacionState.people[index] === 0) {
      PoblacionState.people[index] = ASKED_PEOPLE > 0 ? ASKED_PEOPLE : Math.max(LEAST_PEOPLE, people);
      PoblacionState.cars[index] = ASKED_CARS > 0 ? ASKED_CARS : Math.max(LEAST_CARS, cars);
      return;
    }
    const missingPeople = Math.min(PEOPLE_A_LOOK, PoblacionState.people[index] - people);
    const missingCars = Math.min(CARS_A_LOOK, PoblacionState.cars[index] - cars);
    for (let k = 0; k < missingPeople; k++) bringIn(cx, cy, false);
    for (let k = 0; k < missingCars; k++) bringIn(cx, cy, true);
  }
}

/** Whether (x, y) is in the view, grown by `margin` px. */
function inView(x, y, margin) {
  return x > Camera.minX - margin && x < Camera.maxX + margin && y > Camera.minY - margin && y < Camera.maxY + margin;
}

/**
 * One person on a sidewalk, or one car on a lane (facing its way, with room round it), between the view's edge and
 * FAR_PX of (cx, cy). False when the tries found no place.
 */
function bringIn(cx, cy, car) {
  for (let tries = 0; tries < 12; tries++) {
    const angle = rng() * Math.PI * 2;
    const reach = FAR_PX * Math.sqrt(0.08 + rng() * 0.9);
    const x = cx + Math.cos(angle) * reach;
    const y = cy + Math.sin(angle) * reach;
    if (inView(x, y, IN_MARGIN)) continue;
    NavGrid.requestVectorFromStaticFlowfield(car ? 'calles' : 'veredas', x, y, _way);
    if (_way.x === 0 && _way.y === 0) continue;
    if (!car) return !!Civil.spawn({ x, y });
    if (hasCarNear(x, y)) continue;
    const { sheet, driveForce } = pickCar();
    return !!AutoIAJuego.spawn({ x, y, rotation: Math.atan2(_way.y, _way.x), sheet, driveForce });
  }
  return false;
}

function hasCarNear(x, y) {
  const near = Grid.getEntitiesInRadius(x, y, CAR_ROOM);
  for (let k = 0; k < near.count; k++) if (AutoState.car[near.entities[k]] === 1) return true;
  return false;
}
