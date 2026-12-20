// AICar.js - AI-controlled car that follows a static flowfield (or the player as fallback)

import { Car } from './car.js';
import { PlayerCar } from './playerCar.js';
import { CarComponent } from '../components/carComponent.js';

const { SpriteRenderer, RigidBody, Collider, CollisionListener, NavGrid, dot2 } = WEED;

/** The flowfield's direction, filled by NavGrid.sampleStaticFlowfield: [0] x, [1] y. */
const _nav = new Float64Array(2);

export class AICar extends Car {

    static components = [RigidBody, Collider, CollisionListener, SpriteRenderer, CarComponent];

    static aiTurnStrength = 0.8;
    static aiForwardStrength = 0.9;
    static aiForwardAlignmentThreshold = 0.15;
    static aiBrakeForwardSpeedThreshold = 60; // px/s
    static flowfieldName = 'roads';

    /**
     * The field's handle, not its name every tick. A handle is this thread's: each logic worker's copy of the car asks
     * for it when it is made (a plain field set in onSpawned would be the spawning worker's alone).
     */
    flowfield = NavGrid.getStaticFlowfieldHandle(this.constructor.flowfieldName);

    tick(dtRatio) {
        super.tick(dtRatio);

        NavGrid.sampleStaticFlowfield(this.flowfield, this.x, this.y, _nav);
        let wayX = _nav[0];
        let wayY = _nav[1];

        if (wayX === 0 && wayY === 0) {
            const player = PlayerCar.getFirstActiveInstance();
            if (player) {
                wayX = player.x - this.x;
                wayY = player.y - this.y;
            }
        }

        const lenSq = wayX * wayX + wayY * wayY;
        if (lenSq < 0.01) return;

        const inv = 1 / Math.sqrt(lenSq);
        const nx = wayX * inv;
        const ny = wayY * inv;
        const fx = this.forwardX;
        const fy = this.forwardY;
        // cross/dot vs Transform.rotC/S facing — no atan2(nav) / cos(angleDiff)
        const cross = fx * ny - fy * nx;
        const alignment = fx * nx + fy * ny;
        // cross ≈ sinθ for unit vectors; k=2 matches prior atan2 gain + clamp
        const turnInput = Math.max(-1, Math.min(1, cross * 2)) * this.constructor.aiTurnStrength;

        const i = this.index;
        const forwardSpeed = dot2(
            RigidBody.vx[i],
            RigidBody.vy[i],
            fx,
            fy
        );

        let forwardInput = 0;
        if (alignment > this.constructor.aiForwardAlignmentThreshold) {
            forwardInput = this.constructor.aiForwardStrength;
        } else if (forwardSpeed > this.constructor.aiBrakeForwardSpeedThreshold) {
            forwardInput = 0; // coast while turning; linearDamping bleeds speed
        }

        this.applyForces(forwardInput, turnInput);
    }
}
