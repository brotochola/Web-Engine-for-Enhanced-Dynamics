// The barrio's crowd round the camera (Poblacion, one entity): every POPULATION_EVERY frames it sends home the people,
// the driving cars and the wrecks farther than FAR_PX from the middle of the view (out of view, left behind), and
// brings new people and cars in just out of view, so that wherever the player goes the streets look as busy as where
// it started, while the rest of the barrio costs nothing.
//
// How busy: ON_SCREEN people in the view at zoom 1 or closer (facu, 2026-12-15: "al menos 200 en pantalla"), as dense
// farther out (zoomed out to half, four times as many), and as dense in a ring PEOPLE_RING px round the view, where
// they come in; people past PEOPLE_FAR px out of view are sent home. ?gente= sets the people in view. Driving cars: as
// many as the first look found within FAR_PX of the view's middle (?autos=). People come onto the sidewalks (the
// `veredas` flowfield), cars onto a lane (`calles`), facing the lane's way, apart from any other car.

import { AutoState, PersonaState, param } from '../buenosAiresScene/town.js';
import { CAR_MODELS } from '../buenosAiresScene/carModels.js';
import { Civil, CivilState } from './civil.js';
import { AutoIAJuego } from './targets.js';
import { AutoQuemado } from './danos.js';
import { playerIndex } from './busqueda.js';

const { Camera, Component, GameObject, Grid, NavGrid, Transform, rng } = WEED;
/** Ids out of Grid.overlapCircle (nothing allocated a call). */
const CAR_NEAR = new Int32Array(1024);

/** The crowd is looked after this often (frames). */
export const POPULATION_EVERY = 30;
/** What is this far from the view's middle (px) is gone. */
export const FAR_PX = 2000;
/** New ones come in at least this far past the view's edge (px). */
const IN_MARGIN = 80;
/** At most this many people and cars come in a look (the rest the next one). */
const PEOPLE_A_LOOK = 120;
/** People in view at zoom 1 or closer; at most this many round the view in all. */
export const ON_SCREEN = 200;
const MOST_PEOPLE = 1600;
/** The ring round the view the people come into (px), and how far out of view they are sent home (px). */
const PEOPLE_RING = 320;
const PEOPLE_FAR = 900;
const CARS_A_LOOK = 4;
/** A new car keeps this far from any other car (px). */
const CAR_ROOM = 46;
/** The fewest cars it keeps (the first look may find a quiet corner). */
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

/** How many people and cars to keep round the view (0 until the first look); 1 once the crowd was full the first time. */
export class PoblacionState extends Component {
  static ARRAY_SCHEMA = {
    people: Uint16Array,
    cars: Uint16Array,
    filled: Uint8Array,
  };
}

const _way = { x: 0, y: 0 };

export class Poblacion extends GameObject {
  static components = [PoblacionState];
  static tickInterval = POPULATION_EVERY;

  onSpawned() {
    PoblacionState.people[this.index] = 0;
    PoblacionState.cars[this.index] = 0;
    PoblacionState.filled[this.index] = 0;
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
    const minX = Camera.minX;
    const maxX = Camera.maxX;
    const minY = Camera.minY;
    const maxY = Camera.maxY;
    const viewKnown = Number.isFinite(minX) && maxX > minX && maxY > minY;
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
      const x = Transform.x[i];
      const y = Transform.y[i];
      if (type === civilType) {
        // A person: sent home far out of view (a dying or burning one ends first), counted in the view's ring.
        const out = viewKnown
          ? x < minX - PEOPLE_FAR || x > maxX + PEOPLE_FAR || y < minY - PEOPLE_FAR || y > maxY + PEOPLE_FAR
          : (x - cx) * (x - cx) + (y - cy) * (y - cy) > farSq;
        if (out) {
          if (CivilState.dying[i] !== 1 && CivilState.burning[i] !== 1 && CivilState.keep[i] !== 1) GameObject.despawn(i);
          continue;
        }
        if (PersonaState.person[i] === 1 && inView(x, y, PEOPLE_RING)) people++;
        continue;
      }
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > farSq) {
        GameObject.despawn(i);
        continue;
      }
      if (type === carType) {
        cars++;
      }
    }

    // The first look: the cars as busy as here. Until the crowd is full the first time, people come into the view too.
    if (PoblacionState.cars[index] === 0) PoblacionState.cars[index] = ASKED_CARS > 0 ? ASKED_CARS : Math.max(LEAST_CARS, cars);
    const wanted = viewKnown ? peopleWanted(maxX - minX, maxY - minY) : 0;
    PoblacionState.people[index] = wanted;
    const first = PoblacionState.filled[index] === 0;
    if (first && wanted > 0 && people >= wanted * 0.8) PoblacionState.filled[index] = 1;
    const missingPeople = Math.min(first ? PEOPLE_A_LOOK * 2 : PEOPLE_A_LOOK, wanted - people);
    const missingCars = Math.min(CARS_A_LOOK, PoblacionState.cars[index] - cars);
    for (let k = 0; k < missingPeople; k++) bringPersonIn(first);
    for (let k = 0; k < missingCars; k++) bringIn(cx, cy, true);
  }
}

/**
 * The people to keep in the view (w by h px) and its ring: ON_SCREEN in view at zoom 1 or closer (?gente=), as dense
 * farther out, at most MOST_PEOPLE.
 */
export function peopleWanted(w, h, cameraZoom = Camera.zoom) {
  const zoom = cameraZoom > 0 ? cameraZoom : 1;
  const inView = (ASKED_PEOPLE > 0 ? ASKED_PEOPLE : ON_SCREEN) * Math.max(1, 1 / (zoom * zoom));
  const withRing = inView * ((w + PEOPLE_RING * 2) * (h + PEOPLE_RING * 2)) / (w * h);
  return Math.min(MOST_PEOPLE, Math.round(withRing));
}

/** One person on a sidewalk in the ring round the view (in the view too when `anywhere`). False when no place was found. */
function bringPersonIn(anywhere) {
  const minX = Camera.minX - PEOPLE_RING;
  const minY = Camera.minY - PEOPLE_RING;
  const w = Camera.maxX - Camera.minX + PEOPLE_RING * 2;
  const h = Camera.maxY - Camera.minY + PEOPLE_RING * 2;
  for (let tries = 0; tries < 12; tries++) {
    const x = minX + rng() * w;
    const y = minY + rng() * h;
    if (!anywhere && inView(x, y, IN_MARGIN)) continue;
    NavGrid.requestVectorFromStaticFlowfield('veredas', x, y, _way);
    if (_way.x === 0 && _way.y === 0) continue;
    return !!Civil.spawn({ x, y });
  }
  return false;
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
  const nearCount = Math.min(CAR_NEAR.length, Grid.overlapCircle(x, y, CAR_ROOM, CAR_NEAR));
  const near = CAR_NEAR;
  for (let k = 0; k < nearCount; k++) if (AutoState.car[near[k]] === 1) return true;
  return false;
}
