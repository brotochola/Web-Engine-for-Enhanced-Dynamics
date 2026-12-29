# Internal notes

These files are for the people building WeedJS: how a speed claim is kept or dropped, what was already
tried, what is planned, and the journal of building the engine. They are not the API; the user guide is
[`../guide/`](../guide/README.md).

## Current priorities (as of 2026-12-20, evening)

**Released 2026-12-20: v0.23.0** (fd33fe9f, tagged, on npm; notes in NEXT_RELEASE.md, DEVLOG entry of 20 December).
measure:all v0.22.0 against v0.23.0 (R-3018, saved in measures/): health green on four platforms; logic +0.4 to
+0.7 ms in every scene with entities (`N-701`'s capture, which `E-692` and `E-699` cut since); bunnyMark's renderer
−63 %; pre-render's moves within the virtual machines' noise (`E-693` stays open).
**Merged since v0.23.0:** `E-697` and `E-699` (logic's capture: wasm SIMD marks, by column group), `N-722` (pre-render's
POSE writers: a row's z and turn words in one register), `N-716` (closed: the free camera's docs, and its point moved
by every position set), `N-717` (the free camera's wheel zoom eased once, in the drawn camera, about a zoom anchor),
`E-691` (each column a line past the one before: no 4K aliasing; kernels −1 to −16.5 %, scenes neutral), `N-714` (a
child under a body drawn with its drawn frame's local pose: no 1-2 tick jump), `E-698` (children marked only when
their pose changes: logic −29 % under still parents), `E-695` (physics marks the bodies it moved: the copy takes no still body), `E-701` (a pending summary
per chunk: a still world's copy −36 % in Chrome), `E-702` (the collect kernel writes the row index: pre-render's
`_indexRows` walk, 8.5 ms/s in predatorCrowd, gone), `E-663` (Box2D's threads by default half the logical CPUs, 1 to
4: Predator 11 200 → 12 000 on a 2-core laptop, 4 kept from 8 CPUs up), `E-703` (a cached worldRect layer shifted by
whole pixels under a moving camera, only the new strip painted: the barrio's GPU frame −28 % WebGL, −32 % WebGPU on the
Radeon iGPU), `N-723` (WebGPU picture rectangles at their place: lpcBlast's scorch), `E-704` (a pending nav request aged by
the frame's time: navStress logic −68 %, 25 856 → 101 888 agents).
**Next:** the release (v0.25.0, measure:all against v0.24.0). The plan of the architecture review of 2026-12-26 is done and in main: `E-725`
(bullets' `hits` and `pierce`, `N-734` no hit lost), `E-726` (one logic worker runs an entity's code), `E-727` (animated sprites), `E-728`
(decorations), `N-738` (what V8 throws away), `N-740` (sprites on one foot line), `N-744` (what a tick asks of a body), `N-753` (the lighting
worker's limit), `E-730` (pre-render, less work a visible row). Open and small: `N-742`, `N-750`, `N-752`, `N-754`, `N-755`. After it no engine
campaign starts without the owner's word. The [JS → WebAssembly + SIMD plan](./JS_TO_WASM_SIMD_PLAN.md) is done (2026-12-21, in v0.24.0): `E-706`, `E-708` to `E-712` and `E-714` kept (logic −14 to −71 % in their scenes, misc −22 %, pre-render −23 %, the atlas bake −30 %), `E-707`, `E-713` and `E-715` dropped; R-3057 to R-3073. The map of edges
(`E-679`) is answered ([report](./reports/EDGE_MAP_2026-12.md)); its stage-4 kit on main gave `E-704` (kept) and `E-705`
(rejected: particleEmit's calls end out of order, so a queue for the ring's list moved nothing). `E-523` parked by the owner (R-3049: it pays only on
tile-based GPUs). `N-715` answered (warm-up deopts only); `E-700` dropped (aligning the marks bought
nothing). `E-657` parked by the owner (R-3048): logic0 keeps the lists' merge. `DX-BARRIOS`'s final pass done (R-3050: physics and spatial gate the people, the floor half the GPU frame; E-703 came of it). `N-716` item 3 answered: the owner keeps the held-key getters
(`Keyboard.a`), typed in weed.d.ts (b2f01d5e).

### Before (as of 2026-12-16)

**Released 2026-12-16 (evening): v0.22.0** (c8a2a990, tagged and pushed; the npm publish waits for the owner's one-time
code, from `../weed-ab/rel022`, after v0.21.0's from `../weed-ab/rel021`). `E-675` (the renderer's frames in flight)
kept: three on a GPU that keeps up, two on WebGL while it is full (R-2904 to R-2908; bunnyMark 520 000-545 000 to
570 000-595 000 on the GTX 1650, its limit now Pixi's own frame), with the night's fixes `E-665`, `E-668`, `E-670` and
`E-673`. Next for bunnyMark: a profile of Pixi at 595 000, and the opaque pass's rows sent every frame unchanged.

**Released 2026-12-16: v0.21.0** (tagged; the npm publish waits for the owner's one-time code). `E-661` (the simulation
of frame N+1 overlapping the drawing of frame N) ended as "remove the waits" and is merged (009a03c6): no worker waits
for another inside a frame (`renderer.waitForQueue`, `physics.waitForLogic` and `preRender.waitForPose` are gone), the
published pose is a ring of six slots, `physics.stepSpin` is off by default, and the particle worker is named
`MiscWorker` (13b3dd71, the name only). Measured whole the night after (R-2884 to R-2899): capacity bunnyMark +11.8 %,
keyedPack +13.5 to +18.9 %, Predator, predatorNight and boids even (R-2899); every worker runs the same instructions
slower with all of them at once (`E-669`, answered by WPR in R-2898: no thread waits for a core, the instructions take
longer), GC and memory unchanged (R-2894, R-2897), the GPU's work unchanged (R-2895). Fixed that night: `E-665`
(physics' query wake counted a wait as work), `E-668` (the bullets' ends deopted at every call: the new rule "nothing
rare after a hot loop" in [ENGINE_CODE_RULES.md](./ENGINE_CODE_RULES.md)) and `E-670` (a decal test failed on Node 22).
Filed: `E-666` (a sync query that lands mid-step waits for the whole step), `E-671` (SwiftShader's WebGPU on CI),
`E-672` (bake-time deopts). The optimization pass after it (2026-12-16, merged 3e846036): `E-673` kept as hygiene (the
animation clock's exported cap boxed every rate: 13 KB a frame of littleCity gone, R-2901; the other sites were warm-up,
R-2902), `E-667` screened (littleCity's republished rows really moved; the check cost spatial +10.9 %, R-2900),
`E-659` parked (Predator's 0.16 ms is Pixi's renders into the decal pages, R-2903), and `E-674` filed (LPC Blast mega's
renderer keeps the landing lists for about 1.5 ms a frame: the lever, its renderer under 6 ms first).
**Waiting for the owner:** `E-663` (engine threads under the cores' count: the lever for E-669), `E-666`'s options,
`E-657` (the MiscWorker's lists: a bounded wait, a frame later, or parked; LTP-0 in R-2875), `DX-QUERYHOOK` and
`DX-GRIDQUERY` (queries with no wait on physics: designs he approves first).

**Done 2026-12-15:** `E-563` (a lighting worker of its own: the light's CPU work one or two frames behind the sprites,
[LIGHTING_WORKER_PLAN.md](./LIGHTING_WORKER_PLAN.md)), merged to main: pre-render's own step −21 to −40 % in
Predator's heavy cases (R-2862). LW-12 (each light on its own frame of the interval, `E-662`) parked on its premise.
`N-674` (side B of a Predator sitting played a busier battle) kept: the fight drifts from the save, and the ABAB runner
now judges physics and spatial only when the two sides' battles match (R-2863).

The work order lives in [`hypotheses.json`](./hypotheses.json) as `rank` (also at the top of
[`hypotheses.html`](./hypotheses.html)'s Backlog view). No row is ranked: the queue of 2026-11-30 shipped in v0.16.0
to v0.18.0, and by 2026-12-13 everything the 2026-12-10 list held was built, merged or closed (the backlog day of
2026-12-13 dropped or rejected what was not worth doing). On 2026-12-16 the register holds 23 open rows and 11 parked
ones, and nothing is running or blocked. What is open, by who it waits for:

1. **The outside architecture review** of 2026-12-14 ([the report](./reports/ARCHITECTURE_REVIEW_2026-12-14.md):
   Fable 5.2 on everything since `DX-ONEPATH` (one path for each job: the clean-up of 2026-11-30), before v0.19.0).
   Its five bugs are fixed: `N-657` (the bundle's workers loaded a game's modules through a regex rewriter), `N-658`
   (the renderer read a particle ring without checking that its writer lapped), `N-659` (a voice's sample position was
   a float32 read back every block), `N-660` (this index and the workers' architecture page were out of date) and
   `N-663` (the sprite shaders' repeat rewrite returned null both for no atlas read and for a pattern that matched
   nothing). Its architecture and API findings (the renderer as the meeting point of every feed, Pixi kept by text
   patches, contracts kept by hand across JS, C, GLSL and WGSL, scene state in statics, the decal's fixed hold, the
   API's consistency, god classes, tests on source text, two decoration paths, the bundle's shape) wait for the
   owner's decision: nothing is touched before he decides.
2. **After the review's plan:** `DX-BARRIOS` (the barrio editor and its Buenos Aires demo). The owner's order of
   2026-12-14 (R-2817): the review's plan, then this, then the phone. What is left is its mandatory final pass of traces
   and optimization, again on this PC (the first part ran on the ASUS, before DX-LATHE, N-508 and the floor's relief),
   with `DX-FACESBENCH` (what the houses' faces cost, never measured) and the relief map left in `DX-MAPSBENCH`.
3. **The phone, after DX-BARRIOS' pass**, in another session: `DX-ANDROID` (every scene and measure:all on the owner's Moto g84, Adreno 619,
   over wireless adb since 2026-12-13; [the plan](./ANDROID_MEASURE_ALL_PLAN.md),
   [what was learned](./reports/ANDROID_MEASURE_ALL_2026-12.md)). Its measures are taken. Next:
   [PHONE_PLAN.md](./PHONE_PLAN.md), the plan for phones and the governor, made with the owner on 2026-12-14 and saved;
   it waits for the two items above. It takes in `DX-PHONEFPS` (the quality governor lowers what limits the frame: the
   frame rate first when the CPU does, the pixels first when the GPU does), `E-654` (half precision in the fragment
   shaders where the picture does not change), `E-655` (Predator's shaders wait on texture fetches 17 % of the time on
   the Adreno 619: mipmaps when zoomed out, then compressed atlases), `E-656` (why WebGPU costs Predator 2.5 times
   WebGL's GPU cycles on the Adreno 619), `N-661` (a held frame rate paced on a timer, not on the screen's refreshes),
   `N-662` (the quality governor drops to its last level whenever the frame rate is under 55; the fix waits on the
   branch `dx-android-profile`, with API changes the owner decides), `E-653` (on a tiled phone GPU the lamps' shadow
   atlas costs as much to clear as to draw), `E-524` (no sitting on a tile-based phone GPU before this one) and
   `E-523` (every render pass stores its depth and stencil, which a tiled GPU pays for).
4. **Every release:** measure:all against the one before it (`DX-MEASURES` (every release's measures kept as data)),
   the notes of [`NEXT_RELEASE.md`](./NEXT_RELEASE.md), a [`DEVLOG.md`](./DEVLOG.md) entry. The owner cuts it; the
   next is v0.23.0.

**Parked (not reopened until the owner says so):** `AU-9` (Predator's sound set on the new calls, and a crowd's steps as one loop in LPC Crowd), `N-303` (less code in `src/` without losing speed: the owner
reopened it on 2026-12-13 though its row still reads parked; next `CR-17`, the engine shaders' fetch table, and
`CR-39`, Box2D's glue as an ES module), `E-406` (warps left unallocated while the light pass waits on fetches), `E-478`
(the collider batch's meshes and fans in indexed form), `E-592` (pre-render's keyed pack made exact, for a game that
sets `packGpuSprites: 'preRender'`), `E-606` (the GPU clip table's layers smaller, only if a scene runs short of video
memory), `DX-TREEHEIGHTS` (the barrio editor's trees export height maps), `DX-BARRIOSTREETS` (the barrio editor lays
streets only in the cars' drawn directions), `DX-PIXIUPSTREAM` (the build's Pixi patches sent upstream, after WeedJS is
finished).

## The register

| File | Use it for |
| --- | --- |
| [`hypotheses.json`](./hypotheses.json) | **The register.** Every speed hypothesis (its status, a one-line result, its rank while pending) and every record of the work on it: each sitting, kernel run, gate and decision, with its date, its time when known, its verdict and its numbers. Read and write it with `node scripts/hypotheses.mjs` (`find`, `show`, `log`, `record`). Two branches merge it by key, not as text: `.gitattributes` names `scripts/mergeRegister.mjs` as its merge driver, defined once per clone (`git config merge.hypotheses.driver "node scripts/mergeRegister.mjs %O %A %B"`). |
| [`measures.html`](./measures.html) | The measures kept (`measures/`, DX-MEASURES): any two sides of any two measure:all against each other, kernels case by case and CPU by CPU, scenes worker by worker, the exact numbers. Through `npm run dev`, then `/docs/internal/measures.html`; `node scripts/measures.mjs compare` on the command line. |
| [`hypotheses.html`](./hypotheses.html) | The register as a page: the backlog (running, the ranked queue, open bugs, the rest by kind), the bugs, every entry with its records and the rows of the docs it names, a timeline of every record and journal entry by day and time, and the leads for new ones. It reads `hypotheses.json` and `DEVLOG.md` itself, so open it through a server: `npm run dev`, then `/docs/internal/hypotheses.html`; there it reads the register again when the file changes and opens a doc's row in VS Code. |
| [`HYPOTHESIS_LOG.md`](./HYPOTHESIS_LOG.md) | Where the records used to be: a pointer to the register. |

## How we work

| File | Use it for |
| --- | --- |
| [`HOW_WE_MEASURE.md`](./HOW_WE_MEASURE.md) | The speed protocol: the premise before any code, what counts as faster, the three instruments and the ones built since, how a sitting is built and decided, GPU work (its tools, which GPU ran it, the picture), how it is recorded. |
| [`CI_MEASURE.md`](./CI_MEASURE.md) | Tests, kernels and scenes on GitHub's machines (Linux, Windows, macOS, ARM): how a request runs, where its results are, what they may decide. |
| [`FEATURE_BENCHMARKS.md`](./FEATURE_BENCHMARKS.md) | What can be measured: the feature catalog, the kernels, every stress scene by area, the gameplay scenes. |
| [`V8_JIT_GUIDE.md`](./V8_JIT_GUIDE.md) | Writing JavaScript that V8's JIT handles well, and when to leave it for WebAssembly. |
| [`ENGINE_CODE_RULES.md`](./ENGINE_CODE_RULES.md) | The rules for code in `src/` (shapes, hot loops, doubles across calls, waits between workers, tests), each with the measurement behind it; CLAUDE.md keeps one line of each. |
| [`../../tests/bench/BENCHMARK_METHODOLOGY.md`](../../tests/bench/BENCHMARK_METHODOLOGY.md) | The scene runner's and the gate's options, and the list of the other runners. |

## Plans

| File | Use it for |
| --- | --- |
| [`EXECUTION_PLAN.md`](./EXECUTION_PLAN.md) | The speed hypotheses E-xx: what each claims, how it is measured, its outcome. |
| [`WASM_HYPOTHESES.md`](./WASM_HYPOTHESES.md) | The WebAssembly migration (E-76): the candidates W1 to W28, the premises, the phases and the order. |
| [`REVIEW_PLAN.md`](./REVIEW_PLAN.md) | Review items (bugs, cleanups, docs: B, M, D, R, G, V, N, DOC), open and closed. |
| [`NEXT_RELEASE.md`](./NEXT_RELEASE.md) | What a game will see change in behaviour at the next release, for its notes. |
| [`DX_LIGHTAPI_DESIGN.md`](./DX_LIGHTAPI_DESIGN.md) | Done 2026-11-13. The light API made clear (radius, brightness, glow, elevation, castShadows, shadowRange; DX-LIGHTAPI), then cone lights (DX-SPOT): the mapping from the old API, the phases, how they are measured. |
| [`DX_POST_DESIGN.md`](./DX_POST_DESIGN.md) | DX-POST: full-screen passes (`LAYER_KIND.SCREEN`), how they draw, the identity test, the commands to time them. |
| [`DX_LAYERPASSES_DESIGN.md`](./DX_LAYERPASSES_DESIGN.md) | DX-LAYERPASSES: a layer's look in several passes (`shader.passes`): the API, how the passes draw, what is measured. |
| [`DX_VOLUME_DESIGN.md`](./DX_VOLUME_DESIGN.md) | Closed 2026-11-28 (DX-VOLUME, superseded; R-2091): phases 2 to 4 done another way by DX-LIGHT3D and E-531 (map shadows only). An object's volume for the sun and for point lights, in phases: 0 and 1 are in main since 0.14.0 (the component a game uses is `ShadowCaster` now), 2 to 4 a plan. |
| [`DX_LIGHT3D_PLAN.md`](./DX_LIGHT3D_PLAN.md) | DX-LIGHT3D, a plan in Spanish, done (built on `dx/light3d`, merged, closed in the register on 2026-11-21): `DirectionalSprite`, height and normal maps per sheet, a G-buffer, per-light shadow maps (shadows on sprites, each light apart), depth that corrects the painter, self-shadow, one `ShadowCaster`, `config.camera`; the phases, tests, kernels, GPU microbench and stress scenes. Rows DX-DIRSPRITE, DX-CAMERA, DX-MAPS, DX-GBUF, DX-DEPTH, DX-SHADOW3D, DX-SELFSHADOW, DX-CASTER, DX-EMISSIVE. |
| [`DX_GUARDS_DESIGN.md`](./DX_GUARDS_DESIGN.md) | DX-GUARDS: the mistakes a game makes that the engine now says or fixes, the inventory with each "today" and its test. |
| [`VISUAL_EDITOR_PLAN.md`](./VISUAL_EDITOR_PLAN.md) | The visual editor: goals, design, stages and items (ED-xx), open decisions. The branch `visual_editor` holds a much newer copy of this file: read that one. |
| [`ISOLATION_SERVICE_WORKER_PLAN.md`](./ISOLATION_SERVICE_WORKER_PLAN.md) | SharedArrayBuffer without COOP/COEP headers: our own service worker, test plan, items (SW-xx), open decisions. |
| [`ADOBE_GPU_PLAN.md`](./ADOBE_GPU_PLAN.md) | E-145: Adobe Animate pieces expanded on the GPU, the design note and the prototype's order of work. Superseded by `GPU_ANIMATION_PLAN.md`. |
| [`GPU_ANIMATION_PLAN.md`](./GPU_ANIMATION_PLAN.md) | Closed 2026-12-09 (DX-GPUANIM, started 2026-11-30; R-2359): phases 0 to 7 on main; phase 8 split out as DX-GPUCROWD (the crowd layer, rejected since) and the Adobe roots' ground as N-538 (an Adobe character's shadow cast from its clip pivot, not its feet). The plan: every animation frame picked on the GPU, for sheets, `DirectionalSprite`, Adobe Animate and `.lpc` characters (the owner's LPC generator fork); one clock, clip tables, the record in the keyed statics, pieces expanded on the GPU; the owner's decisions, phases 0 to 8 and F, what each kind of scene gains. |
| [`ATLAS_DEDUP_PLAN.md`](./ATLAS_DEDUP_PLAN.md) | Done (DX-ATLASDEDUP, built 2026-12-06, 56a25739): the bigAtlas packs identical pictures once (frames with the same pixels share one rectangle, every frame keeps its own json entry); the plan, the result (Adobe atlases -63 to -67 %, LPC sheet sets -10 to -15 %, the crowd -3 to -4 %), what is left for later. |
| [`ONE_PATH_REVIEW.md`](./ONE_PATH_REVIEW.md) | Closed 2026-12-06 (DX-ONEPATH, filed 2026-11-30; R-2260: merged in 4c2ae214, step 6 answered without code, the leftovers filed as N-500 to N-504, five small cleanups and bugs, all kept since): clean up multiple paths and ways to do the same thing, each reviewed; what was known when filed (the sprite pipeline's keyed, indexed and split paths, the 27 pack entry points, doubles seen in passing) and a first proposal. |
| [`RENDER_KNOBS_REVIEW.md`](./RENDER_KNOBS_REVIEW.md) | DX-ONEPATH (2026-12-01): a newcomer's review of every rendering config knob, a verdict each (format switches to delete, renames, capacity keys that size themselves); step 0 of the plan does its first half. |
| [`CUSTOM_WORKERS_PLAN.md`](./CUSTOM_WORKERS_PLAN.md) | Done 2026-12-07 (DX-CUSTOMWORKER, filed 2026-12-05; R-2284: built on `dx/customworker`, merged in 58c21c74 with the owner's OK on the API): a game's own workers, a class that extends `WEED.CustomWorker` declared by the scene, run off the frame chain with a logic worker's access. What the owner decided, the API, why a façade, items CW-0 to CW-7 (every list a worker kind touches, the per-worker pieces, life cycle, guide, weather demo, tests), the open questions. |
| [`MESSAGES_PLAN.md`](./MESSAGES_PLAN.md) | Done 2026-12-07 (DX-MESSAGES, filed 2026-12-06; R-2283: merged in f30ad4f3, logic -10 % in the message storm, Predator neutral): one way to message anything, the receiver's class as the address: `send(data)` with any data to entities, the scene and custom workers, `sendFast(numbers, i)` to entities through the entity ring; the six old calls and `static messages` go. What the owner decided, why `sendFast` is for entities only, the three `SharedResource` recipes, what it removes, items MSG-0 to MSG-7, the open questions. Before DX-CUSTOMWORKER. |
| [`SIMD_PLAN.md`](./SIMD_PLAN.md) | Done 2026-12-11 (DX-SIMD): where a float32 screen over four candidates, or data sorted so that four load at once, paid. Eleven rows kept (rays, bullets, water and its queries, the collect's cull, the pose publish, plain sprites, compound solids, neighbour aggregates, the scan of what moved), one dropped, one not worth building; what they taught. |
| [`JS_TO_WASM_SIMD_PLAN.md`](./JS_TO_WASM_SIMD_PLAN.md) | Started 2026-12-21 at the owner's ask (rows WS-1 to WS-10): the per-entity loops still in JavaScript and the scalar kernels that can move to WebAssembly with SIMD, one item at a time, each through three gates (a premise number, the kernel ≥ 15 % faster in Chrome with bit-identical output, one short scene sitting with nothing 3 % worse); the recipe, the scan shape, what stays out and why. |
| [`ESBUILD_PLAN.md`](./ESBUILD_PLAN.md) | Closed 2026-12-11 (DX-ESBUILD): the bundles built with esbuild. Slower to run or heavier, so webpack and Terser stay; what costs speed in ES module chunks, and how a build went from 59 to 23 s |
| [`LPC_FACING_PLAN.md`](./LPC_FACING_PLAN.md) | Done 2026-12-09 (DX-LPCFACING, filed 2026-12-07; FC-0 to FC-3 built on `world3d`, FC-3 in R-2343, merged into main with it in 3c7f1227, R-2355): `LpcAnimComponent` faces as `DirectionalSprite` does (`facingFrom` 'velocity', 'rotation' or 'manual', `play(action)` with no direction), listed alone; one facing core and one resolver inside the engine for both components; each light casts the direction that faces it. What the owner decided, the two designs left out, items FC-0 to FC-4, the order (FC-3 after N-509), the open questions. |
| [`LPC_ATLAS_PLAN.md`](./LPC_ATLAS_PLAN.md) | Done 2026-12-10 (E-606 parked). Characters, the big atlas and its packing: the animation tables without repeats, the bake as a picture and a binary, normal maps shared within a tolerance, the packer in C. |
| [`FOOTPRINT_COLLIDER_PLAN.md`](./FOOTPRINT_COLLIDER_PLAN.md) | Done 2026-12-13 (DX-FOOTCOLLIDER, filed 2026-12-10): steps 1 and 2 kept in R-2629, step 3 (N-568, concave plans) in R-2630, step 5 (N-570, the camera read from the picture) in R-2643, step 4's engine half (N-569, a footprint written in the json wins) in R-2644; its editor half waits for the visual editor. The plan: the collider from the footprint an isometric picture shows, `collider.fitToFootprint()`; concave plans in convex pieces (N-568), the footprint corrected by hand in the visual editor (N-569), the camera read from the picture (N-570), front-on pictures read wrong (N-571, fixed: no prism and a warning). Decided by the owner, who says when it starts; after LPC_ATLAS_PLAN's step 2. |
| [`BACKLOG_END_PLAN.md`](./BACKLOG_END_PLAN.md) | Written 2026-12-16 at the owner's ask, started the same evening (stage 0 and the tools of stage 1.0): every open and parked row ends (done, parked with what reopens it, or closed with why). Only a change that moves a stress scene's edge counts (its capacity, or its drawn frames past the edge); each is measured where it is the limit (bunnyMark, keyedPack, LPC Blast heavy, Misty Field, heavy Predator, the stress scenes). Stage 0 small closings (E-666's guide numbers, the owner's option 3), 1 the map of edges on both GPUs and backends, 2 bunnyMark (Pixi's frame, bytes a bunny), 3 LPC Blast's GPU edge, 4 Misty Field, 5 queries with no wait (DX-QUERYHOOK, DX-GRIDQUERY), 6 the review's rest, 7 DX-BARRIOS' final pass, 8 the phone plan. |
| [`API_PROPOSALS_2026-12.md`](./API_PROPOSALS_2026-12.md) | 2026-12-16, for the owner's word: DX-QUERYHOOK's shape (a physics query answered a frame later through an entity's method), DX-GRIDQUERY's box query on the Grid, and what is left of the review's F10 (most of it done by DX-APIUNITS). Two shapes each, a recommendation, no code. |
| [`PHONE_PLAN.md`](./PHONE_PLAN.md) | Saved, not started (DX-ANDROID, made with the owner 2026-12-14; he starts it in a few days): one game on phones and PCs. Steady held rates (N-661), the phone branch merged (N-662), the opaque pass on Adreno and WebGL (E-502), a governor that lowers what limits the frame (DX-PHONEFPS: the frame rate first when the CPU limits), the phone GPU's rows (E-653 to E-656), a guide page for phones. The owner's four decisions are in it. |
| [`LOGIC_TO_PARTICLE_WORKER_PLAN.md`](./LOGIC_TO_PARTICLE_WORKER_PLAN.md) | Closed 2026-12-28 by E-726, not built: no list of the living is shared any more, so there is no merge to move (E-657, the owner's proposal of 2026-12-14; LTP-0 measured in R-2875 and R-3047; parked 2026-12-21, R-3048): logic0's entity lists kept by the particle worker (`MiscWorker` since v0.21.0), which keeps only bullets and navigation after DX-GPUDECALS and DX-GPUDECO. One path: the merge of every logic worker's spawns and despawns and the queries' publish move to the particle worker after the logic workers' frame, none left in logic0; what stays in logic0 (the hooks); what stands in the way (the particle worker's late wake, the lists' one writer and the message paths, no spare core, the phone); items LTP-0 (measure first, with the rule that decides) to LTP-3; its split with the lighting worker (E-563), decided 2026-12-14: two plans, two workers, one first sitting; the worker's name, `MiscWorker` (the owner's, final, R-2854). It starts after E-661's plan (R-2860). |
| [`GPU_BULLETS_PLAN.md`](./GPU_BULLETS_PLAN.md) | Done (DX-GPUBULLETS, filed 2026-12-11, built by 2026-12-13, the old CPU bullet path deleted in 2b448cdb): bullets drawn as GPU particles, one picture each with a streak that grows out of the muzzle and drains into the hit, unshaded; the CPU's ray stays and tells the GPU when a bullet ended; the trail line and the bullets' queue rows go; one GPU path for particles, bullets and decorations (E-203 builds on it). The API shown to the owner. |
| [`GPU_DECALS_PLAN.md`](./GPU_DECALS_PLAN.md) | Done (DX-GPUDECALS, merged d8d93ab9, released in v0.20.0; the owner's request of 2026-12-14: decals on the GPU only, one path; reopens E-202, retires N-667): `Decal.stamp` drained by the renderer and drawn into pages of tiles made on demand with a small margin, GPU particles stamped on the frame the shader lands them (no hold, no CPU replica), saves read back from the GPU, decals lost with the context, a memory cap that recycles the farthest tile out of view; `Decal.getColor` and the CPU tiles, kernels and texture copies deleted. Today, the design, the API for the owner's OK, what goes, steps 0 to 7, risks. |
| [`GPU_DECORATIONS_PLAN.md`](./GPU_DECORATIONS_PLAN.md) | Done (DX-GPUDECO, merged c784fe85, released in v0.20.0; the owner's request of 2026-12-14: one path, no fallback): every decoration drawn from E-203's copy on the GPU, attached ones placed in the vertex shader from a parents' pose table that pre-render fills; the particle worker's decoration passes, the sway kernel and pre-render's decoration collect deleted. Today's two paths, the design, the API changes for the owner's OK, what goes, steps 0 to 8, risks, open questions. |
| [`MULTIPLAYER_PLAN.md`](./MULTIPLAYER_PLAN.md) | Built 2026-12-27, not yet tried between two PCs: several players over WebRTC with thousands of units, one of the two pages the host, no server. Who does what on each side, what a packet holds and how little of the world it sends, the API, what was measured before building it (a data channel on a worker, what a lossy link bears, what a battle of 4 000 takes), stages 0 to 5 with the test that ends each. |
| [`AUDIO_PLAN.md`](./AUDIO_PLAN.md) | Built (DX-AUDIO, filed 2026-12-11; AU-0 to AU-8 on main by 2026-12-13, AU-9's crowd steps parked until a recording): why Predator's opening fight sounds like an engine, measured, and the sound redesign that fixes it. Sounds declared once and played with `play(name, x, y, z)`, a minimum time between plays, heard from the camera with the square of the distance, voices that follow their entity, pause and resume, a low-pass by zoom; what the owner decided, the API, steps AU-0 to AU-9. |
| [`BOX2D_MEMORY_PLAN.md`](./BOX2D_MEMORY_PLAN.md) | `physics.wasmMemoryMB`: a per-scene size for Box2D's memory, the out-of-memory error, the sizing survey, items (BM-xx). |
| [`DX_BARRIOS_DESIGN.md`](./DX_BARRIOS_DESIGN.md) | DX-BARRIOS, approved 2026-11-16 and merged 2026-11-17 (its final pass of traces left for the end of the backlog): the barrio editor's package (a format-1 scene file with prefabs, palettes and `parent`), the Buenos Aires demo on it, and the engine pieces: `Transform.parent` (DX-PARENT), faces' plane depth (DX-FACEDEPTH), `emissive` → `unshaded` (DX-UNSHADED), the twin page only where maps are and shared maps (E-496, E-497), the maps fixes (DX-RELIEF), standard objects with height maps (DX-STDOBJECTS); who owns which files. |
| [`buenos-aires-juego-gta.md`](./buenos-aires-juego-gta.md) | The owner's plan of 2026-12-14 (in Spanish) for a GTA-like game on the Parque Chas barrio: getting into a car and driving it, money, weapons and missions, joined to the 2026-12-13 Buenos Aires game plan. Not approved as work: a plan. |
| [`SCENE_STARTUP_TIME_PLAN.md`](./SCENE_STARTUP_TIME_PLAN.md) | Done 2026-11-19 (DX-STARTUP). Its leftovers: SST-14 (every worker evaluating the page's engine graph in a source build) kept 2026-12-12 (R-2514); SST-9 (workers kept across scene changes) steps 1 and 2 kept 2026-12-13 (R-2652, R-2659), step 3 (physics) left; SST-20 (logic 0 spawning the world alone) dropped 2026-12-13 (R-2732); SST-10 (the start-up leftovers) done in part, the rest only if the waterfall shows it. The plan: every scene starts sooner with everything ready before the first frame (audio included); how a scene starts today, how load time is measured (the light protocol: the suites on every commit, a quick first-frame number per item, the full matrix once at the end), items SST-0 (the load waterfall) to SST-10 in order with their estimates and the file partition for parallel agents. |
| [`ECS_FINISH_PLAN.md`](./ECS_FINISH_PLAN.md) | Done 2026-11-21. Finishing the ECS way (owner, 2026-11-21): index statics for the instance-only APIs (E-537), instance housekeeping (E-540), particle and flash presets (E-538), save and restore by columns (E-539, N-314); the rule they follow, the file partition for three parallel agents, their rules, the integration and the final trace pass. |
| [`ELASTIC_WORKERS_PLAN.md`](./ELASTIC_WORKERS_PLAN.md) | Rejected 2026-12-13 (DX-ELASTIC, a pseudo-plan of 2026-11-17; R-2745: browsers give no per-thread CPU time, and a fixed Box2D thread count measured best): workers parked and woken at run time from the stages' times and the free CPU instead of fixed counts; what it is called, why not spawn workers live, Box2D's pool threads first, the ASUS thread-count data. |
| [`PIXI_823_PLAN.md`](./PIXI_823_PLAN.md) | The upgrade to Pixi 8.23 is done (DX-PIXI823, kept 2026-11-28, R-2055); written as a pseudo-plan on 2026-11-17: PixiJS 3D's open beta reviewed and kept out of the engine (why, from its code); Pixi 8.20.1 → 8.23 against the engine (the release notes that reach it, the build's patches tried against 8.23: four now upstream, the WebGL sync stub to port, bundle size), why upgrade and what it costs; ideas from PixiJS 3D's code (render bundles E-516, lamp tiles skipped E-517, the ids map in r32uint for N-185). |
| [`PIXI_WORKER_SPLIT_PLAN.md`](./PIXI_WORKER_SPLIT_PLAN.md) | Closed 2026-12-13 (N-256, the split of `pixiWorker.js`; R-2752): PW-1 to PW-10 done 2026-11-22; PW-11 and PW-12 rejected, the owner wants the renderer split no further. `pixiWorker.js` (11 140 lines then, 4 413 after them) split into subsystem classes under `src/render/pixi/`, the rules (pure moves, shape rules, hot paths with their data), items PW-1 to PW-12 in order, the checks. |
| [`CODE_REDUCTION_PLAN.md`](./CODE_REDUCTION_PLAN.md) | Parked in the register (N-303, 2026-11-18): 39 of its 40 items done by 2026-12-13 (R-2684), CR-39 (the physics worker as a module) paused by the owner (R-2671); reopened by him on 2026-12-13 for four more cold cuts, `src/` about 240 lines lighter (R-2645); what is left buys no speed. The plan: less code in `src/` without losing speed. The audit of main (98 992 code lines; 5 000 to 6 500 can go, plus about 1 000 that only tests use), the rules (re-check before cutting, cold removals as hygiene keeps, hot copies through kernel and owner scene, byte-identical shaders and saves, no backwards compatibility, the public API kept whole except its deprecated aliases), how each phase is measured and tested, items CR-0 to CR-39 in phases 0 and A to E, what not to do, the order with N-256. |
| [`ONE_LIGHT_PLAN.md`](./ONE_LIGHT_PLAN.md) | Done 2026-11-18 (DX-ONELIGHT, OL-1 to OL-15): one light system for every camera. What the owner decided (what casts and where shadows are drawn stay the developer's options), how the light works today (raycasted lighting in a flat view, self-lit, the casters' engine with its two outputs, the light pass's automatic rule for a sprite's normals, the lamps' maps and their limits), and items OL-1 (the names `'layer'` and `'sorted'`), OL-2 (a sprite's normals under the sun and the lamps as an option), OL-3 (the race: the sweep against the lamps' maps in a flat scene) and OL-4 (the flat view on the common light pass, raycasted lighting's own pass deleted). |
| [`FRAME_OVERLAP_PLAN.md`](./FRAME_OVERLAP_PLAN.md) | Ended as "remove the waits" (E-661, merged 009a03c6, released in v0.21.0; its head says what was built and measured; the owner's parallel architecture, 2026-12-15; R-2860, R-2864, R-2865): a pipeline across the workers, each stage waking on its predecessor's publish and working on its own frame (logic N+2, physics N+1, pre-render N, Pixi N or N−1, lighting N−1/N−2; spatial and the particle worker beside the path), frames merged, never queued, so a frame costs its slowest stage, not the sum. Up to three frames of lag accepted (R-2865): measured and reported, no gate. A capture ring of positions (about 24 bytes an entity) keeps the reads tear-free; particles drawn at the drawn frame's clock. Why the free-running pipe burns about 6 ms more CPU a frame and how the pipeline avoids it; where it pays by bottleneck kind; what in the code limits it (Box2D's sync queries between steps, ring depths, Pixi's rAF); FO-0 (chain against `?frameChain=0` across measure:all, the capacity runner and the scoreboard's kinds; go only if two bottleneck kinds beyond Predator's gain) to FO-8; decision 1 (the wait keys) open. |
| [`LIGHTING_WORKER_PLAN.md`](./LIGHTING_WORKER_PLAN.md) | Done, merged to main 2026-12-15: LW-0 to LW-10 built and measured (R-2850 to R-2862; LW-9: pre-render's own step −21 to −40 % in Predator's heavy cases), LW-12 (each light on its own frame of the interval, the owner's idea, E-662) parked on its premise (R-2861), LW-11 later. E-563, reopened by the owner 2026-12-14 (R-2834; dropped 2026-12-13 in its first, same-frame form, R-2722; its step 0 kept, R-2623: after a timeout the renderer's queue wait is off for 2 frames, doubling up to 120). The light's CPU work in `src/workers/lightingWorker.js`, one or two frames behind the sprites, which the owner accepts: no public knob, nobody waits for the worker. What pre-render and Pixi do for the light today; the delayed schedule (caster rows two frames old, read from the queue slot in the vsync nobody writes it); what Pixi prepares before its queue wait; the memory and sync words; the picture's trade-offs; how it splits work with the MiscWorker of E-657 (two plans, one first sitting); items LW-0 (measure first) to LW-11. |
| [`DEBUG_UI_PLAN.md`](./DEBUG_UI_PLAN.md) | Done 2026-11-22 (DX-DEBUGUI, DBG-1 to DBG-12): the debug UI catches up with the engine. How it reaches the renderer today (one message, a main-thread canvas: no GPU texture can be shown), what reading the code found behind the Layers panel's three bugs (Vis, blend, alpha), and items DBG-1 to DBG-12: the three fixes, every layer in the panel, render views of the frame's buffers, a sheet's height and normal maps, the lighting grid (light tiles), a Light tab, camera, inspector decodes, renderer counters, and a coverage test. |

## The journal

[`DEVLOG.md`](./DEVLOG.md): the dated story of building the engine, newest first, since April 2022.
Stories, not specs; the page shows its entries in the timeline next to the records.

## Reports

[`reports/`](./reports/) holds the write-ups that need more than a record: one per hypothesis whose
sitting needed the story (named by its id), and the documents of finished campaigns. Every report's
results are records of the register.

**One per hypothesis:**
[E-01](./reports/E-01-wait-ms.md) ·
[E-02](./reports/E-02-publish-recount.md) ·
[E-03](./reports/E-03-block-range.md) ·
[E-04b](./reports/E-04b-box2d-worker-count.md) ·
[E-05](./reports/E-05-pack-in-prerender.md) ·
[E-07](./reports/E-07-anim-label-strings.md) ·
[E-08](./reports/E-08-sort-prefix-realloc.md) ·
[E-09](./reports/E-09-prev-pose-premise.md) ·
[E-10](./reports/E-10-pair-key-smi.md) ·
[E-13](./reports/E-13-neighbor-cells-rejected.md) ·
[E-15 live read](./reports/E-15-live-read-shape.md) ·
[E-15 layout kernel](./reports/E-15-neighbor-layout-kernel.md) ·
[E-15 publish kernel](./reports/E-15-neighbor-publish-kernel.md) ·
[E-15 probe](./reports/E-15-packed-neighbor-rows-probe.md) ·
[E-17](./reports/E-17-stamp-grid-cell-cache.md) ·
[E-18](./reports/E-18-simd-transpose-rejected.md) ·
[E-19 kernel](./reports/E-19-query-copy-kernel.md) ·
[E-19 interference](./reports/E-19-query-publish-interference.md) ·
[E-21](./reports/E-21-gather-instanced-rows.md) ·
[E-24 phase](./reports/E-24-frame-phase.md) ·
[E-24 schedule](./reports/E-24-frame-schedule-screened.md) ·
[E-24a](./reports/E-24a-nolimit.md) ·
[E-26](./reports/E-26-pair-key-comment.md) ·
[E-27](./reports/E-27-entity-id-width-32.md) ·
[E-29](./reports/E-29-pre-render-light-timers.md) ·
[E-34 probe](./reports/E-34-box2d-mailbox-spin-probe-blocked.md) ·
[E-34 browser CPU](./reports/E-34-browser-tree-cpu.md) ·
[E-34 sampler](./reports/E-34-cpu-sampler-failed.md) ·
[E-37](./reports/E-37-nav-counters-and-a-dead-vehicle.md) ·
[E-38](./reports/E-38-nav-vehicle.md) ·
[E-76](./reports/E-76-wasm-phase-1-2.md) ·
[E-78](./reports/E-78-spatial-gather-wasm.md) ·
[E-79](./reports/E-79-particle-integrate-wasm.md) ·
[E-80](./reports/E-80-particle-lists-wasm.md) ·
[E-82](./reports/E-82-split-instance-upload.md) ·
[E-85](./reports/E-85-ray-path-boxing.md) ·
[E-94](./reports/E-94-gpu-pack-wasm.md) ·
[E-96](./reports/E-96-light-batch.md) ·
[E-96b](./reports/E-96b-self-lit-batch.md) ·
[E-97](./reports/E-97-gpu-frame-pacing.md) ·
[E-112](./reports/E-112-preRender-emit-wasm.md) ·
[E-114](./reports/E-114-shadow-stamp-wasm.md) ·
[E-115 to E-117](./reports/E-115-preRender-persist-wasm.md) ·
[DX-MEM](./reports/DX-MEM-box2d-memory.md)

**Finished campaigns** (dated by when each was first written):

| Report | What it is |
| --- | --- |
| [`PHYSICS_KERNEL_STUDY.md`](./reports/PHYSICS_KERNEL_STUDY.md) | May 2026. A study of an isolated JavaScript physics kernel, kept for history. |
| [`DEAD_CODE_AUDIT.md`](./reports/DEAD_CODE_AUDIT.md) | July 2026. Dead, unused and duplicated code in `src/`. |
| [`SPATIAL_WORKER_REPORT.md`](./reports/SPATIAL_WORKER_REPORT.md) | August 2026. Experiments on the spatial worker's hot paths. |
| [`SPATIAL_MULTIGRID_SMOKE_REPORT.md`](./reports/SPATIAL_MULTIGRID_SMOKE_REPORT.md) | August 2026. A dual spatial hash, fine plus 4× coarser. |
| [`SPATIAL_SLEEP_NEIGHBOR_REPORT.md`](./reports/SPATIAL_SLEEP_NEIGHBOR_REPORT.md) | August 2026. Neighbor searches amortized over sleeping neighborhoods. |
| [`RAY_HYPOTHESES.md`](./reports/RAY_HYPOTHESES.md) | August 2026. Ray-cast hypotheses; H6 and H1 shipped. |
| [`FEATURE_HYP_PROGRAM.md`](./reports/FEATURE_HYP_PROGRAM.md) | August 2026. The feature hypothesis program, waves A to K. |
| [`DECAL_HYPOTHESES.md`](./reports/DECAL_HYPOTHESES.md) | August 2026. Decal-stamp hypotheses (wave A); D2 became the champion. |
| [`PARTICLE_HYPOTHESES.md`](./reports/PARTICLE_HYPOTHESES.md) | August 2026. Particle emit and integrate hypotheses (wave B). |
| [`LIQUIDFUN_HYPOTHESES.md`](./reports/LIQUIDFUN_HYPOTHESES.md) | August 2026. LiquidFun particle-step hypotheses, in the sibling Box2D repository. |
| [`NIGHT_CAMPAIGN_RESULTS.md`](./reports/NIGHT_CAMPAIGN_RESULTS.md) | September 2026. A one-night scoreboard campaign, row by row. |
| [`FEATURE_INVENTORY.md`](./reports/FEATURE_INVENTORY.md) | September 2026. Every catalog row's champion, what was measured, how to measure it again. |
| [`MATH_ALLOC_AUDIT_HYPOTHESES.md`](./reports/MATH_ALLOC_AUDIT_HYPOTHESES.md) | October 2026. The math, allocation and GC audit's plan (H-01 to H-19). |
| [`MATH_ALLOC_AUDIT_IMPLEMENTATION_LOG.md`](./reports/MATH_ALLOC_AUDIT_IMPLEMENTATION_LOG.md) | October 2026. That audit's implementation log. |
| [`MESH_API_TRACE_REPORT.md`](./reports/MESH_API_TRACE_REPORT.md) | October 2026. The mesh API trace: the free-mesh trace, the kernels, the keep. |
| [`TEXTURE_UPLOAD_TRACE.md`](./reports/TEXTURE_UPLOAD_TRACE.md) | October 2026. A full-picture upload is the renderer's cost; a dirty row is not. |
| [`PERFORMANCE_AND_ERGONOMICS_AUDIT.md`](./reports/PERFORMANCE_AND_ERGONOMICS_AUDIT.md) | October 2026. Performance, GC pressure and API ergonomics, with its plan. |
| [`REVIEW_LIVE_REPORT.md`](./reports/REVIEW_LIVE_REPORT.md) | October 2026. The progress log of implementing the 2026-10-20 review. |
| [`DX_SUNMASK_DESIGN.md`](./reports/DX_SUNMASK_DESIGN.md) | November 2026. A design never built as written: the sun's shadow inside the light sum. Superseded by DX-LIGHT3D's shadow maps and DX-BARRIOS. |
| [`DX_NORMALS_DESIGN.md`](./reports/DX_NORMALS_DESIGN.md) | November 2026. A design never built as written: light by the way a surface faces (normal maps), and what DX-FACES built. Superseded by DX-LIGHT3D's maps and DX-BARRIOS. |
| [`DX_VOLLIGHTS_DESIGN.md`](./reports/DX_VOLLIGHTS_DESIGN.md) | November 2026. A plan never built as written: lamps and headlights cast a volume's shadow (DX-VOLUME's phase 3). Superseded by DX-LIGHT3D's lamp shadow maps and DX-BARRIOS. |
| [`ASUS_BUGS_2026-11-20.md`](./reports/ASUS_BUGS_2026-11-20.md) | November 2026. The ASUS bug session's handoff: mipmaps in Predator rejected, 13 bugs fixed on `asus/bugs-2026-11-20`, what to check before merging it. |
| [`ANDROID_MEASURE_ALL_2026-12.md`](./reports/ANDROID_MEASURE_ALL_2026-12.md) | December 2026. WeedJS on the owner's Moto g84 (DX-ANDROID, AND-6): the screen, each thread and core, the GPU, the frames shown, input, memory, heat and battery; the owner's questions of 12-14 answered; where the plan for phones and the governor could start. |
| [`EDGE_MAP_2026-12.md`](./reports/EDGE_MAP_2026-12.md) | December 2026. The map of edges (E-679, BACKLOG_END_PLAN stage 1): 37 stress scenes pushed until a worker or the GPU stops holding 60 frames, on the GTX 1650 and the Radeon iGPU with WebGL and WebGPU; what breaks first in each, by worker. |
| [`ARCHITECTURE_REVIEW_2026-12-14.md`](./reports/ARCHITECTURE_REVIEW_2026-12-14.md) | December 2026. An outside reviewer (Fable 5.2) on the architecture since DX-ONEPATH, before v0.19.0: what is good, fifteen findings, a critique and questions. Five bugs filed (N-657 to N-660, N-663); the architecture and API findings wait for the owner. |
