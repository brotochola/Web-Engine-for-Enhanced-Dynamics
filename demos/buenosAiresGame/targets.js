// What a bullet hits in the barrio, and what flies off it: the Buenos Aires demo's classes (townObjects.js, cars.js) with
// an onGotShot each. The scene spawns the barrio as these (BuenosAiresScene.townClasses); the demo itself has none.
//
//   a house     plaster, sometimes brick, and dust
//   a car       sparks, glass and a flash, and it loses health (danos.js)
//   a tree      wood chips and leaves
//   a traffic light   sparks and a flash
//   the rest (a lamp, a bin, a bench, the fountain)   grey bits and a few sparks

import { Casa, Arbol, Prop, Semaforo, Fuente } from '../buenosAiresScene/townObjects.js';
import { AutoIA, AutoEstacionado } from '../buenosAiresScene/cars.js';
import { hitWall, hitCar, hitTree, hitMetal, hitThing, crashSparks } from './effects.js';
import { AutoState, PersonaState } from '../buenosAiresScene/town.js';
import { DanoState, BULLET_DAMAGE, carDamageTick, crashDamage, damageCar } from './danos.js';
import { fromPlayer, rammedByPlayer } from './vidaAuto.js';

const { RigidBody, Transform } = WEED;

export class CasaJuego extends Casa {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitWall(hitX, hitY, ownerId);
  }
}

export class ArbolJuego extends Arbol {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitTree(hitX, hitY, ownerId);
  }
}

export class PropJuego extends Prop {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitThing(hitX, hitY, ownerId);
  }
}

export class SemaforoJuego extends Semaforo {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitMetal(hitX, hitY, ownerId);
  }
}

export class FuenteJuego extends Fuente {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitThing(hitX, hitY, ownerId);
  }
}

// A barrio car that gets hurt (danos.js): bullets, crashes and blasts take its health; it smokes, burns and blows up.
// The two classes repeat the same few lines: an entity class is found on the workers by its name, so no unnamed class
// (a mixin's) may stand between them and the demo's.

/** The barrio's drivers go at this share of their old pace (facu, 2026-12-17: the cars went too fast). */
const TRAFFIC_PACE = 0.7;

function spawnHealthy(index, config) {
  DanoState.health[index] = config.health ?? 1;
  DanoState.burning[index] = 0;
  DanoState.byPlayer[index] = 0;
}

function hurtTick(entity, deltaTime) {
  if (Transform.active[entity.index]) carDamageTick(entity.index, (deltaTime || 16) * (entity.constructor.tickInterval || 1));
}

export class AutoIAJuego extends AutoIA {
  static components = [DanoState];

  onSpawned(config = {}) {
    super.onSpawned(config);
    spawnHealthy(this.index, config);
    AutoState.pace[this.index] *= TRAFFIC_PACE;
  }

  tick(dtRatio, deltaTime) {
    super.tick(dtRatio, deltaTime);
    hurtTick(this, deltaTime);
  }

  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
    damageCar(i, BULLET_DAMAGE, fromPlayer(ownerId));
  }

  /** A crash hurts it by how fast the two met. */
  onCollisionEnter(other) {
    super.onCollisionEnter(other);
    const dvx = RigidBody.vx[other] - RigidBody.vx[this.index];
    const dvy = RigidBody.vy[other] - RigidBody.vy[this.index];
    const speed = Math.sqrt(dvx * dvx + dvy * dvy);
    damageCar(this.index, crashDamage(speed), rammedByPlayer(other));
    if (PersonaState.person[other] !== 1) crashSparks(this.index, other, speed, AutoState.halfLength[this.index]);
  }
}

export class AutoEstacionadoJuego extends AutoEstacionado {
  static components = [DanoState];

  onSpawned(config = {}) {
    super.onSpawned(config);
    spawnHealthy(this.index, config);
  }

  tick(dtRatio, deltaTime) {
    super.tick(dtRatio, deltaTime);
    hurtTick(this, deltaTime);
  }

  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
    damageCar(i, BULLET_DAMAGE, fromPlayer(ownerId));
  }
}
