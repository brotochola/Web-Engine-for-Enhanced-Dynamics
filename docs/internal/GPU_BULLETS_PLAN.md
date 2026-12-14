# Bullets drawn as GPU particles, and one GPU path with decorations (DX-GPUBULLETS)

**Filed 2026-12-11 at the owner's request. Plan only: nothing is built.** It starts after the work of the session that
holds the decorations and particles handoff (see *Order*). The API below is the one shown to the owner in that talk; it
changes public keys, so his OK comes before the merge.

## What the owner asked for (2026-12-11)

He showed frames of two games' tracers (a squad RTS and Untitled Pixel Simulator, a Noita-like) and decided:

- **The look.** A tracer: a streak that grows out of the muzzle, reaches its length, keeps it while it flies, and is gone
  at the hit. A white-hot head, a yellow body that fades out behind it. **No red.** **Not lit**: no shading, no night (it
  is `unshaded`). **No additive blend.** Predator's bullets need no layer of their own (a game may still give them one).
- **One picture per bullet.** The trail line goes: drawn from the muzzle to the bullet, white and uncapped, it never made
  a tracer.
- **The hit test stays on the CPU.** Each frame a ray from the bullet's last position to this one (`wasm/bulletTick.c`).
  The GPU is only told when a bullet has ended.
- **Bullets, particles and decorations are the same thing to draw.** The same GPU function, the same features, y-sorted
  as the particles are. A bullet is a particle that checks what it hits.
- **The engine's default bullet is Predator's tracer.**
- In the engine: no garbage per shot or per frame, as fast as it can be, and paths unified so there is less code.

Slow things (a molotov, a flying orb) are not bullets: they are entities with their own physics, as today.

## Today

**Bullets.** A logic worker's `BulletPool.spawnPreset` writes a `BulletComponent` row (E-541: no garbage). The particle
worker's tick in C moves every live bullet, casts its step, writes the impacts to logic (N-129's ring) and publishes the
visible ones (N-112). Pre-render collects them (E-137) and its emit kernel writes **two queue rows a bullet**
(`preRenderEmit.c`: `bullet_row`, type 4, and `trail_row`, type 5). Pixi packs and draws them with the sprites.

- The trail is the built-in `_bulletTrail` (10 x 1 px, white, its alpha a gradient), tinted `0xffffff` in the kernel, from
  the bullet's start to where it is, with no cap.
- `maxVisibleRenderables` counts two rows per bullet.
- A bullet has no lifespan: only an impact or `despawn` frees it.
- Its look keys: `texture`, `scale`, `alpha`, `tint`, `anchorX`/`anchorY`, the sprite's facing (`rotation`,
  `spriteRotation`, `spriteRotC`/`spriteRotS`), `offsetY` (screen px) and `trailWidth`.

**GPU particles since DX-ONEEMIT.**

- An `emit` writes one recipe into its thread's ring of the layer: 9 texels (144 bytes) and a call row of 32 bytes
  (`src/util/gpuParticleLayout.js`). The vertex shaders (`src/shaders/gpuParticle.*`) draw each particle's numbers from
  the recipe's seed and the particle's index; `gpuParticleRecord.js` is the same in JS.
- They stand among the entities pixel by pixel, by the depth of their floor place (`src/render/pixi/sortedParticles.js`,
  R-2461). They light the floor (`lightRadius`, `gpuParticleLights.js`).
- They are never unshaded, and nothing can end one before its lifespan.

## Design

1. **A bullet is a one-particle emit into the shooter's ring.** `BulletPool.define` builds the preset's recipe row once.
   `spawnPreset` copies it into the shooter's ring with `set()` and writes the shot's own words (birth, seed, x, y, z, vx,
   vy, the bullet's slot and generation). It also writes the CPU row the tick reads: position, last position, velocity,
   damage, owner, generation and birth. No object, no string, no `subarray`, no texture lookup per shot.
2. **A bullet's recipe.**
   - **Velocity:** as floats, not the half floats of a particle's range. At 38 px a frame a half float drifts about 2 px
     a second from the CPU's flight, and the drawn end must sit on the hit point.
   - **Room for the new words:** a bullet never lands, so the floor's words are free (`FLOOR`, `BOUNCE_SPANS`). A streak
     faces its flight, so the rotation's words are free too (`ROT` to `SPIN_TO`).
   - **Flags:** `STREAK`, `ENDS` and `UNSHADED`. Bits 14 and 15 of `FRAME_0_HAS` are free; step 1 finds the third flag a
     home. A tenth texel only if nothing else fits: E-652 counts every byte of a row.
3. **The end, told once.** The particle worker owns a table of ends: per bullet slot, its generation and its end (ms after
   its birth).
   - **Who writes it:** the C tick, in three cases.
     - On a hit: the hit's fraction of the step is included, so the drawn head stops on the hit point.
     - When the lifespan runs out.
     - For a despawn: `despawn(i)` from logic sets a flag, and the tick ends the bullet before moving it, so a despawned
       bullet hits nothing more.
   - **Upload:** the tick marks the table rows it wrote, and Pixi uploads those rows: WebGL `texSubImage2D` with
     `srcOffset`, WebGPU `writeBuffer` with `dataOffset`, never a `subarray`.
   - **Read:** the vertex shader reads one texel. The same generation means that end; a newer one means the bullet is
     over; an older one means it has not ended yet.
   - **One writer a region,** as the rings: logic writes its rings, the particle worker its table.
4. **The streak, for every particle.** The quad goes from the position at age `max(age - streakMs, 0)` to the position at
   `min(age, end)`. Its thickness is the picture's height times `scale`.
   - **Its life:** it grows out of the muzzle, keeps its length in flight and drains into the hit point. Once the tail
     reaches the head it is gone.
   - **Curved flights:** with gravity it is the chord of the curve (sparks, rain), and across a bounce it cuts the
     corner. The guide says so.
5. **Unshaded, for every particle.** The sorted particles draw their unshaded ones into the unshaded pass's target
   (DX-UNSHADED), testing the places' depth as their colour pass does.
6. **Light.** `lightRadius` as for any particle; the lights' pass honours the end (the same function).
7. **`_tracer`.** A built-in picture in every atlas (`atlasBuiltins.js`), in place of `_bulletTrail`: about 64 x 4 px, a
   transparent tail, then yellow, then a white-hot head with a 1 px halo. No red.
8. **Capacity.** A bullet holds its ring's row for its lifespan, so E-652 (a long-lived emit holds its ring) comes first:
   its fix decides where long-lived rows live. Predator's `particle.maxParticles` grows by its bullets (`maxBullets`
   2 048). The ring's warning already says how many emits it holds.

## The API

```ts
export interface BulletPresetConfig {
  /** Damage onGotShot receives. Default 1. */
  damage?: number;
  /** How long a bullet flies when it hits nothing, ms: its reach is its speed times this. Default 1000. */
  lifespan?: number;
  /** Each shot's speed is multiplied by a number drawn from this range (a number: always that). Default 1. */
  speedFactor?: WeedNumOrRange;
  /** A texture name, or a list (each bullet takes one at random). Default '_tracer', the engine's tracer. */
  texture?: string | readonly string[];
  /**
   * The streak: the picture is stretched from where the bullet was this many ms ago to where it is. It grows out of the
   * muzzle, keeps its length in flight, and drains into the hit point. 0: the picture at its own size, facing its flight.
   * Default 100.
   */
  streakMs?: number;
  /** Thickness (the picture's height) times this. Default 1. */
  scale?: WeedParticleOp;
  /** Default 1. */
  alpha?: WeedParticleOp;
  /** Default 0xffffff. */
  tint?: WeedParticleColorOp;
  /** No light touches it: no shading, no night (as SpriteRenderer.unshaded). Default true. */
  unshaded?: boolean;
  /** It lights the floor round it, world px (needs lighting.particleLights). Default 0. */
  lightRadius?: number;
  /** Default: the entities' layer, sorted among the sprites by the y of its floor. */
  layer?: string | number;
}

export declare class BulletPool {
  /** The engine's bullet: every default above. */
  static readonly DEFAULT: number;
  static define(config: BulletPresetConfig): number;
  /** z: the muzzle's height above the floor, px, positive up (as particles and Transform.z). */
  static spawnPreset(preset: number, x: number, y: number, z: number, vx: number, vy: number, ownerId: number): number;
  /** The same keys plus the shot's own (x, y, z, vx, vy, ownerId, shooterEntityType): a one-off shot. */
  static spawn(config: BulletSpawnConfig): number;
  /** Ends it now: the GPU drains its streak from here. */
  static despawn(i: number): void;
}
// onGotShot(i, damage, hitX, hitY, ownerId, shooterEntityType): as today.
```

**Particles gain `streakMs` and `unshaded`** with the same meaning: sparks with a streak, embers the night leaves alone.

**Keys that go:**

| Key | Why |
| --- | --- |
| `trailWidth` and the built-in `_bulletTrail` | The line is gone. |
| `anchorX`, `anchorY` | The head is always where the bullet is. |
| `rotation`, `spriteRotation`, `spriteRotC`, `spriteRotS` | A bullet faces its flight. |
| `offsetY` | Replaced by `z`, positive up, as for particles. |

Predator after it:

```js
const VARIED_SPEED = { min: 0.9, max: 1.1 };
export const PISTOL_BULLET = BulletPool.define({ damage: 0.66, speedFactor: VARIED_SPEED });
export const MACHINE_GUN_BULLET = BulletPool.define({ damage: 0.2, speedFactor: VARIED_SPEED });
BulletPool.spawnPreset(weapon.bullet, muzzleX, muzzleY, muzzleHeightPx, vx, vy, i); // person.js
```

**Open for the owner:**

- **`speedFactor`'s default:** 1 here, because it changes when a bullet hits (a rule of the game, not its look). Predator
  sets ±10 % itself, so its tracers do not fly in step.
- **The default streak, 100 ms:** about 230 px for the machine gun and 150 for the pistol. Tuned by eye in Predator's
  fight, where hundreds shoot at once.

## One GPU path for particles, bullets and decorations

- **Bullets** join the particles' path whole: the same rings, recipe, shaders and passes. No draw code of their own is
  left anywhere.
- **Decorations.** E-203 (decorations without a parent drawn from a copy on the GPU, their sway in the vertex shader) and
  E-650 (a ring of the changes) are plans of the other session. Their rule from here: **no third draw path.**
  - **A record of its own kind in the shared path.** A decoration without a parent is a resident record in the particles'
    batch, passes and shader files. It uses the same fragment code and the same solid, soft, places, light and unshaded
    passes; its vertex entry works out the sway where a particle's works out a flight.
  - **What decorations need and particles lack goes into the shared path:** the G-buffer, faces, owners, the floor's
    light, anchors, skew, `sortOffsetY` and `innerZ`. Particles get those too (a lit particle, for one).
  - **Already built or not:** if E-203 has landed with a draw module of its own when this starts, step 5 folds it into the
    one path; if not, E-203 is built on this one.
  - **Decorations with a parent** stay on the queue path, as E-203 says. Superseded 2026-12-14: DX-GPUDECO
    ([GPU_DECORATIONS_PLAN.md](./GPU_DECORATIONS_PLAN.md)) puts them on the GPU path too, before this step 5 runs.
- **The same words.** `texture` (a name or a list), `scale`, `scaleX`, `scaleY`, `alpha`, `tint`, `unshaded`,
  `lightRadius` and `layer` mean the same in `ParticleEmitter`, `BulletPool` and `Decoration`. Each keeps the words only
  it has (a particle's flight, a bullet's damage, a decoration's sway and parent). Giving `Decoration` `unshaded` and
  `lightRadius` is API: the owner's OK.

## What goes

- `preRenderEmit.c`: `bullet_row`, `trail_row` and the bullet columns of its table (W4d).
- `preRenderEmitClient.js`: `writeEmitBulletColumns`.
- `preRenderWorker.js`: the bullet collect (E-137) and the trail texture's lookup.
- The particle worker's visible-bullet list and its screen test (N-112). The live count stays for the debug UI.
- `sceneSharedBuffers.js`: `maxBullets * 2` in `computeAutoMaxVisibleRenderables`.
- The look columns of `BulletComponent`: `textureId`, `scale`, `alpha`, `tint`, `spriteRotC`, `spriteRotS`, `anchorX`,
  `anchorY`, `offsetY`, `trailWidth`, `startX`, `startY`, `isItOnScreen`, `layerMask`.
- `_bulletTrail` and `createBulletTrailCanvas`.
- Pixi's handling of row types 4 and 5.
- The tests of all of the above. The bullet tick's tests stay.

What stays: the tick in C with its rays, the impacts' ring and `onGotShot`, the pool, the debug UI's count.

## Steps

Each its own commit, with the suites (`npm run test:node`, `npm run test:demos`).

0. **Premise, `tests/bench/` only.**
   - `bulletStressScene` on today's main: pre-render's bullet share (collect and emit rows), Pixi's rows, and the GPU by
     draws on both cards.
   - Predator's fight: bullet rows a frame.
   - A kernel case: `spawnPreset` with its recipe copy, in ns a shot and bytes allocated (0).
   - New scene knobs: `streak`, `unshaded`, `lifespan`.
   - A record in the register.
1. **The layout.** The recipe's new flags and words, `gpuParticleRecord.js`'s twin, and a parity test: random shots, the
   CPU tick's hit point against the recipe's end, within 0.5 px; the streak's two ends at birth, in flight and draining.
2. **The ends.**
   - The tick writes them, with the hit's fraction, the lifespan and the despawn flag; a generation column.
   - Pixi uploads them by rows, and the shaders read them on WebGL and WebGPU.
   - Tests: a slot used again, a despawn from logic, a lifespan that runs out, the table released with its layer (as
     `boundTargetRelease.test.js` does).
3. **Streak and unshaded in every pass,** on both backends: colour, solid, soft, places, light and unshaded. Captures and
   films by day and by night (`compareCaptures.mjs`, a CDP screencast), WebGL and WebGPU.
4. **The API.**
   - `define`, `spawnPreset`, `spawn`, `despawn` and `DEFAULT` as above, with `_tracer`; the old keys go.
   - Particles' `streakMs` and `unshaded`.
   - `types/weed.d.ts`, the guide and `NEXT_RELEASE.md`.
   - Predator and every demo that spawns bullets move, Predator to its presets and `z`.
5. **The deletions** above, then E-203's draw folded in if it landed with its own.
6. **Measures and films.**
   - `bulletStressScene`: pre-render, Pixi, particle, and the GPU on both cards.
   - Predator, ABAB as a guard.
   - Heap sampling in Predator's fight, as E-541 did.
   - Films old against new, by day and by night.
   - A DEVLOG entry and a record in the register.

**Judged by:**

- In `bulletStressScene`, pre-render and Pixi lose their bullet work, and the GPU's cost of a bullet is no more than
  today's two rows, on the GTX 1650 and on the Radeon.
- In Predator, no worker 3 % worse.
- Predator's GPU by day with the unshaded pass on, read and stated.
- No garbage per shot.

**Size:** about half a day of work, plus films and sittings (one to two hours of waits).

## Risks

- **The unshaded pass by day.** It runs a frame while anything is unshaded. At night Predator runs it already (the lamps'
  sorted halos). By day nothing turns it on today, and the bullets would. It is measured in step 3, on both GPUs. If it
  costs, the unshaded particles get a cheaper draw of their own after the lighting, still testing the places' depth.
- **Soft pixels.** The tracer's halo is soft. N-640 (a lamp's halo in front of a particle drawn under it) is the same
  kind of loss: it must be fixed before this, and the films check it.
- **Pixel art.** On a nearest atlas a 4 px streak stretched to 200 px keeps hard edges. Pixel snap (cd7a5790 snaps a
  turned particle's middle) is checked at both ends of a long streak.
- **`z` in place of `offsetY`.** A particle's `z` is drawn `heightScaleY` times higher. Predator's muzzle sprites already
  take the same `muzzleHeightPx` as `z`, so the tracer should leave from the drawn flash; a film checks it.
- **A slot used again during a drain.** A bullet whose slot ends a second bullet while the first one's streak is still
  draining loses the rest of that drain. It is cosmetic, and a test pins it down.

## Order

After the work of the session that holds the decorations and particles handoff: N-640, the Pools panel, the films,
E-652, E-647 and E-646, and E-645, E-650 and E-203 as far as that session takes them. This plan edits the same files:
`gpuParticles.js`, `gpuParticleLayout.js`, the particle shaders, `sortedParticles.js` and `particleWorker.js`.

- **Prerequisites:** E-652 and N-640, in any case.
- **Before step 0:** read main's head and what landed, then fit steps 1 to 5 to it.
