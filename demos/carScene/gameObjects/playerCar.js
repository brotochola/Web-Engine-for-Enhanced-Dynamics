// PlayerCar.js - Player-controlled car
// WASD/Arrows → forwardInput (-1|0|1) + turn [-1, 1]

import { Car } from './car.js';
import { CarComponent } from '../components/carComponent.js';

const { Keyboard, SpriteRenderer, RigidBody, Collider, CollisionListener, Camera, dot2 } = WEED;

const ZOOM_AT_MIN_SPEED = 1.0;
const ZOOM_AT_MAX_SPEED = 0.5;
const SPEED_FOR_MIN_ZOOM = 0;
const SPEED_FOR_MAX_ZOOM = 1200; // px/s
const LOOK_AHEAD_SEC = 0//0.33;
const CAMERA_FOLLOW_SMOOTH = 0.1;

export class PlayerCar extends Car {

    static components = [RigidBody, Collider, CollisionListener, SpriteRenderer, CarComponent];

    onSpawned(spawnConfig = {}) {
        super.onSpawned(spawnConfig);
        // The camera follows this car from its first drawn frame: one call, since a follow is a mode the engine keeps
        // and eases every drawn frame. The follow also eases the zoom toward Camera.targetZoom, which tick sets.
        Camera.followEntity(this.index, CAMERA_FOLLOW_SMOOTH, LOOK_AHEAD_SEC);
    }

    tick(dtRatio) {
        super.tick(dtRatio);
        this._handleInput();
        this._zoomOutWithSpeed();
    }

    /** The faster the car goes, the more of the road the view shows: a new zoom target, which the follow eases to. */
    _zoomOutWithSpeed() {
        const speed = RigidBody.speed[this.index];
        const speedT = Math.min(
            1,
            Math.max(0, (speed - SPEED_FOR_MIN_ZOOM) / (SPEED_FOR_MAX_ZOOM - SPEED_FOR_MIN_ZOOM))
        );
        Camera.targetZoom = ZOOM_AT_MIN_SPEED + speedT * (ZOOM_AT_MAX_SPEED - ZOOM_AT_MIN_SPEED);
    }

    /** W/S → forwardInput; A/D → turn */
    _handleInput() {
        const forward = Keyboard.w || Keyboard.arrowup;
        const reverse = Keyboard.s || Keyboard.arrowdown;

        let forwardInput = 0;
        if (forward && !reverse) forwardInput = 1;
        else if (reverse && !forward) forwardInput = -1;

        let turnInput = 0;
        if (Keyboard.d || Keyboard.arrowright) turnInput += 1;
        if (Keyboard.a || Keyboard.arrowleft) turnInput -= 1;

        if (forwardInput !== 0 || turnInput !== 0) {
            this.applyForces(forwardInput, turnInput);
        }
    }

    _getForwardSpeed() {
        return dot2(RigidBody.vx[this.index], RigidBody.vy[this.index], this.forwardX, this.forwardY);
    }
}
