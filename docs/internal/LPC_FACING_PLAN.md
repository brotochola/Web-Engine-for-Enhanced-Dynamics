# DX-LPCFACING — `LpcAnimComponent` faces as `DirectionalSprite` does

Filed 2026-12-07 with the owner's decisions. FC-0 to FC-3 built on branch world3d (2026-12-09).

## What the owner decided (2026-12-07)

- The API, in his words "esta api me gusta! es clara":

  ```js
  class Person extends GameObject {
    static components = [LpcAnimComponent, ShadowCaster];
    onSpawned() {
      this.lpcAnimComponent.facingFrom = 'velocity'; // or 'rotation', or 'manual' with facing
      this.lpcAnimComponent.play('walk');            // no direction
    }
  }
  ```

- `facingFrom` is a property of both `DirectionalSprite` and `LpcAnimComponent`, with the same names and the same meaning.
- A dev lists `LpcAnimComponent` alone: "no quiero q un dev tenga q poner ambas". `DirectionalSprite` beside it would be
  redundant.
- Behind the API, the engine is as fast as it can be, with no garbage and no leaks. Where the two components do the same
  thing, the code exists once: "no repetir código si termina haciendo lo mismo un componente q el otro".
- It is an API change. The owner sees the final shape before it merges.

Why: an `.lpc` character is a directional sprite at heart (four directions, drawn by the owner's generator fork). Today a
game turns it by hand (`setDirection('left')`), and every light casts the direction the camera sees. A `DirectionalSprite`
gets its facing from its motion and casts, for each light, the frame that light sees.

## Two designs left out

- **`LpcAnimComponent extends DirectionalSprite`.** The engine has no component inheritance. Columns are static per class
  (`DirectionalSprite.facing[i]`), so a subclass would allocate its own, and DirectionalSprite's code would not read them.
  The two also draw differently: DirectionalSprite writes the sheet's animation through `SpriteRenderer`, while
  `LpcAnimComponent` draws a clip of pieces.
- **`LpcAnimComponent` requiring `DirectionalSprite`.** `requires` would add it without the dev listing it
  (entityTypes.js). But DirectionalSprite requires `SpriteRenderer`, which an `.lpc` character does not use. The dev would
  also write `this.directionalSprite.facingFrom`, on a component never listed: two components in disguise.

## The design

What both components do the same way lives once: where an entity looks, and which of its drawn directions is nearest.
What each does with that direction stays its own: a sheet's animation and flip, or an action's clip.

- **One facing core**, engine-internal, never exported. It holds the columns both need: `facing`, `facingFrom`, `aimX`,
  `aimY`, `turnMargin`, `lastX`, `lastY`, `directionIndex` and `notified`. Both components `require` it, so no dev lists it.
- **One resolver.** It reads `facingFrom` (manual, rotation, body velocity, or pose delta without a body). It runs the
  dot-product test that keeps the current direction without an angle, then `pickDirectionArgs`
  ([spriteDirections.js](../../src/core/spriteDirections.js)), and writes `directionIndex`.
  - The caller passes the direction table: the sheet's table for DirectionalSprite, and for `.lpc` one fixed table of four
    directions at 90° steps (up, left, down, right).
  - That table is built once, at module load: no table per asset, no allocation.
- **One pass in the logic worker** (the direction pass after the ticks), over the types that hold the core. It calls
  `onDirectionChanged` once, for both components.
  - The applier (sheet or `.lpc`) is chosen once per type, never per entity inside the loop: ENGINE_CODE_RULES measured a
    loop-invariant branch in a hot loop at 10–30 %.
  - Two copies of the small loop, or the applier picked outside it: the microbench (FC-0) decides.
- **What stays its own.**
  - DirectionalSprite keeps `mode`, `animation` (the group) and the step that writes the sheet's animation and flip.
  - `LpcAnimComponent` keeps `turnAt`: the action's clip in that direction, its phase kept, its bounds.
- **Each light sees the direction that faces it.** DirectionalSprite already has this in pre-render (`sunFrameTables`).
  - The sun's frames come from a uniform table, shifted by the sun's turn (`frameOf`).
  - Each lamp's frame comes from its absolute direction (`frameAt`, `lampFramesWasm`).
  - The fixed four-direction table is a uniform table, so `.lpc` takes the same code. Only what a direction indexes differs:
    the action's clip in it (`lpcActionClips`) instead of a sheet frame.

## Items

### FC-0: tools, in their own commit

- A Node microbench of the resolver over N entities: manual, velocity and rotation, with directions kept and turning. It
  measures today's `DirectionalSprite.resolve` as the bar, and FC-1's two loop shapes against it.
- No new scene tool. Predator's logic `STEP_MS` is the guard: its people are DirectionalSprites.

### FC-1: the facing core, with DirectionalSprite on it, behaviour bit-identical

- Move the columns and the resolver out of directionalSprite.js into the core. DirectionalSprite keeps only its applier.
- The public names stay: `facing`, `facingFrom`, `turnMargin`, `lookAt`, `direction`, `directionIndex`,
  `DirectionalSprite.setFacing(i, r)`, `setFacingFrom(i, s)`, `setTurnMargin(i, r)` and `lookAt(i, x, y)`.
- The logic worker reads the core's `directionIndex` and `notified`.
- Check the component bit budget (`BIT_BY_COMPONENT_NAME`) and the worker shape rules. Saves change, because the columns
  move: one save format, old saves not supported, said in NEXT_RELEASE.
- **Gate:**
  - DirectionalSprite's tests, unchanged and green.
  - The microbench within noise or better.
  - Predator's logic, ABAB: the change stays unless logic is 3 % or more worse (a hygiene change).

### FC-2: `LpcAnimComponent` faces

- **New:** `facing`, `facingFrom`, `turnMargin`, `lookAt(x, y)` and `onDirectionChanged`, plus the static
  `setFacing(i, r)`, `setFacingFrom(i, s)`, `setTurnMargin(i, r)` and `lookAt(i, x, y)`. These are DirectionalSprite's
  names and meanings.
- **Changed:**
  - `play(action, loop)`, with no direction.
  - `setAsset(name, action, options)`.
  - `direction` reads the direction drawn ('up', 'left', 'down', 'right') and is read-only.
- **Gone, with no alias:** `setDirection` (instance and static) and the direction argument of `play` and `setAsset`.
- **Defaults and errors:**
  - A spawned character faces south (π/2, 'down'), as a DirectionalSprite does.
  - A missing direction in the asset (clip -1) keeps the clip drawn.
  - A class that lists both `LpcAnimComponent` and `DirectionalSprite` is an error at its definition: the facing has one
    owner.
- **Callers to update:**
  - Scenes: lpcCrowdScene (its walkers go to `facingFrom = 'velocity'`, and the scene's own turning code goes) and
    lpcDeathScene.
  - Code and docs: the tests, `types/weed.d.ts`, the bible's LPC and DirectionalSprite sections, and the guide.
- **Gate:**
  - `npm run test:node` and `npm run test:demos`.
  - lpcCrowdScene's logic `STEP_MS` with 2000 walkers, before and after: the engine pass against the scene's turning code,
    expected equal or cheaper.
  - A heap pass on it: no garbage a frame.

### FC-3: each light casts the direction that faces it (`.lpc`)

Built 2026-12-09 on branch world3d, with no caster-row bits and no CPU work a frame:

- **The clip table** (pieceClipTable.js) holds an action row per `.lpc` action: the global clip it plays facing each of
  LPC_FACING's four directions. Each clip's texel [1] names its action's row and its own direction.
- **The cast shader** (spriteIndexed.js `weedCastClip`, WebGL and WebGPU) takes the light's ray on the floor at the
  caster: the sun's (`-uSunK.xy`) or the row's lamp (from `uLampTiles`). It turns the drawn direction by the light's
  turn in whole quarters, the rule a DirectionalSprite's sun and lamp frames follow (`prepareSunFrames`,
  `lamp_frame_cold`). It then casts that direction's clip of the same action, with the entity's clock, so the shadow's
  step matches the drawn one. The ray's nearest axis gives the quarter, with no arctangent. A mirrored root turns the
  other way.
- **A root's instances** are the most layers of its action's four clips (`pieceClipMaxLayers`), so every direction's
  layers are cast.
- **No CPU path**: since DX-ONEPATH, piece roots cast only on the GPU.
- A direction the action lacks, or a light straight above, casts the drawn clip, as before.
- **Gate:**
  - Captures on both GPUs and both backends (`compareCaptures`). A side sun casts the profile. Standing, walking and lying,
    at sun 135, 45 and 180, and under a lamp.
  - The GPU time of the sun-map and lamp-map draws (`glFrameRecorder --gpu-draws`, `webgpuFrameRecorder`) on
    lpcCrowdScene `?lit=1`: expected level, one table read a vertex.
  - Pre-render's `STEP_MS`.
- **What it does to N-492** (a standing card's shadow starts off one foot): it closes the gap when the sun is to a side.
  It does not on the diagonals, which sit 45° from the nearest of four directions; those still need N-492's own fix.

### FC-4: docs and record

- NEXT_RELEASE (what an existing game sees: the removed calls, `play` and `setAsset` without a direction, the save format),
  the bible, and a DEVLOG entry.
- The register's record, with the numbers that decided each gate.

## Order and cost

- **Order.** FC-1 and FC-2 touch no shader and can start at once. FC-3 changes the piece cast in spriteIndexed.js and
  lampShadowMap.js, as N-509 (the `.lpc` reader takes `tilt` instead of `groundY`) does, so it waits for N-509.
- **Sittings.** One browser at a time on this PC: the sitting holds `tests/results/SITTING.lock` for all its runs, in a
  slot agreed with the session that merges to main.
- **Estimate** (my hours, from reading the code paths, plus sittings):

  | Item | Hours |
  | --- | --- |
  | FC-1 | 3–4 |
  | FC-2 | 2–3 |
  | FC-3 | 5–7 |
  | FC-4 | 1 |

## The owner's answers (2026-12-09)

1. `setAsset(name, action, options)` always starts a character facing the camera; a game writes `facing` after.
2. `direction` stays readable as a name ('up', 'left', 'down', 'right'), as DirectionalSprite's `direction` is.
