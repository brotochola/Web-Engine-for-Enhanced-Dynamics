# Rendering knobs: a newcomer's review (DX-ONEPATH, 2026-12-01)

A read of every rendering config knob (code only, nothing run) by an agent new to the project, at the owner's request.
The owner said yes to the order in ONE_PATH_REVIEW.md#DX-ONEPATH ("The plan"); every removal or rename of a public key
still gets the owner's OK before its merge.


Read: `src/util/configDefaults.js` (RENDERER, PRE_RENDER, LIGHTING, SUN, CAMERA, ASSETS, PARTICLE, DECORATION, LAYER,
DEBUG, WASM), `src/render/rendererBackend.js`, `src/util/sceneSharedBuffers.js` (render-queue sizing, keyed fits),
`src/util/configKeys.js`, `src/core/scene.js` (`_applyConfigDefaults`, init order), `docs/guide/WORKERS_ARCHITECTURE.md`,
`docs/guide/bible_of_weed_js.md` (lighting chapters), `docs/internal/ONE_PATH_REVIEW.md`. Nothing was run or measured.

Kinds: **place** = work placement (who runs it), **quality**, **capacity**, **format** = format/path, **debug**, **feature** = on/off.

## renderer

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| backend | null | feature | null: WebGL unless the scene needs WebGPU; 'webgl'/'webgpu' force; 'auto' prefers WebGPU | keep null/'webgl'/'webgpu'; **remove 'auto'** (a second automatic mode that prefers the backend R-2082 found no faster) |
| noLimitFPS / fixedFps | false / 0 | debug | Pixi's own rate | keep (bench); see the restructure note on per-worker rates |
| ySort | false | feature | the painter by foot Y in each zIndex band (entities layer) | keep; **drop the 'cpu' alias** (`normalizeYSort` accepts true/'cpu'/false) |
| maxVisibleRenderables | null (auto) | capacity | rows of the main queue; auto = entities + particles + LF + decorations + 2·bullets + glows + piece bonus | keep auto; **fix the auto**: `glowSlots` = every entity when lit, not the LightEmitter pool (`computeAutoMaxVisibleRenderables`), which inflates the keyed statics need (below) |
| pixelDepth | null (auto) | quality | per-pixel floor depth corrects the painter; auto by camera + maps/faces/walls | keep auto; force values → `debug` |
| maxDecalTileUploadsPerFrame | 32 | capacity | decal tiles uploaded a frame | keep |
| autoGenerateMipmaps | null (auto) | quality | mips on with a linear atlas, off with nearest | **rename `mipmaps`** (Pixi's word); consider moving to `assets` |
| mipmapBias | -1 | quality | level read vs the GPU's pick (E-204 numbers) | keep |
| atlasScaleMode | 'linear' | quality | atlas sampler; 'nearest' for pixel art | keep; move to `assets` (it is the atlas's) or fold into `pixelArt` (restructure) |
| pixelSnapCorners | true | quality | with nearest: snap corners vs origin | keep |
| waitForQueue | true | quality (latency) | Pixi waits for this vsync's queue (E-198), self-disables on timeouts | keep; candidate for one `lowLatency` key with waitForPose/waitForInput (restructure) |
| maxMeshVerts / maxMeshIndices | 0 / 0 | capacity | MeshRenderer arenas; 0 = off | keep |
| maxPainterSplits | 32 | capacity | GPU particle groups cut into the entity batch | keep |
| indexedSprites | true | format | E-162 indexed frames (pre-render pack) AND, false, turns keyed off too (`keyedSpritesEnabled`) | **remove** (format; one switch silently gates two formats) |
| keyedPosesByRow | true | format | keyed poses by queue row vs a gathered stream (E-201) | **remove** (format) |

## preRender

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| waitForPose | true | quality (latency) | pre-render waits for this vsync's physics pose (E-198) | keep (see `lowLatency`) |
| noLimitFPS / fixedFps | false / 0 | debug | pre-render's rate | keep (bench) |
| backpressure | true | debug | skip a pack when > 1 frame ahead of Pixi; false lets Pixi take the newest | **remove or `debug`**: no game reason to turn it off, and it interacts with keyed deltas |
| skipCull | false | quality/perf | no viewport test: every sprite queued (bunny mark) | **make automatic**: skip the per-row test when the cull box holds the world bounds |
| interpolation | false | quality | blend the last two physics poses | keep; **drop the `{ mode: 'interpolate' }` form** (`resolvePreRenderInterpolation`) |
| packGpuSprites | 'pixi' | place + format | who packs the GPU rows; today 'preRender' also means another format (split/indexed, no keys) | keep **only if** pre-render runs the same keyed kernel (rec. 3); else remove with the formats. Rename to say it: e.g. `renderer.spriteWork: 'renderWorker' \| 'preRenderWorker'` |
| sortSprites | 'pixi' | place | who runs the painter | **remove now**: it must equal packGpuSprites or the scene throws (`rendererBackend.js` resolveSpritePipeline, the two `sortSprites ... needs packGpuSprites` errors); ySort alone says whether |
| cullingRatio | 0.1 | quality | cull margin, read by pre-render AND the particle worker | keep; move out of `preRender` (`camera.cullMargin`) |
| startFadingDecorationsAtZoom / hideDecorationsAtZoom | 0.5 / 0.25 | quality | decorations fade/hide when zoomed out | keep; **move to `decoration`** (feature, not worker) |
| adobeTablesMB | 4 | capacity | room for Adobe/.lpc clip-frame-piece tables; overflow = characters silently not drawn | **make automatic**: the assets are fetched and compiled before the memory is made since N-73 (`scene.js` awaits `adobePrepare` before `reserveBox2dBlock`/`createSharedBuffers`; `computeAutoMaxVisibleRenderables` already reads `_preparedAdobeAssets`); the comment at `sceneSharedBuffers.js` emitBlocks ("the assets load after this memory is made") is stale. Also the error says "Adobe Animate asset" for .lpc |

## lighting

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| enabled | false | feature | the light pass | keep |
| baseAmbient | 0.05 | quality | light everywhere | keep (maybe `ambient`) |
| maxLights | 10 | capacity | visible lights a frame (light texture width, wall rows); overflow warns and drops | **make automatic** (LightEmitter pool + maxFlashes, capped by the texture); default 10 is below maxShadowCastingLights 20 |
| shadowsEnabled | false | feature | the sun's and lamps' shadow maps | **rename `shadows`** |
| maxShadowCastingLights | 20 | quality | the N lights nearest the view that cast | keep |
| maxShadowsPerLight | 15 | quality | casters a light draws (zoom budget, N-413 fade) | keep |
| maxShadowsPerEntity | 0 | quality | lights a caster keeps | keep |
| maxShadowSprites | derived | capacity | shadow queue = castingLights × perLight unless set | **remove** (already derived; an override nobody needs) |
| maxFlashes | 0 | capacity | Flash pool; 0 = off | keep |
| maxVolumes / maxVolumeVerts | 0 / 16 | capacity | ShadowCaster volumes; 0 = off | keep |
| resolution / shadowResolution | 0.25 / 0.5 | quality | light pass and shadow maps vs canvas | keep |
| updateInterval | 1 | quality | the light (maps, then pass) computed every N frames, the rest every frame (DX-LIGHTTICK; was shadowUpdateInterval, maps only) | done |
| maxPolygonVertices | 128 | capacity | a light's wall polygon | keep (maybe `maxWallPolygonVertices`) |
| keyedCasters | true | format | E-191 keyed caster rows; false = "a diagnostic, the same picture, more work" | **remove** |
| footprintSolids | true | format | footprints in a sheet's json cast swept solids | **remove** (the sheet's data decides already) |
| lampShadowTile | 'auto' | quality | lamp tile side, auto by reach | keep |
| lampMapCache | true | format/debug | still lamps cache their volume draws (E-508) | **remove** (or `debug`) |
| pixelArt | false | quality | light shaded per art pixel, one tap | keep, or fold into one scene `pixelArt` (restructure) |
| shadowSamples | 5 | quality | taps 1..9 | keep |
| lampShadowAlpha | 1 | quality | how much a lamp's shadow takes | keep |
| lightCullingTileSize | 16 | debug/tuning | tile side for light lists; "the picture is the same at any size", 8/16/32 drew alike (its own doc) | **remove** (fix at 16) |
| dither | false | quality | half-step noise against banding (HD 620 −4 %) | keep |
| lightEdges | true | quality | light kept inside the floor's edges at resolution < 1; also gates pixel depth with walls | keep; make it off by itself at resolution 1 if it costs there |
| selfShadow | false | feature | height-map self-shadow (WebGL only) | keep |
| selfShadowMarch | 'steps' | quality | 'steps' or 'dda' | keep; **rename 'dda'** to a plain word ('everyCell') |
| normalShading.{sun,lamps}.{strength,subtract} | 1/0.5, 1/0 | quality | how much normals shade | keep (owner's names) |
| walls | false | feature | setWall() stops lamps (sweep + LightOccluder pool) | keep (it sizes buffers) |
| wallDepth | 0 | quality | light enters walls N px | keep |
| lightBehindWalls | 0.33 | quality | light behind a wall | keep |
| wallCache | true | format/debug | keep a lamp's walls when nothing moved; false "to measure, or to rule the cache out" | **remove** (or `debug`) |
| gbuffer | 'mrt' | format | one pass with two targets vs a pass each; same picture, MRT a third cheaper, auto fallback exists | **remove** |
| unshaded | false | feature | spriteRenderer.unshaded works without maps (G-buffer words always) | keep for now; better: turn on at the first unshaded write |
| lightGlow | 'sorted' | quality (look) | halos in the painter after their entity vs ADD over all | keep (two looks, not two formats) |
| lightGlowResolution | 0.5 | quality | 'add' glows' target size | keep |
| particleLights.{enabled,max} | false / 256 | feature + capacity | particle light quads | **merge into `maxParticleLights` (0 = off)**, as maxFlashes/maxVolumes/maxMeshVerts do |
| directionalCasters | (set by the scene) | internal | written by sceneWorkerBootstrap from the classes | not a knob: keep it off the schema (an output in the config object) |

### lighting.sun (+ dayCycle, night)

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| enabled | false | feature | the sun | keep |
| angle / elevation / intensity / color | 180 / 45 / 0.7 / white | quality | the sun | keep |
| shadowAlpha | 0.4 | quality | what the sun's shadow takes | keep |
| startHour | 12 | quality | the hour (colour table, day cycle start) | keep |
| maxElevation | 90 | quality | noon's elevation on a day cycle | keep |
| skyLight | 0.4 | quality | the sky's share | keep |
| shadowAngleOffset | π | quality | radians, "π southern, 0 northern hemisphere" | **rename `hemisphere: 'south' \| 'north'`** (plain words; everything else here is in degrees) |
| shadowMaxLengthRatio | 2 | quality | longest shadow in heights | keep |
| dayCycle.enabled / speed / dayDurationMinutes | false / 1 / 5 | feature / quality | the clock | **drop `speed`** (`advanceTime` multiplies the two: one says it) |
| night.{intensity,color,from,to} | 0, blue, 0.4, 0.1 | quality | the night's own light | keep |
| colors | null | quality | hour → colour table | keep |

## camera

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| pitch / floorScaleY / heightScaleY | null | quality | the view | keep (good design: pitch, or the two scales when art does not follow trig) |
| yaw | 0 | — | "read by nothing yet" | **remove** until something reads it |

## assets (atlas)

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| twinFormat | 'auto' | format | map page format; forced values were E-497's measurement | **remove** (auto only; "twin" is jargon) |
| maxAtlasWidth / maxAtlasHeight | 4096 | capacity | page size cap | keep (maybe one `maxAtlasSize`) |
| trimImages / trimAlphaThreshold | true / 0 | quality | trim transparent edges | keep |
| atlasPadding | 2 | quality | bleed guard | keep |
| heuristic | 'best-short-side' | format | bin-pack heuristic (jargon) | **remove** (keep the best) |
| atlasCache | true | debug | packed atlas in Cache Storage keyed by input hash | keep or `debug` |

## particle / decoration (rendering keys)

| key | default | kind | what it does | verdict |
|---|---|---|---|---|
| particle.maxParticles | 0 | capacity | pool | keep |
| particle.decals / decalsTileSize / decalsResolution | false / 256 / 0.5 | feature / quality | decal tiles | keep (`decalsTilePixelSize` is written by the scene: an output, not a knob) |
| particle.expoLutSize | 256 | — | **ignored when a scene sets it**: particleTween.js and particleMemory.js read the frozen default at module load | **remove** from config (keep the module constant) |
| particle.swayFrequencyBuckets | 0 | quality/perf | sway's frequency grid | **move to `decoration`** |
| particle.zenithalMaxHeight / ScaleFactor / AlphaFade | 50 / 0.5 / 0 | quality | per-emitter ZENITHAL view (z → scale) | big change: derive from `config.camera` (second camera model; see rec. 7) |
| decoration.maxDecorations / maxAttachedDecorationsPerEntity | 0 / 32 | capacity | pools | keep |
| decoration.swayDecimation | 1 | quality | sway every N frames | keep |

## layers (per layer)

| key | kind | verdict |
|---|---|---|
| zIndex, kind, blendMode, alpha, resolution, scaleMode, maxItems, shader | quality/capacity | keep |
| ySorting | feature | **rename `ySort`** (renderer.ySort is the same thing for `entities`) |
| maxItemsPerLayer | capacity | **not a per-layer key** (it is the default of `maxItems`; the schema accepts both on a layer) |
| shader.fragment as a path ("backward compat", bible) | format | **remove**: named assets only |
| alphaBySun, sunProjected, volumeFloor, sortWithEntities, gpuRings, pixelSnap, parallax, zoomParallax, margin, dynamicResolution, texture/textureId/tileScale/tilemap/resource/scale, maxParticles | mixed | not reviewed one by one |

## debug, wasm, engine (rendering ones)

| key | default | kind | verdict |
|---|---|---|---|
| debug.opaquePass | 'auto' | debug | keep (E-502 gate; bench switch in the right section) |
| debug.collectGpuStats | false | — | **remove**: its own doc says "Ignored" |
| debug.gpuTimestampsInsidePasses | false | debug | keep |
| wasm.particleIntegrateF32 / particleListsF32 / decorationSwayF32 / visibilitySweepF32 | true | format | **remove from scene config**: the owner's rule is f32 wins; keep the double exports only as test oracles, and `?wasmOff=` as a bench flag if still wanted |
| wasm.wallRow | true | format | **remove** (JS row writer = a second path) |
| engine.presentWhenHidden | false | feature | keep |

## Recommendations, ranked by value

1. **Delete the format switches** (quick, after the owner's OK on API): `renderer.indexedSprites`, `renderer.keyedPosesByRow`,
   `lighting.keyedCasters`, `lighting.gbuffer`, `lighting.footprintSolids`, `lighting.wallCache`, `lighting.lampMapCache`,
   `lighting.lightCullingTileSize`, `assets.twinFormat`, `assets.heuristic`, the five `wasm.*`. Each doc comment already
   says "same picture" or "diagnostic". Dead keys: `debug.collectGpuStats` (ignored), `camera.yaw` (unread),
   `particle.expoLutSize` (scene value ignored). Aliases: `ySort: 'cpu'`, `interpolation: { mode }`, layer fragment paths.
2. **`preRender.adobeTablesMB` → automatic.** The data it waits for is there before the memory is made (N-73). Today 4 MB
   holds ~7 `.lpc` characters and the rest silently vanish; exact sizing removes the knob and the failure.
3. **Make `packGpuSprites` an honest who-knob or delete it.** Today 'preRender' selects another format. The owner's view
   holds only if pre-render runs the same keyed kernel (its updates double-buffered with the queue; the keyed marks
   already live in the shared kernel memory). `sortSprites` goes now: it can only equal the pack. Rename to plain words.
4. **Do not move y-sort back to pre-render by default.** In today's table pre-render is still the slowest worker in every
   case after keyed (ysort 6.56 vs Pixi 4.58; churn 6.09 vs 4.38; still 2.83 vs 1.87). Moving the painter back (plan step 1,
   "ysort") would lift pre-render by roughly what Pixi gained (+3.4 ms) and raise the frame's critical path (inference,
   not measured). Let the dev choose with the who-knob; the lever on the critical path is pre-render's own emit/collect.
5. **Keyed capacity: stop silent fallbacks.** `keyedSpritesEnabled`/`keyed*Fit` drop to split frames when
   entities + queue rows exceed 2 796 202 (WebGPU default binding) / 4 194 304 (WebGL 4096-row texture). The auto queue
   counts every entity again as a glow slot when lit, and decorations/particles twice (once in the queue rows): at the
   owner's 1 048 575-entity cap a lit WebGPU scene needs 1 048 575 + 2 097 150 = 3.15 M > 2.80 M and goes non-keyed with
   no word. Fix the count, request the adapter's real limits (maxStorageBufferBindingSize, MAX_TEXTURE_SIZE), and make
   anything past them a load error.
6. **Capacity knobs that should size themselves:** `lighting.maxLights` (10, below maxShadowCastingLights 20),
   `maxShadowSprites`, `preRender.skipCull`; `particleLights.{enabled,max}` → `maxParticleLights` (0 = off).
7. **One camera model.** Particles carry their own TOPDOWN/ZENITHAL view per emitter plus three `zenithal*` keys, beside
   `config.camera` (pitch, heightScaleY). Derive the particle projection from the scene camera; remove the second model.
8. **Renames to plain words:** `shadowsEnabled` → `shadows`, `layers.*.ySorting` → `ySort`, `autoGenerateMipmaps` →
   `mipmaps`, `sun.shadowAngleOffset` (radians) → `sun.hemisphere`, drop `dayCycle.speed`, `selfShadowMarch: 'dda'` →
   plain, `renderer.backend: 'auto'` removed.
9. **Restructure (touches the owner's 2026-10-21 "no restructure of static config" decision; propose, do not do):**
   - keys by feature, not worker: decoration fade keys and `swayFrequencyBuckets` to `decoration`, `cullingRatio` to
     `camera`, atlas sampling (`atlasScaleMode`, mipmaps, bias) to `assets`;
   - one scene `pixelArt: true` that sets the nearest atlas, no mips, `lighting.pixelArt`, `shadowSamples: 1`;
   - one `lowLatency` for waitForQueue/waitForPose/waitForInput.

## Work split and architecture (beyond the plan in ONE_PATH_REVIEW.md, which I agree with)

- One sprite format (keyed) for every row kind including custom/render-target layers and the 'add' glows: agreed; it is
  where most code and the remaining fallbacks are.
- Poses keyed like statics (only moved poses upload): the still case's Pixi +1.1–1.3 ms is the full pose texture (2.4 MB
  a frame on WebGL); physics knows sleeping bodies and the emit knows unchanged poses.
- Churn: a dense range rewrite past a changed-share threshold (plan) fixes the GPU's +18–32 %.
- Idea to measure later: for binary-alpha (pixel-art, nearest) sprites, depth = sort key could replace the CPU painter
  (E-448's opaque pass already depth-tests solid pixels); translucent edges still need the painter.

## What is good as is

- Auto with an override: maxVisibleRenderables, entityIdWidth, pixelDepth, mipmaps by sampler, lampShadowTile, opaquePass,
  backend unset → WebGL unless needed (R-2082).
- Features switched on by data, not keys: faces by a decoration's normal, the G-buffer by maps, unshaded sheets,
  directional casters from classes.
- Unknown and misspelt keys named at load with the nearest key (configKeys.js); range clamps in `*Of()` helpers.
- Defaults chosen by measurement, with the numbers in the doc comment.
- Single-writer SAB regions, the double-buffered queue, the frame-chain waits that turn themselves off.
- Keyed as the default: the slowest worker drops or ties in every measured case.
