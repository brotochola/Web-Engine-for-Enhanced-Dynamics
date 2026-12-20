// CarPart.js - Invisible physics body for car simulation
// Two CarParts (front and back) are connected by a constraint to form a car
// This is a physics-only entity with no visual representation


const { GameObject, RigidBody, Collider, CollisionListener, Transform, ParticleEmitter, rng } = WEED;

// A crash's particles: presets, compiled once, so an emit passes only what varies (where, how many, and through a with*
// chain its launch height speed, its speed or its flip) and makes no garbage.
/** Sparks, every way. Their speed is in part radii a second: the emit scales it by the part's radius. */
const CRASH_SPARKS = ParticleEmitter.define({
    angleXY: { min: 0, max: Math.PI * 2 },
    speed: { min: 9, max: 21 },
    rotation: { min: 0, max: Math.PI * 2 },
    gravity: 2160,
    lifespan: { min: 200, max: 1200 },
    scale: { min: 0.3, max: 0.66 },
    texture: '_whiteCircle',
    tint: { min: 0xffff00, max: 0xffbb00 },
    alpha: { min: 0.8, max: 1 },
    stayOnTheFloor: false,
    despawnOnGroundContact: true,
});
/** Smoke, drifting slowly along +x. */
const CRASH_SMOKE = ParticleEmitter.define({
    angleXY: 0,
    speed: { min: 12, max: 72 },
    gravity: 0,
    rotation: { min: 0, max: Math.PI * 2 },
    lifespan: { min: 300, max: 1800 },
    scale: { min: 0.4, max: 1.5 },
    texture: 'smoke',
    tint: { min: 0x999999, max: 0xbbbbbb },
    alpha: { from: { min: 0.05, max: 0.1 }, to: 0 },
});

export class CarPart extends GameObject {
    static deriveSpeed = true;

    // No SpriteRenderer - this is an invisible physics body
    static components = [RigidBody, Collider, CollisionListener];

    onSpawned(spawnConfig = {}) {
        const radius = spawnConfig.radius || 15;

        // Configure collider
        this.collider.radius = radius;
        this.collider.isTrigger = 0; // Physical collision

        // Cap in px/s — soft-body constraints not on Box2D yet; without cap parts fly apart
        this.rigidBody.linearDamping = 0.05;  // a bit more coast drag until joints land

        // Ensure physics are active and awake
        this.rigidBody.sleeping = 0;
        this.rigidBody.static = 0;  // Not static - can move
        this.setFixedRotation(1);
    }

    onDespawned() {
        // Cleanup handled by Car parent
    }
    onCollisionEnter(otherEntityIndex) {
        // Emit sparks at collision point (midpoint between this part and other)
        const hitX = (this.x + Transform.x[otherEntityIndex]) / 2;
        const hitY = (this.y + Transform.y[otherEntityIndex]) / 2;
        const radius = this.collider.radius;
        const speed = RigidBody.speed[this.index];

        // Relative speed in px/s — scale spark count (was frame-vel sum)
        const relSpeed =
            Math.abs(RigidBody.vx[otherEntityIndex] - RigidBody.vx[this.index]) +
            Math.abs(RigidBody.vy[otherEntityIndex] - RigidBody.vy[this.index]);
        const numSparks = Math.min(24, Math.max(1, Math.floor(relSpeed / 60)));

        if (speed > 180) { // px/s — was 3 frame units
            // Bigger parts throw their sparks further; each crash launches them at its own height speed.
            ParticleEmitter.withSpeedFactor(radius)
                .withVz(rng() * 240 + 120)
                .emitPreset(CRASH_SPARKS, hitX, hitY, rng() * radius, numSparks);
            ParticleEmitter.withVz(rng() * 90)
                .withFlip(rng() > 0.5, rng() > 0.5)
                .emitPreset(CRASH_SMOKE, hitX, hitY + rng() * 8, 5 + rng() * 10, numSparks);
        }
    }

    tick(dtRatio) {
        // When very slow, gentle drag to prevent endless sliding
        // const i = this.index;
        // const spd = RigidBody.speed[i];
        // if (spd < 25 && spd > 0.5) {
        //     RigidBody.ax[i] -= RigidBody.vx[i] * 0.06;
        //     RigidBody.ay[i] -= RigidBody.vy[i] * 0.06;
        // }
    }
}

