
const { Scene, GameObject, ParticleEmitter, Camera, SharedResource, LAYER_KIND, rng } = WEED;

/**
 * GPU particles that land and leave their decal (an emit's stayOnTheFloor), over a plain floor, all thrown in one tick: a
 * drop that shows on the floor must go on showing, first as the particle held still, then as its decal. Filmed
 * (filmScene.mjs --keep-frames), a spot that shows, goes and shows again is a decal that came up late.
 *
 * `?drops=` (20000), `?perCall=` (8) particles an emit, `?bounces=` (0), `?zoom=` (1), `?again=` ms between bursts
 * (3000), `?together=1` (all fall straight down and land in the same frame), `?backend=webgpu`, `?particleHz=` (the
 * particle worker on a timer of its own at that rate, the others on the screen's: N-667's late stamps).
 */
const P = WEED.params;
const num = (key, fallback) => {
  const n = parseFloat(P?.get(key) ?? '');
  return Number.isFinite(n) ? n : fallback;
};
const ZOOM = num('zoom', 1);
const W = 4096;
const H = 2304;
const VIEW_W = 1600 / ZOOM;
const VIEW_H = 900 / ZOOM;

/** The page's knobs, for the logic worker. */
export class LandingSettings extends SharedResource {
  static schema = { drops: Float32Array, perCall: Float32Array, bounces: Float32Array, again: Float32Array, together: Uint8Array };
}

/** Throws the drops all over the view, every `again` ms. */
export class Thrower extends GameObject {
  static components = [];

  onSpawned() {
    this.untilNextMs = 500;
  }

  tick(dtRatio, deltaTime) {
    this.untilNextMs -= deltaTime;
    if (this.untilNextMs > 0) return;
    this.untilNextMs = LandingSettings.again[0];
    const perCall = LandingSettings.perCall[0];
    const calls = LandingSettings.drops[0] / perCall;
    const together = LandingSettings.together[0] === 1;
    for (let k = 0; k < calls; k++) {
      ParticleEmitter.emit({
        layer: 'drops',
        count: perCall,
        x: (W - VIEW_W) / 2 + rng() * VIEW_W,
        y: (H - VIEW_H) / 2 + rng() * VIEW_H,
        z: together ? 20 : { min: 10, max: 30 },
        angleXY: { min: 0, max: Math.PI * 2 },
        speed: together ? 0 : { min: 12, max: 72 },
        vz: together ? 120 : { min: 60, max: 240 },
        gravity: 936,
        bounces: LandingSettings.bounces[0],
        stayOnTheFloor: true,
        lifespan: 10000,
        scale: { min: 0.5, max: 0.9 },
        tint: 0xff2020,
        texture: '_whiteCircle',
      });
    }
  }
}

export class LandingDecalsScene extends Scene {
  static config = {
    worldWidth: W,
    worldHeight: H,
    seed: 0x1a4d,
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: true, decalsResolution: 1, ...(num('particleHz', 0) > 0 ? { fixedFps: num('particleHz', 0) } : {}) },
    renderer: { backend: P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl', ySort: true },
    lighting: { enabled: false },
    layers: {
      drops: { kind: LAYER_KIND.PARTICLES, zIndex: 3.5, maxParticlesPerThread: 524288, sortWithEntities: true },
    },
  };

  static sharedResources = [[LandingSettings, LandingSettings.schema]];

  static entities = [[Thrower, 1]];

  create() {
    LandingSettings.drops[0] = num('drops', 20000);
    LandingSettings.perCall[0] = num('perCall', 8);
    LandingSettings.bounces[0] = num('bounces', 0);
    LandingSettings.again[0] = num('again', 3000);
    LandingSettings.together[0] = num('together', 0);
    Thrower.spawn();
    Camera.setZoom(ZOOM);
    Camera.centerOn(W / 2, H / 2);
  }
}
