import test from 'node:test';
import assert from 'node:assert/strict';

import '../../tests/helpers/registerWebRoot.mjs';

// E-538: Predator's emits and flashes come from presets (demos/predatorScene/effectPresets.js). Each game object's real
// method runs against its effect written out as a literal emit, with the call site's own random draws in their order,
// from the same seed: every particle must be drawn with the same numbers (its record, as the shaders read its call),
// every flash's light must come out the same, and the generator must stand at the same number after (the same draws).
// What a method does besides its effects (sounds, a kick to a body, an animation) is stubbed on both sides: none of it
// draws from the generator.

const { Transform } = await import('../../src/components/transform.js');
const { Collider } = await import('../../src/components/collider.js');
const { LightEmitter } = await import('../../src/components/lightEmitter.js');
const { FlashComponent } = await import('../../src/components/flashComponent.js');
const { RigidBody } = await import('../../src/components/rigidBody.js');
const { SpriteRenderer } = await import('../../src/components/spriteRenderer.js');
const { ParticleEmitter } = await import('../../src/core/particleEmitter.js');
const { GpuParticles } = await import('../../src/core/gpuParticles.js');
const { CLOCK_BYTES, Time } = await import('../../src/core/timeScale.js');
const { GPU_CALL, GPU_CALL_WORDS, GPU_RECORD_FLOATS, GPU_RING } = await import('../../src/util/gpuParticleLayout.js');
const { gpuParticleRecords } = await import('../../src/util/gpuParticleRecord.js');
const { Flash } = await import('../../src/core/flash.js');
const { GameObject } = await import('../../src/core/gameObject.js');
const { Layer } = await import('../../src/core/layer.js');
const { SpriteSheetRegistry } = await import('../../src/core/spriteSheetRegistry.js');
const { installAtlas } = await import('../../tests/helpers/atlas.mjs');
const { SoundManager } = await import('../../src/core/soundManager.js');
const { Ray } = await import('../../src/core/ray.js');
const { seededRandom, rng } = await import('../../src/util/utils.js');
const { FireComponent } = await import('../predatorScene/components/fireComponent.js');
const { LootableComponent } = await import('../predatorScene/components/lootableComponent.js');
const { PersonComponent } = await import('../predatorScene/components/personComponent.js');
const presets = await import('../predatorScene/effectPresets.js');
// Civilian first, as predatorScene.js loads it: person.js, its FSMs and its subclasses import each other (a cycle that
// throws when person.js is the first of them loaded).
await import('../predatorScene/gameObjects/civilian.js');
const { Person } = await import('../predatorScene/gameObjects/person.js');
const { PersonAnimationFSM } = await import('../predatorScene/fsm/personAnimationFsm.js');
const { Fire } = await import('../predatorScene/gameObjects/fire.js');
const { Explosion } = await import('../predatorScene/gameObjects/explosion.js');
const { Lootable } = await import('../predatorScene/gameObjects/lootable.js');
const { Barrel } = await import('../predatorScene/gameObjects/barrel.js');
const { Rock } = await import('../predatorScene/gameObjects/rock.js');
const { House } = await import('../predatorScene/gameObjects/house.js');
const { TallLight } = await import('../predatorScene/gameObjects/tallLight.js');
const { Tree } = await import('../predatorScene/gameObjects/tree.js');
const { Player } = await import('../predatorScene/gameObjects/player.js');

/** The logic worker's: this thread emits as the one that runs the game objects. */
const WRITER_SLOT = 1;
/** Entities 0..15 are the game's (shooters, fires, barrels); 16..31 are flashes. */
const ENTITIES = 32;
const FLASH_START = 16;
const LIGHT_COLUMNS = Object.keys(LightEmitter.ARRAY_SCHEMA);
const FLASH_COLUMNS = Object.keys(FlashComponent.ARRAY_SCHEMA);

let nextFlash = FLASH_START;
const saved = [];
function stub(owner, key, value) {
  saved.push([owner, key, owner[key]]);
  owner[key] = value;
}

function setup() {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  GpuParticles.initializeFromConfig({ particle: { maxParticlesPerThread: 8192 }, renderer: { ySort: true } }, 1);
  GpuParticles.writerSlot = WRITER_SLOT;
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  SpriteSheetRegistry.clearForSceneUnload();
  installAtlas({
    animations: { _whiteCircle: 1, blood: 1, square: 1, smoke: 1, muzzle1: 1, muzzle2: 1, muzzle3: 1 },
  });
  for (const C of [Transform, Collider, LightEmitter, FlashComponent, FireComponent, LootableComponent, PersonComponent]) {
    C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(ENTITIES)), ENTITIES);
  }
  Transform.x = new Float32Array(ENTITIES);
  Transform.y = new Float32Array(ENTITIES);
  for (let i = 0; i < FLASH_START; i++) {
    Transform.x[i] = 300 + i * 41.5;
    Transform.y[i] = 200 + i * 17.25;
    Collider.radius[i] = 8 + i * 1.5;
    FireComponent.baseScale[i] = 1 + (i % 5) * 0.1;
    LootableComponent.health[i] = 1e9;
  }
  Flash.initialize(FLASH_START);
  // GameObject's spawn reduced to its slot and the hook, for the flashes: their light is what onSpawned writes.
  stub(GameObject, '_spawnAt', (EntityClass, spawnConfig) => {
    const i = nextFlash;
    nextFlash = nextFlash + 1 < ENTITIES ? nextFlash + 1 : FLASH_START;
    EntityClass.onSpawned(i, spawnConfig);
    return i;
  });
  // What the methods do besides their effects, none of which draws from the generator.
  stub(SoundManager, 'play', () => -1);
  stub(RigidBody, 'addVelocity', () => {});
  stub(RigidBody, 'setLinearDamping', () => {});
  stub(PersonAnimationFSM, 'forceChangeState', () => {});
  stub(SpriteRenderer, 'getOriginalHeight', (i) => 40 + i * 3);
  stub(Ray, 'cast', () => -1);
}

function restore() {
  while (saved.length) {
    const [owner, key, value] = saved.pop();
    owner[key] = value;
  }
  GpuParticles.reset();
  Layer.reset();
  Time.unbind();
}

/** The particles of the calls written from `firstCall` on, as the shaders draw them: GPU_RECORD_FLOATS words each. */
function particlesSince(ring, firstCall) {
  const words = [];
  for (let call = firstCall; call < ring.header[GPU_RING.CALLS]; call++) {
    const row = call & (ring.callRows - 1);
    const count = ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT];
    const records = new Float32Array(count * GPU_RECORD_FLOATS);
    const bits = new Uint32Array(records.buffer);
    gpuParticleRecords(ring, row, 0, count, records, bits, 0);
    words.push(...bits);
  }
  return words;
}

/** Run `fn` from `seed`: every particle it emits, every flash's light and life, the generator's next. */
function run(seed, fn) {
  for (const key of LIGHT_COLUMNS) LightEmitter[key].fill(0);
  for (const key of FLASH_COLUMNS) FlashComponent[key].fill(0);
  for (let i = FLASH_START; i < ENTITIES; i++) {
    Transform.x[i] = 0;
    Transform.y[i] = 0;
  }
  nextFlash = FLASH_START;
  PersonComponent.dead.fill(0);
  globalThis.rng = seededRandom(seed, 'predatorEffects');
  const ring = GpuParticles.layerOf().rings[WRITER_SLOT];
  const firstCall = ring.header[GPU_RING.CALLS];
  fn();
  const out = { next: rng(), particles: particlesSince(ring, firstCall) };
  for (const key of LIGHT_COLUMNS) out[`light.${key}`] = Array.from(LightEmitter[key]);
  for (const key of FLASH_COLUMNS) out[`flash.${key}`] = Array.from(FlashComponent[key]);
  out.flashX = Array.from(Transform.x.subarray(FLASH_START));
  out.flashY = Array.from(Transform.y.subarray(FLASH_START));
  return out;
}

const drewSomething = (out) => out.particles.length > 0 || out['light.active'].some((v) => v === 1);

function assertSame(literal, shipped, label) {
  assert.equal(shipped.next, literal.next, `${label}: the generator's next number (the same draws)`);
  for (const key of Object.keys(literal)) {
    const a = literal[key];
    const b = shipped[key];
    if (!Array.isArray(a)) continue;
    assert.equal(b.length, a.length, `${label}: ${key}`);
    for (let k = 0; k < a.length; k++) {
      if (!Object.is(a[k], b[k])) assert.fail(`${label}: ${key}[${k}] is ${b[k]}, the literal's ${a[k]}`);
    }
  }
  assert.ok(drewSomething(literal) || label.includes('may skip'), `${label}: the case drew something`);
}

/** Each site: its effect as a literal emit (the reference) and the game object's method as shipped. */
const SITES = {
  'Person.recieveDamage (wound blood)': {
    literal: (i, k) => {
      const damage = 0.2 + k * 0.05;
      ParticleEmitter.emit({
        count: Math.floor(damage * (rng() * 10 + 4)), texture: 'blood', x: Transform.x[i], y: Transform.y[i], z: 30,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 42, max: 100 }, vz: { min: 0, max: 240 }, lifespan: 2000,
        gravity: 792, scale: { min: 0.12, max: 0.3 }, alpha: { min: 0.66, max: 0.95 },
        tint: { min: 0xaaaaaa, max: 0xffffff }, stayOnTheFloor: true,
      });
    },
    shipped: (i, k) => Person.recieveDamage(i, 0.2 + k * 0.05, 0, 0),
  },
  'Person.die (death blood)': {
    literal: (i) => {
      ParticleEmitter.emit({
        count: Math.floor(10 + rng() * 5), texture: 'blood', x: Transform.x[i], y: Transform.y[i], z: 10,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 42, max: 120 }, vz: { min: 0, max: 240 }, lifespan: 2000,
        gravity: 540, scale: { min: 0.1, max: 0.2 }, alpha: { min: 0.4, max: 0.9 },
        tint: { min: 0xaaaaaa, max: 0xffffff }, stayOnTheFloor: true,
      });
    },
    shipped: (i) => Person.die(i),
  },
  'Person.shoot (muzzle sprites and flash, its lines)': {
    literal: (i, k) => {
      const a = k * 0.61;
      const shotDirX = Math.cos(a);
      const shotDirY = Math.sin(a);
      const muzzleX = Transform.x[i] + shotDirX * 20;
      const muzzleY = Transform.y[i] + shotDirY * 20;
      const muzzleHeightPx = 34;
      ParticleEmitter.emit({
        count: 2, x: muzzleX, y: muzzleY + 1, z: muzzleHeightPx, texture: ['muzzle1', 'muzzle2', 'muzzle3'],
        scaleX: { min: 0.5, max: 1 }, scaleY: { min: 0.5, max: 1 }, alpha: { min: 0.5, max: 1 },
        rotC: shotDirX, rotS: shotDirY, gravity: 0, lifespan: 50,
      });
      Flash.spawnIndex({ x: muzzleX, y: muzzleY, z: muzzleHeightPx, lifespan: 18, color: 0xffaa00, radius: 1000, glow: 0 });
    },
    // person.js's two lines (Person.shoot itself needs a weapon, a target and the bullet pool).
    shipped: (i, k) => {
      const a = k * 0.61;
      const shotDirX = Math.cos(a);
      const shotDirY = Math.sin(a);
      const muzzleX = Transform.x[i] + shotDirX * 20;
      const muzzleY = Transform.y[i] + shotDirY * 20;
      const muzzleHeightPx = 34;
      ParticleEmitter.emitPreset(presets.MUZZLE_SPRITE, muzzleX, muzzleY + 1, muzzleHeightPx, 2, shotDirX, shotDirY);
      Flash.spawnPreset(presets.MUZZLE_FLASH, muzzleX, muzzleY, muzzleHeightPx);
    },
  },
  'Person.shootingSparks': {
    literal: (i, k) => {
      const dirX = Math.cos(k);
      const dirY = Math.sin(k);
      ParticleEmitter.emit({
        count: Math.floor(rng() * 10) + 10, x: Transform.x[i], y: Transform.y[i] + 1, z: 34, dirX, dirY,
        spread: (10 * Math.PI) / 180, speed: { min: 6, max: 600 }, rotation: { min: 0, max: Math.PI * 2 },
        vz: { min: -300, max: 60 }, gravity: 1440, lifespan: { min: 33, max: 100 }, scale: { min: 0.15, max: 0.5 },
        texture: '_whiteCircle', tint: { min: 0xffff00, max: 0xffffff }, alpha: { min: 0.5, max: 0.8 },
        despawnOnGroundContact: true,
      });
    },
    shipped: (i, k) => Person.shootingSparks(Math.cos(k), Math.sin(k), Transform.x[i], Transform.y[i], 34),
  },
  'Fire.emitSparks (may skip)': {
    literal: (i, k) => {
      const radius = Collider.radius[i];
      const fadeFactor = 0.7 + (k % 4) * 0.1;
      if (rng() > 0.4 * fadeFactor) return;
      ParticleEmitter.emit({
        count: Math.floor(rng() * 3 * fadeFactor) + 1,
        x: Transform.x[i] + (rng() * radius - radius * 0.5),
        y: Transform.y[i] + (rng() * radius - radius * 0.5),
        z: radius + rng() * radius,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 0, max: 60 }, vz: rng() * 120 + 120, gravity: -360,
        lifespan: { min: 200, max: 500 }, scale: 0.25 * fadeFactor, texture: 'square',
        tint: { min: 0xffff00, max: 0xffbb00 }, alpha: { min: 0.8 * fadeFactor, max: 1 * fadeFactor },
      });
    },
    shipped: (i, k) => Fire.emitSparks(i, Collider.radius[i], 0.7 + (k % 4) * 0.1),
  },
  'Fire.emitSmoke (may skip)': {
    literal: (i, k) => {
      const radius = Collider.radius[i];
      const fadeFactor = 0.7 + (k % 4) * 0.1;
      if (rng() > 0.3 * fadeFactor) return;
      const baseScale = FireComponent.baseScale[i];
      ParticleEmitter.emit({
        count: Math.floor(rng() * 2 * fadeFactor) + 1, x: Transform.x[i], y: Transform.y[i],
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 0, max: 60 }, vz: rng() * 120 + 120, gravity: 0,
        rotation: { min: 0, max: Math.PI * 2 }, flipX: rng() > 0.5, flipY: rng() > 0.5, z: radius * 2 + rng() * radius * 2,
        lifespan: { min: 500, max: 2000 }, scale: { min: baseScale * fadeFactor, max: baseScale * 3 * fadeFactor },
        texture: 'smoke', tint: { min: 0xaaaaaa, max: 0x666666 },
        alpha: { from: { min: 0.15 * fadeFactor, max: 0.3 * fadeFactor }, to: 0 },
      });
    },
    shipped: (i, k) => Fire.emitSmoke(i, Collider.radius[i], 0.7 + (k % 4) * 0.1),
  },
  'Explosion.emitSparks (may skip)': {
    literal: (i) => {
      const radius = Collider.radius[i];
      if (rng() > 0.4) return;
      ParticleEmitter.emit({
        count: Math.floor(rng() * 30) + 10,
        x: Transform.x[i] + (rng() * radius - radius * 0.5),
        y: Transform.y[i] + (rng() * radius - radius * 0.5),
        z: radius + rng() * radius,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 600, max: 1200 }, rotation: { min: 0, max: Math.PI * 2 },
        vz: rng() * 120 + 120, gravity: 2160, lifespan: { min: 100, max: 300 }, scale: { min: 0.25, max: 0.5 },
        texture: 'square', tint: { min: 0xffff00, max: 0xffbb00 }, alpha: { min: 0.8, max: 1 }, stayOnTheFloor: false,
      });
    },
    shipped: (i) => Explosion.emitSparks(i),
  },
  'Explosion.emitSmoke (may skip)': {
    literal: (i) => {
      if (rng() > 0.3) return;
      const radius = Collider.radius[i];
      ParticleEmitter.emit({
        count: Math.floor(rng() * 2) + 1, x: Transform.x[i], y: Transform.y[i],
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 0, max: 60 }, vz: rng() * 120 + 120, gravity: 0,
        rotation: { min: 0, max: Math.PI * 2 }, flipX: rng() > 0.5, flipY: rng() > 0.5, z: radius * 2 + rng() * radius * 2,
        lifespan: { min: 500, max: 2000 }, scale: { min: 1, max: 3 }, texture: 'smoke',
        tint: { min: 0xaaaaaa, max: 0x666666 }, alpha: { from: { min: 0.15, max: 0.3 }, to: 0 },
      });
    },
    shipped: (i) => Explosion.emitSmoke(i),
  },
  'Lootable.emitSparks': {
    literal: (i) => {
      const radius = Collider.radius[i];
      ParticleEmitter.emit({
        count: Math.floor(rng() * radius) + radius * 0.5,
        x: Transform.x[i] + (rng() * radius - radius * 0.5),
        y: Transform.y[i] + (rng() * radius - radius * 0.5),
        z: radius + rng() * radius,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: radius * 6, max: radius * 12 },
        rotation: { min: 0, max: Math.PI * 2 }, vz: rng() * 120 + 120, gravity: 2160, lifespan: { min: 100, max: 300 },
        scale: { min: 0.25, max: 0.5 }, texture: 'square', tint: { min: 0xffff00, max: 0xffbb00 },
        alpha: { min: 0.8, max: 1 }, stayOnTheFloor: false,
      });
    },
    shipped: (i) => Lootable.emitSparks(i),
  },
  'Barrel.onGotShot': {
    literal: (i, k) => {
      const hitX = Transform.x[i] + k;
      const hitY = Transform.y[i] - k;
      const radius = Collider.radius[i];
      ParticleEmitter.emit({
        count: Math.floor(rng() * radius) + radius * 0.5, x: hitX, y: hitY,
        z: rng() * SpriteRenderer.getOriginalHeight(i),
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: radius * 12, max: radius * 24 },
        rotation: { min: 0, max: Math.PI * 2 }, vz: rng() * 240 + 120, gravity: 2160, lifespan: { min: 100, max: 300 },
        scale: { min: 0.15, max: 0.5 }, texture: '_whiteCircle', tint: { min: 0xffff00, max: 0xffbb00 },
        alpha: { min: 0.8, max: 1 }, stayOnTheFloor: false, despawnOnGroundContact: true,
      });
      const strength = rng() * 1000 + 1000;
      Flash.spawnIndex({ x: hitX, y: hitY, lifespan: 18, color: 0xffee00, radius: 10 * Math.sqrt(strength), glow: strength / 50000, elevation: 20 });
    },
    shipped: (i, k) => Barrel.onGotShot(i, 1, Transform.x[i] + k, Transform.y[i] - k, 0, 0),
  },
  'Rock.onGotShot': {
    literal: (i, k) => {
      const hitX = Transform.x[i] + k;
      const hitY = Transform.y[i] - k;
      ParticleEmitter.emit({
        count: 10 + rng() * 10, x: hitX, y: hitY, z: rng() * SpriteRenderer.getOriginalHeight(i),
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 120, max: 240 }, rotation: { min: 0, max: Math.PI * 2 },
        vz: rng() * 240 + 120, gravity: 2160, lifespan: { min: 100, max: 300 }, scale: { min: 0.15, max: 0.5 },
        texture: '_whiteCircle', tint: { min: 0xffff00, max: 0xffbb00 }, alpha: { min: 0.8, max: 1 },
        stayOnTheFloor: false, despawnOnGroundContact: true,
      });
    },
    shipped: (i, k) => Rock.onGotShot(i, 1, Transform.x[i] + k, Transform.y[i] - k, 0, 0),
  },
  'House.onGotShot': {
    literal: (i, k) => wallHitReference(i, k),
    shipped: (i, k) => House.onGotShot(i, 0.1 + k * 0.07, Transform.x[i] + k, Transform.y[i] - k, 0, 0),
  },
  'TallLight.onGotShot': {
    literal: (i, k) => wallHitReference(i, k),
    shipped: (i, k) => TallLight.onGotShot(i, 0.1 + k * 0.07, Transform.x[i] + k, Transform.y[i] - k, 0, 0),
  },
  'Tree.onGotShot': {
    literal: (i, k) => {
      const hitX = Transform.x[i] + k;
      const hitY = Transform.y[i] - k;
      const radius = Collider.radius[i];
      ParticleEmitter.emit({
        count: Math.floor(rng() * radius) + radius * 0.5,
        x: hitX + (rng() * radius - radius * 0.5),
        y: hitY + (rng() * radius - radius * 0.5),
        z: rng() * 40,
        angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 120, max: 480 }, rotation: { min: 0, max: Math.PI * 2 },
        vz: rng() * 240 + 120, gravity: 2160, lifespan: { min: 100, max: 300 }, scale: { min: 0.15, max: 1 },
        texture: '_whiteCircle', tint: { min: 0x4A3728, max: 0xC4A484 }, alpha: 1, stayOnTheFloor: true,
      });
    },
    shipped: (i, k) => Tree.onGotShot(i, 1, Transform.x[i] + k, Transform.y[i] - k, 0, 0),
  },
  'Player.shoot (may skip)': {
    literal: (i, k) => {
      const self = { x: Transform.x[i], y: Transform.y[i], vx: k % 2 ? 1 : -1 };
      if (rng() > 0.5) return;
      Flash.spawn({
        x: self.x + (self.vx > 0 ? 35 : -35), y: self.y - 35, z: 0, lifespan: 17, color: 0xffbb11, radius: 1581, glow: 0.5, elevation: 35,
      });
    },
    shipped: (i, k) => Player.prototype.shoot.call({ x: Transform.x[i], y: Transform.y[i], vx: k % 2 ? 1 : -1 }, 0, 0),
  },
};

/** House's and TallLight's onGotShot (AU-2: the lamp post's clang picks its recording without the game's rng()). */
function wallHitReference(i, k) {
  const damage = 0.1 + k * 0.07;
  const hitX = Transform.x[i] + k;
  const hitY = Transform.y[i] - k;
  const count = Math.floor(damage * 8) + 3;
  ParticleEmitter.emit({
    count, texture: 'square', x: hitX, y: hitY, z: 20, angleXY: { min: 0, max: Math.PI * 2 }, speed: { min: 90, max: 240 },
    vz: { min: -360, max: -120 }, lifespan: { min: 400, max: 800 }, gravity: 1260, scale: { min: 0.15, max: 0.4 },
    alpha: { min: 0.7, max: 1 }, tint: { min: 0xffff00, max: 0xffffff }, rotation: { min: 0, max: Math.PI * 2 },
    stayOnTheFloor: false, despawnOnGroundContact: true,
  });
  Flash.spawnIndex({ x: hitX, y: hitY, lifespan: 18, color: 0xffee00, radius: 707, glow: 0.1, elevation: 20 });
}

for (const [name, site] of Object.entries(SITES)) {
  test(`${name} draws what its effect written out draws`, { concurrency: false }, () => {
    setup();
    try {
      let drew = 0;
      for (let k = 0; k < 64; k++) {
        const i = k % FLASH_START;
        const seed = 538_000 + k * 7919;
        const literal = run(seed, () => site.literal(i, k));
        const shipped = run(seed, () => site.shipped(i, k));
        assertSame(literal, shipped, `${name}, case ${k}`);
        if (drewSomething(literal)) drew++;
      }
      assert.ok(drew >= 6, `${name}: only ${drew} of 64 cases drew anything`);
    } finally {
      restore();
    }
  });
}
