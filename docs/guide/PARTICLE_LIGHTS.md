# Particle lights

A particle with a `lightRadius` lights the floor around it: one additive radial light in the lighting buffer, in the particle's own tint and alpha. A spark's light fades as the spark does, and a blue flame lights blue. It is not a `LightEmitter`, not a `Flash`, and not a shadow caster.

This is off unless the scene opts in.

## Opt-in

```javascript
const { Scene } = WEED;

export class NightScene extends Scene {
  static config = {
    lighting: {
      enabled: true,
      baseAmbient: 0.05,
      particleLights: true, // particles with a lightRadius light the floor
    },
  };
}
```

There is no cap: every particle of an emit that has a `lightRadius` lights. With `particleLights` off, `lightRadius` does nothing and a dev check warns once.

## In an emit

`lightRadius` is the light's reach in world px: a number, or a `{ min, max }` range each particle draws its own from. It goes up to 1024. `0` or no `lightRadius` means the particle does not light. It is a key of `ParticleEmitter.emit` and of a preset (`define`), like `tint` and `alpha`:

```javascript
const { ParticleEmitter } = WEED;

// A burst of embers that glow: each lights the floor around it, in its own tint and alpha.
ParticleEmitter.emit({
  x: 400,
  y: 300,
  z: 6,
  texture: '_whiteCircle',
  count: 20,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 30, max: 120 },
  vz: { min: 60, max: 180 },
  lifespan: { min: 600, max: 1200 },
  scale: 0.5,
  tint: { from: 0xffcc66, to: 0xff3300 },
  alpha: { from: 1, to: 0 },
  lightRadius: { min: 40, max: 90 },
});
```

The pool of light is centred where the particle is drawn, so a spark high up lights the place it is seen at. Its size does not change with the height, and it is kept to within about 2 % of the radius you give. An oblique camera squashes it on the floor, as a lamp's. The particles of a hidden layer do not light, and a layer's `alpha` dims their light too.

## A lit line

Every particle of an emit lights, so a beam or a trail lights only as many samples as it has particles. With `toX` and `toY` the particles stand evenly along a line, so a few of them light all of it:

```javascript
const { ParticleEmitter } = WEED;

// A laser from (ox, oy) to (hx, hy): the particles draw the beam and each lights the floor beside it.
function fireLaser(ox, oy, hx, hy) {
  const beamLength = Math.sqrt((hx - ox) * (hx - ox) + (hy - oy) * (hy - oy));
  return ParticleEmitter.emit({
    flat: true,
    x: ox,
    y: oy,
    toX: hx,
    toY: hy,
    count: Math.min(150, beamLength / 10),
    texture: '_whiteCircle',
    lifespan: { min: 150, max: 320 },
    scale: { from: { min: 1, max: 1.4 }, to: { min: 1.5, max: 2 } },
    tint: { min: 0x1ec8ff, max: 0x6ef0ff },
    alpha: { from: { min: 0.07, max: 0.16 }, to: 0 },
    lightRadius: 32,
  });
}
```

## Cost

The cost is the pixels the lights cover in the lighting buffer. One light covers at most (2 × `lightRadius` × zoom × `lighting.resolution`)² pixels, and overlapping lights add. At `lighting.resolution` 0.25 and zoom 1, with a 1920 × 1080 canvas (a buffer of about 130 000 pixels), 600 lights alive at once cost:

| `lightRadius` | Pixels of one light | Pixels for 600 lights | Overdraw |
| --- | --- | --- | --- |
| 50 | 625 | 0.4 M | 3 times |
| 100 | 2 500 | 1.5 M | 12 times |
| 200 | 10 000 | 6 M | 46 times |
| 400 | 40 000 | 24 M | 185 times |

Start with a radius of 30 to 100. Light a few particles and draw the rest unlit: overlapping lights on one line are redundant, so 16 to 32 lit samples along a beam do the work of 150. A resolution of 1 multiplies these numbers by about 16 against 0.25.

A lit particle's light is not stopped by walls or shadow casters, so its pool shines through rock. If that looks wrong, lower the radius.

## Demo

The terrain scene (`demos/destructibleTerrainScene`) turns lighting on with `particleLights`, and a dark `baseAmbient` of `0.05` so the lights read clearly. Lighting multiplies every layer under it, including the ship and the islands: a bright ambient such as `0.45` washes the lights out. Its laser is the lit line above, and the burst where it hits is a few particles with a larger radius. Look at continuous fire, not a single shot.

## Related

- [Particles](./PARTICLES.md): the keys of an emit
- [Flashes](./FLASHES.md): a light that lasts a few frames, with shadows if you want them
- [The bible](./bible_of_weed_js.md#lights-and-shadows-what-you-want-what-you-write): every light the engine has
