# DX-ONEPATH — clean up multiple paths and multiple ways to do the same thing, review each

Filed 2026-11-30 at the owner's request. The sprites were measured on 2026-12-01 ("Sprites: keyed as the default"
below); the rest holds what was known when it was filed, from the DX-GPUANIM work. Each path below gets reviewed on its own: who uses it,
whether it is still faster anywhere, what deleting it takes. Removing a config key or value is an API change: the
owner's OK before the merge.

**Closed 2026-12-06** (the rest merged to main in 4c2ae214, step 6 answered): "Closed: the rest merged to main" at the end.

## Why now

- The engine has grown several ways to do one job, most of them kept as opt-in knobs or fallbacks after a measurement
  in one scene. Each one costs code, tests, and every later feature's work (it must support each path).
- DX-GPUANIM phase 6 (Adobe and `.lpc` pieces expanded on the GPU) works on the keyed path only; every other sprite
  path needs a CPU fallback that expands the pieces. Fewer paths make phase 6 smaller.

## The sprite pipeline (what was known on 2026-11-30)

**Keyed frames (E-177).** Each entity's sprite statics (texture, scale, tint, anchor, alpha: 48 bytes) live on the GPU
in a table by entity; a frame sends the poses and only the changed rows, which the GPU scatters (a draw into the
statics texture on WebGL, a compute pass on WebGPU).
- Premise: in Predator 95 % of sprite rows keep their statics frame to frame (R-0781); without keys all ~13 500 rows'
  statics went up every frame (~590 KB), keyed sends ~700 (30–45 KB). Predator's renderer −16 % (E-177's result).
- It exists only where Pixi packs the sprites (`preRender.packGpuSprites: 'pixi'`, with `renderer.indexedSprites`
  not false and entities + queue rows under `keyedStaticsMax`: about 4.2 million on WebGL, 2.8 million on WebGPU).
- The engine default packs in pre-render (`packGpuSprites: 'preRender'`, `src/util/configDefaults.js`), where keyed
  frames do not exist. Predator overrides it: packing in pre-render made Predator's slowest worker 12.6 % worse there
  (E-05). Keyed as the default was never measured across scenes.
- Where keyed gains least: a still camera, where indexed frames already skip the statics (their generation does not
  move).

**Other ways to send sprites** (each with its WebGL and WebGPU side):
- plain/split frames: every row's statics in draw order every frame; also the **fallback** when keyed cannot run (a
  30 s pause of keyed frames after the loss check, a frame the kernel declines, custom layers, render-target layers);
- indexed frames (E-162): pose + row, statics from a table rewritten when its generation moves;
- keyed with poses as a stream or by row (`keyedPosesByRow`, E-201), each with and without the G-buffer words, and
  with the words in the statics (E-455).

**`wasm/gpuPack.c` has 27 entry points**:
- keyed (12): `pack_sprites_keyed`, `_keyed_gbuf`, `_keyed_rows`, `_keyed_rows_gbuf`, `_keyed_gbuf_statics`,
  `_keyed_rows_gbuf_statics`, `opaque_keyed_rows`, `opaque_keyed_slots`, `pack_casters_keyed`,
  `pack_casters_keyed_scan`, `pack_casters_keyed_scan_xy`, `lamp_frames`;
- not keyed (15): `pack_sprites`, `pack_sprites_scatter`, `pack_sprites_split`, `_split_gbuf`, `_split_scatter`,
  `_split_scatter_gbuf`, `pack_sprites_indexed_scatter`, `_indexed_scatter_gbuf`, `diff_indexed_statics`,
  `pack_casters`, `pack_casters_scatter`, `pack_casters_framed`, `pack_casters_scatter_framed`,
  `pack_sprites_general`, `pack_casters_general`.
- `pack_casters_keyed` (from a compaction) is used by tests, the ASan harness and a microbench only; production uses
  the scan.

Not counted in lines yet. The non-keyed paths are about half of the pack kernel and a large part of
`src/render/instancedSpriteBatch.js` and `src/workers/pixiWorker.js`.

## Other doubles seen in passing (unverified: check each)

- ~~Pre-render keeps a JS persist path (`_type0PersistHit`, `_writeType0PosesOnly`) beside the kernel's
  (`persist_frame`)~~ (checked 2026-12-05: gone from src since E-112 / close-out group B; a miss runs the kernel's full
  emit, a column outside the memory draws the queue empty. They live on only in tests/reference/preRenderEmitJs.mjs,
  the kernel's oracle in preRenderEmitWasm.test.js and the emit microbenches: kept.)
- Sun and lamp frames: the kernel's `keyed_sun_frame` and a JS path (`applySunFramesFor`, `applyLampFramesInto`) that
  rewrites the frames it leaves. **Checked 2026-12-05: not a double.** The kernel lists on purpose the rows it cannot
  decide and the JS writes those (`_finishKeyedSunFrames`, `finishFullSunFrames`, `_applyLampFrames`), all reachable in
  a loaded scene: a non-fixed directional caster on a contact sheet (N-297), a sheet with no usable table
  (KEYED_SUN_DEFER, a non-uniform table, a direction past the table), a NaN scale, a lamp ray within LAMP_TURN_MARGIN of
  a border (gpuPack.c, left to lampFrameFor's arctangent: ordinary play), a sheet with no lamp geometry or a direction
  not yet drawn, and a full list; the whole pass with no kernel pack or with `_shadowFramesOn`. Moving those cases into
  the kernel goes with step 2's last item (the sun's remaining CPU reasons); the JS is also the oracle of
  castFramesParity and lampFrameKinds.
- `tests/reference/preRenderEmitJs.mjs`: a JS reference of the emit kept in step with the kernel (a test oracle, may
  be worth keeping).
- Adobe Animate's `AdobeAsset` directory and `preRender.adobeTablesMB`: DX-GPUANIM phase 5 replaces them with clip
  tables if nothing else needs them.
- WebGL and WebGPU sides of every GPU path: necessary, not a double.

## Sprites: keyed as the default (2026-12-01, branch `dx/onepath-sprites`)

- **d9e01475** makes keyed frames the default (`packGpuSprites` and `sortSprites` 'pixi'; the sorter follows the pack
  when a scene names none). Scenes that named neither (most demos) now draw keyed.
- **The inventory** (a Sonnet read, the gist): the Pixi entity batch draws keyed when `keyedSpritesEnabled`, else split
  (plain entity rows are refused). Custom and render-target layers were never keyed (their emit has no keys; plain rows,
  `pack_sprites_general`). Keyed leaves for: the loss check (`updates·64 + texUpdates·12 > instances·40` 10 frames: a
  1 800-frame pause, `FULL`, so roots expand on the CPU and statics go full); a miss, a declined pack or a frame not by
  row (`_keepKeyedFrame` with roots; no production trigger of a miss was found); the first frames of piece roots (until
  `PIECES` matches and, with shadows, `LIVE`); `keyedPosesByRow: false`; keyless rows. Deleting the non-keyed paths
  removes about 650 lines (pre-render pack and painter), 280 (split), 360 (indexed without keys), 250 (the pose-stream
  keyed form), the CPU piece expansion (`adobe_root`'s loop, `pack_piece_casters`, the handshake's back-off, the presort)
  and about 2 500 test lines; gpuPack.c's exports 5-11, 12, 13, 16, 20, 23 (and 1, 3, 27 once custom and render-target
  layers are keyed) of its 28.
- **A keyed bug found on the way** (the E-557 test with the 'pixi' pack): under E-312's skip, a persist frame could mark
  a row whose statics its buffer never wrote (a sprite whose `.normals`/`.surface`/`.unshaded` changed in a quiet
  stretch, or a setter racing the walk): the sprite drew with alpha 0 and scale 0, or another sprite's statics, until
  its next real change. Fixed in `persist_walk` (the row it marks gets its statics written first).

### Measured: keyed against pre-render's pack, case by case

One build (b7b99d7b), A = `?pack=preRender`, B = keyed; runPredatorAbab, 2 pairs a case, 5 s warm-up and 6 s windows,
STEP_MS − WAIT_MS medians (ms). keyedPackStressScene, 150 000 sprites unless named; lpcCrowdScene for the pieces. GTX
1650 = the installed Chrome, Radeon = Playwright's Chromium. The GTX's typical, still, churn and ysort rows are re-runs
(the first ones overlapped a wasm build and the owner's exports).

| case | GTX pre-render | GTX Pixi | Radeon pre-render | Radeon Pixi |
|---|---|---|---|---|
| typical (25 % move, 1 % change tint) | 6.88 → 5.71 (−17 %) | 2.18 → 2.10 (−4 %) | 7.95 → 5.72 (−28 %) | 2.28 → 2.13 (−6 %) |
| still (nothing changes) | 3.12 → 2.83 (−10 %) | 0.73 → **1.87** | 3.11 → 2.94 (−5 %) | 0.66 → **1.99** |
| churn (half change tint every frame) | 7.30 → 6.09 (−17 %) | 2.23 → **4.38** | 7.97 → 7.73 (−3 %) | 2.69 → **5.62** |
| ysort | 12.36 → 6.56 (−47 %) | 1.19 → **4.58** | 12.78 → 6.83 (−47 %) | 1.28 → **5.02** |
| pan (the camera circles, ~23 600 rows in view) | 3.24 → 3.09 | 0.60 → 0.61 | 3.31 → 3.45 | 0.60 → 0.65 |
| lit (60 000, sun shadows, G-buffer) | 6.49 → 3.84 (−41 %) | 2.38 → 1.61 (−32 %) | 7.91 → 3.83 (−51 %) | 3.38 → 1.62 (−51 %) |
| pieces (lpcCrowd 20 000; queue 118 544 → 20 000 rows) | 5.60 → 2.57 (−54 %) | 1.77 → 1.58 (−11 %) | 5.59 → 2.50 (−55 %) | 1.76 → 1.60 (−9 %) |

Lit on the Radeon also went from 44.5 to 60 drawn fps. GPU, one run a side (a first reading; the GTX's clock moved
between sides, so its rows are ms × median MHz):

| case | GTX WebGL | GTX WebGPU | Radeon WebGL | Radeon WebGPU |
|---|---|---|---|---|
| typical | −33 % (2.99 ms @ 855 MHz → 4.59 @ 375) | +12 % | 6.85 → 5.54 ms (−19 %) | 5.97 → 5.10 (−15 %) |
| churn | +23 % | +18 % | 6.03 → 7.96 (+32 %) | 5.80 → 5.97 (+3 %) |
| lit | −22 % | −11 % | 11.20 → 7.41 (−34 %) | 7.18 → 6.99 (−3 %) |

Uploads a frame (typical): 8.8 MB → 1.3 MB of buffers and 2.4 MB of texture on WebGL (the pose texture: every row's
pose, every frame).

**Reading.** The frame's slowest worker drops or ties in every case on both GPUs. What keyed costs is where the work
goes: the pack and the painter move to Pixi's thread, so Pixi reads +1.1 to +1.3 ms in a still scene (every row's pose
packed and uploaded though nothing moved), +2.2 to +2.9 ms when half the rows change (75 000 statics scattered a
frame) and +3.4 to +3.7 ms with y-sort (Pixi's painter); and churn costs the GPU 18 to 32 % more. Those three are
fixed inside keyed before anything is deleted.

### The plan (the owner said yes to this order, 2026-12-01)

**The owner's rule for knobs (2026-12-01):** a knob that chooses *who runs* the same code is good (one wasm kernel,
imported by pre-render or by Pixi: a dev whose Pixi is busy with shaders moves the pack or the sort to pre-render); a
knob that chooses a slower or older *format* goes. `packGpuSprites` and `sortSprites` stay as worker choices, both
producing keyed frames from one kernel; the defaults stay on Pixi (after keyed, pre-render is still the slowest worker
in every case: ysort 6.56 against 4.58 ms, churn 6.09 against 4.38, still 2.83 against 1.87, GTX).
The newcomer's review of every rendering knob: RENDER_KNOBS_REVIEW.md#DX-ONEPATH.

0. **Quick cleanups** (RENDER_KNOBS_REVIEW.md, items 1-4): the format and diagnostic switches, dead keys, aliases and
   renames; then `preRender.adobeTablesMB` sized from the compiled assets (today's 4 MB holds about 7 `.lpc`
   characters and the rest silently do not draw), and the capacity knobs that can size themselves.

1. **Keyed with no worse case** (internal, no API change):
   - still: a frame whose rows and poses are the frame before's reuses Pixi's last pack and upload, and only moved
     poses go up (the poses keyed like the statics);
   - churn: past the share of changed rows where the scatter costs more, the statics table is rewritten by key range
     (one contiguous upload) instead of scattered: still keyed, no CPU fallback;
   - one keyed kernel either worker runs: `packGpuSprites` and `sortSprites` choose the worker (the packer must know what
     the GPU holds: Pixi's DRAWN/SINCE handshake already tells pre-render), defaults on Pixi;
   - keyed never falls to split frames silently: count glow rows from the LightEmitter pool, ask the GPU its limits
     (maxStorageBufferBindingSize, MAX_TEXTURE_SIZE), and an overflow is a load error.
2. **The CPU's remaining reasons, inside keyed:**
   - custom and render-target layers: their rows carry their entity's key and read the same statics table (a by-row
     batch per layer, screen space for render targets; the 'add' glow batch the same);
   - the loss check's 30 s pause goes (step 1's dense rewrite answers many changes);
   - `FULL`, a miss or a declined pack: Pixi keeps the frame before and asks for an all-marked keyed frame (every
     row's statics with its key), never a split frame or expanded roots; a declined pack warns and grows at the next
     resize;
   - first frames: Pixi registers the piece clips and the keyed casters at load, before the first frame; until then
     pre-render holds roots back instead of expanding them.
3. **Delete**, one commit a path: the pre-render pack and painter, split frames, indexed frames without keys, the
   pose-stream keyed form, plain sprite rows (after 2's layers), the CPU piece expansion (with it the CPU path's
   G-buffer item of DX-GPUANIM phase 6), their tests and kernel exports.
4. **API (the owner's OK at the merge):** `renderer.indexedSprites` and `renderer.keyedPosesByRow` go;
   `packGpuSprites` and `sortSprites` stay as worker choices (above). Load errors (owner, 2026-12-01): more than 255 layers
   in a frame (a clip frame's piece layers; the scene's own layers stop at `Layer.MAX_LAYERS`, 16, also a load error
   since step 1 — the owner: "255 of anything is more than enough"), more than 32 768 piece clips, an entity with both a sprite and a piece character (a child GameObject
   instead); at most 1 048 575 entities (keyed statics hold entities + queue rows: 2.8 M on WebGPU, 4.2 M on WebGL).
5. **A big cast** (lpcCrowdScene `?variety=N`, R-2221, 2026-12-01): 20 000 characters of 38 kinds draw at 60 fps on both
   GPUs. The walls, in order: `adobeTablesMB` (about 7 kinds; sized by itself since step 0), a 4096 atlas (about 20), 255
   sheet ids (about 34: an `.lpc` registers about 7.6, 6.6 of them the bigAtlas's chunk sheets), the 16-bit global frame
   id (about 38: an `.lpc` brings about 1 700 piece frames; past 65 535 it is a load error since step 1, no longer a
   silent wrap). By pixels alone (maps shared): about 80 kinds in an 8192 atlas, about 320 in 16384 (about 1.4 GiB of
   VRAM with mips; WebGL takes 16384 on both GPUs, WebGPU since step 1 asks `maxTextureDimension2D`). Unbaked, packing
   is the start-up's wall (78 of 86 s at 38 kinds; lpcCrowdScene `?baked=1` loads in about 8 s).
   **The owner's decision (2026-12-01): do both, after the steps above:**
   - **one sheet id per `.lpc`**: the bigAtlas's chunks are not registered as sheets of their own; the sheet id stays 8
     bits (255 sheets then hold about 250 kinds);
   - **wider frame ids**: the global frame id grows past 16 bits (the four places: `pieceTextureId` Uint16Array, the
     piece-layer word's bits 0-15, preRenderEmit's `ptex`, the keyed codes in gpuQueueLayout; and the sprites' texture
     ids, which share the 65 535 error), so the atlas's size is the only wall left.
   - **DX-ATLASDEDUP** (ATLAS_DEDUP_PLAN.md#DX-ATLASDEDUP: identical pictures packed once, no id changes) joins this step
     (owner, 2026-12-01): `.lpc` characters made with the generator share bodies, heads and many pieces, so it may be
     the biggest lever on kinds per atlas. First count the repeats over the `.lpc` fixtures.
   - **Pages by size, only if they pay** (owner, 2026-12-01): one atlas per scene while it fits, as now; never a page
     per character; past a maximum size, pages made automatically (bigAtlas0, bigAtlas1, …). **The owner said yes
     (2026-12-01) to this proposal:** one texture array (TEXTURE_2D_ARRAY / `texture_2d_array`, as the decal tiles already use), a page a layer, the
     frame's page in the frame table, so one bind and one draw as today; always an array (one path) once a GPU
     measurement on both GPUs shows a one-layer array costs nothing; pages of 4096 by default (the owner, 2026-12-06
     evening; the plan said 8192: "The owner's decisions of 2026-12-06, evening" below). It pays on GPUs whose limit is
     8192 (WebGPU's guaranteed minimum: about 80 kinds there) and in memory (no 16384² texture half empty).
   Not wanted: wider sheet ids. Start-up packing time does not matter (games ship a baked bigAtlas).
6. Then the other doubles above, one by one.

## State at the end of 2026-12-01 (steps 0 and 1, three branches, none merged)

All three branches are committed, their suites green (test:node and test:demos, `# fail 0`), pushed to origin.

- **`dx/onepath-step0`** (off aeaea0e0, 31 commits): the knob cleanups (RENDER_KNOBS_REVIEW.md items 1-4 and 6), with
  the owner's corrections: no backwards compatibility and no fallbacks (RETIRED_CONFIG_KEYS deleted, the G-buffer
  pass-per-target path deleted, removed values throw at load), `preRender.skipCull` kept as an override (null =
  automatic: skip while the unturned camera's cull box holds the world; true/false force), the inline
  `{ webgl, webgpu }` shader map kept. **The owner OK'd the key list (2026-12-01: "sí a todo"),
  maxLights's proposal below included**: step0 and step1d may merge once their suites run green on the merged tree. Decided by the owner (2026-12-01):
  `sun.shadowAngleOffset` stays continuous, in degrees like every other angle (default 180; not `hemisphere`, since the
  light bench and checkScene turn it freely): to do on step0. Decided too, to do on step0: `lighting.maxLights` counts the lights visible in
  one frame, not the scene's; today any value up to the light-data texture's width (one column a light: 8192 or 16384)
  works, and what grows with it is memory (the wall rows, maxLights × maxPolygonVertices: about 11 MB at bichosScene's
  3 748), not per-frame work (the loops walk live lights). So: automatic = LightEmitter pool + maxFlashes
  with no cap but the GPU's texture, the key an override to save memory (the 256 cap proposed first was wrong: the owner
  wants no hard limit that stops a test of the most lights).
- **`dx/onepath-step1d`** (off step0's tip, 8 commits): keyed never falls to split frames because of capacity. Glow rows
  counted from the LightEmitter classes (Predator's queue 143 346 → 103 245 rows); the keyed statics capacity from the
  GPU's real limits, read only when a scene passes the portable ones (2 795 520 rows WebGPU, 4 194 304 WebGL); past
  them a load error; WebGPU asks `maxTextureDimension2D`; load errors for > 1 048 575 entities, a sprite and a piece
  character on one class, > 32 768 piece clips, a clip frame of > 255 piece layers, > 16 scene layers
  (`Layer.MAX_LAYERS`, unchanged), > 65 535 atlas frames (pieces and sprites). No scene of 170 fails at load. Nothing
  of it has run in a browser yet: the first sitting on it must watch the page's probe and the Pixi worker's check.
- **`dx/onepath-step1a`** (off aeaea0e0, 7 commits): step 1 bullets 1-2 (still and churn). Measured (R-2222):
  still fixed (keyed Pixi 0.27 / 0.26 ms against pre-render's pack 0.69 /
  0.67, GTX / Radeon); churn 3.83 / 3.38 against 2.14 / 2.17 (the pack's own work: the worker choice answers it);
  typical +0.2-0.35 ms from round 2 against round 1 (5519ca5e or 560880f9: find which); pan +0.1-0.15 ms against A.
  Round 2 (560880f9, 5519ca5e) has not had a fresh review yet.

## State on 2026-12-02 (merged)

- **Merged into dx/onepath-sprites** (fcda674f, 71f9b357, d9f200dd): step0 with `sun.shadowAngleOffset` in degrees
  (default 180, f2b675c1), step1d and step1a; test:node 3 970 / 0, test:demos 156 / 0 on the merged tree. The version
  went back past the highest after step1a's merge took its older number (d29652aa).
- **A keyed bug fixed on the way** (R-2223, 9bdafaa0): under K_SKIP the emit left an unmarked row's scale and alpha
  unwritten, and two per-row passes read them by queue row (casters_keyed_scan's mirror sign, opaque_keyed_rows): a
  mirrored tree's sun shadow flipped every other frame in Predator `?light3d=1`. Not ported to main yet (main has the
  same code); its cost (3 stores a sprite row) not measured yet.
- **Not done yet:** `maxLights` automatic (moved after the merge: its cap is the GPU's texture, which step1d's
  gpuLimits.js asks); the fresh review of step1a's round 2 (an agent stalled after 10 min: start it again, read-only,
  `git show` of 560880f9 and 5519ca5e); the first sitting on the merged tree.

**Next, in order:**
1. `lighting.maxLights` automatic on dx/onepath-sprites: LightEmitter pools + maxFlashes, capped only by the GPU's
   light-data texture (gpuLimits.js asks past the portable side), the key an override to save memory.
2. The first sitting on the merged tree, watching step1d's load checks in a real browser (the page's probe, Pixi's
   check): R-2220's cases on both GPUs, every console warning read; pre-render's STEP_MS against d9f200dd for R-2223's
   cost.
3. A fresh review of step1a's round 2 (the SAME chain is correctness-sensitive), a film of a moving keyed scene on both
   backends, and a trace of typical to find round 2's +0.2-0.35 ms; pan's +0.1 ms.
4. Step 1's third bullet: one keyed kernel, run by pre-render or Pixi as `packGpuSprites` / `sortSprites` choose
   (defaults Pixi), on top of step1a (it touches the same files: never in parallel with step1a's fixes). Measure: the
   same sitting with A = `?pack=preRender` now meaning pre-render running the keyed kernel.
5. Steps 2-6 as above; step 5 with DX-ATLASDEDUP and the pages question.
Measuring tools for these sittings: one build a side pair with `--vs <branch> --full-rev --pool --pairs 2` (the runner
refuses a branch whose scenes differ from the working tree without `--full-rev`); keyedPackStressScene's queries as in
R-2220 (typical `n=150000`, still `&moving=0&churn=0`, churn `&churn=0.5`, ysort `&ysort=1`, pan `&pan=1`, lit
`n=60000&shadows=1&gbuf=1`), pieces `lpcCrowdScene characters=20000&zoom=0.05`. Pictures: dxCaptureScene with
compareCaptures `--gbuf` (keyedPackStressScene's draw order of overlapping sprites changes between runs).

## State on 2026-12-02 (afternoon)

- **`lighting.maxLights` automatic** (7ae11d3e): null (the default) is every light the scene holds (its LightEmitter
  classes' pools, the Flash pool among them), capped by the GPU's largest texture side (`textureSideMax`: the GPU's own
  when asked, else 4096 WebGL / 8192 WebGPU); `gpuLimitsForScene` (was `gpuLimitsForRows`) also asks the GPU when the
  lights pass the portable side; a number stays as a memory override, wider than the texture a load error. The light
  tiles' grid is laid out for the lights the frames draw (the most so far, a power of two, 32 at least), not maxLights.
  The 12 demos that set it left it automatic (f87afa21): bichos 100 → 3 748, Predator 1 280 → 3 524, buenosAires
  1 024 → 16 384 (42 516 lights, the GPU's side).
- **Two bugs found on the way:** the visible lights' ids were a Uint16 list (a light past entity 65 535 lit from another
  entity's place; Uint32 since cb0e44c7); a full Flash pool's warning said to raise `[Flash, N]` in static entities, but
  `lighting.maxFlashes` sizes it (classes name their key as `static poolSizeKey`).
- **The first sitting on the merged tree** (12:09-12:25, HEAD 437f7b50 against d9f200dd; record R-2224): step1d's load
  checks in a real browser, keyedFramesProbe on both GPUs (`--channel chrome` added: the GTX), R-2220's seven cases plus
  buenosAires (WebGL, WebGPU) and Predator: every sample keyed, no split frame, no load error, no warning from the
  engine's limits; buenosAires 16 384 with the GPU asked on both backends, Predator 3 524. R-2223's cost (3 stores a
  keyed row) on pre-render, two pairs a GPU read as four samples of the same CPU work: typical +1.0, −1.3, +1.2, +6.8 %,
  still +4.6, +4.8, −9.0, −1.3 %: about +1-2 %, inside two pairs' noise; the fix stays (correctness).
- **Step1a round 2's fresh review** (560880f9, 5519ca5e, read-only): no wrong picture found; the SAME chain, the
  frame parity, what clears the held mask, the stale merge's bounds and the kept frames' shared regions checked end to
  end. Gaps in the tests: preRenderKeyedSame.test.js sets `_collectSame` by hand on the JS collect (production needs the
  kernel collect), no sprite moves, DRAWN always the last frame; instancedSpriteKeyedStill.test.js never skips a queue
  frame nor pauses, FULLs or declines before a SAME frame. To add when those files are next touched.
- **Round 2's typical +0.2-0.35 ms and pan's +0.1 ms: noted, not chased** (owner, 2026-12-02: still below pre-render's
  pack). The review's suspects, most likely first: C1 `_posesShifted` latches after one half-changed diff and only a
  kept-stream diff clears it, so a typical frame takes and uploads every pose quad (instancedSpriteBatch.js
  `_commitPoseRows`, gpuPack.c `keyed_pose_take`); C2 on WebGL the pose scatter is judged against whole texture rows,
  so more frames scatter records; C3 `_staticsRecordHint` (a dense frame's span / 8) outlives kept frames and forces a
  frame of sparse sends dense over its key span; C4 on WebGPU the exact key span sends more frames dense.

**Step 1(c), the design built** (the owner chose the simple scope, 2026-12-02; 78261041, b773249b): with
`packGpuSprites: 'preRender'` pre-render runs the keyed kernel's _all forms (gpuPack.c `sendAll`: no held words, no
compare) into the frame's GPU queue buffer (GPU_FLAG_KEYED): the instance stream (row words or poses), the slots, the
G-buffer words, and as updates (room for one a row) every row the emit marked since the queue frame Pixi last drew keyed
(DRAWN, read into SINCE) and every keyless row. Pixi skips its pack and uploads (InstancedSpriteBatch.commitKeyed): the
stream, the statics scattered, every row's pose. The marks are cumulative since DRAWN, so a queue frame Pixi skips and a
value changed and changed back across frames in flight end right by construction: no handshake change, no CONSUMED word.
Given up in this mode: dense statics, the pose diff and SAME frames; there is no loss-check pause and no FULL (no split
frame to fall to; a declined pack draws that frame split). The keyed header's FORM says how Pixi's batch draws, and a
batch made stores DRAWN 0. Pictures 0 texels (dxCaptureScene `--gbuf`, GTX WebGL and WebGPU, Radeon WebGL). Measured
(R-2225, STEP_MS − WAIT_MS, A = `?pack=preRender` against B = Pixi's pack, two pairs, GTX / Radeon): churn Pixi 2.36
against 3.49 / 4.83 against 3.69, pre-render 8.15 against 6.30 / 10.02 against 7.89; typical Pixi 1.36 against 1.66 /
1.45 against 1.55, pre-render 6.84 against 6.01 / 6.83 against 5.96; still Pixi 1.45 against 0.26 / 1.66 against 0.28,
pre-render 3.17 against 2.83 / 3.17 against 2.81. So the knob moves the pack's work to pre-render (+0.35 to +2.1 ms) and
frees Pixi in churn on the GTX, but costs Pixi in still (whole poses, no SAME) and in the Radeon's churn (75 000
scattered records a frame against Pixi mode's dense rewrite; not traced).
The exact design (held tables in pre-render, so this mode keeps the pose diff, dense statics and SAME frames) is E-592
(pre-render's keyed pack, exact), filed for when a game uses `packGpuSprites: 'preRender'` and these costs show.

**Next, in order:**
1. A film of a moving keyed scene on both backends (filmScene.mjs, WebGL and WebGPU, `--query-a pack=preRender` against
   keyed), now with pre-render running the keyed kernel.
2. Steps 2-6 as in the plan (step 3 deletes pre-render's split and indexed pack; its declined-frame fallback to split goes
   with it).

## Step 2, first bullet: the layers and the glows keyed (2026-12-02 evening, branch `dx/onepath-layers`)

**As built.** One statics table, one set of held words and one DRAWN/SINCE for every keyed batch Pixi draws in a frame
(the custom layers' queues swap with the entities queue's, `consumeNextRenderQueue`: one pre-render frame feeds them all).
`InstancedSpriteBatch` `keyShare` makes a batch a follower of the entity batch: it binds the owner's statics texture as it
binds the atlas, packs against the owner's held words and pack scratch (Pixi packs one batch at a time; the update
regions are sized for the largest batch, `pixiKeyUpdateRows`), commits its sends through the owner's
`_commitKeyedStatics` (scattered or dense, the statics' CPU copy too) and reads the owner's header (SINCE), never
writing it: the owner's DRAWN covers every queue. Its own: the instance stream, the slots, the marks' use of the scratch,
and (a layer) its pose texture. A key's statics are the same bytes from every batch (the G-buffer slot word from the
owner's columns, `keyShare.gbufFlags`), so a sprite in two queues is sent once and one that hops between them needs no
mark. A decline the follower cannot get from its own options (an engine bug) draws split and has the owner forget its
keyed frames (`_forgetKeyedFrames`: DRAWN 0, every row marked again).
- **Layers:** the layout gives each custom layer a slot range for its keyless rows past the entities' queue slots
  (`emit.customLayers[k].keyBase`; keyRows grows by the layers' maxItems and the load error counts them). Pre-render keys
  a keyed layer's emit (`source.keyedLayer`) with the entities queue's frames (`_layerKeyFrames` sets them when the
  entities queue was empty), never K_SKIP (a split frame reads the layer's statics) and never piece roots left to the
  GPU (a layer's roots expand on the CPU, keyless). Why `keyed = b.keyed && source.persist` needed persist: nothing in
  Pixi read a layer's keys, and with K_SKIP a layer's plain rows would have read unwritten statics; marking with the
  entities' change frames from a queue Pixi draws plain would lose changes (an entity leaving the layer). A hidden keyed
  layer is not emitted (its marks wait in the change frames; N-238 marks its rows as it shows again); Pixi still packs a
  hidden layer's rows if a frame it reads holds some. Pixi packs the layers in both pack modes; following pre-render's
  keyed frames (`packGpuSprites: 'preRender'`, no held words) a layer sends every marked and keyless row (`sendAll`).
- **Render-target layers:** world-space keyed rows drawn into the target through the camera's transform at the layer's
  resolution (`customLayers.js _rtCameraMatrix`, the MESH layers' `renderFillToRt` matrix); the keyed programs are
  unchanged (pixel snap rounds through the transform, tiling reads world space). The screen pack had no reason beyond
  the camera: `pack_general`'s screen form is the affine transform in doubles.
- **Glows ('add'):** in pixi pack mode, the entities batch keyed by queue row, the glow batch is a follower with
  `tail` (its keyless slots at the end of the entities' slot range, which the entities' list never reaches in the same
  frame: no extra table rows) and `poses` (the entities' pose texture: the same queue; a frame whose entities batch took
  none has it take them; a frame the entities batch kept from before keeps the glows' too). The lightGlows target's
  bounds read a keyed frame's terms from the queue's columns (`glowLayer.js _keyedGlowRows`). Pre-render pack mode keeps
  pre-render's 15-float glow rows.

**Pictures** (compareCaptures `--vs 8b662108`, GTX 1650, WebGL / WebGPU; D:/tmp/films/onepath/step2-captures):
customLayerStressScene's world layer 0 / 0 of 921 600 px; `?rt=1` 347 / 371 px by at most 2/255; `?rt=1&turn=20&zoom=1.3`
674 / 661 px, at most 41/255 (edge pixels of the half-size target: the GPU's float camera transform against the pack's
double puts a pixel centre a hair from an edge on the other side); dxCaptureScene `?deco=1` and `?deco=1&decoLook=1`
0 / 0; glowStressScene `?glowMode=add&drift=0&lamps=600` 0 / 0. keyedFramesProbe: every layer and the glows keyed, by
queue row, on both backends. Film (filmScene `--jumps`, customLayerStressScene
`?rt=1&move=0.3&churn=0.02&hop=0.1&turn=10`, 8 s, 8b662108 left, this tree right): WebGL 479 / 479 frames, 0 / 0
one-frame jumps; WebGPU 480 / 478 frames, 0 / 0 (D:/tmp/films/onepath/step2-layers-webgl.mp4, -webgpu.mp4).

**What step 3 can delete now:** in a default scene (Pixi's pack, keyed) no batch draws 15-float sprite rows. Left on
them: pre-render pack mode's glow rows (pre-render's pack, `includeType` 3), and scenes without keyed frames
(`renderer.indexedSprites: false`, which step 4 removes). With those two, `pack_sprites`, `pack_sprites_scatter` and
`pack_sprites_general` (and its screen form, `setTargetSpace`, the screen `uTileWorld`) go. Still split, not plain: a
follower's or the owner's declined frame (`packSplitRowsWasm`), which step 2's FULL/miss bullet replaces.

**Open:** a scene whose entities queue is empty never moved DRAWN (only the entity batch stores it), so its layers' marked
rows went again every frame until the entities drew (compared with the held words: correct, about today's cost). Fixed
2026-12-13 as N-500: an empty frame moves DRAWN too (`InstancedSpriteBatch.keyedEmptyFrame`). The glow
follower relies on the entity batch's `pieceFrameRows === -1` meaning "kept the frame before" and on `_posesFrame`
(set by `_commitPoseRows`, `_uploadPoseRows`, `_keepSameFrame`): keep both when the miss handling changes.

**Found on the way:** every custom layer's emit cleared `_emitSkippedStatics` (it was set for every queue), so in a scene
with custom layers `_packGpuSun`'s guard (full sun rows reading statics the entities' emit left unwritten under K_SKIP:
keep last frame's shadows) never fired; only the entities queue sets it now.

## State on 2026-12-03 (step 2 mostly done, merged on dx/onepath-sprites at 457998b7)

- **Film of keyed motion** (R-2226): filmScene `--jumps` (69e75754, 8b662108) counts one-frame jumps; keyedPackStress
  (pan) and lpcCrowd, `?pack=preRender` against Pixi's pack, WebGL and WebGPU: no sprite jumps on either side.
- **The loss check's pause goes** (fde9e20a): a lossy keyed frame stays keyed.
- **A miss, a declined pack** (e088e4b4): the entity batch keeps the frame before (with or without roots, both pack
  modes) and asks for an all-marked frame (`_keyedHold`: DRAWN 0; frames in flight with SINCE != 0 kept too; an ask
  that misses again waits 60 frames, doubling to 3 840). No decline is reachable for a scene loaded right (the regions
  are laid out for the queue): said once by console.warn. **FULL goes** (e641594e; the keyed header is 12 words).
- **First frames** (9825b444, 618a5d22, 4907bc9f): PIECES is stored as the clip table is filled and the keyed casters
  register at load (`shadowMaps.registerKeyedCasters`, LIVE a registered word; KEYED_CASTERS_LAG goes: it covered split
  frames and the pause, and kept frames let LIVE go stale); a by-row batch's piece roots are held back (C slot
  PIECES_HELD) until both are told, never expanded on the CPU; a warning after 120 frames held. Films: the old tree's
  first 3-4 drawn frames of lpcCrowd `?lit=1` were the CPU-expanded picture; the new one draws the steady picture from
  its first frame.
- **The layers and the glows keyed** (merge 457998b7; section above). Suites on the merged tree: test:node 4 006 / 0,
  test:demos 156 / 0. Not timed yet.
- **Found, not chased:** WebGL, lpcCrowd `?lit=1`, frames about 5-16 after the first draw flicker among 3 extra pictures
  (one differs at every character, two along tile-grid lines), the same on the old tree: lighting start-up? Not on
  WebGPU. **To port to main:** fb696bcf (a custom layer's emit cleared the flag the sun's pack reads; main has it).

**Next, in order** (small steps; each closes before the next):
1. ~~**A follower never draws split**~~ (done, 116c6210): a follower keeps its frame before (marks past the statics,
   the owner waiting for its all-marked frame, a decline) and asks through the owner's `_keyedMiss`;
   `_forgetKeyedFrames` went. Split frames are now reached only by batches that are not keyed.
2. ~~**The glows in pre-render pack mode**~~ (done, 4f111581; tool 24b733f0): pre-render lists the glow rows' queue rows
   in its glow region, Pixi's glow follower packs them (`_uploadListedGlow`, `sendAll`); 0 px on both backends. Plain
   sprite rows are now left only without keyed frames (`renderer.indexedSprites: false`).
3. ~~**Piece roots on custom layers**~~ (done, 5750ef75; tools 94553a2c, d9ea9567): a keyed layer's emit leaves roots
   as one row (held back on the same terms), pre-render sums their instances into the keyed header's LAYER_ROOTS0/1, and
   the layer's follower expands them in the pieces form; 0 px on WebGL, WebGPU and `?pack=preRender`, 0 jumps on film.
4. ~~**The sun's remaining CPU reasons**~~ (done, 24518924; tool 15857fcb; R-2233): `_casterKindsOn` (sunKind / orient /
   opacity / baseRadius) and `_shadowFramesOn` (N-188) no longer send full sun rows or expand roots on the CPU. The
   keyed caster scan works out each caster's record (DX-CASTER's code, its own frame with f16 scale and anchor, the
   corrected base), holds it by entity and lists the ones that moved since the frame Pixi last took (keyed header
   WAYS_DRAWN); Pixi keeps them by key (casterWays.js: a texture on WebGL, a storage buffer on WebGPU) and the keyed sun
   and lamp programs read them before the frame table; piece roots ignore them. The records are worked out only while
   the 30-frame kinds and frames scan finds a caster asking, or while held records still go back to the default
   (CW_DEFAULTS): Predator runs the plain scan (0.10 ms at 22 829 rows); a scene where casters ask pays 0.26 ms there.
   `_pieceCastMissed` and GPU_FLAG_CASTER_OWN are gone; a root frame whose rows went full (a caster without a key)
   keeps the last shadows and says so once. Pictures 0 px / 0 texels against main on both backends (dxCaptureScene,
   flippedTreesSunScene with lamps and the new `?ways=1`, lpcCrowd `?lit=1`); films with no new jumps.
   **4b, left:** the full rows' JS passes (computeCasterCodes, the frames a light sees) for maps not drawing keyed rows
   (LIVE 0) and casters without a key; they go into the kernel or go with those paths.
   **4b's premise (probe, 2026-12-05, not kept):** the keyed rows the kernels leave to the JS are rare. Predator
   `?light3d=1`, 480 frames: the sun's scan listed 0 of 6 481 556 rows, the lamps' 378 of 3 303 823 (a sector's border
   within the margin), no frame went full; lpcCrowd `?lit=1` and flippedTreesSunScene `?lamps=6` none. Porting those
   cases (non-uniform and contact tables, SF_DEFER, the lamps' border margin) saves no time and removes no JS while the
   full rows still need sunFrameFor and lampFrameFor. So 4b goes with the full rows: once the CPU piece expansion is
   gone (part 2's tail: its rows are the only casters without a key) and a LIVE-0 frame waits instead of packing them,
   the full sun and stamp rows go (the pack's sun form, `_applyShadowTextures`, `_tagCasterRows`, applySunFramesFor,
   the full stamp form), and the keyed cases move into the kernels then, with sunFrameFor and lampFrameFor kept only as
   test oracles.
5. ~~**A sitting on step 2**~~ (done, R-2227; base 68208812, hyp 612c3b5f, 2 pairs): Predator neutral on the GTX 1650
   and the Radeon; customLayerStress `?rt=1` Pixi 3.13 -> 1.74 ms (-43 %), pre-render 7.67 -> 7.08; lpcCrowd `?lit=1`
   pre-render 3.07 -> 2.71, Pixi 2.80 -> 2.60; glowStress `?glowMode=add` a tie for Pixi. **Found, not chased:** logic's
   STEP_MS rose in both pairs of customLayerStress (2.04 -> 2.48) and lpcCrowd (0.48 -> 0.74) with no logic code in the
   diff; suspect the regions' new sizes moving the Box2D block's columns. Next check: 457998b7^ against 457998b7, one
   pair each. **Closed (R-2232):** the merge does not move logic (1.73 -> 1.76, 0.52 -> 0.52); customLayerStress's logic
   reads 1.73 to 2.48 ms from one sitting to the next, so the rise was that spread.
6. **Step 3**, one commit a path. Keyed is off only with `renderer.indexedSprites: false`, and the pose-stream form only
   with `keyedPosesByRow: false`: both keys go first (step 4's API change, the owner's OK at the merge to main), then
   split frames, indexed frames without keys, pre-render's old pack and painter, plain rows (`pack_sprites*`), COMPLETE
   (written, read by no one), the pose-stream form with the CPU piece expansion (after 3 and 4).
   **Done so far (2026-12-05):** COMPLETE (0b90529a); both keys (041412d1, the owner's OK the same day); pre-render's
   split, indexed and 15-float sprite packs (5b035880: a keyed frame its kernel declines goes with no rows,
   GPU_FLAG_KEYED_DECLINED, and Pixi's keyed batch keeps the frame before; pre-render's painter stays, the keyed pack
   takes its order); the gpuPack kernels that lost their callers with it (indexed scatter, indexed diff, split
   G-buffer: 2090f734, merged c2b7d001; engine.wasm 466 277 -> 455 070 bytes); Pixi's split upload without keys and
   the opaque pass's pose kind, which drew only those frames (a split batch draws its own keyed frames or its keyed
   owner's, else nothing, said once; the opaque pass is built from the keyed programs alone, so no pose texture, pose
   copy step or split opaque programs; the keyed tests check against gpuPackJs.mjs's packSplitRows). Every real scene's
   entity batch is keyed in both pack modes (sceneSharedBuffers lays out Pixi's rows and keyed regions whenever
   packGpuSprites is 'pixi' or 'preRender', its only values, and every scene seeds a SpriteRenderer pool), so none of this
   was reachable outside the tests. Then the split kernel (pack_sprites_split, its scatter, packSplitRowsWasm: 08363a98,
   merged 7dfbf384; engine.wasm 455 070 -> 451 963 bytes); opaquePass.js's pose-kind helpers and
   instancedSpriteOpaqueGpuProgram's split layout (961d42d6; OPAQUE_POSE_TEXELS is OPAQUE_RECT_TEXELS); the split program
   on keyed batches (ccaf7b5c: `shader`, its edge, vertex-depth and mark twins, the light passes' plain kinds, the split
   geometry and the static stream; 44 bytes a sprite less on the CPU and 88 on the GPU for every keyed batch, 11.0 and
   22.0 MB at 250 000 sprites; the batch's programs start from its own resources, `_makeResources`; a split batch without
   statics throws). Pictures 0 / 921 600 px on both backends (R-2231).
   **The pose-stream form and Pixi's plain sprite upload** (done, 2026-12-05, R-2234; none of it reachable: Pixi's init
   always drew keyed frames by queue row, and every real scene's custom sprite layers and added glows are keyed
   followers): a keyed batch draws by queue row only (32484ab3: GPU_FLAG_KEYED_ROWS and the posesByRow programs gone, the
   by-row ones named `_rowShader`, `_markRowShader`, `_rowGeometries`; PIXI_KEYED_FORM is `{ ROWS: 1 }`); its kernels
   (4bdddea3: pack_sprites_keyed, _gbuf, _gbuf_statics and their _all forms, sprite_pose; opaque_keyed_slots reads row
   words only; engine.wasm 456 718 -> 424 957 bytes, gpuPack.wasm 120 275 -> 88 514); the plain upload (7767df77:
   `upload()` packs keyed frames alone, `_sharedRows` and the batch's `packInstancedRowsWasm` call gone, an upload to a
   plain batch throws, the casters' commits rows; pixiWorker's unkeyed glow branch gone; the glow batch and a sprite
   layer's batch are keyed followers only, an engine bug throwing where they cannot be; the layers' screen-space upload
   for render targets gone; Pixi's glow rows laid out only with keyed frames). Pictures 0 / 921 600 px against main on
   both backends; Predator's keyedFramesProbe keyed by row. pack_sprites* stay: pre-render packs its caster rows with
   them. **Left:** pre-render's unlisted glow pack (`_writePackedGlow`'s 15-float branch, reached only by a frame whose
   glows its split does not list, which no scene makes) has no reader now; it goes with the GPU queue's glow region (a
   list of queue rows, not 15-float rows) in a pre-render cleanup.
   **The AdobeAsset directory stays for now:** a root that does not go as one piece-root row still expands on the CPU
   from it (an entity that also draws a sprite, a clip past the record's 15 bits, more layers than qPieces counts), and
   the piece-root path reads its `pad` words (the first global piece clip, the clips' most layers). It goes when
   DX-GPUANIM covers those roots.
   **Sitting (R-2232; base 612c3b5f, hyp a9b16179):** neutral. Predator on the GTX 1650 (pre-render 2.79 -> 2.36, Pixi
   1.61 -> 1.18) and the Radeon (4 pairs: pre-render 1.84 -> 1.88, noise), customLayerStress, lpcCrowd, glowStress.
   **Merged to main** (5c195e95, 2026-12-05) with DX-NOBUILD: release notes in NEXT_RELEASE.md (6f4834cf), bundles
   rebuilt (b3df0ce2; test:bundle and test:node:bundle green).
   **Next:** item 4 done (2026-12-05, R-2233); the pose-stream form and the plain upload done (R-2234); then the CPU
   piece expansion, then 4b with the full caster rows (item 4's note), then step 5 (a big cast).

## Part 2's tail: the CPU piece expansion goes (2026-12-05, branch `dx/onepath-sprites`)

**Premise (probe, not kept).** A wrapper around `PreRenderWorker.emitSpriteQueue` in the running worker, from before
its first emit, counted each emit's collector roots (type 6) and the rows it wrote: roots left to the GPU (texture
PIECE_ROOT_TEXTURE), roots held back, pieces expanded on the CPU (type 6, another texture), frames with CPU piece casters
(`_emitPieceCasters`). Twelve runs on Playwright's Chromium (Radeon): lpcCrowdScene (default, `?lit=1` on WebGL and
WebGPU), adobePieceCaptureScene (plain and `?lit=1`), painterAdobeStressScene, customLayerStressScene `?lpc=40` (and
`&rt=1`: roots on a custom layer, a render-target layer), adobeAnimateScene (WebGL, WebGPU), mamushkaDigScene,
platformerGameScene (its character on a custom layer). **4 802 frames, 654 466 roots: every one went as one GPU row;
0 expanded on the CPU, 0 held back, 0 frames with CPU piece casters.** Why none: the kernel's own cases (an entity
that also draws a sprite, a clip past the record's 15 bits, a frame of more than 255 layers) are load errors since step
1d (sceneLoadLimits.js); every real scene lays out keyed frames (`packGpuSprites` 'pixi' or 'preRender', its only
values, and a SpriteRenderer pool) with every custom layer keyed; and Pixi says its clips (PIECES) and its keyed
casters (LIVE) at load, before pre-render's first emit, so the start-up case (roots expanded while Pixi's batch had not
said FORM) never came. The path is reached only by Node tests that build the emit without keyed regions or with GPU
pieces off. So no scene loses CPU work and no sitting can change the verdict; the kernel bench of the roots' emit
checks that emit_rows' code did not move (R-2216: its register allocation once cost the root loop 12 %).

**Plan, a commit each (suites green at each):**
1. Tool: preRenderEmitAdobeMicrobench gains `--roots gpu`, the roots as the GPU path emits them (a keyed queue with root
   records, one row a root), measured before and after the change.
2. The emit never expands a root: a root it cannot leave to the GPU has no row (as PIECES_HELD held it; the slot goes,
   no `qPieces` column means held). Pre-render's gate is Pixi's word alone (PIECES and LIVE said): `_piecesCastKeyed`
   and `_holdPieceRoots`' FORM test go. adobe_root's loop, piece_casters, the overflow result and its warning, the JS
   reference's `_emitAdobePieces`, the CPU path's tests.
3. The CPU path's casters: gpuPack.c pack_piece_casters, pre-render's call and `_gpuSunPieceRows`, Pixi's full-row
   piece casting (expandPieceStampRows, ROW_PIECE_GLSL/WGSL, CAST_CODE_PIECE, PIECE_ROW_FIRST/COUNT), their tests and
   ASan group.
4. The presort (E-138, the collector sorted before an emit that wrote twice its rows): no emit expands now.
5. The AdobeAsset directory keeps what a root row reads (kind, the clips' frame counts and rates, the timing rows and
   LUT for adobe_frame's check, the pad words); the piece arrays, frame lists and bounds leave the emit's tables.
No API change and nothing a game can see (no scene reached the path).

**Done (2026-12-05, R-2235; five commits):** the tool (07a7b960); the emit (8d0a0def: adobe_root writes the root's
one row or none, held back while GPU pieces are off or with no pieces column; piece_casters, the PIECES_HELD slot, the
overflow result and warning, `_emitAdobePieces` gone; pre-render's gate is `_pieceRootsGate`, Pixi's PIECES and LIVE,
the FORM test gone, and it now also runs on a frame whose entities queue is empty, which never set it; preRenderEmit.wasm
54 615 -> 48 248 bytes; the roots' emit kernel 2 573 -> 2 739 ops/s, +6.5 %, 8 of 8 pairs, same checksum); the casters
(56133bc0: pack_piece_casters, `_gpuSunPieceRows`, lampMap's expandPieceStampRows branch, the full rows' sun and lamp
map programs without spriteShadowRowPieces, CAST_CODE_PIECE, PIECE_ROW_FIRST/COUNT; gpuPack.wasm 88 514 -> 87 426);
the presort (045094b8: E-138's collector sort, F_PRESORTED, the emitPresortKeys/Order regions, 8 bytes a queue row;
kernels flat); the directory (41ca5053: 176 -> 48 bytes a record, the directory 45 056 -> 12 288 bytes, the .lpc
fixture character's tables 603 248 -> 38 600; planAsset keeps its checks, since the clips' most layers and Pixi's clip
table read the frames and pieces). engine.wasm 424 957 -> 417 576 bytes; src and wasm 172 lines added, 766 removed,
tests 146 / 1 036. Pictures 0 / 921 600 px against main on WebGL and WebGPU (lpcCrowd `?lit=1`, adobePieceCapture
`?lit=1`, dxCaptureScene `?deco=1`, flippedTreesSunScene `?hour=15` with 0 texels of the sun's map and, `?lamps=6`, of
the lamps'); Predator `?light3d=1` keyedFramesProbe keyed by row on both backends, no errors. No sitting: no scene ran
the deleted code. **Left:** the pose stash's root frames (the collect writes poses into the stash on a frame with a root;
a root is one row now, so the queue's own columns would do) and a scene without keyed frames now draws no piece
character (none exists: keyedSpritesEnabled). **After it:** pre-render's 15-float glow rows (cb465c38: R-2234's
leftover; the writer sends the split's queue rows only, 0 px with `?pack=preRender` on glowStress and lpcCrowd) and
`_beginUpload`'s screen-space tile world (921757ba: every upload is world space) went. The casters' batch's plain sprite
program stays: never compiled or linked (E-494), and dropping it needs the batch's mesh to start on the shadow program.

**Next:** 4b with the full caster rows (item 4's note: a LIVE-0 frame waits, the full sun and stamp rows go, the keyed
cases move into the kernels), then step 5 (a big cast).

## 4b: the full caster rows go (2026-12-05, branch `dx/onepath-sprites`)

**Premise (probe, not kept).** A wrapper around pre-render's `_packGpuSun`, `_finishKeyedSunFrames` and
`_applyLampFrames` and Pixi's `_drawSunMap` and `lampMap.draw` in the running workers, patched before pre-render's first
frame, counted LIVE-0 frames (Pixi's keyed header's LIVE word 0), frames whose casters went full while LIVE (a caster
without a key below keyBase, or the kernel declining), the keyed rows the kernels left to the JS and why, and the frames
Pixi drew from full rows. Sixteen runs on the installed Chrome (GTX 1650): Predator `?light3d=1`, lpcCrowd `?lit=1`,
flippedTreesSunScene `?hour=15` (and `&lamps=6`, `&ways=1`), dxCaptureScene `?deco=1`, adobePieceCapture `?lit=1`, each on
WebGL and WebGPU, and two with a resize (`window.scene.resize(960, 600)` and back: Predator WebGL, lpcCrowd WebGPU).
**0 LIVE-0 frames and 0 full frames in 7 053 frames with casters; Pixi drew 0 frames from full rows.** Pre-render's first
frame already reads LIVE 1: Pixi registers the keyed casters in its initialize (`_initEntitiesLayer`,
`shadowMaps.registerKeyedCasters`), and the workers start only after every one reported ready; LIVE is never stored 0 after
(a resize keeps it). A caster without a key cannot come from the emit: only sprite rows (and piece roots) cast, and their key
is their entity. So waiting on a LIVE-0 frame changes no frame a game draws, and nothing reaches the full rows.
**Keyed rows left to the JS:** the sun 0 of 8 658 092 rows (Predator WebGL, 695 frames) and 0 of 8 426 497 (WebGPU);
the lamps 331 of 3 524 526 (WebGL) and 301 of 3 465 772 (WebGPU), every one a ray within the margin of a sector's border
(sheets 41-44, Predator's 4-direction people); no list overflowed, no call went to the JS passes whole; the other scenes
list none (no lamp row of a directional caster). Predator's direction tables take 8 504 of the pool's 65 536 words (no
sheet deferred). The cases the kernels leave are reached by the tests only (castFramesParity.test.js's random tables:
uneven, on a contact, no direction drawn, a pool too small).

**Done (2026-12-06, R-2236; eight commits after the premise):** the LIVE-0 wait (48eaa6df: `_packGpuSun` sends no
caster rows while LIVE is 0, the lamps' lights still gathered); the full rows (b5ca2dfc: pre-render's full sun path,
`_applyShadowTextures`, the full sun and lamp frame passes, computeCasterCodes, now casterWays.test.js's reference,
`_emitSkippedStatics`; a keyed scan that declines, which no scene makes, keeps last frame's shadows and says so once as
an engine bug); gpuPack's full packs (8b79ac3c: pack_sprites, pack_casters, their scatter and E-394 framed forms, the
general path; lamp_frames takes keyed rows only; engine.wasm 417 576 -> 408 614); the scatter's inverse region
(872bdc37, 4 bytes a queue row); the keyed cases into the kernels (tool e0540df0, ASan headers 0e385487, fdlibmAtan2.h
1c31c97b shared with visibilitySweep.c, then c036809e): a sheet on a contact (uniform: frameOf with N-297's code;
uneven: the nearest direction turned by the sun), a table that is not uniform or a caster with no direction drawn
(sunFrameDirection: the aim's or the facing's angle on the sheet's floor), a lamp table without the border geometry and
a ray within the margin (lampFrameFor's turn), each ported operation for operation. The scan and lamp_frames list those
rows in their loops and give them after (sun_frames_cold, lamp_frames_cold): a first version that called them inside
the loops cost the uniform rows 3 to 4 %. Kernels, 4+4 ABAB against e0540df0, same checksums: sunFramesMicrobench
`--path scan` 32.8 -> 30.2 ms (-8 %, 4 of 4), lampFramesMicrobench `--path wasm` a tie. engine.wasm 417 576 -> 417 368
bytes over 4b; src and wasm 786 lines added, 1 245 removed (126 of them moved into fdlibmAtan2.h), tests 787 / 1 805.
Pictures 0 / 921 600 px against main on WebGL and WebGPU, with 0 texels of the sun's and the lamps' maps
(flippedTreesSunScene `?hour=15`, `&lamps=6`, `?hour=9&lamps=6&ways=1`; dxCaptureScene `?deco=1`; lpcCrowd `?lit=1`;
adobePieceCapture `?lit=1`); Predator `?light3d=1` keyedFramesProbe keyed by row on both backends, no errors; the trees
changing ways filmed against main on both backends, no jump frames. No scene sitting: dead code, and the moved cases took
0 sun rows and 0.01 % of the lamp rows in the scenes.
**Held, for the owner:** a sheet whose frames the pool's 65 536 words cannot hold, whose fixed front is no direction, or
with more than 255 directions (KEYED_SUN_DEFER) still leaves its casters to the JS, so `sunFrameFor` and `lampFrameFor`
stay in src, not only as test oracles (no scene has such a sheet; Predator uses 8 504 words). Ways out: size the pool
from the tables (the atlas and the tables load in parallel, SST-4), cast the sprite's own frame past the pool and say so
once, or keep the JS for those sheets.
**Left:** Pixi's full-row branches (the sun map's and the lamps' map's full programs, `GPU_CASTER_FLOATS`), reached now
only on a frame with no caster rows (the volumes alone), and the GPU queue's sun and stamp regions sized for 22-float
rows; `packKeyedCastersWasm` (pack_casters_keyed) has no caller in src; the stamp benches keep `ROW_FULL`; the pose
stash's root frames (optional, not started).

**Next:** step 5 (a big cast): one sheet id per .lpc, frame ids past 16 bits, DX-ATLASDEDUP, atlas pages as a texture
array.

## 4b's leftovers (2026-12-06, branch `dx/onepath-sprites`)

Done, each in its own commit: the sun's and the lamps' maps lost their full-row programs (6174a8b2: a frame with no
caster rows needs only the uniforms, the columns' grid and the volumes, so the keyed programs and their passes serve it;
the pointing helpers, uFoot, uMapsLut and uLampTiles, now reach the keyed passes, which they missed before); the maps'
caster rows went into a class of their own, `KeyedCasterRows` (bf102650: InstancedSpriteBatch loses `shadowCast`, its
full-row program and the GLSL patch in every sprite program, so the plain program E-494 kept never-linked is gone too;
a caster slot 88 → 44 bytes on the CPU, 176 → 88 in its two GPU buffers, Predator about 4.5 MB and 9 MB less); the GPU
queue's sun and stamp regions sized for keyed rows (dfcecca4: a sun row 88 → 48 bytes with its ways update, a stamp row
88 → 44; Predator's queue buffer 33 607 368 → 28 396 228 bytes, 10.4 MB less for the two); `pack_casters_keyed` and its
client gone (95890d13); the stamp kernel's `ROW_FULL` gone and its benches stamping keyed rows, checked against the JS
reference (e4ae6631: keyed path a tie, 4+4 kernel pairs). engine.wasm 417 368 → 413 915 bytes. Pictures against main on
the installed Chrome (GTX 1650), WebGL and WebGPU: the six still scenes 0 pixels and 0 map texels apart; Predator
`?light3d=1` keyed and drawn by row on both, no errors. Not started: the pose stash's root frames (optional).

## Step 5's ids: the premise (2026-12-06)

**What a kind costs.** The 81 `.lpc` characters lpcCrowdScene deals (rati, then the generator's m01, w01, …, w40) bring
1 428 to 2 498 one-frame bigAtlas animations each (their distinct piece rects plus 40 to 44 parts), 1 695.5 on average
(scratchpad count over the fixtures with `decodeLpc` and `lpcPieceAsset`): 1 695.5 global frame ids and, through
bigAtlas's chunk sheets (`bigAtlas@k`, one every 256 animations, ED-74), 6.62 sheet ids, plus its own proxy sheet: 7.62.
**The walls with `?variety=V`** (R-2221's runs, the counts above): sheet ids from V = 34 (at V = 38, 1 + 38 own proxies
+ 250 chunks; chunks 217 to 250 get no id and every worker logs "Too many spritesheets", but the characters draw: their
pieces name global frame ids, and only `setSprite` on an animation in an unregistered chunk is lost); the 16-bit frame
id at V = 39 (64 023 frames at V = 38, 65 635 at V = 39: a load error since step 1). Past both, the atlas: 81 kinds take
about 53 M px, inside an 8192 atlas (67 M px) with no filler.
**What reads a chunk.** `setSprite` and the save's sprite names (a static sprite stores its bigAtlas animation as a
chunk and an index under 256); the emit's [sheet][state] table maps it back by name. A piece is drawn by its global
frame id (`pieceTextureId`), particles by animation index: neither reads a chunk. So the chunks need not list the piece
assets' animations, and an `.lpc` then takes one sheet id: 255 ids hold about 250 kinds.
**What holds a frame id in 16 bits** (the sweep, by file): `ATLAS_FRAME_IDS_MAX`; `pieceTextureId` and `textureIds`
(Uint16Array, adobeAnimCompiler.js, animationClips.js); the render queue's `textureId` column (Uint16Array) and every
C reader of it (gpuPack.c `U16(COL_TEXTURE)` in the keyed packs, the opaque pass and the caster scan; preRenderEmit.c's
`qTexture`, `aLastTex` and its `(uint16_t)tex` stores, the persist path; preRenderCollect.c's last textures); the last
texture columns (pre-render's and Pixi's `entityLastTextureId`, `emitLastTexture`, `INVALID_TEXTURE_ID` 0xffff);
`ShadowCaster.textureId`; the piece-layer word (texture in bits 0-15, alpha 16-23, form 24-26, general 31: only bits
27-30 are free, so the word is repacked) and its readers in spriteIndexed.js (GLSL and WGSL `& 0xffff`); the caster
ways record's word 1 (texture + 1 in 16 bits, the radius's f16 above: the radius moves); the keyed codes
`PIECE_CAST_LAYER0` 65 537 and `PIECE_CAST_ROOT_STEP` 256, which real frame ids past 65 535 would collide with. Two
limits sit past 16 bits: the sun frame float carries N-297's turn code in 7 fraction bits, exact only while id + 1 is
under 2^17 (131 072: about 77 kinds; past it only a contact sheet's casters, which carry a code, would lose it), and the
texture table's flag texels give the soft-or-glow bit to the first 196 608 ids (frameBase.js), its rows to 1 396 736.
**The baked fixtures** (`crowd/baked`: v7, v20, v38, v38-a16384) stop below the wall: a bake loads through the same
frame-id check. Past it is tested by baking `?variety=81` (8192, no filler) once the ids are wide.
**Order:** one sheet id per `.lpc` first (it removes the chunk errors from V = 34 on and touches no kernel), then the
frame ids.

## Step 5: one sheet id per `.lpc` (2026-12-06, bddae26a)

**Result, kept.** bigAtlas's chunk sheets no longer list a piece asset's animations (`pieceAnimationNames`: the proxy
sheet of each compiled `.lpc` or Adobe asset); the others past 255 fill the chunks in index order, and setSprite and the
save's sprite names find a sprite's chunk through `SpriteSheetRegistry.bigAtlasSpriteKey` instead of `global / 256`. A
scene without piece characters gets the chunks it had. lpcCrowd `?variety=38&baked=1` on the installed Chrome: 0
console errors and warnings on WebGL and WebGPU (R-2221 counted 102 "Too many spritesheets" lines; 289 ids were asked
for, 39 plus the scene's own now). setSprite on a piece's name past bigAtlas's first 256 animations now errors.

**Frame ids past 16 bits: the plan** (done: "Frame ids past 16 bits (B3)" below). One change across the pipeline, landed in steps that each keep the
pictures (captures against main on both backends) and the C kernels bit-identical to their JS references (ASan for each):
1. The render queue's `textureId` column and the last-texture columns (`entityLastTextureId` in pre-render and Pixi,
   `emitLastTexture`, the collect's) to u32, `INVALID_TEXTURE_ID` 0xffffffff; preRenderEmit.c's `qTexture`, `aLastTex`
   and its `(uint16_t)` stores (persist path too), gpuPack.c's `U16(COL_TEXTURE)` readers (keyed packs, opaque pass,
   caster scan), preRenderCollect.c; `ShadowCaster.textureId`, `pieceTextureId` and `textureIds` to Uint32Array. Kernel
   pairs (emit, collect, keyed pack, opaque) against the base, 4+4: the queue row grows 2 bytes.
2. The piece-layer word repacked: texture bits 0-19, alpha 20-27, form 28-30, general 31 (pieceClipTable.js, both
   shaders' `& 0xffff` in spriteIndexed.js); `PIECE_ROOT_TEXTURE` a value no frame takes.
3. The caster ways record (gpuPack.c caster_way, sunShadowMap.js, spriteIndexed.js `weedW.y`): texture + 1 past 16
   bits, the radius's f16 moved (word 0 has bits 21 and 27-30 free: not enough for it; read the record's four words
   first).
4. The keyed codes above the largest id (`PIECE_CAST_LAYER0`, `PIECE_CAST_ROOT_STEP`, still under 2^24), and N-297's turn
   code out of the frame float's fraction (exact only while id + 1 is under 2^17): its own bits, or the frame as an
   integer attribute.
5. The texture table's flag texels for every id (frameBase.js: 96 a row reach 196 608 ids), `ATLAS_FRAME_IDS_MAX` to the
   new real limit (the table's 1 396 736 or the layer word's 2^20 - 1, the lower), its error text with it.
6. Show it: bake lpcCrowd `?variety=81` (8192, no filler; about 137 000 frames, 53 M px), capture it on both backends,
   with the load numbers (kinds, frames, atlas, VRAM, load time).

**Next:** frame ids past 16 bits (above), then DX-ATLASDEDUP, then the atlas pages as a texture array.

## The owner's decisions of 2026-12-06 (queued after the frame ids)

1. **The keyed sun pool has no cap** (owner: no 65 536 limit). `KEYED_SUN_POOL_WORDS` (65 536 words today) goes: the pool
   is sized from the scene's direction tables at load, or grows when a table does not fit if sizing at load slows the
   start (measure Predator's load first), with u32 offsets. A table's direction column goes u8 -> u16 (65 535
   directions); a fixed card whose front is none of its directions is a load error (bad data, not a limit). Then
   KEYED_SUN_DEFER goes and `sunFrameFor` / `lampFrameFor` leave src (test oracles only). This replaces 4b's **Held**
   line. **Done** (2026-12-06): "Decision 1: the keyed sun pool without a cap" below.
2. **More than 255 sheets, and a loose piece as a sprite** (owner: "255 spritesheets es muy poco"; an 8-bit limit is fine
   only for the count of bigAtlas pages; an `.lpc`'s head must be usable as a sprite). Chosen: SpriteRenderer's
   `spritesheetId` and `animationState` both go u8 -> u16 (65 535 sheets, 65 535 animations a sheet), same names. Then
   bigAtlas's chunk sheets (`bigAtlas@k`, ED-74) go, since one sheet holds all its animations, and a piece is set with
   the existing `setSprite(sheet, animation)` (bddae26a's error on a piece past the first 256 goes with them).
   Pre-render's (sheet, state) -> global animation table (preRenderEmit.c `global_anim`, `PROXY_STATES` = 256 wide)
   becomes a per-sheet lookup: measure the emit kernel and Predator. Considered, not taken: one u32 global animation id
   in place of both columns (a read less in the emit, a read more wherever the sheet is needed, a much bigger change);
   widening `animationState` alone (keeps 255 sheets).
   With it, methods so a game never reads the id columns (owner: no SAB access for this): `hasSprite(i)`,
   `getSpritesheetName(i)` and `getAnimationName(i)` on SpriteRenderer and on the entity (names as proposed on
   2026-12-06; the owner may rename them). Predator, carScene and littleCity move to them; the id columns leave the guide.
   **Save games: one format, the current one** (owner, 2026-12-06: no backwards compatibility for old saves). The save's
   sprite ids follow the u16 columns; a save in an older format is rejected at load, and the old-save paths go in the
   same change (entitySaveSnapshot.js's load of a save without SPRITE_NAMES "as they are", any version branch);
   SAVE_GAME.md says so. **First half done** (2026-12-06): the columns, the per-sheet table, the chunk sheets and the
   saves, "Decision 2, first half: u16 sprite ids" below. **Second half done** (2026-12-06): the three methods, the demos
   on them and the guide, "Decision 2, second half: sprites read by name" below.
3. **Particles, decorations, bullets and meshes keep their u16 animation columns** (owner: "dejá las partículas y
   decoraciones así"): a piece cannot be their texture.

**Order after the frame ids:** a Predator sitting (this branch against main, both GPUs), then 1, then 2, then
DX-ATLASDEDUP, then the atlas pages as a texture array.

## Frame ids past 16 bits (B3, 2026-12-06)

**Result, kept: the atlas is the wall.** lpcCrowd `?variety=70&baked=1` loads and draws on WebGL and WebGPU (installed
Chrome, GTX 1650) with 0 console errors and warnings: 70 kinds of `.lpc` character, 118 583 global frame ids (1.8 times
the old 65 535), 71 sheet ids. 81 kinds do not fit an 8192 atlas: the packer leaves a piece out at 81 and at 78 (a
character's pieces take about 0.75 M px with their padding, and MaxRects fills about 80 % of the bin), so ~70-77 is the
most an 8192 atlas holds; past it a 16384 atlas (no knob without lpcCrowd's filler today).

| `?baked=1` | kinds | frame ids | sheet ids | atlas | atlas VRAM (RGBA8 with mips) | PNG / JSON | load to first draw, WebGL / WebGPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `variety=38` | 38 | 64 032 | 40 | 5922² | 178 MiB | 24.8 / 26.7 MB | 5.4 / 5.3 s |
| `variety=70` | 70 | 118 583 | 71 | 8190² | 341 MiB | 48.2 / 49.6 MB | 10.1 / 11.6 s |

The v70 bake packs in 542 s (bakeCrowdAtlases.mjs, in its headless Chrome) and, like the others, stays out of git
beside the downloaded characters (`tests/fixtures/lpc/crowd/baked/v70`). Captures and a 4 s film of the walking crowd:
`D:/tmp/films/onepath/b3-bigcast` (not kept in the repo).

**The commits.** Two bugs first: 7fc6b985 (`ShadowCaster.setSprite({ frame })` stored the animation's index where the
caster record sends a global frame id: another frame's shadow past the first animation) and 13559e0c (the frame-count
load error counted bigAtlas's chunk sheets twice). Then the plan's steps: 1cea6599 (step 1: the queue's texture column
and the last-texture caches to u32), 19b3449a (a piece character's animations last in the atlas, so the components' u16
animation columns stay, with a load check at 65 534 other animations), 2ace038f (step 2: the piece-layer word's texture
in 20 bits), a8366d71 (step 3: the ways record's own frame + 1 in 20 bits, the radius's f16 split around it), 82cc6edd
(step 4: the keyed caster rows' frame a u32 word: id + 1 in bits 0-23, N-297's turn code in 24-29, the piece cast code
in bit 30, the mirror in bit 31; a uint32 attribute, chosen over an 8th float, +14 % row bandwidth), d4fa6ed4 (step 5:
`ATLAS_FRAME_IDS_MAX` 2^20 - 1; the texture table grows to 8192 rows of 96 frames before a row holds more, so every frame
has its flags up to 786 432). The big cast found one more 16-bit wall the plan had missed: 4e40cf3a, pre-render's emit
tables (frame counts, first frames, frame sizes) held 65 536 entries; they hold 65 536 of everything but the piece
characters and the scene's pieces on top, counted from the assets compiled before the memory is made (a scene without
pieces keeps its memory). Decision 2: c201f8fb, the stamp kernel takes keyed rows only (ROW_ANY and the table's three
layout slots gone). Tools: c7619b79, 5bf6960b and 6ac70078 (the bakes report a failure, and post the atlas instead of
returning it through evaluate).

**Kernels** (ABAB 4+4 against the base, same checksums): step 1 ties (emit 9.00 -> 9.00 ms, keyed emit 10.33 -> 10.49,
collect 46.17 -> 46.15, keyed pack 0.104 -> 0.099, opaque 8.66 -> 8.62, caster scan 0.098 -> 0.101 ms); step 3 a tie
(scan with records 0.314 -> 0.259 ms, 2 of 4); step 4 caster scan 0.100 -> 0.102 ms, sun frames 29.5 -> 30.7 ms and lamp
frames 18.0 -> 18.5 ms over 50 calls (about 20 us a frame on pre-render, no sitting); ROW_ANY: stamp 6.48 -> 6.21 ms
(3 of 4), without maxShadowsPerEntity 8.73 -> 8.64 ms. engine.wasm 413 915 -> 407 404 B.

**Verification.** Node suite at every commit (3 962 / 3 962 at the end), test:demos 156 / 156, buildWasm `--check`
identical, ASan `--quick` between commits and the full run at the end: every group passed. Captures against main
(installed Chrome, WebGL and WebGPU, the canvas and the sun's or lamps' map): flippedTreesSun `?hour=15`,
`?hour=15&lamps=6`, `?hour=9&lamps=6&ways=1`, dxCapture `?deco=1`, lpcCrowd `?lit=1`, adobePieceCapture `?lit=1`: 0
pixels and 0 texels differ on all 12. Predator `?light3d=1`'s keyed frames probe: 0 errors, no frame held, both backends.
One flake, older than B3: lpcCrowd `?lit=1` on WebGL differs from itself now and then, by the same 9 217 pixels (max
delta 26, small grid-aligned pieces of the ground, the shadow maps identical): 2 of 6 self-compares at this branch's start
(71e3588c), 1 of 3 at its end; main against itself passed 4 of 4, too few to clear it. Not chased here.

**Left, for the owner** (no API changed beyond more kinds fitting): `ShadowCaster.textureId` is a Uint32Array in
`types/weed.d.ts` (it was Uint16Array); the components' u16 animation columns put the wall for everything that is not a
piece at 65 534 animations (with the owner's decision 3 above); the emit tables still hold 65 536 frames of what is not a
piece (a scene of plain spritesheets with more frames fails at boot naming the counts: sizing them from the atlas needs
the spritesheets' JSON before the memory is made); the texture table's flags stop at 786 432 frames (soft or glow, not
additive, past them); the GPU piece clips stay at 32 767 (ANIM_CLIP_MAX). KEYED_SUN_DEFER untouched (decision 1 above).

**Next:** a Predator sitting (this branch against main, both GPUs), then the owner's decisions 1 and 2 above, then
DX-ATLASDEDUP, then the atlas pages as a texture array.

## Decision 1: the keyed sun pool without a cap (2026-12-06, branch `dx/onepath-sprites`)

**Premise** (R-2243, sunPoolProbe.mjs in 13 scenes): no scene deferred a sheet or left a row to the JS; the most a
scene's direction tables took of the 65 536-word pool was Predator's 8 688. Sizing the render-queue memory after the atlas
would have delayed the physics worker's block, about a 40 % slower warm start, so the pool left the fixed layout instead.

**Done, in three steps and a fix:**
- **The pool's size** (a5c8f8ba; tools ba8787ae). `KEYED_SUN_POOL_WORDS` is gone: the pool holds what the scene's direction
  tables take (`keyedSunPoolWords`, the same layout syncKeyedSunTables writes). In a physics scene the page works it out
  after the atlas and asks the physics worker for a second piece of Box2D's block (`reserveEngineBlock`, part
  `keyedSunPool`), whose byte goes to pre-render with the layout; a scene whose render-queue memory is its own installs
  the assets first and lays the pool in that memory. Pre-render checks at init that the region holds the tables. The
  descriptors already held u32 byte offsets. Predator's pool: 65 536 -> 8 688 words.
- **One path** (ab3a909f; tools 34390052). KEYED_SUN_DEFER and the listed rows go: the keyed caster scan and lamp_frames
  write every row's frame (an index past the lights is no light; a row's entity is read as JS's `| 0` reads it; with no
  list the cold row goes alone). Pre-render's JS frame passes (computeSunFramesInto, sunFrameFor,
  applyKeyedSunFramesFor, applyListedSunFramesFor, lampFrameFor, applyKeyedLampFramesInto and their helpers, about 480
  lines) moved verbatim to `tests/helpers/castFrameOracle.mjs`, the oracle the parity tests check the kernels against.
  New load errors: a pool short of the tables, a table not built for the region, and a fixed card's table with no
  direction facing the camera (angles that are not numbers). A kernel that declines at run time says so once and writes
  no frame.
- **u16 directions** (3612cc7b; tools 275f559f). `DirectionalSprite.directionIndex` and `notified` are Uint16Array,
  NO_DIRECTION 65535, a table up to 65 535 directions (the count form's `count` too); the kernels read the direction as a
  uint16_t. A direction that names the sheet's animation past 255 is a load problem: `SpriteRenderer.animationState` is a
  byte until decision 2, and the old u8 anim table wrapped such an index without a word.
- **The fix** (2c5880a9). ab3a909f's calls inside lamp_frames' row loop (the list's flush, the row with no list, the wide
  entity float), cold as they are, cost the loop 7.8 % (kernelAb 4+4, 4 of 4); it breaks out to make them again, and
  `js_int32` needs no call.

src, wasm/ and types: +518 / -716 lines (pre-render -484 in ab3a909f); tests +976 / -291 (the oracle +332).
engine.wasm 407 404 -> 406 973 B.

**Pictures**, against b265c985, installed Chrome (GTX 1650), WebGL and WebGPU, the canvas with the sun's and the lamps' maps
(compareCaptures `--sun-map --lamp-map`): flippedTreesSun `?hour=15`, `?hour=15&lamps=6`, `?hour=9&lamps=6&ways=1`,
dxCapture `?deco=1`, adobePieceCapture `?lit=1`, lpcCrowd `?lit=1` and light3dCompare `?still=1` (four `.lpc` direction
tables under the lamps, 956 025 lamp-map texels written): 0 pixels and 0 texels differ on all 14. sunStreet (the cars'
48- and 50-direction tables in the sun) cannot be compared: it differs from itself by 482 404-547 235 pixels, and
3 231-46 046 with `?paused=1&carSpeed=0`. No scene deferred or passed the cap before (R-2243), so no scene has a before
and after of the old path: it ran in tests only. Captures: `D:/tmp/films/sunpool/cap` (not kept in the repo).

**Predator `?light3d=1`** (installed Chrome): sunPoolProbe pool 8 688 words for the tables' 8 688, no row left; keyed
frames probe 0 errors, keyed, no frame held, both backends. The warnings are the game's pools (ParticleEmitter's pool
exhausted, the Flash pool full; the base run showed the particles' and the bullets' impacts a frame) and stay.

**Speed.** Kernels, ABAB 4+4 against b265c985, same checksums: sun scan 30.04 -> 30.94 ms for 50 calls (+3.0 %, 1 of 4
faster; commit by commit +0.5, -4.4 and +0.7 %, so the bench's spread), lamp frames 18.37 -> 18.76 ms (+2.1 %, 1 of 4).
About 18 and 8 us a frame on pre-render, under 0.3 % of its frame: no sitting. Load, Predator `?light3d=1&hour=22`,
installed Chrome, 4 runs a side interleaved, median first draw after loadScene: cold 2 593 -> 2 581 ms, warm 1 699 ->
1 645 ms. The pool is placed about 25 ms after the atlas, inside the 51 ms from the atlas to the init message both sides
take.

**Left:**
- `KEYED_SUN_SHEETS` (256 sheet descriptors, by the u8 sheet id) goes with decision 2's u16 sheet ids.
- More than 255 directions needs decision 2 as well: until `animationState` is u16, a sheet past 255 directions loads
  only when its directions name the sheet's first 256 animations (a test draws a 300-direction sheet that way).
- B3's hidden limits are not these tables: the emit tables' 65 536 frames of what is not a piece go with decision 2 (the
  emit's (sheet, state) table becomes per sheet there); the texture table's flags at 786 432 frames go with the atlas
  pages as a texture array.

**Next:** decision 2 (u16 sheet ids and animations), then DX-ATLASDEDUP, then the atlas pages as a texture array.

## Decision 2, first half: u16 sprite ids (2026-12-06, branch `dx/onepath-sprites`)

**Premise** (R-2245): the emit kernel's share of pre-render and what the per-sheet lookup and the u16 reads might cost;
chunk sheets made an `.lpc` crowd run through the 255 sheet ids, and no piece past bigAtlas's first 256 animations could
be a sprite.

**Done, in four steps and a tool:**
- **The emit's texture tables per sheet** (388de6ae; tools 94886a5e). preRenderEmit.c's fixed (sheet, state) table of
  256 × 256 (`tProxy`, `PROXY_STATES`) is a span a sheet (u32 base, u32 count) into a map of global animations (-1 for a
  hole), sized from the texture metadata with no cap (wasmMemoryMap.js `emitTextureTablesLayout`), so B3's hidden
  65 536 frames of what is not a piece go too. Placed like decision 1's pool: in Box2D's block a part of its own
  (`reserveEngineBlock`, part `emitTextures`) once the atlas is in; in a memory of the engine's own at its end, sized
  after the assets are installed (R-2243: nothing waits on that memory).
- **The sun frames' sheet table in the pool** (9d33ddae). `KEYED_SUN_SHEETS` (256 descriptors by the u8 sheet id) goes:
  the descriptors start the pool, one a sheet id up to the last direction table, and the three kernels bound the sheet
  id by their count (KEYED_SUN, CASTER_WAYS and LAMP_FRAMES `SHEET_COUNT`).
- **The columns u16, saves format 10** (ab7b4a8c). `SpriteRenderer.spritesheetId` and `animationState`, and
  `DirectionalSprite.animation`, are Uint16Array; the emit, collect and gpuPack kernels read them as u16.
  `SPRITE_SHEETS_MAX` and `SPRITE_STATE_NONE` (65 535), `SPRITE_KEY_STATES` (a sprite key is sheet × 65 536 + state);
  registerSpritesheetId's 255 is 65 535; the frame counts are a table a sheet; a direction may name an animation past
  255 (decision 1's load problem goes). Saves: the sprite names' ids u16, the remap's keys with them, format 10; a save of
  any other format is rejected naming its format and this one; the "save without names, ids as they are" path goes
  (SAVE_GAME.md).
- **No chunk sheets** (ab884ccf; tool 341dd1d3). `bigAtlas@k` (ED-74), `BIG_ATLAS_CHUNK`, `bigAtlasChunkName` and
  `addBigAtlasChunks` go: setSprite stores bigAtlas and the animation's own index for bigAtlas's first 65 535 animations
  (all but a piece character's pieces, which come last: B3); a piece past them, its character's own sheet and its index
  there. bddae26a's refusal of a piece goes; setSprite reads the index from the whole of bigAtlas (getAnimationIndex
  still refuses pieces for the 16-bit component columns). The texture metadata's sheets end at the u16 state.
- **The tool**: `tests/bench/stressScenes/pieceSpriteScene.js` (`pieceSprite.html`): a character held still and its head
  (`part_blown_down_head`) by `setSprite(sheet, animation)` and by its atlas name; `?variety=`, `?lit=1`, `?backend=`.

src, wasm/ and types: +504 / -367 lines (with the comments' commit); tests +725 / -291 (the tool +161).
engine.wasm 406 973 -> 407 337 B.

**Pictures** against 2f440992, installed Chrome (GTX 1650), WebGL and WebGPU, the canvas with the sun's and the lamps'
maps (compareCaptures `--sun-map --lamp-map`): flippedTreesSun `?hour=15`, `?hour=15&lamps=6`, `?hour=9&lamps=6&ways=1`,
dxCapture `?deco=1`, adobePieceCapture `?lit=1`, lpcCrowd `?lit=1` and light3dCompare `?still=1`: 0 pixels and 0 texels
differ on all 14. The piece as a sprite (pieceSpriteScene against 2f440992): rati's head by its atlas name is bigAtlas
animation 1426, which the base refuses ("has no sheet id ... a piece of an .lpc"); drawn now beside rati on WebGL and
WebGPU, lit and unlit, the (sheet, animation) head (the piece's rectangle, animation 46) on both. With `?variety=70` the
shown character, m35, has its head at animation 115 862, stored as sheet "m35" (id 70), state 1751, and drawn on WebGL lit
and WebGPU unlit (the base side cannot load the gitignored crowd from its worktree). lpcCrowd `?variety=70`, 4 s
walking on the GTX 1650 (filmScene, 239 frames a side), the base from a worktree of 2f440992 with the crowd linked in:
the same crowd on both sides (every character whole, walking, shooting, lying), 1 jump frame on each (33 and 32 px);
side by side in `lpcCrowd-v70-base-vs-after.mp4`.
Captures and films: `D:/tmp/films/spriteids` (not kept in the repo).

**Speed.** Kernels, kernelAb against 2f440992 (this tree's benches, the same checksums both sides): the emit 0.985 over 12
rounds (9 of 12 lower, 0.92-1.06), inside the A/A's 1.023 (8 rounds, 0.97-1.10). The sun scan 0.948 (8 of 8; commit by
commit 0.986 and 0.995, each inside its spread). The lamp frames 0.923 (8 of 8): 0.978 at 9d33ddae and 0.920 at ab7b4a8c
(6 of 6). The two builds of lamp_frames differ by one shift, one constant and one tee: the cost is the bytes, the two id
columns doubled in a loop that reads eight columns at random entities (38 000 casters, about 380 -> 456 KB); 0.965 with
3 000 casters. It comes with the owner's u16 columns. In Predator that is about 16 us a frame of emit_rows (R-0963's 63
ms/s × 1.5 %) and about 1 and 0.6 us of the sun and lamp kernels (decision 1's 18 and 8 us). Predator sitting (4 pairs,
`--pool --src`, STEP_MS - WAIT_MS): GTX 1650 pre-render 1.681 -> 1.637 ms, renderer 1.176 -> 1.126; Radeon pre-render
1.659 -> 1.684, renderer 1.250 -> 1.075; every worker under the 6 ms floor, load keys within 1.2 %, none 3 % worse on both
GPUs. Predator `?light3d=1` keyedFramesProbe: no errors on WebGL and WebGPU (installed Chrome), keyed, 0 frames held,
0 marked asks (warnings: Predator's particle pool and bullet impacts).

**Limits found** (decision 2's item 6):
- Lifted: registerSpritesheetId's 255 sheets; the emit's 256 × 256 table and its 65 536 frames (B3's hidden limit);
  `KEYED_SUN_SHEETS`; the parser's refusal of a direction past animation 255 and its 255 groups (65 535 now);
  `frameCountOf`'s 256 × 256 table; the save's u8 sprite ids; setSprite's 255-sheet and piece refusals.
- Kept, not sprite ids: the texture table's flags at 786 432 frames (the atlas pages as a texture array);
  `COLUMN_ANIMATION_INDEX_MAX` 0xfffe of the decorations', bullets', particles', meshes' and LiquidFun's u16 columns
  (decision 3: they keep them; it is also why every animation but a piece fits bigAtlas's 65 535 states);
  `ANIM_CLIP_MAX` 32 767 GPU animation records; `maxAttachedDecorationsPerEntity` (u8, a count); FSM states (u8);
  ParticleComponent.animCount (u8).
- Out of reach here: the visual editor (branch `visual_editor`) is not in this tree; its sprite pickers should be checked
  when it merges. Every texture registered as a sheet id (`individualTextures`) still takes one of the 65 535.

**Left:** the second half of decision 2 (`hasSprite`, `getSpritesheetName`, `getAnimationName`; Predator, carScene and
littleCity on them; the id columns out of the guide), then DX-ATLASDEDUP, then the atlas pages as a texture array.

## Decision 2, second half: sprites read by name (2026-12-06, branch `dx/onepath-sprites`)

Owner: a game should not read `SpriteRenderer.spritesheetId[i]` (SAB access) to learn which sprite an entity shows.

**The methods** (approved with the plan; the owner may rename them), on the entity and on SpriteRenderer by index:
- `hasSprite()` / `SpriteRenderer.hasSprite(i)`: `setSprite` or `setSpritesheet` gave it a sprite (`spritesheetId` not
  0). false without a SpriteRenderer (the entity form checks its class's bits; the static reads the column, 0 there).
- `getSpritesheetName()` / `SpriteRenderer.getSpritesheetName(i)`: the sheet the sprite comes from, as `setSprite` and
  `setSpritesheet` take it: the spritesheet, `.lpc` or Adobe asset that declares it however it was set
  (`setSprite('props', 'barrel')` and `setSprite('props_barrel')` both 'props'); 'bigAtlas' for a texture or a
  built-in. null without a sprite (the registry's `getSpritesheetName(id)` already answered null for none).
- `getAnimationName()` / `SpriteRenderer.getAnimationName(i)`: the animation in that sheet: after
  `setSprite(sheet, animation)` that animation, after `setAnimation` the one it plays (a DirectionalSprite's direction:
  'walk_left'), a texture's own name. null without a sprite, or a spritesheet with no animation yet.

How: a sprite's ids are (sheet, state). A sheet's own ids name themselves (its indexToName). bigAtlas's ids, where
setSprite stores every still, are named by a table built at the first lookup after a registration: for each of
bigAtlas's 65 535 states, the first proxy sheet that lists the animation (bigAtlasSpriteKey's rule) and its name there,
else bigAtlas and the atlas name (`SpriteSheetRegistry._sheetNameOfSprite`, `_animationNameOfSprite`: underscored, not
API). Two arrays of strings, built on the worker that asks (a logic worker builds it from its deserialized registry).

**One engine change to make the round trip hold** (0ae6c91c): `setSprite(sheet, animation)` of a one-frame animation
(frame 0 or -1) stores the animation itself, not the animation named after its frame. Every demo sheet's stills are
named as their frame (the same animation as before); an `.lpc` part's frame is its rectangle's sprite (`r<x>_<y>_<w>_<h>`,
shared by the parts on it), so `setSprite('rati', 'part_blown_down_head')` was stored as the rectangle and its names
could not give the part back. A still whose frame has another name, refused before, now shows. A frame past the first of
a longer animation is stored as before (that frame's own animation, when the atlas has one); a longer animation by its
atlas name (`setSprite('civil1_walk_down')`) names 'civil1', 'walk_down', which setSpritesheet and setAnimation play.

**Demos**: Predator's animation states ask `SpriteRenderer.hasSprite(i)` (8 places, per state change) and its death decal
`SpriteRenderer.getSpritesheetName(i)`; carScene's walkers `this.hasSprite()` every tick (twice) and
`this.getSpritesheetName()` for the decal; littleCity's people `this.hasSprite()` every tick. No other demo, guide page or
stress scene read the columns for names (pieceSpriteScene prints the ids on purpose). Guide: the bible's objects/ECS
table and a section "Which sprite it shows"; SAVE_GAME.md no longer names the columns; types/weed.d.ts.

**Speed** (spriteNameReadMicrobench, 4096 entities, ns an entity, the same checksums): carScene's and littleCity's
per-tick check `e.spriteRenderer?.spritesheetId` 6.59 -> `e.hasSprite()` 3.91; Predator's `spritesheetId[i] === 0` 0.87
-> `SpriteRenderer.hasSprite(i)` 2.28 (inlined; once a state change, not a frame); the death decal's sheet name by
column 3.28 -> `getSpritesheetName(i)` 6.16 (once a death); an animation name by columns 11.26 -> `getAnimationName(i)`
6.40. No allocation. Only the walkers' check runs every tick, and it got cheaper: no sitting (Predator's replaced reads
are not per frame).

**Tests** (tests/node/spriteNames.test.js, real setters and columns, the registry as the page installs it and again as a
logic worker does): every kind of still (a texture, by bigAtlas, a built-in, a still named as its frame and one not, an
Adobe sprite, a longer animation by its atlas name, `.lpc` parts by (sheet, part) and by atlas name, two parts on one
rectangle), each by the entity and by the static, and `setSprite(its names)` storing the same ids without a word; the
pieces past bigAtlas's 65 535th held by their character's sheet, the same names; an animated and a directional sprite;
no sprite (spawned, an `.lpc` clip, no components, a sprite refused). setSpriteIds.test.js: what the one-frame change
stores.

**Pictures**: pieceSpriteScene against 8f09918a (the head by (sheet, part) now drawn through the part's own animation),
installed Chrome (GTX 1650), unlit and `?lit=1` with the sun's and lamps' maps, WebGL and WebGPU: 0 pixels and 0 texels
differ on all 4.

**Demos run**: Predator, carScene and littleCity headless (Playwright's Chromium, Radeon), 20 s each: no console error
or warning. Predator `?light3d=1` keyedFramesProbe, installed Chrome (GTX 1650), WebGL and WebGPU: no errors (warnings:
Predator's particle pool).

**Commits**: 8f09918a (the microbench), 0ae6c91c (setSprite's one-frame animations), b2f695f8 (the methods), c03c2767
(the test's walker as carScene's), 05a73870 (the demos), f0add99e (the guide).

**Added since** (the owner's of 2026-12-06):
- 19484375: `getAnimationFrame()` and `isAnimation(name)`, on the entity and by index. The frame is the clock's, checked
  equal to pre-render's emit and to the GPU record (animationFrameEmit.test.js).
- aa21311d: setSprite of any frame of any animation (N-490: a frame of a longer animation is that animation, its clock
  frozen on the frame, `isAnimated` 2). Checked on screen on the GTX 1650, WebGL and WebGPU
  (`D:/tmp/films/setsprite`, not kept in the repo). No save format change.
- ed056011: the dead `SpriteRenderer.animationFrame` column removed. The inspector names getAnimationFrame's frame.

**Limits kept**: engine code keeps reading the columns.

**Next:** DX-ATLASDEDUP (identical pictures packed once), then the atlas pages as a texture array.

## DX-ATLASDEDUP: the same picture packed once (2026-12-06, branch `dx/onepath-sprites`)

Plan and result: ATLAS_DEDUP_PLAN.md#DX-ATLASDEDUP. Premise R-2248, result R-2249.

**What**: buildBigAtlas hashes each frame's texels from the pixels the trim already reads, confirms equal frames byte for
byte (one sheet's at once, the rest before packing in declaration order, `src/core/atlas/atlasDedup.js`), packs and
draws the first of each group and gives the others its rectangle. A frame with maps shares only with one whose maps'
texels match. Every frame keeps its own json entry in its old place: frame ids, the texture table's slots, animation
indices and saves do not move. No config key, no bake format change.

**Atlas** (one page in every scene, before and after): adobeAnimate -66.7 % texels (1 530 frames on 530 rectangles),
adobePieceCapture -62.8 %, Predator's sources -14.7 % (4094x1161 -> 2014x2014), `?light3d=1` -10.0 %, sunStreet -9.7 %,
lpcCrowd `?variety=7` -2.7 %, `?variety=38` -3.9 %, `?variety=70` 41.6 M texels packed instead of 43.2 in its 8190x8190.
Buenos Aires shares 6 of 2 563 frames (its atlas 9 px wider: the packer's layout). Scenes with no repeat: the same atlas.

**Build time**: the dedup costs about 1 % of a cold build where nothing repeats (hashing 1.1 ns a texel); MaxRects'
time moves with the layout (`?variety=38` +15 s, `?variety=70` -45 s).

**Pictures**: no frame's texels change. The capture scenes with no repeat are identical to the pixel on WebGL and WebGPU
(installed Chrome, GTX 1650, canvas, sun map, lamp map); adobePieceCapture and light3dCompare, whose atlases change size,
differ by sampling exactly as the base does with its atlas one row taller. That dependence on the atlas size is older
than this row and is noted in the plan's Later.

**Commits**: 1486c0c6 (atlasBuildProbe), 56a25739 (the dedup), 827e94fd (the inspector).

**Next:** the atlas pages as a texture array (and with them the texture table's flags past 786 432 frames).

## Step 5's last part: the atlas's pages as one texture array (2026-12-06, branch `dx/onepath-sprites`)

Records: R-2250 (N-488: a sprite's pixels depended on the atlas's size), R-2251 (the one-layer array's GPU cost),
R-2252 (the pages, the flags past 786 432 frames).

**What**: the bigAtlas is one texture array, a layer a page (`src/render/atlasPages.js`: GLSL `sampler2DArray`, WGSL
`texture_2d_array`, an upload method of our own in each renderer's texture system, premultiplied as Pixi's picture
was). Every program that reads the atlas binds it and reads its frame's layer: the texture table keeps the page over
the trim x (`TEX_LUT_PAGE_STRIDE`), the vertex shaders take it out and pass it on in `vTileInv.z` (`weedAt` /
`weedPage`). One bind and one draw whatever the pages. An atlas whose pictures do not all fit
`assets.maxAtlasWidth` x `maxAtlasHeight` goes on several pages (`placeAtlasPages`: first fit across pages, at most
256); one that fits packs as before. `meta.pages` lists the pages, `frames[name].page` says a frame's when it is not
the first, `meta.size` is the array's (the largest page). Past the side every GPU of the backend holds (4096 WebGL,
8192 WebGPU) the scene asks the GPU and packs again on pages of its largest texture (a bake past it is refused). Bakes
write `bigAtlas.png` and `bigAtlas-<i>.png` (named in `meta.pages`), the loader requires `meta.pages` (one format); the
atlas cache is format 2 (a PNG a page); the inspector shows a page at a time. The texture table keeps every frame's
flags past 786 432 frames: a row past 96 frames holds whole groups of 96, each with its two flags texels, and every
shader finds perRow from the width (`textureLutPerRow`: 290 texels a group). Pixi's own sprites (scenery's layers) draw
a copy of their frame (a586919a), so the atlas is read by the engine's programs alone.

**GPU cost of the array** (R-2251): Predator `?light3d=1` and lpcCrowd `?lit=1&characters=4000&zoom=0.5`, both GPUs,
WebGL and WebGPU, ABAB 4 pairs: within ±1.7 % everywhere but lpcCrowd on the GTX 1650's WebGPU (+8.5 %), whose A/A read
+12.5 % and six more A/B pairs -3.6 %: noise (its clocks move between P0, P3 and P5 in a 2 ms frame).

**Several pages**: lpcCrowd `?variety=70` on one 8128x8192 page against four of 4096 (`?page=4096`): every frame's
texels the same (0 of 115 299 differ), the four packed in 32 s where the one took 204 s. Captures, one page against
four: Radeon 0 px on WebGL and WebGPU; GTX 1650 WebGL 15 972 px at most 2 levels, WebGPU 97 px at most 1 (filtering's
rounding of coordinates normalised by another array size). A 4 s film of the crowd walking, one page (711caede's tree)
beside four: 60 / 59.5 fps, no jump frame on a second take. GPU cost, four pages against one (2 pairs, A B then B A):
GTX 1650 WebGL B/A median 0.972, WebGPU 0.965; Radeon WebGL 1.033, WebGPU 1.028; with four pages first 0.990, 0.969,
1.010, 1.011: noise, opposite ways on the two GPUs.

**Pictures**: 0 px against the base on every capture scene (14 captures, GTX 1650, WebGL and WebGPU, canvas with the
sun's and lamps' maps) for the array (711caede), the pages (316d522d) and the flags (fa0fa1dd).

**Commits**: 1f5a307c (N-488), a586919a (scenery's own copies), 711caede (the array), 5ab5b44f (lpcCrowd `?page=`),
316d522d (the pages), fa0fa1dd (the flags past 786 432 frames).

**Answered by the owner** (2026-12-06 evening: "The owner's decisions of 2026-12-06, evening" below):
- The API changes are OK: `BigAtlasInspector.show` and `toggle` take the pages' canvases,
  `SpriteSheetRegistry.createBigAtlas` returns `canvases`, the types list `meta.pages`.
- The default page side stays 4096 (today's; the plan said 8192), so the tracked bakes (Predator, littleCity) stay as
  they are, one page each.

**Limits kept**:
- `Scene.extractDecalTextures(canvas, json)` takes one canvas and reads page 0 only: frames on later pages read
  transparent (nothing in the engine calls it).
- The height and normal maps' twin page is one 2D texture packed within `assets.maxAtlasWidth` x `maxAtlasHeight`
  (paintMapsPage): maps that do not fit it are a load error ("The twin page (height and normal maps) does not fit"), not
  a second page.

**Left before the merge**: the bundles (`make_bundle`, `check:dist`) at the merge.

## N-489 on this branch: lying and falling `.lpc` shadows (2026-12-06, branch `dx/onepath-sprites`)

Not a step of the plan: the fix the owner asked for on N-486's pictures (lying `.lpc` characters cast standing shadows),
in the keyed caster rows' piece branch, so it goes to main with the branch. Records R-2253 (v1) and R-2255 (v2).
- N-489 (lying `.lpc` characters cast no shadow, 2026-12-06, c3d34cea and ea39e098): a grounded piece layer casts a
  slab of its footprint (6 cell rows times the root's y scale) blended into N-486's card up to twice that, in the keyed
  caster rows' piece branch only (PIECE_SUN_GLSL/WGSL, lampPieceGlsl/Wgsl), no new path or knob; the lamps' WebGL slab
  has its own copy of the outputs so standing layers compile as before (0 map texels apart on adobePieceCapture).
  Whole-frame LPC sheets (plain sprites, no floor row) still cast the standing card on a lying frame.
- N-489 v2 (2026-12-06, 29eb8719 and 9781b611, after v1's c3d34cea and ea39e098): a grounded piece layer casts each
  vertex from its floor point (as drawn below the row, straight under it above) by its height, the slab's at least; its
  width about its own middle faces the light in the stand share times its turn's cosine. Keyed caster rows' piece branch
  only (PIECE_GROUND_GLSL/WGSL, PIECE_SUN_GLSL/WGSL, lampPieceGlsl/Wgsl), no new path or knob; N-486's card and corner cut
  are gone from the sun and the lamps' floor half (the ceiling half keeps the card). WebGL's sun map on
  adobePieceCapture ?lit=1: one texel's alpha moved by 9, no picture px (an ANGLE compile difference of the standing
  branch). lpcDeathScene's `?sunAngle=<deg>` (07205fcb) shows it under a sun behind the character or from the side.

## The owner's decisions of 2026-12-06, evening

1. **Atlas pages: the default page side stays 4096** (the plan said 8192: step 5 above). The reasons:
   - the same GPU cost: the array itself within noise (R-2251), and four pages of 4096 against one of 8128x8192 within
     3.5 %, opposite ways on the two GPUs (R-2252);
   - a bake on pages of 4096 loads on GPUs whose textures stop at 4096 (ARM's), where a bake on larger pages is refused;
   - packing past one page is 6.4 times faster (lpcCrowd `?variety=70`: 32 s on four pages of 4096, 204 s on one of
     8192).

   `assets.maxAtlasWidth` and `maxAtlasHeight` keep their 4096; an atlas past them gets more pages.
2. **The pages' API changes are OK:**
   - `SpriteSheetRegistry.createBigAtlas` returns `canvases`, a canvas a page;
   - `BigAtlasInspector.show` and `toggle` take that array;
   - the types gain `meta.pages`, whose doc names a frame's `frames[name].page` (the json's frames stay untyped).
3. **`getAnimationFrame()` and `isAnimation(name)`: approved**, and built in 19484375, with N-490 (setSprite could not
   show a frame of a longer animation, aa21311d) and the dead `SpriteRenderer.animationFrame` column's removal
   (ed056011): "Decision 2, second half" above.
4. **Accepted costs:**
   - the lamp-frames kernel's 8 % in its microbench (0.923 with the u16 id columns, "Decision 2, first half" above),
     since no scene shows it;
   - DX-ATLASDEDUP's (the same picture packed once) build about 1 % longer where nothing repeats.
5. **Visual-editor questions wait until `visual_editor` merges** (its sprite pickers: "Decision 2, first half" above).
6. **Predator stays as it is.** Its civil sheets are whole-frame and have no floor row, so their lying `hurt` frame still
   casts the standing card (N-489's open line). Queued instead, the owner's idea of 2026-12-06: a new demo scene, a copy
   of Predator with `.lpc` characters (which carry `groundY`).
7. **Open with the owner:**
   - **The standing vs falling shadow convention.** A standing card turns to face the sun on the side "to the right of
     someone at the sun", so its silhouette is mirrored when the sun is behind the character. N-489 v2's mid-fall model
     blends from that turned width to the physical floor positions, and the owner saw the second fall frame look
     flipped. The options put to him:
     1. turn toward the sun but never mirrored (recommended);
     2. all physical, no turn (thin shadows with a side sun);
     3. keep today's convention.
   - `SpriteRenderer.isAnimated`'s new documented value 2 (`SPRITE_STILL`: N-490's still of a longer animation).
   - N-487 (piece roots ignore their ShadowCaster way): proposed that piece roots honour opacity and baseRadius, and that
     `cast: 'heightMap'` on a piece root be a load error until pieces carry height maps; awaiting his answer.

**Next:**
1. the merge to main with the bundles (`make_bundle`, `check:dist`, `test:bundle`, `test:node:bundle`, `dist/`
   committed);
2. step 6: the other doubles ("Other doubles seen in passing" above), one by one;
3. the Predator copy with `.lpc` characters.

## Closed: the rest merged to main, step 6 answered (2026-12-06, evening)

**Merged to main** (4c2ae214, bundles 19b68a09): everything above since the steps 0-3 merge (5c195e95): item 4 (the sun's
remaining CPU reasons), the pose-stream form and Pixi's plain upload, the CPU piece expansion, 4b and its leftovers, step 5
(one sheet id per `.lpc`, frame ids past 16 bits, decisions 1 and 2, DX-ATLASDEDUP, the atlas's pages), N-488, N-489 v2
and N-490. Main had not moved since 5c195e95, so the merge's tree is the branch's 20d30809. On it: test:node 4 011 / 0,
test:demos 156 / 0; make_bundle, check:dist fresh, test:bundle and test:node:bundle green.
No sitting before the merge: Predator, the branch against main on both GPUs, read neutral (R-2239, its A/A R-2240), decision
2's sitting came after it (GTX 1650 pre-render 1.681 -> 1.637 ms, renderer 1.176 -> 1.126), and the pages' GPU cost was
measured on their own (R-2251, R-2252). What came after those (N-489's grounded branch of the piece shadow programs, N-490's
setSprite) is code Predator does not run.

**Step 6, the other doubles** ("Other doubles seen in passing" above), each answered, none needing code now:
- pre-render's JS persist path: gone since E-112 (checked 2026-12-05);
- the sun and lamp frames' JS passes: the kernels write every row since decision 1 (ab3a909f); the JS is the parity tests'
  oracle, `tests/helpers/castFrameOracle.mjs`;
- `tests/reference/preRenderEmitJs.mjs`: the emit kernel's oracle, kept on purpose;
- the AdobeAsset directory: 176 -> 48 bytes a record in part 2's tail (41ca5053), what is left is what a root row reads, and
  it goes with DX-GPUANIM's clip tables, not here; `preRender.adobeTablesMB` was sized from the compiled assets in step 0;
- WebGL and WebGPU sides of every GPU path: not a double.

**Left, as rows of their own** (filed 2026-12-06):
- N-500 (a scene with an empty entities queue never moves DRAWN, so its layers' marked rows go again every frame);
- N-501 (the pose stash's root frames, an optional cleanup);
- N-502 (`Scene.extractDecalTextures` reads page 0 only; public, no caller: remove or take the pages, the owner's call);
- N-503 (particles keep a second camera model, RENDER_KNOBS_REVIEW.md's recommendation 7: an API change for the owner);
- N-504 (sunStreetScene differs from itself between captures, even paused);
- already filed: E-592 (pre-render's keyed pack, exact) and N-487 (piece roots and their ShadowCaster way, with the owner).

**Noted, not filed** (the owner, 2026-12-02: below pre-render's old pack, do not chase): round 2's typical +0.2-0.35 ms and
pan's +0.1 ms, with the review's suspects C1-C4 ("State on 2026-12-02 (afternoon)" above); the test gaps that review found
in preRenderKeyedSame.test.js and instancedSpriteKeyedStill.test.js, to add when those files are next touched. The lpcCrowd
`?lit=1` WebGL self-differences B3 saw were N-485 (fixed in d6898a9d).

**After this:** the N-489 fall shadow (the tipping card and the never-mirrored standing card, another session) goes to main in
a second merge with its bundles; then the Predator copy with `.lpc` characters (the owner's idea, a demo, not this plan).

## The owner's answers, and the fall shadow committed (2026-12-06, night)

The owner's answers to item 7 of "Open with the owner" above (2026-12-06 evening):
- **The standing vs falling shadow convention: option 1.** A standing card turns toward the light but is never mirrored;
  in a fall the shadow goes the light's way, as the standing one, and does not turn with the drawing (the generator's
  falls are the side view turned in the screen); `groundY` stays the action's ground on the generated falls. Done on the
  branch: faf3116e (no card's across is mirrored, sun and lamps) and 3024690c (the tipping card about the turned pose's
  feet), record R-2256. The rule for the generator's `groundY` goes to the owner's character.lpc editor.
- **`SPRITE_STILL`** (`SpriteRenderer.isAnimated` 2, N-490): OK, not exported from `index.js`.
- N-487 (piece roots and their ShadowCaster way) still waits for his answer.

Filed: N-491 (the Predator copy with `.lpc` characters, item 6 above) and N-492 (a standing shadow starts off one foot,
seen by the owner on v3's film; a proposal is with him).

**Next:** the second merge to main with its bundles (session -aa), then N-491.
