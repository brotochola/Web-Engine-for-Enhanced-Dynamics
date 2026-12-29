# DX-GPUANIM — animation frames picked on the GPU: sheets, DirectionalSprite, Adobe Animate and `.lpc` characters

Written 2026-11-30 from main at 1dfa910e and the owner's fork at 8a9d357 (the `.lpc` format as the owner fixed it
that evening), after three code reads and a review of the draft against the code. Register row `DX-GPUANIM`; the owner
started it on 2026-11-30. It supersedes E-145's note (`ADOBE_GPU_PLAN.md`) and reopens E-361's design A.

## Context

- **The fork.** The owner's LPC generator fork exports characters as piece animations (`.lpc`):
  - an atlas of pieces;
  - document version 3 (owner, 2026-11-30): each frame defined once, a list of layers (piece, x, y, r, sx, sy, a) and
    its points; each action a sequence of steps (a frame, a duration in ms, events).
- **Its GPU mode.** The benchmark's raw WebGL2 mode:
  - keeps 16 B per character on the GPU and sends one clock uniform a frame;
  - the vertex shader picks the frame through a LUT and expands the pieces (instance = layer k of character c);
  - it is pixel-identical to the Pixi reader.
- **The owner's GTX 1650 run** (Chrome 158, 20 000 characters, 13 layers max, one run of 120 frames):

  | mode | CPU/frame | GPU/frame | upload/frame |
  |---|---:|---:|---:|
  | layered (Pixi, one particle per piece) | 24.2 ms (30 fps) | 5.0 ms | 31.7 MB |
  | baked (Pixi, the whole 64×64 cell) | 2.1 ms | 4.4 ms | 1.2 MB |
  | **gpu** | **0.7 ms** | **1.8 ms** | **310 KB** |
  | gpu-cpuframe (the CPU picks the frame) | 1.2 ms | 2.2 ms | 388 KB |

  - The big win is **expanding the pieces on the GPU**. Picking the frame on the GPU adds only about 0.5 ms of CPU at
    20 000 characters.
  - 20 000 did not reach the GPU's ceiling. GPU times at 5k and 10k are noisy (the card downclocks under low load).
- **WeedJS today — sprite frames.** They advance in pre-render's emit (`wasm/preRenderEmit.c`, `sprite_row`,
  `persist_walk`):
  - an accumulator per entity, at most one frame per pre-render frame;
  - only rows in a queue advance, so off-screen sprites are frozen and off-screen one-shots never end;
  - a sprite in two queues advances twice;
  - in keyed mode every frame change is a texture-only mark: 3 600–3 800 a frame at Predator crowd 2.5. Since E-361
    design B that costs 0.14–0.34 ms a call on WebGL (R-2085).
- **WeedJS today — Adobe Animate.**
  - Characters expand on the CPU into one queue row per piece (`adobe_root`). At adobeAnimateScene's minimum zoom,
    pre-render spent 696 ms/s (`emit_rows` 44 %, pack 28 %) and Pixi copied about 15 MB a frame (R-0645).
  - Any type-6 row turns off persist, keyed frames, G-buffer words and shadow textures for that frame (N-187).
  - `adobe_advance` steps every active character, visible or not.
  - The cull ignores the character's scale and rotation.
- **What this plan supersedes.**
  - It replaces E-145's design note (`docs/internal/ADOBE_GPU_PLAN.md`).
  - It reopens E-361 design A (parked 2026-11-28) and answers its four objections (section "E-361's objections").

### The owner's decisions (2026-11-28 to 2026-11-30)

- The engine plays "animated sprites", not clothes: the generator builds the characters and the `.lpc` format stays.
  Maximum entities is the goal.
- **One runtime, two components.** Adobe and `.lpc` share one piece-animation runtime (tables, clock, shader) but keep
  two components: `AdobeAnimComponent` stays, and a new component plays `.lpc`.
- **An animation that is not seen does no work.** With a clock nothing advances: the frame is computed from the time,
  only when something draws or asks.
- **`setAnimation` to a different animation restarts at frame 0.** A DirectionalSprite turn (same group, other
  direction) keeps the phase, as today.
- **Adobe frame labels become events**, like the `.lpc` frame events.
- **Height and normal maps for `.lpc`** come from the fork, inside the file (phase F). The engine only reads them.
- **In and out of scope.** The fork-style crowd layer is in scope as the last phase. Animated decorations are not.
- **Public names.** Every new public name (component, methods, hooks, the `static assets` key, config keys) is
  approved by the owner before the merge that exposes it.

## Reference material

### The fork

`https://github.com/brotochola/Universal-LPC-Spritesheet-Character-Generator-extended`, read at 8a9d357.

Read-only sparse clone, from Git Bash, in its own empty folder:

```
MSYS_NO_PATHCONV=1 git clone --depth 1 --filter=blob:none --sparse <url> lpcx && cd lpcx && \
MSYS_NO_PATHCONV=1 git sparse-checkout set --no-cone '/sources/extended/' '/scripts/profile/' '/tests/profile/' \
  '/tests/node/scripts/profile/' '/tools/extended/' '/tools/extended-viewer/'
```

| Fork file | What to take |
|---|---|
| `scripts/profile/gpu-crowd-pack.ts` | **The table format** (see the list below). |
| `scripts/profile/gpu-crowd.ts` | **The shader and the passes** (see the list below). |
| `scripts/profile/gpu-crowd-compare.ts`, `tests/profile/gpu-crowd_spec.ts` | The correctness bar: pixel-identical to the reader for every action × direction × 13 times. Also a synthetic character with 30°/12.5° turns, ×2/×0.5 scales, alpha, soft pieces, a missing piece, `loopFrom` and a one-shot. Port that character as a WeedJS fixture. |
| `tests/node/scripts/profile/gpu-crowd-pack_spec.ts` | Byte tests of the tables. Port them to `tests/node/`. |
| `tools/extended-viewer/index.html` | The reference reader: `ExtendedSheet` (anchor = pivot / size, rest position at + pivot), `ExtendedClip` (`ends`, `loopStart`, `indexAt`), `readLpc`, `ExtendedCharacter.play` / `update` (events and points per frame). |
| `sources/extended/format.ts` | Document version 3 (owner, 2026-11-30; see "The `.lpc` document, version 3" below): `ExtendedDocument`, `ExportedPiece` (`rect`, `at`, `pivot`), `ExtendedLayer` (p, x, y, r, sx, sy, a), `frames` (the only table of frames: `layers`, `points`), `ExtendedAction` (`loop`, `loopFrom`, `source`, `ground`, directions up/left/down/right of steps `{ f, t, events }`). |
| `sources/extended/lpc-file.ts` | The `.lpc` container (version 2, owner 2026-11-30; Pack2 is gone): a renamed zip, entries deflated (the browser's `CompressionStream`). `lpc.json` = `{format: "lpc", version: 2, doc, character}` names the document (`character-extended.json`, `format: "lpc-extended"`, version 3) and the generator's `character.json`; the document's `meta.image` and `meta.maps.normal` / `meta.maps.height` name the PNGs; `credits.txt` and `credits.csv` ride along. |
| `sources/extended/atlas.ts` | Why standard frames are 2–5 pieces: split by layer group, deduplicated, checked pixel by pixel. |
| `tools/extended/README.md` | The format spec. Its "GPU crowd renderer (WebGL2)" section has the table sizes (male character: 97 actions, 388 clips, 12 043 layers, atlas 2.8 MB, tables 260 KB) and the limits. |
| `scripts/profile/viewer-bench*.ts`, `viewer-bench.html` | The benchmark: modes, the action set (`shotgun_walk`, `shotgun_shoot`, `revolver_aim_walk`, `die_shot_knockback`, `walk`), seeding, movement. The model for the WeedJS crowd scene. |

What to take from `gpu-crowd-pack.ts`:
- `packLayer`: the 16 B layer word.
  - Quarter turns and ±1 mirrors become 2-bit U/V codes with an integer origin in 1/16 px.
  - Anything else is `LAYER_GENERAL`, with a 32 B side row.
- `frameWord`: the first layer in 24 bits, the layer count in 8 bits. With document version 3, one frame word per
  **unique frame** (its layer block packed once); several steps point to the same word.
- `packCharacter`: the clip table and the LUT.
  - Each LUT slot lasts `q` ms, where `q` is the GCD of the clip's frame durations, so every frame boundary is a slot
    boundary.
  - One extra slot holds the last frame of a one-shot.
- `lutFrame` / `indexAt`: the frame rule, in integers.
- `writeAnim` / `readAnim`: the 8 B record (start u32 ms, clip u16, rate f16).
- `elapsedMs` (wrap-safe), `hasPartialAlpha`, `depthBits` / `depthKey`, `dirtyRuns`.

What to take from `gpu-crowd.ts`:
- `VERTEX`: elapsed → loop, `loopFrom` or hold → LUT → frame word → layer k → integer or GENERAL placement. A layer the
  frame lacks, or one that belongs to the other pass, collapses to a degenerate quad.
- `FRAGMENT`: pass 0 alpha-tests, pass 1 blends premultiplied.
- `GpuStage.render`: two passes.
- `GpuCrowd`: the records, the dirty runs and `frameAt`.

### Engine precedents to reuse
- GPU particles' record fetch by instance: `gpuParticleTextureVertex` (E-157), and WebGPU storage indexed by
  `instance_index` (E-570).
- `packAnimStartLookup` / `uAnimStart` (animation index → first texture id; `src/render/pixi/assets.js`).
- E-189's texture-only keyed update and E-361 design B's dense held array (`pack_keyed` / `keyed_send_marked` in
  `wasm/gpuPack.c`; region `pixiKeyHeldTex`).
- The keyed scatters: `src/render/webgl/staticsScatterGl.js`, `src/render/webgpu/staticsScatterGpu.js`.
- `uMapsLut`'s pattern for a per-program table resource (E-496).
- `Time.simNowMs` / `readSimNowInto` (`src/core/timeScale.js`).

## The design

### One model: clips

Everything animated is a **clip**: a run of frames played against a clock. A frame is one texture id, or a list of
**layers**. A layer is a texture id (a bigAtlas frame, the row of `uTexLut`) placed in the clip's space.

| Source | Clips | Frame | Time unit, rate |
|---|---|---|---|
| Sheet animation | today's animations; no new table: `tid = animationFrameStart[g] + frame` | 1 texture id, uniform durations | unit = one frame; rate = `animationSpeed × 60 / 1000` frames a ms (today's meaning) |
| DirectionalSprite | the direction table's animations (group × direction) | as sheets | as sheets; a turn changes the animation and keeps `start` |
| Adobe Animate | one per compiled clip (`AdobeAnimCompiler.compile` already flattens every frame) | 1–28 layers, mostly GENERAL | unit = one Adobe frame (uniform); rate = fps / 1000 × `playbackRate` |
| `.lpc` | one per action × direction | 1–13 layers, integer codes (RotSprite pre-turns other angles) | unit = ms (`t`, varies by frame: LUT by GCD); rate = playback multiplier |

**Uniform clips** (sheets, DirectionalSprite, Adobe) need no LUT: the frame is `t` itself. Only `.lpc` clips use the
GCD LUT.

### The record and the clock

**Keyed path: the record lives in words 4 and 6 of the keyed statics row.** The row stays 12 words.
- Word 4 is unused today: `sprite_static` writes 0 there, no shader reads it, and `resetKeyedHeld` uses it as a
  sentinel (update that).
- Word 6 holds the texture as float bits.

| Word | Bits | Content |
|---|---|---|
| 4 | 0–29 | `start`: sim ms, wrapping at 2^30 (`elapsed = (now − start) & 0x3fffffff`) |
| 4 | 30–31 | loop mode: the clip's own, forced loop, forced once |
| 6 | 31 | "animated" mark (a texture word is a positive float, so its sign bit is free) |
| 6 | 16–30 | clip: an animation index for sheets, or a piece-clip id (32 768 ids) |
| 6 | 0–15 | `rate` as f16, in clip units per ms; 0 means frozen, and `start` then holds the frozen time in units |

- Fallback, only if 32 768 clips or f16 rates prove short: one dense texel per key appended to the same statics
  texture or buffer. It needs no new binding, but costs capacity.
- **Component columns** hold the same values. For sheets and DirectionalSprite (built in phase 1):
  `SpriteRenderer.animationStart` (u32) and `SpriteRenderer.animationRate` (f32 holding the f16 value). Later
  `AdobeAnimComponent`, where they replace `time` and `playing`, and the `.lpc` component.
- **The logic side owns the anchor; the emit only reads it** (phase 1, measured).
  - The setters keep the two columns. Pre-render never writes them.
  - Keeping the anchor in pre-render's emit cost the kernel 9–14 % on Predator's mix, even on frames where no anchor
    moved: the rare path's code in the row loops was enough.
  - With the setters owning it, the emit reads two columns per sprite, as the old accumulator did: −3.4 % in the kernel.
  - The facade's `animationSpeed` goes through the setter. A raw `SpriteRenderer.animationSpeed[i] = x` does not
    re-anchor: write `animationRate` too, or call the setter.
- **New queue columns** carry them to the pack (`COL_TEXTURE` is u16).

**The frame rule** is identical on the CPU and the GPU:
1. `t = frozen ? start : uint(float(elapsed) × rate)`. The rate is quantised to f16 on both sides (one helper,
   tested).
2. Loop: `t = loopStart + (t − loopStart) % (duration − loopStart)`. Otherwise `t = min(t, duration)`.
3. Uniform clip: `frame = t`. `.lpc` clip: `word = LUT[lutBase + t / q]`.
4. Precision: exact while `elapsed < 2^24` ms (4.6 h) at rate ≠ 1; past that, ±1 unit. `play` re-anchors `start`.

**One clock per picture.**
- Pre-render stamps each queue frame with the sim time it picked its CPU frames at.
- Pixi sets `uAnimNowMs` from that stamp, so the CPU (`qTexture`, split fallback, opaque selection, mirror) and the GPU
  pick the same frame.
- The clock is `Time.simNowMs`: `Time.scale` freezes every animation on pause or hitstop. A main-thread stall past its
  100 ms hold stalls animations, as it does GPU particles.

**Writes.**
- `setAnimation` to a new animation sets `start = now` (frame 0).
- A DirectionalSprite turn changes only the clip.
- `setAnimationSpeed` re-anchors `start = now − t / rate'` so `t` stays continuous. It is skipped when the f16 rate does
  not change, or when `|Δrate| / rate < 1/64`.
  - Phase 0 counts how many re-anchors Predator's walkers (N-170) would still make, because they set a speed every
    tick and could cancel phase 4's gain.
- Start and rate can tear between two writes. The re-mark (`keyedDirty`) settles it on the next frame.
- Spawn (`resetRow`) and save/load include the record.

**The CPU keeps picking the frame for every queued row.** It is one rule evaluation and writes `qTexture` / `aFrame` as
today, because several readers need it:
- split frames: keyed frames pause for 30 s after the loss check, or the kernel declines a frame;
- persist;
- the y-sort foot line;
- opaque selection;
- `_mirrorKeyedStatics` / `staticsMirror`;
- sun and lamp frames.

What the GPU path removes is the marks and updates: in keyed mode, animation never marks a key.

### What replaces each CPU consumer of the frame

| Consumer | Today | Instead |
|---|---|---|
| `onAnimationEnd` | pre-render `R_ENDS` → `_spriteAnimationEnded` / `_adobeAnimationEnded` → `Messages.sendSystem` → `logicWorker._deliverAnimationEnd` | **Logic** (see the steps below). Fires off screen too. |
| Events and points | none today | `onAnimationEvent(name)`: logic fires every frame crossed since the last tick, wraps included. `.lpc` step events (version 3: on the step, not the frame) and Adobe labels compile to per-step event bits. `getAnimationPoint(name, out)` reads the current frame's point (on the frame) through pose, scale and flip. |
| Cull extents | `updateBounds` uses the first frame; Adobe's `applyClipBounds` ignores scale and rotation | Clip bounds (the union over frames) × scale, as a rotated extent |
| Foot line | `entityLastTextureId`, `_storeEntitySortY` | The rule's frame (`aFrame` / `qTexture` keep being written) |
| Sun and lamp frames | `keyed_sun_frame` / `sun_cols KS_FRAME`, `sunFrameFor`, `applySunFramesFor`, `applyLampFramesInto` read `aFrame` | Unchanged while the rule writes `aFrame`. With GPU pieces (phase 6), casters place the frame's shadow layer. |
| `_mirrorKeyedStatics`, column passes | read word 6 as a texture id | Decode the record, or read the row's `qTexture` |
| Opaque selection | `opaque_keyed_rows` reads `COL_TEXTURE` | Unchanged for sheets. For pieces, per-layer opacity from the tables. |

How logic replaces `onAnimationEnd` (built in phase 2 for sprites):
1. One per-entity SAB column, `SpriteRenderer.animationEndSeen`: the play whose end was told, as its start + 1. A play
   is its start: another animation, a sheet, a group or a spawn restarts the clock, so a new play needs no serial. A
   re-anchor carries the column to the new start (the same play).
2. Each logic worker scans the hook types after the ticks and the directions, split as the ticks are: block ranges of
   the active list, the forced rule for pinned entities, this frame's bucket for a type that ticks every N frames. Not
   the Messages rule (`pins[t] ?? t % W`): that would have every worker walk every list. The hook runs on the worker
   that ticked the entity.
3. It recomputes the end at check time (`clockUnits` against `SpriteSheetRegistry.frameCountOf`), since rate
   re-anchors move it.
4. It fires once through a compare-exchange on the column, so two workers that both see an entity (a list moved it
   between their reads) tell it once. An inactive entity is skipped, and `DirectionalSprite` group names resolve when
   firing.

### The GPU side

**Where it applies.**
- GPU frames live where keys live: keyed frames (`rendererBackend.keyedSpritesEnabled`, which needs `indexedSprites` and
  `packGpuSprites: 'pixi'`).
- Predator uses keyed frames. The engine default does not, and this plan does not change the default.
- Split, indexed and plain frames, custom layers and render-target layers use the CPU frame (and, for pieces, CPU
  expansion), reading the same tables.

**Resolve the texture in the indexed programs, not in the base shader.**
- `aInstTexId` is resolved inside `spriteIndexedVertex` / `spriteIndexedWgsl` (`src/render/spriteIndexed.js`), where
  `weedS1` is decoded: if word 6 is animated, it becomes the rule's texture id.
- The base `instancedSprite.vert.glsl` and its `int tid = int(aInstTexId + 0.5);` line stay untouched. They are exact
  `replaceOnce` anchors for `faceMap` (`unshadedMaskVertex`, `faceMapVertex`), `pixelDepth` and the shadow shader,
  which also reads `fract(aInstTexId)`.

**The anim table.**
- One u32 table with sections: clips, LUT, frames, layers, and side rows stored as float bits.
- WebGPU: storage at group 2 binding 9. The vertex stage uses at most 5 of its 8 storage buffers.
- WebGL: a `usampler2D` that follows `uMapsLut`'s per-program pattern. About 6 of 16 vertex texture units are in use.
- Every layout that binds `uStatics` adds it: `instancedSpriteIndexedGpuProgram`, the keyed opaque program,
  `sunShadowGpuProgram` (statics), and the lamp and volume programs.
- No new vertex attribute.

**The anim-only update.**
- E-189's texture-only update grows to carry words 4 and 6: the key plus two words.
- E-361's dense held array becomes 2 words a key.
- Pre-render stops marking `KEY_TEX_ONLY` for animation in keyed mode.

### Pieces on the GPU (phase 6): the instance model

**Pre-render** keeps one row per piece character: it collects, culls by clip bounds and sorts, with no expansion. The
keyed pack expands each such row into `L_clip` instances (the clip's maximum layer count, 3–5 for an LPC walk, about 14
for Adobe willian). Consequences:
- The by-row stream becomes **u32** (`row | k << 24`; as a float it is not exact above 2^24). This touches `aInstRow`,
  `spriteRowsWgsl` and `opaque_keyed_rows`.
- `pack_keyed` gets an **instance counter and capacity** separate from rows. The arena and the G-buffer region are sized
  by instances. The painter depth denominator becomes the instance capacity (`opts.depthDenom`); `OPAQUE_MAX_ROWS`
  counts instances.
- Keyless keys come from a row ordinal (`keyBase + rowOrdinal`), not from the draw slot.
- E-193 marks are set once per row.
- **Proxies and chunks:** the pack writes a row → first-instance prefix array. `upperBoundByKey` (over queue rows in
  `pixiWorker._applyLocalProxies`) maps its row bound through it.
- **Pixel depth:** the painter step comes from the row ordinal, not the instance's low bits (the N-462 class of bug).
  Pieces are placed in local space and keep the root's position and foot (`DEPTH_FOOT_GLSL`, the face map's `vFootY`).
- **Opaque pass:** per-layer opacity from the tables (`LAYER_TRANSLUCENT`, soft pieces). An opaque-pass instance whose
  layer is translucent collapses; the blended pass draws every layer in painter order.
- **Casters and `staticsMirror`:** casters expand like the colour pass (`L_clip` instances): every layer casts, standing
  on the clip's `ground`. Measure whether one layer would be enough before cutting it down. Adobe today casts only the
  piece with the largest y. Built (phase 6 step 7): every layer casts, expanded by Pixi after the caps, which count
  characters; one layer would not do for Adobe, and every layer cost +0.39 ms of the GTX 1650's shadow passes at 2 000
  willians (R-2217).

### Ground, altitude and maps (the fork's final `.lpc` format)

- **One camera, declared once.** The `.lpc` says `meta.camera = { "view": "lpc", "yIsHeight": true }`.
  - Everything is drawn with LPC's fixed 3/4 camera.
  - Inside the cell, the y above the ground point is height above the floor, in every frame.
  - Nothing tilts per frame, piece, layer or animation. A body lying down is always drawn side-on (falling backwards
    also ends side-on), so the rule always holds.
- **Ground: once per action and direction.** `ground` is the feet's point in the cell, constant for the clip:
  - about [32, 62] facing the camera or away;
  - about [34, 62] facing left and [30, 62] facing right (35 and 29 for the female body).

  The clip table carries it. It is the clip's pivot for placement, the foot for the y-sort and pixel depth, and the base
  of the shadow cards. The entity's world position is that point.
- **The trap it avoids.** The engine measures each frame's base from its lowest opaque rows when the atlas is packed
  (`src/render/frameBase.js`, written into `uTexLut` by `lutBaseFloats`). Pieces never use their own frame's base: a
  flying head would stand on its chin. They use the clip's `ground`.
- **Altitude.** A pixel's height above the floor is `ground.y − pixel.y` in the cell, scaled by the engine's projection,
  plus the height map's relief. A body drawn higher (a jump, a blast) is already in the air, and its sun shadow lands
  away from it.
- **The projection (a, b) is the engine's** (the scene's camera). The `.lpc` does not define it.
- **No sliding inside the cell.** Characters never move across the floor within the cell. Knockback and blast travel
  are game code, with the distances in the fork's README ("Blast knock-back in a game").
- **Maps.** The `.lpc` brings `maps: { normal, height }`: two PNGs with the same rects as the colour atlas, with
  `meta.maps = { heightScale: 16, space: "card" }`.
  - Normal in card space: x across the sprite, y up, z towards the camera.
  - Height: relief, how far the pixel stands out of its card, in px × 16.
  - Pre-turned pieces bring their maps already turned. The engine turns the normals by each layer's own `r` and mirror
    (the U/V codes, or the GENERAL side row) when it shades.
  - With the lights on, the normal map goes into the twin page at the pieces' rects (N-519, 2026-12-09: a normal map
    alone, so `'normalOnly'` where nothing else brings heights). The relief stays out of the light and the shadows
    (owner, 2026-12-09): it is how far a pixel stands out of its card, not a height above the floor.
- **Flying pieces are particles.** `die_blown` is no longer an animation: the engine's particle system throws the
  pieces. The cut-outs (head, arms, torso, legs) come in the document's `parts`, with their maps. The importer
  registers each part as a named texture particles can use, because particles cannot pick sheet frames.
- **Adobe** uses the clip pivot (the entity's foot) as its ground.
- **Both paths.** The CPU path (type-6 rows) follows the same rules.
- **The keyed pose-stream form** (not by row) declines frames with piece roots.
- **Fallback.** Split frames cannot draw unexpanded roots, so:
  - the loss check never pauses keyed frames while roots are queued;
  - on a frame the kernel declines, pre-render expands roots on the CPU (type 6, reading the same tables). The pack's
    decline flag must reach pre-render one frame ahead, or that frame draws roots as nothing: define and test which.
- **Placement:** the LUT trim gives `trim.xy + quad · trim.zw`; then the layer transform (integer U/V or GENERAL);
  then the root, `(p − clipPivot) · scale` (sign = flip), rotated, plus the pose. Use the clip pivot, not
  `anchor × size`.

### Atlas and limits

- `.lpc` pieces enter the bigAtlas as **anonymous frames**, one per distinct rect. They do not become one-frame
  animations: those make chunk sheets per 256 (`addBigAtlasChunks`), and `spritesheetId` caps at 255.
- They keep `at` and `pivot` through trimming.
- Their measured frame base (`frameBase.js`) is not used for shadows or depth: the clip's `ground` is (section
  "Ground, altitude and maps").
- Load-time checks with clear errors:
  - u16 texture ids (`COL_TEXTURE`, `aLastTex`, `pieceTextureId`);
  - the single atlas page (`assets.maxAtlasWidth` / `maxAtlasHeight`);
  - the baked-atlas path;
  - 32 768 clip ids.
- `.lpc` clips (388 per character) never go through `SpriteRenderer.animationState`, which is u8: the `.lpc` component
  has its own clip column.

### E-361's objections, answered

1. **"The CPU clock advances only while drawn."** Off-screen work is what the owner does not want. A clock gives none,
   with no state, and fixes off-screen one-shot ends.
2. **"Walkers set a new speed every tick."** Re-anchor with the f16 and 1/64 skip, as an anim-only update. Phase 0
   counts how many remain.
3. **"The CPU clock is needed for ends and culling."** Ends move to logic; culling uses clip bounds; the CPU still picks
   the frame for its other readers.
4. **"The statics row is full."** Words 4 and 6 carry the record.

The LUT by GCD adds what E-361 lacked: frames of different durations in one fetch.

### What each kind of scene gains (set expectations before measuring)

- **Adobe or `.lpc` characters:** the large win. Phase 6 turns 13–28 queue rows per character (60 B each, plus the
  pack and Pixi's copy) into one row plus 8 B per piece instance. The fork's GTX 1650 run puts the order of magnitude at
  CPU 24 → 0.7 ms and upload 31.7 MB → 310 KB at 20 000 characters, on its own renderer.
- **Sprites and DirectionalSprite only, like Predator light3d:** small.
  - Phases 1–3 keep pre-render's work about the same: the CPU still picks every queued row's frame for its readers.
    They fix behaviour: off-screen one-shots end, the double advance in two queues goes, a new animation starts at
    frame 0.
  - Phase 4 removes the animation's keyed marks: 0.14–0.34 ms per Pixi pack call on WebGL (Radeon, R-2085), about
    nothing on WebGPU (bound by its pose gather, E-567), less whatever phase 0's re-anchor count takes back.
  - Predator's real loads are elsewhere. Pre-render (R-1100, crowd 2.5): `emit_rows` 28 %, lights
    (`stamp_light_range`) 27 %, `collect_sprites` 16 %, the order 12 %. Pixi: half waiting, the keyed pack 8 %.
  - Do not sell this plan as a Predator speed-up.

## Phases

Each phase is its own branch, merge, register record (same day) and DEVLOG entry. Performance commits carry their
numbers.

**Start conditions:**
- The owner lifts the hold (2026-11-29).
- The agent working now has finished, and its work is on main.

**Before starting:**
- Read `docs/internal/HOW_WE_MEASURE.md`, `ENGINE_CODE_RULES.md` and `ADOBE_GPU_PLAN.md`.
- Partition files before using parallel agents.

### Phase 0 — bookkeeping and tools (docs, then tools commits)
- Copy this plan into `docs/internal/GPU_ANIMATION_PLAN.md`.
- File `DX-GPUANIM` and point E-145, E-361, E-203 and N-187 at it (`node scripts/hypotheses.mjs record …`). The owner
  ranks it.
- A counter in `keyedPackProbe`: rate re-anchors a frame that would pass the f16 and 1/64 skip, at Predator crowd 2.5.
  Marks by cause are already on record (R-2085).
- Test assets:
  - one `.lpc` exported by the owner (received 2026-11-30: `character_male`, 1.7 MB, its credits inside the zip);
  - the fork's synthetic character as a fixture.
- `tests/bench/stressScenes/lpcCrowdScene.js`: N characters of one `.lpc` playing the fork bench's actions, seeded and
  moving, with knobs `?count` and `?zoom`. It first runs on phase 5's CPU path.

### Phase 1 — the frame rule on the CPU for sheets and DirectionalSprite (2a)
**Built on `dx/gpuanim`** (5016197d, e7010446).
- Anchor columns on `SpriteRenderer` (`animationStart`, `animationRate`), kept by the setters in
  `src/components/spriteRenderer.js`:
  - `startAnimationAt`: a new animation, `setSpritesheetAt`, a DirectionalSprite group or pin, and a spawn restart it;
  - `retimeAnimationAt`: `setAnimationSpeedAt` and the facade re-anchor it;
  - the rule's arithmetic is in `src/util/animationClock.js`.
- `src/components/directionalSprite.js` `resolve`: a turn changes the clip and keeps `start`.
- `wasm/preRenderEmit.c` `sprite_row` / `persist_walk` compute `aFrame` / `qTexture` from the rule (`clock_units`,
  `sprite_frame`). Every reader stays unchanged. Pre-render reads the clock once a frame (`_clockNow`).
- Follow up in `tests/reference/preRenderEmitJs.mjs`.
- Effects: off-screen sprites cost nothing; the double advance in two queues is gone; a new animation starts at frame 0.
- Tests:
  - `tests/node/directionalSprite.test.js`: phase kept across a turn;
  - restart on a new animation;
  - two queues advance once;
  - the persist path's parity.
- Measure: the emit kernel microbench, then the Predator gate (ABAB). This is a hygiene change: it stays unless a
  primary worker gets 3 % or more worse.

### Phase 2 — ends move to logic (2b)
**Built on `dx/gpuanim`.**
- `SpriteRenderer.animationEndSeen` (steps above). The scan is `_scanAnimationEnds` in `src/workers/logicWorker.js`,
  beside `_deliverAnimationEnd`; frame counts by number from `SpriteSheetRegistry.frameCountOf` (a table filled on
  first use).
- `R_ENDS`, the kernel's end list and its region (`emitEnds`), `_spriteAnimationEnded` and its per-entity
  memory are gone. Adobe's ends stay on pre-render's message until phase 3.
- A looping animation set to play once (`setAnimation` with the animation it plays, `setAnimationLoop(false)`)
  finishes the cycle it is in (`clockCycleStart`). With phase 1's clock it jumped to its last frame and ended at once.
- Tests (`tests/node/animationEnd.test.js`): an end with no pre-render, once a play, another play ends again; a
  re-anchor moves the end and does not repeat a told one; a loop set to play once; DirectionalSprite group names
  through a turn; the block split, the forced rule and a decimated type's bucket; two workers seeing one entity; an
  inactive entity and a type without the hook.

### Phase 3 — Adobe on the rule (2c), then delete the emit's clock
**Built on `dx/gpuanim`.**
- `AdobeAnimComponent` holds the anchor (`animationStart`, `animationRate`, `animationEndSeen`); `time` is gone and
  `playing` means "not paused" (the rate is 0 while it is 0). `play`, `setAsset`, `gotoAndStop`/`gotoAndPlay`,
  `pause`/`resume` and the new `setPlaybackRate` (and the facade's `playbackRate` setter) keep it, through
  `clockRetimeRaw` (the 1/64 skip). The rate is `clockRawFps(frameRate, playbackRate)` as an f16.
- `adobe_advance`, its list region (`emitAdobeList`), the JS advance and the kernel's `js_fmod`/`js_toint32` are gone;
  `adobe_frame` takes the frame from `clock_units` and `sprite_frame`.
- The cull: `sqrt(halfW² + halfH²) × max(|scaleX|, |scaleY|)` round the pivot.
- Ends: `_adobeEndAt` in phase 2's scan (types with an `AdobeAnimComponent` get entries with `adobe: true`).
  `MESSAGE_ANIMATION_END` and `Messages.sendSystem` are gone; the inboxes exist for `onMessage` only.
- `ADOBE_MS` (its slot is fixed) now times the Adobe cull and collect, nested in `COLLECT_MS`.
- The accumulator regions `emitFrame` and `emitLastTexture` stay: the sprites' frame readers (persist, sun and lamp
  frames, the foot line) read them.
- Measured (R-2211): adobeAnimateScene at the minimum zoom, phase 2 against phase 3, 4 pairs, Chrome on the GTX 1650:
  pre-render 8.775 → 7.371 ms (−14.7 %, 0/4 worse); 4.7 % fewer queue rows (the cull now scales), −11.8 % a row.
- The `AdobeAnimComponent` record replaces `time` and `playing`. `currentFrame`, `gotoAndStop` (frozen), `pause` and
  `resume` map to it.
- `adobe_advance` goes. `adobe_root` takes the frame from the rule.
- The cull uses clip bounds × scale (`collectVisibleAdobeAnimations`).
- Ends go through phase 2's path.
- Then delete the accumulator regions (`emitFrame`, `emitAccum`, `emitLastTexture` in `src/util/renderQueueMemory.js`)
  once nothing reads them.
- Tests: `preRenderEmitAdobe.test.js` against the updated reference, plus `adobeAnimStatics`.
- Measure: adobeAnimateScene at `--camera-zoom min` (pre-render `STEP_MS`, with the advance gone).

### Phase 4 — GPU frames for sheets and DirectionalSprite (keyed) = E-361 design A
**Built on `dx/gpuanim`.** As built (the record's format: `src/render/animRecord.js`):
- **The record.** Word 4: start (30 bits) | loop << 30. Word 6: `ANIM_RECORD` (bit 31) | clip (15 bits: the global
  animation) << 16 | rate as an f16. A clip's first frame and frame count come from the clip table, so no forced-loop
  modes were needed.
- **Emit** (`wasm/preRenderEmit.c`): on the keyed queue only (slots `Q_ANIM_START`, `Q_ANIM_WORD`; renderQueueLayout's
  `animStart`, `animWord`), an animated sprite of a known clip that does not repeat its texture carries its record.
  - The clock moving its frame marks nothing.
  - A setter's restart, re-anchor or loop change (`KEYED_DIRTY_TEXTURE`, which spriteRenderer.js now sets) marks the
    record words alone, and so does a clip written without a setter (the last texture is outside the clip's range).
  - The record words are written with a mark only (`sprite_row`, and `persist_walk`'s keys loop), and whether a row is a
    record is decided only for a row whose texture moved or that is written. Written on every row they cost the emit
    kernel 13.5 % (it is bound by its stores); now 3–5 % (keyed microbenches).
  - The persist walk no longer flags record rows' frame moves, nor (E-727) the repair of one in the other buffer's rows: a
    persist frame in which only records moved does not walk over the keys.
  - The CPU still picks every frame (`qTexture`, `aFrame`) for its readers.
- **Pack** (`wasm/gpuPack.c`): `COL_ANIM_START`, `COL_ANIM_WORD` (optional columns: a queue without them packs
  textures).
  - `record_words` gives words 4 and 6 to `keyed_send` and `keyed_send_marked`, for keys under `recordKeys` (the
    entities') only: another row's slot may hold a stale record, which the pack ignores (a sprite's record left in a
    slot a shot's trail took drew it stretched along the trail).
  - A texture update is three words (row, word 4, word 6) for every form, `diff_indexed_statics` too.
  - The dense held array is two words a key (words 6 and 4).
  - The keyed caster scan writes every row's own frame (texture + 1, signed as its scale's x) into its caster row, so
    the shadow maps and the columns read a frame. The JS fallback that rewrites those frames can still write 0; the
    shadow programs decode records too.
- **Scatters**: WebGL writes the red and blue channels of the row's second texel; WebGPU's compute writes words 4 and 6.
- **Shaders** (`spriteIndexed.js`): `weedAnimTex(weedS1)` in GLSL and WGSL, injected into every program that reads the
  statics (the sprite, depth, edge, mark and opaque programs, the keyed shadow maps). It reads the clip table, `uAnimClips`:
  - WebGL: an RGBA32UI texture, the clock as the uniform `uAnimNowMs` in the uniform group `animClock`, so no
    per-frame texture upload;
  - WebGPU: a storage buffer at group 2's binding 9, the clock in its first texel (16 bytes a frame).
- **Clock**: pre-render stamps `_clockNow` into each queue slot's camera buffer (`RENDER_QUEUE_ANIM_CLOCK_OFFSET`, the
  buffer now 28 bytes). Pixi reads it with the frame (`_setReadBuffer`) into the table (`animClipTable.js`), which
  `rebuildInstancedTextureLut` fills with the atlas's clips.
- **Mirror** (`_mirrorKeyedStatics`): a record slot keeps its scale, texture -1, and stays a column candidate (its caster
  rows carry the frame).
- **Checks**:
  - the emit tests check that every record decodes (`animRecordTexture`) to the texture the CPU picked;
  - `gpuPackRecords.test.js`, `animRecord.test.js`, and a mirror case;
  - `compareCaptures` of `dxCaptureScene ?animated=1` (24 civil1 sprites held on frames, looping or not, mirrored,
    casting) against phase 3: 0 pixels differ on the GTX 1650 and the Radeon, WebGL and WebGPU; with the decode broken
    by a frame, 76 308 pixels differ on either backend (the path runs);
  - the default scene, `hour=22` and the particle scene: 0 pixels;
  - films in motion (`?animated=2`, Predator light3d with shots), both backends.
- **Measured** (premise R-2085: 0.14–0.34 ms a pack call, WebGL, Radeon):
  - `keyedPackProbe`, Predator crowd 2.5 light3d, Radeon: WebGL texture-only marks −54 %, texture updates −55 %, keyed
    upload −0.30 ms median; WebGPU upload −9 to −11 % in two pairs.
  - The emit kernel against phase 3 (25 pairs): keyed v2 −4.7 %, keyed −2.9 %, without keys −1.9 %. emit_rows is 28 % of
    pre-render at Predator (R-1100): about 1 % of its `STEP_MS`, under the 3 % hygiene bar.

### Phase 5 — clip tables and `.lpc` on the CPU path
**Handoff (2026-11-30).** Phases 1–4 are on main (merge 07956d10; records R-2208 to R-2212). Start phase 5 in a fresh
session on a new branch from main:
- The owner's export: `d:\temp\character_male_2026-11-30T23-14-02.lpc` (zip version 2, see "Reference material"; 97
  actions expected). Copy it under `tests/fixtures/` with its credits, as the fixture.
- Read first: this phase, "The design" (clips, record, clock), "Ground, altitude and maps", and the fork files in
  "Reference material" (sparse clone command there). Skip phases 1–4's details: they are built.
- New public names (the `.lpc` component, `play`, `onAnimationEvent`, `getAnimationPoint`, the `static assets` key)
  need the owner's OK before the merge.
- Token budget: Sonnet agents for mechanical reads and test-fake updates; verify by risk (suites always, pictures only
  for what draws differently); short docs.

**As designed (2026-11-30, after a map of the Adobe pipeline).** The CPU path reuses Adobe's, which works and is
measured, instead of new tables:
- **One clip model.** A `.lpc` clip is a clip "at 1000 fps": its clock unit is a millisecond, and its frames of
  different durations come from a LUT by the GCD (`src/core/animationClips.js`, built: `clipTiming`, `clipFrameAt`,
  tested against the fork's `indexAt` on every clip of the owner's file). Adobe clips keep uniform frames (no LUT).
- **Done:** `src/core/lpcFile.js` reads the zip, document version 3 only; the fixture is the owner's
  `tests/fixtures/lpc/rati.lpc` (version 3, female, `rotation: "nearest"`: layers turned by any angle, so GENERAL
  layers for phase 6; 92 actions, 2061 frames, 2355 steps, about 300 steps reusing a frame).
- **Done:** `LpcAnimComponent` (names for the owner) wired end to end on the CPU path: its roots are type 6 and read
  their own columns in the kernel; tested against the JS reference.
- **Done (2026-11-30, branch `dx/gpuanim-p5`):**
  - scenes load `.lpc` files (`static assets = { LpcCharacters: { name: url } }`): decoded, compiled, a sheet of their
    pieces for the atlas, registered with the Adobe assets; the lighting maps are not loaded yet (relief out of each
    piece's card, not height above the floor: a lighting step of its own);
  - pre-render collected poses into the queue's columns when no Adobe root was active, so .lpc pieces overwrote later
    roots' poses (every character drawn where the first ones stood): fixed, with a test;
  - logic: `onAnimationEnd` for a play-once action (its name, not `action/dir`) and `onAnimationEvent(name)` for every
    step event the clock passes (loops included, re-anchors carry the state, a long gap tells two passes at most);
  - the clock's fastest rate 1 -> 4 units a ms (a .lpc character plays up to 4x);
  - `parts` as atlas frames of their own names (`<asset>_part_<set>_<dir>_<fragment>`) with rest positions
    (`asset.lpcParts`) for particles;
  - `tests/bench/stressScenes/lpcCrowdScene.js` (`?count`, `?zoom`, `?seed`, `?walk=0`);
  - N-483 found on the way (the atlas packer spread small frames over its bin): fixed, lpcCrowdScene's atlas 788 x 2332
    -> 982 x 982;
  - adobeAnimateScene's jump back to idle (it read the removed `time`) through `onAnimationEnd` and `play()`.
- **Measured:** preRenderEmitAdobeMicrobench, main against the branch, 25 pairs: not slower (the branch 8 % faster, the
  same checksum; unexplained, likely code layout). lpcCrowdScene CPU path (Playwright Chromium, Radeon): about 1 640
  characters on screen (about 9 600 queue rows): pre-render `STEP_MS` 1.30-1.50 ms, Pixi 1.42-1.90 ms.
- **Phase 6's premise, the CPU path** (lpcCrowdScene `--query "characters=N&zoom=0.05"`, every character on screen,
  the runner's installed Chrome on the GTX 1650; the knob was `?count`, which the bench runner takes for itself, and the
  runner keeps one `--query`: pass them joined with `&`):

  | characters | queue rows | pre-render STEP_MS | Pixi STEP_MS | logic STEP_MS |
  |---:|---:|---:|---:|---:|
  | 2 000 | 11 912 | 1.49 | 1.94 | 0.57 |
  | 10 000 | 59 482 | 4.30 | 5.50 | 1.21 |
  | 20 000 | 118 589 | 6.77 | 8.74 | 1.14 |
- **Open for the owner:** the public names (`LpcAnimComponent`, its methods, `LpcCharacters`, `onAnimationEvent`,
  `getAnimationPoint`, `setDirection`) before the merge; the Adobe importer onto the same tables (labels as events)
  stays for phase 6's tables.
- **The asset** (`animationClips.js`): a `.lpc` document becomes the shape `AdobeAnimCompiler.compile` returns
  (clipFrameStart/Count/Rate, clip bounds, framePieceStart/Count, pieceX/Y relative to the clip's `ground`,
  pieceRotation/RotC/RotS, pieceScaleX/Y, pieceAlpha, pieceAnchorX/Y = pivot / rect size) plus per clip a timing row
  (LUT base, q | loop, duration, loopStart, ground x, y) and the LUT. No alpha and no per-frame ground in the
  owner's files. With document version 3, indexed by unique frame:
  - pieces: one block per unique frame of the document (`frames`), placed relative to the ground of the clip that uses
    it (a frame used by clips of two different grounds gets a block per ground);
  - Adobe's "frame" arrays stay one entry per **step** (clipFrameStart + step index, as `adobe_root` reads them), each
    pointing at its unique frame's piece block (`framePieceStart`/`framePieceCount`): steps that reuse a frame share
    its block, so the pieces are not repeated;
  - per step: the event bits (the step's `events`) and `stepFrame` (its unique frame); per unique frame: its points.
- **The atlas:** a `.lpc` becomes a sprite sheet config like Adobe's (`buildAtlasSpritesheetJson`: one frame and one
  1-frame animation per distinct piece rect), with its normal and height PNGs as the sheet's `normalMap`/`heightMap`,
  so the twin page takes them the way sheets do (Adobe's sheets carry no maps). `finalizeTextureIds` resolves the
  pieces. Each 256 pieces take a proxy sheet id of the 255 (as Adobe's do).
- **The registry and the directory:** `.lpc` assets register in `AdobeAnimRegistry` (one runtime). The directory
  record (`EMIT_ADOBE_ASSET_BYTES`, struct `AdobeAsset`) grows by the timing rows and the LUT; `adobe_frame` reads the
  LUT when the clip has a timing row, and `adobe_root` pivots on its ground.
- **The component** (names for the owner): columns like `AdobeAnimComponent`'s, bound to their own emit slots; its
  roots are type 6, so persist, keyed frames and the rest treat them as Adobe roots (N-187); the root picks its
  columns by which component is active. `play(action, direction)`, a turn keeps the phase.
- **Logic:** the end scan reads a LUT clip's duration; events and points (`onAnimationEvent`, `getAnimationPoint`)
  from the per-frame tables, frames crossed since the last tick, wraps included.
- **The JS reference** (`tests/reference/preRenderEmitJs.mjs`) follows the kernel.
- **New modules:**
  - `src/core/animationClips.js`: a port of `gpu-crowd-pack.ts`, with layers naming texture ids and global indices;
  - `src/core/lpcFile.js`: `decodeLpc`: read the zip's central directory, inflate each entry with
    `DecompressionStream('deflate-raw')` (browsers and Node 22 both have it), parse `lpc.json` and the document, decode
    the PNGs. No vendored decoder.
- **Importers:**
  - Adobe: from `compile` and `finalizeTextureIds`, with labels compiled to events;
  - `.lpc`: pieces as anonymous bigAtlas frames in `Scene._startAssetLoads` / `_packBigAtlas`; actions × directions as
    clips with their `ground`; `loopFrom`, events, points; `maps` into the twin page; `parts` as named textures for
    particles.
- **Tables:** a SAB copy for logic and pre-render; the Pixi upload next to `rebuildTextureLut`.
- `adobe_root` and the `.lpc` CPU expansion read these tables. The `AdobeAsset` directory and
  `preRender.adobeTablesMB` go if nothing else needs them.
- **The `.lpc` component** (names approved by the owner before the merge): `play(action, direction)`, rate, loop. It
  drives DirectionalSprite, because an action's four directions are a direction group.
- **Events and points:** `onAnimationEvent`, `getAnimationPoint`, through phase 2's scan.
- **Tests:**
  - the fork's pack spec, ported;
  - the rule against `indexAt` for every clip of the fixture at every ms;
  - Adobe willian's expansion equals today's rows within tolerance;
  - events crossed with wraps;
  - points through flip.
- **Measure:** `preRenderEmitAdobeMicrobench` (no slower), and lpcCrowdScene on the CPU path (the baseline for phase 6).

### Phase 6 — pieces on the GPU (keyed) = E-145 + `.lpc`
**In progress (2026-12-01, branch `dx/gpuanim-p6`).** Every step is committed: 1 and 3 (d61c3bdb, dc900577, e7eb44a9),
2, 4, 5 and 8 (70c22515), 7 (e2e4d7f3) and 6 (270cb6d1); the lit capture knobs 31148ce8; the record R-2217. Piece roots
draw and cast on the GPU in keyed frames, on both backends, with shadows on and with GPU particle groups among them.
- **The table** (`src/render/pieceClipTable.js`, its header is the layout): sections of the clip table every program
  already binds (`uAnimClips`: no new binding), after the sheet clips; the header texel's z and w are the piece clips'
  first texel and their count; indices are absolute. Piece clips 3 texels (timing words; first step, step count, most
  layers; pivot box, zeros for `.lpc`), steps 2 a texel (first layer, count; steps that reuse a frame share layers), LUT
  8 u16 a texel, layers 1 texel (texture | alpha u8 | form | GENERAL; P as i16 in 1/16 px or a side row; the anchor's
  f32 bits), side rows 2 texels (A, P, alpha). rati.lpc: 272 KB; all its positions are on 1/16 px, 415 of 11 807 layers
  are GENERAL.
- **Step 1 (emit):** the root row's pose holds the root's position and body × component rotation, its statics the
  root's scale, anchor, alpha and tint, its texture `PIECE_ROOT_TEXTURE` (0xffff, no frame: whatever reads the texture
  and not the record draws nothing for it, and the opaque pass leaves its instances out); word 4 = start | loop |
  `ANIM_PIECE` (bit 31), word 6 = `ANIM_RECORD` | global piece clip (`pieceClipBases`) | f16 rate; `qPieces` (u8) = the
  clip's most layers; the emit's first result = the frame's piece instances (0: `qPieces` is stale). Marks: the emit
  compares each root with what it last emitted (36 B an entity) and keeps the frame it was last one row in apart from
  `K_CHANGE`'s (tests: `preRenderEmitPieceRoots.test.js`). CPU expansion stays for an entity that also draws a sprite, a
  clip past 15 bits, one of more than 255 layers.
- **Step 2 (the keyed pack, `gpuPack.c` `pack_keyed`'s `pieces` form):** the by-row stream is a **u32** a instance,
  `row | layer << 24` (`spriteIndexed.js ROW_LAYER_SHIFT`), in every by-row frame. With `pieces` (the by-row exports'
  last argument; the queue's optional `pieces` column, `GPU_PACK_COLUMNS`' last), a row whose pieces byte is L > 0 is L
  instances (layers 0 to L - 1), each with the row's key and G-buffer words; a compile-time copy of the loop, so the
  plain frames keep their code. **Instance capacity = the rows' capacity** (the slot stream, the G-buffer words, the
  painter's depth denominator and `OPAQUE_MAX_ROWS` are sized by it already, so no memory moved): a root whose instances
  do not fit is not drawn, bit 31 of the return says so, the batch warns once ("raise renderer.maxVisibleRenderables"),
  its key still goes. Keyless keys stay keyBase + row ordinal; E-193 marks once a row. gpuPack.wasm 64 140 → 81 804 B
  (five more copies of the pack), engine.wasm 395 033 → 412 699 B.
- **Step 4 (shaders, `spriteIndexed.js` `PIECE_GLSL` / `PIECE_WGSL`):** in every by-row colour program
  (`spriteIndexedVertex` with `poseBlock`, `spriteRowsWgsl`; the aux and opaque programs derive from them) a statics row
  with `ANIM_PIECE` draws layer `aInstRow >> 24` of its clip: the clock as `weedAnimTex`, the frame by `clockFrame` or the
  timing row and LUT, the step's layers, the layer's texture, alpha (times the root's byte), anchor and A (compact form or
  side row); M = diag(sign s) A diag(|s|) is written as the base shader's turn times scale (A = R diag, so M is a turn
  times a diagonal: its first column's length and direction), the offset (P − pivot box point)·s turned by the root's
  pose. A clip the table lacks, no steps, or a layer past the step's count: no texture and no size, no quad. The base
  `instancedSprite.vert.glsl` is untouched.
- **Step 5:** the opaque kernels read the u32 row words (`opaque_keyed_rows` masks the row and copies the word;
  `opaque_keyed_slots` takes the row words on a by-row frame, `rowsByte`, instead of the pack's index list, whose order is
  rows, not instances); a root's instances fail its texture test, so they draw in the blended pass. The depth step needs
  no change (instances ≤ capacity < denominator). The WebGPU opaque by-row program reads `array<u32>`.
- **Step 8 (the handshake and the fallback), internal, no new public name:** three words of the keyed header
  (`PIXI_KEYED_HEADER` in `wasmMemoryMap.js`, 7 → 10 words): `PIECES`, Pixi's piece clips while its entity batch can
  expand roots (keyed by queue row, no GPU particle proxies: `setPieceClips`), and `ROOTS0`/`ROOTS1`, pre-render's piece
  instances of the frame in that buffer. Pre-render calls `setEmitGpuPieces` each frame: on while `PIECES` equals its own
  registry's count (`_emitPieceClips`), `FULL` is 0 and shadows are off (step 7). Pixi's `_uploadKeyed`: a frame with
  roots draws keyed even in a pause; one it cannot draw keyed (a miss, a declined pack, not by row) keeps the frame before
  on screen (`_keepKeyedFrame`: nothing uploaded, the last G-buffer word forms kept) and sets `FULL`, so pre-render
  expands on the CPU until a keyed frame. The statics mirror: a piece record is no column candidate.
- **Checked:** test:node 3911/3911, test:demos 156/156, `buildWasm --check` identical, ASan `gpuPack` (12 groups, new:
  53 by-row pieces cases, 7 opaque cases) and `preRenderEmit` (new group: 9 cases, GPU pieces on/off/alternating,
  overflow, a root with a sprite, bad clips) clean. New tests: `instancedSpriteKeyedPieces.test.js` (expansion, keys,
  records, the drop, step 8's pause and kept frame, `setPieceClips`), the worker's handshake in
  `preRenderEmitPieceRoots.test.js`, the by-row slots in `opaqueKeyedRowsWasm.test.js`.
- **Pictures** (`compareCaptures --vs e7eb44a9`, the installed Chrome on the GTX 1650; the HEAD side is the CPU path):
  lpcCrowdScene `characters=2000&keyed=1&still=1` **0 of 921 600 pixels differ** on WebGL and on WebGPU (pre-render's
  queue 2 000 rows, Pixi 11 654 instances: the GPU path ran); `adobePieceCaptureScene` (new: willian and blue_character,
  mirrored, stretched, turned and translucent roots, held frames) 404 (WebGL) and 478 (WebGPU) of 921 600 differ, at
  most 2 of 255, on the stretched and turned willians: float32 rounding of the decomposed M on linearly filtered edges.
  Bench knobs added: lpcCrowdScene `?still=1` (held clips, no walking) and `?backend=webgpu` (until then a WebGPU query
  ran WebGL).
- **Measured** (lpcCrowdScene `characters=N&zoom=0.05&keyed=1`, runPredatorAbab `--scene … --vs e7eb44a9 --fresh`, 3
  pairs each, GTX 1650, STEP_MS − WAIT_MS, CPU path → GPU pieces):

  | characters | queue rows | Pixi | pre-render | logic | drawn fps |
  |---:|---:|---:|---:|---:|---:|
  | 2 000 | 11 897 → 2 000 | 0.78 → 0.38 | 0.74 → 0.52 | 0.18 → 0.17 | 60.0 → 60.0 |
  | 10 000 | 59 516 → 10 000 | 3.43 → 0.71 | 2.29 → 1.43 | 0.92 → 0.84 | 60.0 → 60.0 |
  | 20 000 | 118 617 → 20 000 | 8.12 → 1.44 (−82 %, 3/3) | 4.03 → 2.58 | 1.09 → 1.10 | 59.6 → 60.1 |

  The runner's verdict reads "FAIL (load)": the queue-size load key moves −83 %, which is the change itself.
  preRenderEmitAdobeMicrobench (10 000 willians on the CPU path, wasm), main d9a50112 against this tree, 8 interleaved
  pairs: 37.4 → 41.7 ms (**+12 %, 8/8**, the same checksum). It is step 1's (e7eb44a9 against this tree, 4 pairs: 41.4
  → 41.5 ms), and not its loop-invariant test: a build with the roots loop copied per mode (no GPU test in the CPU copy)
  read +16 % (6/6), so it was reverted. Code layout is the suspect (phase 5 read this bench −8 % unexplained).
- **Fixed (R-2216, 0c4cdd76):** that +12 % was TurboFan's register allocation, not code layout: the piece loop's wasm
  is the same in both builds, but in emit_rows (~80 KB of machine code) step 1's live values moved the allocator's
  choices and the loop went from 54 to 62 stack-slot loads a row. The pieces' optional columns (type, key, tiles, sort
  key, shadow) now go in loops of their own after the piece loop (28 slot loads a row): 37.15 → 41.80 → 37.15 ms, a tie
  with main (8 rounds, same checksum); Predator's sprite emit unchanged.
- **Step 7 (casters, e2e4d7f3):** `casters_keyed_scan` sends a GPU root (texture `PIECE_ROOT_TEXTURE`, pieces byte L)
  as one keyed caster row, frame float `PIECE_CAST_LAYER0 + 256 L` and its turn (rotC, rotS) where a sprite's row has
  its shadow offsets, so maxSun and a lamp's `maxShadowsPerLight` count characters, as the CPU path's one casting piece
  did. With the header's `GPU_FLAG_PIECE_CASTERS`, Pixi's `commitKeyedCasterRows` writes it as L rows (layer j:
  `PIECE_CAST_LAYER0 + j`) in growable rows of its own. The keyed caster programs (`PIECE_CAST_GLSL`/`WGSL`, sharing
  the colour branch's clip-table read) cast every layer standing on the clip's ground (the root's position), turned with
  the root: the sun's card lands each point by its x across the sun and its height above that ground; the lamps' card
  strip takes, on each column, the rows at the heights the cards' rows take and the layer's point at each. Pre-render
  leaves roots to the GPU with shadows on while the sun rows go keyed (`_piecesCastKeyed`); a frame whose rows still went
  full (a caster with no key, a caster's own way) keeps last frame's shadows and backs off (60 frames, doubling to 3 840).
  One layer would not do for Adobe (a piece is a part of the body); every layer costs the GTX 1650's shadow passes
  +0.39 ms at 2 000 willians (sun map 1 989 → 37 118 instances, 0.222 → 0.556 ms; lamps 0.041 → 0.097 ms), and the
  expanded caster rows 0.9 MB a frame more of uploads. Measured (R-2217, 3 pairs each, 3/3): Adobe lit 2 000, pre-render
  1.721 → 0.639 ms, Pixi 1.822 → 1.236 ms; lpcCrowd lit 10 000, pre-render 3.034 → 1.603 ms, Pixi 2.256 → 1.724 ms.
  Pictures: dxCaptureScene and particleCaptureScene 0 pixels on both backends; the lit scenes cast whole characters.
- **Step 6 (proxies, 270cb6d1):** the entities batch records a frame's rows when its roots went as their layers and
  maps a row to its first instance from the instances' row words (`instanceStarts`); `ProxyCollector.write` takes those
  starts, so the groups split the chunks between characters, and `setPieceClips` no longer waits for the proxies to be
  off. No scene draws GPU particles among piece characters: no picture.
- **The CPU path's casters (7e1fd7de, R-2219):** the owner's decision, the CPU path casts as the GPU path: every piece
  stands on its root's ground, one caster a character. The emit gives a casting character's first row the height and
  the rest the height negated (the caster lists and the stamp take one row a character), each row its offset from the
  ground; `pack_piece_casters` stands the listed pieces on the ground (DX-CASTER code bit 21) and packs the characters'
  other pieces after the sun rows; the full rows' cards cast them with the keyed form's code; Pixi expands a lamp's
  stamp row of a character. A piece of alpha 0 casts nothing, as on the GPU. Maps against the GPU path (height and
  opacity): lpc 0 texels, Adobe 1 to 6, both backends. Cost on lit CPU-path scenes: pre-render +13 % (Adobe 2 000) and
  +21 % (lpc 10 000), Pixi +77 % and +83 % (a full caster row a piece).
- **Open:** the CPU path in a scene (adobeAnimateScene, pre-render STEP_MS) before the merge; the CPU path's G-buffer in
  frames with expanded roots (no G-buffer words: the face map draws nothing, the ids map is off, and its piece casters
  carry no entity, so a character's own shadow paints it and its pixels shade flat: the canvases differ from the GPU
  path's there, lpc 0.18 M and Adobe 0.46 M pixels, R-2219); the clock path with a
  running rate is `weedAnimTex`'s, checked only by held clips here: film a moving crowd on both backends before the
  merge; the Radeon. Shadows: an Adobe root's ground is its clip pivot, which willian at anchor (0.5, 1) puts about
  73 px right of and 25 px below its feet (screen px at scale 0.5), so its shadow starts there (the .lpc format's ground
  is the feet): the owner's call (a per-asset ground, or scenes anchoring at the feet). The expanded caster rows' upload
  (a row a layer) could become a per-root row the shadow programs expand themselves; .lpc could cast its body layer
  alone if the GPU time matters there.
- **Handoff:** next is the owner's look at the lit pictures (`adobePieceCaptureScene ?lit=1`, `lpcCrowdScene
  ?keyed=1&lit=1`, against 52ec5225) and the ground question above, then the open items.

**Refined design (2026-11-30, after a map of the keyed pipeline).** What the code does today, and the order to build in:
- **Today, in keyed frames:** a piece root's pieces are type-6 rows with `KEY_NONE`, so the keyed pack sends each as a
  keyless row (slot `keyBase + k`): every piece's statics go up every frame, diffed against whatever that slot held.
  Nothing declines keyed frames for type-6 rows (the N-187 sentence above is about persist, G-buffer words and shadow
  textures: persist misses on a root, `_writeGbufWords` and the shadow textures step out when the queue count is not the
  collector's). The root's feet piece casts with `KEY_NONE`, so the keyed caster scan falls back to full rows.
- **The keyed pipeline is one instance a queue row:** the pose stream (4 floats) or the by-row stream (the row as an f32,
  exact to 2^24), the slot stream (the key), painter order (instance k is the pack's k-th row), the opaque pass's depth
  (`1 - (k + 1) / depthDenom`, `depthDenom = renderQueueMaxItems + 1`), proxies (`upperBoundByKey` over the packed order,
  `PROXY.INDEX` the instance index) and the arena (capacity = the queue's rows).
- **Step 1, pre-render:** on a keyed queue with records, a piece root writes one row: its entity's key, its pose, its
  statics (scale with flips, tint and alpha) and a piece record in words 4 and 6 (start | loop; a PIECE flag, a global
  clip id over every piece asset, the rate), plus its instance count in a new queue column (`qPieces`: the clip's
  largest layer count, 0 for sprites). Elsewhere (split, indexed, plain frames) roots expand on the CPU as today.
- **Step 2, the keyed pack:** a row with `qPieces = L` writes L instances (by-row form only): the row L times, the key L
  times, and a third stream, the layer index (an f32, or the row | layer << 24 as a u32 once the stream is integer).
  An instance counter and capacity apart from the rows (`capacity` stays rows; the instance arena grows by the pieces);
  the pack returns both and a row -> first-instance prefix for the proxies.
- **Step 3, the tables on the GPU:** one table beside the clip table (`animClipTable.js`): per global clip its timing row
  (LUT base, q | loop, duration, loop start) and its frame base; the LUT (step per slot); per step its frame's first layer
  and count; per layer its texture id, alpha and placement (integer U/V codes and an origin in 1/16 px, or GENERAL with a
  side row: pivot position, pivot, r, sx, sy). WebGL a texture, WebGPU a storage buffer, as the clip table is bound.
- **Step 4, the vertex shaders** (`spriteIndexedVertex` / `spriteRowsWgsl`, a piece branch on the record's flag): units
  from the clock -> step (LUT) -> frame word -> layer j (j >= count: a degenerate quad) -> the layer's texture and its
  quad in the clip's space -> the root's scale (flips), rotation (pose x component) and position. The same rule as
  `pieceClipFrame` and `adobe_root` (a parity test against the CPU path: compareCaptures, both backends, both GPUs).
- **Step 5, depth and the opaque pass:** the opaque pass leaves piece instances out (they draw in the blended pass); the
  painter's depth denominator counts instances. Pixel depth (light3d) after the colour pass works.
- **Step 6, proxies and chunks:** `_applyLocalProxies` maps row bounds through the prefix; `EntityChunks` ranges are
  instance ranges.
- **Step 7, casters:** a root casts from its record (the caster pack expands it like the colour pass, or one layer: the
  plan's open question), not through the full-row fallback.
- **Step 8, the fallback:** pre-render reads the keyed header (Pixi's pause, FULL) and expands roots on the CPU while
  keyed frames are paused; a frame Pixi declines with unexpanded roots keeps the frame before (one frame late, never
  empty). A test drives both.
- **Who gains:** only scenes in keyed frames (`preRender.packGpuSprites: 'pixi'`, not the default). lpcCrowdScene and
  adobeAnimateScene need it set to measure; DX-ONEPATH (keyed frames as the only sprite path) would give it to every
  scene.

- The instance model above. The full anim table (LUT, frames, layers, side rows). Two passes as in E-448. The fallback
  defined and tested.
- Premise: R-0645's 696 ms/s, and lpcCrowdScene's CPU-path numbers from phase 5.
- Measure:
  - adobeAnimateScene at min zoom: pre-render `emit_rows` and pack shares, Pixi copy bytes, drawn frames;
  - lpcCrowdScene at 5k, 10k, 20k, 50k and 100k on the GTX 1650 and the Radeon (`glFrameRecorder --gpu-draws`,
    `webgpuFrameRecorder`);
  - pictures against the CPU path (`compareCaptures`, both backends), and the fixture's pixel test.

### Phase 7 — guide, demo, release
- `types/weed.d.ts`, `src/index.js`, `docs/guide/` (examples must run), NEXT_RELEASE.
- A demo with `.lpc` characters (the owner picks which), lit once phase F's maps exist.

### Phase 8 — the crowd layer (parked by the owner, 2026-12-11: DX-GPUCROWD)
- The fork's model inside WeedJS, for scripted crowds without physics:
  - records resident on the GPU, written only on change (`GpuCrowd.flush`'s dirty runs);
  - no pre-render rows;
  - order from a depth key from the ground y (`depthKey`), with an alpha test and nearest filtering;
  - a second pass for translucent layers.
- A layer kind next to `LAYER_KIND.GPU_PARTICLES`, ordered against the entity queue the way GPU particle groups are
  (`src/render/gpuParticleChunks.js`).
- Fix the fork's limits:
  - the 4 character-index bits of the depth key;
  - no cull (cull by tiles of records);
  - one global L (use `L_clip` buckets: in a depth-ordered pass, the order between draws does not matter).
- Measure at 50k–200k on both GPUs against phase 6.

### Phase F — the fork's final `.lpc` format (the owner's repo; what the engine reads)

**The `.lpc` document, version 3** (owner, 2026-11-30):
- `frames` is the only table of frames:
  `frames: { "<id>": { "layers": [ { p, x, y, r, sx, sy, a }, ... ], "points"?: { "muzzle": [x, y], ... } } }`.
  - LPC's standard frames keep their names (`walk_down_1`); new ones are `<action>_<dir>_<i>`.
  - Identical frames (the same layers and points) are stored once and reused.
  - Points belong to the frame: they are geometry.
- Actions are sequences of steps only:
  `actions: { "<id>": { label, loop, loopFrom?, source, ground, directions: { "up|left|down|right": [ { "f": "<frameId>",
  "t": <ms>, "events"?: [...] } ] } } }`.
  - Duration and events belong to the step, since they depend on the sequence: the same frame can fire `fire` in one
    action and not in another.
- Unchanged: `pieces` (rect, at, pivot), `parts`, `meta.camera`, `meta.maps`, `ground` by action and direction;
  the container (a zip with the atlas, the JSON, the normal and height maps, `character.json`, `lpc.json`, the
  credits).
- The reader takes version 3 (steps whose `f` names a frame). Version 2 (layers inline in each step) is optional: the
  engine reads version 3 only (one format, no legacy); the tests make a version 3 document from the version 2 fixture
  until the owner exports a version 3 one.
- `meta.camera = { "view": "lpc", "yIsHeight": true }`: LPC's fixed 3/4 camera, y above the ground is height.
- `ground` once per action and direction (`ExtendedAction.ground`, from `groundPoint()` in
  `sources/extended/format.ts`), constant: the feet's point in the cell.
- The maps are PNG entries of the `.lpc` zip with the atlas's rects, named by
  `meta.maps = { normal, height, heightScale: 16, space: "card" }`. Pre-turned pieces carry turned maps.
- `parts` (`ExtendedParts`): the cut-outs, per direction, by name (head, arms, torso, legs), in `pieces` and in the
  maps like any other piece. The engine's particles throw them; `die_blown` is not an animation.
- The projection is the engine's: the `.lpc` carries no pitch.

## Risks
- **Keyed frames are opt-in.** Whether they should become the default is its own measurement after phase 6.
- **A 30 s pause of keyed frames** after the loss check must never strand piece roots (phase 6's fallback).
- **Phase 0's re-anchor count may show** that walkers that change speed every tick cancel phase 4's gain. Then phase 4
  ships for sheets with steady speeds, and N-170's walkers get a coarser step (owner OK).
- **f16 rate and 15-bit clip limits.** The dense-texel fallback is ready if either bites.
- **Behaviour changes** (the owner accepted them): a new animation starts at frame 0; one-shots end off screen;
  `onAnimationEnd` arrives on time instead of when the sprite is next drawn.

## Verification
- **Suites.** `npm run test:node` and `npm run test:demos` are green at every merge. Also the ASan harness for changed
  kernels (`tests/asan/kernels/preRenderEmit.mjs`, gpuPack) and `buildWasm --check`.
- **The fork's bar in WeedJS.** The fixture character drawn by the GPU path and by the CPU path, every clip × direction
  × 13 times: pixel-identical with nearest filtering, or within `compareCaptures` tolerance with linear.
- **Pictures and films.** adobeAnimateScene, lpcCrowdScene and Predator light3d, before and after, on the GTX 1650 and
  the Radeon, WebGL and WebGPU (`compareCaptures.mjs`, CDP screencast).
- **Speed.** Each phase's numbers go in its register record and commit message: `STEP_MS − WAIT_MS` of the owning
  worker, and GPU ms named by GPU and backend.
