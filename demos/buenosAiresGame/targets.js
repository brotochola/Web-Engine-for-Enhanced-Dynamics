// What a bullet hits in the barrio, and what flies off it: the Buenos Aires demo's classes (townObjects.js, cars.js) with
// an onGotShot each. The scene spawns the barrio as these (BuenosAiresScene.townClasses); the demo itself has none.
//
//   a house     plaster, sometimes brick, and dust
//   a car       sparks, glass and a flash
//   a tree      wood chips and leaves
//   a traffic light   sparks and a flash
//   the rest (a lamp, a bin, a bench, the fountain)   grey bits and a few sparks

import { Casa, Arbol, Prop, Semaforo, Fuente } from '../buenosAiresScene/townObjects.js';
import { AutoIA, AutoEstacionado } from '../buenosAiresScene/cars.js';
import { hitWall, hitCar, hitTree, hitMetal, hitThing } from './effects.js';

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

export class AutoIAJuego extends AutoIA {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
  }
}

export class AutoEstacionadoJuego extends AutoEstacionado {
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
  }
}
