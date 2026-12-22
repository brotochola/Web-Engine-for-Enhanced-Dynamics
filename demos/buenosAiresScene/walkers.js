// The barrio's people: the demos' standard LPC characters (civil1 to civil7, with their height maps), drawn from four
// sides by DirectionalSprite, and a few police officers on foot (the Buenos Aires police of demos/img/lpc), each with a
// Box2D body. They walk the Editor de Barrios' static flowfields (eight towards places, one round the blocks), wait at
// the kerb when a car comes, step out of the way of moving cars and keep apart from each other: the game's Persona,
// readable.

import { META, OFF, isOff, AutoState, PersonaState } from './town.js';
import { metresPerWorldPx } from './traffic.js';

const { GameObject, RigidBody, Collider, DirectionalSprite, LpcAnimComponent, ShadowCaster, NavGrid, Transform, rng } = WEED;

/** The standard LPC sheets (one layout: demos/img/civil1.json): everyday people, no riot police. */
export const PEOPLE_SHEETS = ['civil1', 'civil2', 'civil3', 'civil4', 'civil5', 'civil6', 'civil7'];

/** The officers on foot: the Buenos Aires police presets of demos/img/lpc (.lpc characters), today's and the classic. */
export const OFFICER_CHARACTERS = ['police-man', 'police-woman', 'police-classic-man', 'police-classic-woman'];
/** What an officer plays: it walks and it stands. */
export const OFFICER_ACTIONS = ['idle', 'walk'];
/** How fast an officer's walk plays for a px/s of its speed (the game's civilians'), and the fastest. */
const OFFICER_WALK_RATE = 1 / 30;
const OFFICER_WALK_RATE_MOST = 2.2;

/** The LPC animations nobody here plays (people walk and stand): left out of the atlas. */
const LPC_DIRECTIONS = ['up', 'left', 'down', 'right'];
export const LPC_UNUSED = ['spellcast', 'thrust', 'slash', 'shoot', 'jump', 'sit', 'emote', 'run', 'combat', '1h_slash', '1h_halfslash']
  .flatMap((animation) => LPC_DIRECTIONS.map((direction) => `${animation}_${direction}`))
  .concat(['hurt', 'climb']);

/** The fields people follow: the editor's destinations, and "veredas", round the block on the sidewalks. */
export const WALK_FIELDS = Array.from({ length: META.peatones | 0 }, (_, n) => `peaton${n}`).concat(['veredas']);

/** An LPC frame's feet are on its row 62 of 64. */
const FEET_ANCHOR_Y = 62 / 64;
/** A person's collider radius, px (the cars read the same number). */
export const PERSON_RADIUS = 4.5;
/** A car faster than this (px/s) is one a person waits for. */
const MOVING_CAR_SPEED = 20;
/** How far a person sees its neighbours, px (Collider.visualRange: the game's 52, about 3 m across). */
const PERSON_SIGHT_PX = 52;
/** A car further than this (px) is not one to wait for. */
const LOOK_FOR_CARS_PX = 160;
/** A person checks whether its next 1.2 m (on the floor) are street. */
const KERB_LOOKAHEAD_M = 1.2;

/** The flowfields' directions, filled by NavGrid.sampleStaticFlowfield: [0] x, [1] y. */
const _way = new Float64Array(2);
const _street = new Float64Array(2);

/**
 * A person of the barrio, whatever it looks like: how it walks, waits and keeps apart. Persona draws it with the
 * standard LPC sheets; a scene that draws people another way (demos/buenosAiresGame, .lpc characters) extends this with
 * its own dressUp, standingLook and walkingLook.
 */
export class Caminante extends GameObject {
  static deriveSpeed = true;
  static tickInterval = 2;
  static components = [RigidBody, Collider, ShadowCaster, PersonaState];

  /** What it plays now: 1 walk, 0 stand, -1 nothing yet (this thread's copy: setAnimation only when it changes). */
  animation = -1;

  // The flowfields by handle, not by name every tick. A handle is this thread's, and a person's tick moves between logic
  // workers, so each thread's copy of the person asks for its own: when it is made, and again when its field changes.
  /** The streets ('calles'), for the kerb. */
  streetsField = NavGrid.getStaticFlowfieldHandle('calles');
  /** Which of WALK_FIELDS walkField is (PersonaState.field when this thread last looked it up), -1 none yet. */
  walkFieldNumber = -1;
  walkField = -1;

  onSpawned() {
    this.dressUp();
    this.rigidBody.linearDamping = 3;
    this.setFixedRotation(1);
    this.collider.radius = PERSON_RADIUS;
    this.collider.visualRange = PERSON_SIGHT_PX;
    const state = this.personaState;
    state.person = 1;
    state.field = Math.floor(rng() * WALK_FIELDS.length);
    state.walking = 0;
    state.timer = rng() * 4;
    state.walkSpeed = 17 + rng() * 9;
    this.animation = -1;
  }

  /** Its look (Persona's: a sheet). */
  dressUp() {}

  onDespawned() {
    this.personaState.person = 0;
  }

  /**
   * Rest a while, walk a while along a field, pick another field: a person on an errand, then on another.
   *
   * Written for V8 (E-590: these ticks made 57 KB of garbage a frame a logic worker). A double passed to a method that
   * TurboFan did not inline is boxed, a heap number a person a call; TurboFan leaves out a call it saw rarely while it
   * compiled, and it compiles these early, when most people still rest. So each call that takes doubles sits in a method
   * that makes it every time it runs (walk, not rest; walkingLook, not animate), and the methods get the frame's
   * deltaTime as the engine passed it, not the seconds worked out of it.
   */
  tick(dtRatio, deltaTime) {
    if (isOff(OFF.PEOPLE)) this.standStill();
    else if (PersonaState.walking[this.index] === 0) this.rest(deltaTime);
    else this.walk(deltaTime);
    this.keepApart();
    this.animate();
  }

  /** A rest: when it is over, a walk of 15 to 60 s. */
  rest(deltaTime) {
    const index = this.index;
    PersonaState.timer[index] -= (deltaTime || 33) / 1000;
    if (PersonaState.timer[index] <= 0) {
      PersonaState.walking[index] = 1;
      PersonaState.timer[index] = 15 + rng() * 45;
    }
  }

  /** A walk along its field, until it gets there or tires of it: then a rest of 1 to 8 s, and another field. */
  walk(deltaTime) {
    const index = this.index;
    PersonaState.timer[index] -= (deltaTime || 33) / 1000;
    const field = PersonaState.field[index];
    if (field !== this.walkFieldNumber) {
      this.walkFieldNumber = field;
      this.walkField = NavGrid.getStaticFlowfieldHandle(WALK_FIELDS[field]);
    }
    NavGrid.sampleStaticFlowfield(this.walkField, this.x, this.y, _way);
    const arrived = _way[0] === 0 && _way[1] === 0;
    if (arrived || PersonaState.timer[index] <= 0) {
      // There, no way on, or tired of it: a rest, and then another field.
      PersonaState.walking[index] = 0;
      PersonaState.timer[index] = 1 + rng() * 7;
      PersonaState.field[index] = Math.floor(rng() * WALK_FIELDS.length);
      return;
    }
    const speed = this.waitsAtTheKerb() ? 0 : PersonaState.walkSpeed[index];
    this.addAcceleration((_way[0] * speed - RigidBody.vx[index]) * 6, (_way[1] * speed - RigidBody.vy[index]) * 6);
  }

  /**
   * Whether the next step is onto the street with a car coming: then it waits at the kerb. A car comes when it moves
   * towards the person, or is already over them (its length plus a margin), within LOOK_FOR_CARS_PX.
   */
  waitsAtTheKerb() {
    const reach = KERB_LOOKAHEAD_M / metresPerWorldPx(META, _way[0], _way[1]);
    NavGrid.sampleStaticFlowfield(this.streetsField, this.x + _way[0] * reach, this.y + _way[1] * reach, _street);
    if (_street[0] === 0 && _street[1] === 0) return false;
    for (let n = 0; n < this.neighborCount; n++) {
      const car = this.getNeighbor(n);
      if (AutoState.car[car] !== 1 || !Transform.active[car]) continue;
      const carVx = RigidBody.vx[car];
      const carVy = RigidBody.vy[car];
      if (carVx * carVx + carVy * carVy < MOVING_CAR_SPEED * MOVING_CAR_SPEED) continue;
      const dx = this.x - Transform.x[car];
      const dy = this.y - Transform.y[car];
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared > LOOK_FOR_CARS_PX * LOOK_FOR_CARS_PX) continue;
      const comesTowardsMe = dx * carVx + dy * carVy > 0;
      const over = AutoState.halfLength[car] + 2;
      if (comesTowardsMe || distanceSquared < over * over) return true;
    }
    return false;
  }

  /** The panel stopped the people: they slow to a stand. */
  standStill() {
    const index = this.index;
    this.addAcceleration(-RigidBody.vx[index] * 6, -RigidBody.vy[index] * 6);
  }

  /**
   * Keep 10 px from the other people and step out of the cars' way: a push away from each neighbour that is too close,
   * stronger the closer it is; a car pushes from further (its half length plus 22 px), and moving ones more.
   */
  keepApart() {
    let pushX = 0;
    let pushY = 0;
    for (let n = 0; n < this.neighborCount; n++) {
      const other = this.getNeighbor(n);
      if (!Transform.active[other]) continue;
      const dx = this.x - Transform.x[other];
      const dy = this.y - Transform.y[other];
      const distanceSquared = dx * dx + dy * dy;
      if (AutoState.car[other] === 1) {
        const reach = AutoState.halfLength[other] + 22;
        const reachSquared = reach * reach;
        if (distanceSquared < reachSquared && distanceSquared > 1) {
          const closeness = (reachSquared - distanceSquared) / reachSquared;
          const distance = Math.sqrt(distanceSquared);
          pushX += (dx / distance) * closeness * 3;
          pushY += (dy / distance) * closeness * 3;
        }
        continue;
      }
      if (distanceSquared < 100 && distanceSquared > 0.01) {
        const closeness = (100 - distanceSquared) / 100;
        const distance = Math.sqrt(distanceSquared);
        pushX += (dx / distance) * closeness;
        pushY += (dy / distance) * closeness;
      }
    }
    if (pushX || pushY) this.addAcceleration(pushX * 120, pushY * 120);
  }

  /** Walk or stand. */
  animate() {
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    if (vx * vx + vy * vy > 16) this.walkingLook();
    else if (this.animation !== 0) this.standingLook();
  }

  /** Its look standing. */
  standingLook() {}

  /** Its look walking, facing the way it goes. */
  walkingLook() {}
}

/** A person of the barrio drawn from the standard LPC sheets, from four sides by DirectionalSprite. */
export class Persona extends Caminante {
  static components = [DirectionalSprite];

  /** Its look: one of the standard LPC sheets, facing the camera. */
  dressUp() {
    this.setSpritesheet(PEOPLE_SHEETS[Math.floor(rng() * PEOPLE_SHEETS.length)]);
    // Facing the camera; it turns at the borders between its four sides, with no margin.
    this.directionalSprite.turnMargin = 0;
    this.directionalSprite.facing = Math.PI / 2;
    this.setAnimation('idle');
    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = FEET_ANCHOR_Y;
    // LPC characters are drawn wide: 6 % narrower than tall, and each a little taller or shorter.
    const size = 0.56 + rng() * 0.08;
    this.setScale(size * 0.94, size);
  }

  /** It stands: idle, slowly. */
  standingLook() {
    this.animation = 0;
    this.setAnimation('idle');
    this.setAnimationSpeed(0.03);
  }

  /**
   * The walk, as fast as it goes, facing the way it goes on the floor: the floor is drawn SYN as tall as it is wide, so a
   * screen px down is 1 / SYN px on the floor.
   */
  walkingLook() {
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    this.directionalSprite.facing = Math.atan2(vy / META.SYN, vx);
    if (this.animation !== 1) {
      this.animation = 1;
      this.setAnimation('walk');
    }
    this.setAnimationSpeed(Math.sqrt(vx * vx + vy * vy) * 0.0045);
  }
}

/** A police officer on foot: an .lpc character of the city's police, on the people's errands, a few among them. */
export class Agente extends Caminante {
  static components = [LpcAnimComponent];

  /** Its look: one of OFFICER_CHARACTERS, standing, facing the camera, a little taller or shorter than the next. */
  dressUp() {
    const index = this.index;
    LpcAnimComponent.setAsset(index, OFFICER_CHARACTERS[Math.floor(rng() * OFFICER_CHARACTERS.length)], 'idle');
    LpcAnimComponent.setFacingFrom(index, 'manual');
    LpcAnimComponent.setFacing(index, Math.PI / 2);
    ShadowCaster.setFootLength(index, 3);
    const size = 0.56 + rng() * 0.08;
    this.setScale(size, size);
  }

  /** It stands. */
  standingLook() {
    this.animation = 0;
    LpcAnimComponent.play(this.index, 'idle', true);
    LpcAnimComponent.setPlaybackRate(this.index, 1);
  }

  /** The walk, as fast as it goes, facing the way it goes on the floor (as Persona's). */
  walkingLook() {
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    LpcAnimComponent.setFacing(index, Math.atan2(vy / META.SYN, vx));
    if (this.animation !== 1) {
      this.animation = 1;
      LpcAnimComponent.play(index, 'walk', true);
    }
    LpcAnimComponent.setPlaybackRate(index, Math.min(OFFICER_WALK_RATE_MOST, Math.sqrt(vx * vx + vy * vy) * OFFICER_WALK_RATE));
  }
}
