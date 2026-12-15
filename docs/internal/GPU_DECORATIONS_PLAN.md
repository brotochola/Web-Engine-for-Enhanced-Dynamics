# Every decoration through one GPU path, attached ones included (DX-GPUDECO)

**Filed 2026-12-14 at the owner's request. Plan only: nothing is built.** Two public behaviours change: what `Decoration.spawn({ parent })` does past a full row, and what an attached decoration's getters read (see *The API*). The owner's OK comes before the merge.

## What the owner asked for (2026-12-14)

- **One path for every decoration, on the GPU.** World-owned or attached, on the entities' layer or a custom one, every decoration is drawn from the copy that E-203 (world decorations drawn from a copy on the GPU, their sway in the vertex shader) built.
- **No plan B, no fallback.** Once the new path works, the old one is deleted. It is not kept behind a switch.
- **An attached decoration is placed on the GPU.** The vertex shader works out its place and facing from its parent's pose. No worker walks the attached decorations each frame.
- **As optimized as it can be,** measured layer by layer.

## Today

**World decorations (E-203).** A decoration with no parent and no custom-layer bit is drawn from the renderer's copy.

- **The copy** (`src/render/decorationCopy.js`) holds 8 words a pool slot:
  - X = x + offsetX and Y = y + offsetY;
  - C and S: the base facing, or a shear's marker;
  - AMP, RATE, PHASE and FLAGS for the sway.
  - A header row holds the two sway clocks and the zoom's fade.
  - On WebGL it is an RGBA32UI texture of 1 024 slots a row. On WebGPU it is a storage buffer at group 2, binding 11 (`DECO_COPY_BINDING`).
  - A row is written when its slot is marked (`src/core/decorationMarks.js`) and sent with its dirty texture row.
- **The sway** (`src/render/decorationGpuSway.js`) exists in GLSL, in WGSL and in JS (`decoSwayFacing`, the oracle). `weedDecoPose` reads the row of any instance whose word is `DECO_ROW_MARK | slot`.
- **Chunks, statics and merge:**
  - `decorationChunks.js` files the decorations in 512 px chunks in painter order.
  - `decorationStatics.js` writes their statics rows from the marks.
  - `decorationStreamMerge.js` merges the gathered ones into the entities' keyed stream by key (`decorationPlaces`, `writeMergedStream`, `writeMergedGbuf`).
- **The gate** is `decorationOnGpu(i, elsewhere)` (live, no parent, no layer bit but the entities') together with `decorationsOnGpu(layout, maxDecorations)`, both in `src/render/decorationGpuDraw.js`.

**Attached and custom-layer decorations take the old path, through three workers.**

- **The particle worker** (`src/workers/particleWorker.js`) runs four passes every frame:
  - `refreshActiveDecorationSnapshot` copies the active list, or replays the pool's ring (E-650: one decoration change made the particle worker redo its whole list).
  - `resolveAttachedDecorations` handles every attached decoration:
    - It reads the parent's pose: the latched physics pose for a body, else its Transform.
    - It writes x and y as the parent plus the turned local, or plus the local when the decoration does not inherit the turn.
    - It composes the facing from the base and the sway, and despawns an orphan.
    - Under E-196 (attached decorations swayed off screen), one that was off screen last frame gets no sway.
  - `_updateAttachedDecorationScreen` screen-tests the decorations the CPU draws and publishes the visible list in three copies (N-112: pre-render read a torn list).
  - `updateDecorationSway` runs the sway kernel (`wasm/decorationSway.c`, `src/workers/decorationSwayClient.js`) over the CPU's swaying decorations.
- **Pre-render** (`src/workers/preRenderWorker.js`):
  - `collectVisibleDecorations` takes the published list.
  - An attached decoration's key is its parent's key plus sortOffsetY·128 + innerZ (`_storeAttachedParentKey`; N-110: innerZ under y-sort).
  - Its depth foot is the parent's sort line plus sortOffsetY (N-450: a decoration's depth foot).
  - `_writeRenderable` places it from the parent's display pose (`_decorationWorldXY`) at the parent's z (`_decorationZ`).
  - The emit writes its row and its key record (`wasm/preRenderEmit.c`: `deco_row`, `deco_key`).
- **Pixi** draws it as a queue row. Its pose comes from `uPoses` by queue row: x, y, rotC, rotS and lift = fround(z·heightScaleY), in five blocks.
- **Two pose sources.** The place comes from pre-render's display pose and the facing from the particle worker's latched pose. Under interpolation they are a frame apart.
- **No marks.** `markDrawn` (`src/core/decoration.js`) marks only world-owned slots, and an attached slot's copy row is empty (`DecorationCopy.writeRow`).

**What it costs.**

- E-507 (the attached pass places and turns every attached decoration every frame): the pass was 65 % of Buenos Aires' particle worker. After E-507 that worker went from 0.872 to 0.728 ms.
- R-2708 (E-203's sitting on decoChurn): the three CPU workers went from 28.7 to 1.5 ms once world decorations moved to the GPU. Attached and custom-layer decorations stayed on the CPU.
- R-2702 (E-203's step 0 on both GPUs): the copy's bare draw costs 0.35–0.51 ms on the GTX 1650 and 1.35–1.95 ms on the Radeon. One draw of everything costs 1.5 ms and 5.3–7.6 ms; that is why there are chunks.

**Who attaches.**

- **Buenos Aires:**
  - Tree branches, through `attachDecorations` in `demos/buenosAiresScene/barrioLoader.js`. A mirrored tree has the sign baked into local and scale (under this plan the parent's flip reaches its decorations, so the loader stops baking it: step 5).
  - Car halos and beacons in `cars.js`, whose offsets are set every frame.
- **The procedural tree** (`branch.js`): leaves that grow, change colour and fall.
- **carScene:** each person's shadow circle.
- **uChainScene:** a hint circle.
- **Predator attaches none** (E-334: the attached pass scanned every decoration). Its grass is world-owned and its trees are entities.

**Two bugs found while reading. Each is to be filed as its own row.**

- **The replay never runs on the GPU path.**
  - `_replayDecorationChanges` refuses unless `_decoIndexedCopy === _decoSnapshotCopies`.
  - Only `_updateDecorationScreenGrid` sets that field, apart from a successful replay, which cannot come first.
  - `updateDecorationScreen` returns before the grid when `_decoOnGpu`.
  - So in every scene drawn this way, each change to the list copies the whole list: 179 full copies in `decorationChangeReplay`'s `play()` with `{ gpu: true }`. That test's GPU case does not count replays, so it passes.
- **An impulse never ends in its column.**
  - `impulseSway` does nothing while `sway !== SWAY_OFF`.
  - Since E-203, nothing sets a world decoration's `sway` back to `SWAY_OFF` when its half sine ends; the GPU simply draws 0 past it.
  - So a second `impulseSway` does nothing, and `sway` reads true for ever.
  - Today the particle worker's pass still resets attached decorations. This plan removes that pass, so the fix is part of the plan.

## Design

1. **One rule.** Every live decoration is drawn from the copy, as the instance word `DECO_ROW_MARK | slot` merged into its layer's keyed stream. `decorationOnGpu` becomes "live". No decoration is a queue row, and no worker sways, places or screen-tests one.

2. **The copy grows two regions, with no new binding.** Group 2 already uses bindings 3, 4, 5, 7, 8, 9, 10 and 11, and WebGPU's default allows 8 storage buffers per stage. So the new data goes into the copy's own buffer or texture, after the slot rows, each region starting on a texture row.

   | Region | Texels | Words |
   | --- | --- | --- |
   | Header (row 0) | 2 | CLOCK0, CLOCK1 and FADE as today; ATTACH_AT and PARENTS_AT, each region's first texel (u32) |
   | Slots | 2 a slot | As today. For an attached slot, X and Y hold localX and localY, and FLAGS gains ATTACHED (bit 5) and INHERIT (bit 6). |
   | Attach | 1 a slot | Parent entity + 1 (u32), offsetX, offsetY, 0. Read only when ATTACHED is set. |
   | Parents | 2 an entity | x, y, rotC, rotS; then lift, foot, scaleX, scaleY (the parent's drawn scale; a flip is its sign) |

   - **GPU cost:** 16 bytes a pool slot and 32 bytes an entity. For 100 000 slots and 20 000 entities that is 2.2 MB.
   - **The offset is kept apart** because it is not turned with the parent: `_decorationWorldXY` adds it after the turn.
   - **The parents region is a pose table by entity, kept to parents.** E-201 (keyed poses read by key on the GPU) described one for every entity. R-1030 (E-201's record) said such a table must come from pre-render, and this one does.

3. **Pre-render writes the parents' poses.**
   - **Which parents:** entities with a nonzero count in the attachment table (`DecorationPool._attachedDecorationCount`).
     - Pre-render keeps their list and rebuilds it when a new header word, PARENTS_EPOCH, moves.
     - `pushAttached` moves it when a count goes from 0 to 1; `removeAttached` and `clearAttachedAndDespawnAll` move it when a count drops to 0.
     - A rebuild scans one byte per entity, four at a time.
   - **Culling:** each frame, after the entities' collect:
     - Each listed parent with an active Transform is tested on Transform.x and y against the view, grown by the cull margin and by ATTACHED_REACH.
     - ATTACHED_REACH is a new header word, raised the way MAX_REACH is (N-141: a large decoration culled at its point), by |local| plus the decoration's reach.
     - Only the parents in view get:
       - `_displayPose`, with interpolation and DX-PARENT's (an entity follows another) child poses;
       - `_storeAttachedParentKey`, which gives the N-110 key and the N-450 line;
       - Transform.z (N-532: height above the floor; a child's z is already composed).
   - **Drawn or not, it makes no difference:** a parent whose sprite is culled, invisible, on another layer or missing is still listed. Without a sprite its key is its y, as today.
   - **Where:** a parents list per queue buffer, in a new `src/util/parentPoseList.js` modelled on `meshPoseList.js` (N-138: a mesh filled at its sprite's collected pose).
     - It holds a count, then for each parent: entity, key, x, y, rotC, rotS, z and foot.
     - Because it belongs to the queue frame, it holds the poses at which that frame's parent sprites were collected.
   - **Carried: the parent's scale and flip** (the owner, 2026-12-14: a flipped house keeps its graffiti where it was on
     the wall). The parent's drawn scale: its SpriteRenderer's scaleX and scaleY, the flip being their sign (1 for a
     parent without a sprite; an Adobe or LPC parent's own flip bits, as pre-render reads them for its pieces; step 4
     confirms where each kind keeps it). A scale or flip change sends the parent's row, as a move does.
   - **An inactive parent is not listed,** so its decorations draw nothing (they also despawn with it, design 10).
   - **Zoom:** no list is written while the zoom hides decorations (E-645: decorations hidden by the zoom).
   - **The SAME test.** DX-ONEPATH (one sprite path) marks a frame SAME when it equals the frame two before. That test also compares the parents list.

4. **Pixi puts the parents into the copy.**
   - For each listed parent, lift = Math.fround(z · poseLift), using the batch's `_poseLift`: heightScaleY, or `FLAT_POSE_LIFT` under a flat camera.
   - Its two texels are compared with what the copy holds, and only a changed parent is written.
   - **Upload:** on WebGPU, one `writeRange` per run. On WebGL, one `texSubImage2D` per dirty texture row, from its first written texel to its last.
   - A still tree sends nothing; a moving car sends 32 bytes a frame.
   - The rows are written for the frame the entities' batch draws. A frame that batch holds (`_keyedHold`) sends them with the next frame it draws, so a parent's sprite and its decorations never come from different frames.

5. **The vertex shader.** `weedDecoPose` is the one function in `DECO_POSE_GLSL` and `DECO_POSE_WGSL`, used by `spriteIndexedVertex`, `weedRowPoseWgsl` and `opaquePass.js`. It gains an attached branch and also returns the lift and the foot:

   ```glsl
   rot = weedDecoSway(p, w, clocks);                       // base facing and sway, as today
   if ((w.w & ATTACHED) != 0u) {
     uvec4 a = /* attach texel */;                         // parent + 1, offsetX, offsetY
     vec4 q0 = /* parent texel 0 */; vec4 q1 = /* texel 1 */; // x, y, c, s | lift, foot, scaleX, scaleY
     bool turn = (w.w & INHERIT) != 0u;
     vec2 l = p.xy * q1.zw;                                // local, scaled and mirrored with the parent
     xy = q0.xy + (turn ? vec2(q0.z*l.x - q0.w*l.y, q0.w*l.x + q0.z*l.y) : l) + uintBitsToFloat(a.yz);
     parentScale = q1.zw;                                  // applied to the corner after the decoration's own turn
     if (turn && mode != SWAY_LOOP_SKEW) parentRot = q0.zw;
     lift = q1.x; foot = q1.y;
   }
   // corner = rotate(parentRot, parentScale * rotate(rot, corner * decorationScale)): a scene graph's order
   ```

   - **Scale and flip:** the corner is turned by the decoration's own facing (base and sway), then scaled and mirrored
     by the parent, then turned by the parent: what a child does under a flipped or scaled parent in a scene graph. A world
     decoration has parentScale 1 and parentRot (1, 0), so its arithmetic does not change.
     The offset (offsetX, offsetY) stays in world px: not scaled, mirrored or turned, as today.
   - **Shear and skew:** a LOOP_SKEW sway ignores the parent's turn, as the particle worker's pass does. A sheared decoration has INHERIT 0, because `setSkew` clears it (DX-DECOSKEW: skewX and skewY).
   - **Lift:** used where a queue row's lift is used: in the lifted clip, and in `vRenderLift` in the G-buffer programs.
   - **Depth foot:** an attached row whose statics carry a foot code puts its depth on the parent's foot plus that code. This follows `PIECE_DEPTH_FOOT_GLSL`, where a piece layer stands on its root. A row without a code keeps its drawn y, which is today's rule without y-sort.
   - **Rounding:** the shader applies base and sway first, then the parent; the CPU applied parent and base first, then the sway. They are equal in exact arithmetic and a few float steps apart in practice. The parity test states the tolerance.
   - **JS oracle:** `decoAttachedPose(copyU, copyF, slot, clocks, out)` in `decorationGpuSway.js` is the parity tests' reference and what the getters read (*The API*).

6. **Statics for every slot.** `writeDecorationStatics` accepts any live slot.
   - **Foot code:** for a world decoration, sortOffsetY − offsetY from its drawn y, as today. For an attached one, sortOffsetY from the parent's line, under the same conditions as today (feet and y-sort).
   - **Owner word:** by default the parent + 1, as now (N-273: a house's shadow volume shades its own roofs).
   - **Face, tint, alpha and texture:** as today. The face does not turn with the parent, but the parent's flip mirrors
     it (east and west swap under a flip in x), in the shader where the face word is read, so a flip marks nothing;
     step 5 finds that read and tests it.

7. **What a frame draws, and in what order (Pixi).**
   - **Runs.** From the copy's marks, `DecorationGpuDraw` keeps each parent's attached slots in order of rel = sortOffsetY·128 + innerZ.
     - Storage is one head per entity and one "next" per slot. Each mark inserts or removes its slot.
     - A slot is in a run exactly when its copy row says it is attached to that parent, so the stream never draws a row the copy does not hold.
   - **Each frame:**
     - The listed parents are sorted by key and their runs laid end to end, each decoration's key being the parent key plus rel.
     - An insertion pass fixes the order. Runs overlap only where sortOffsetY or innerZ reaches past the next parent's key, so the pass moves few.
     - The result is merged with the world gather into `gathered` and `gatheredKeys`. Then `decorationPlaces`, `writeMergedStream` and `writeMergedGbuf` run as today.
     - The list is kept from last frame when the parents' entities and keys are unchanged and no attached slot was marked (the gather's `version`, as the chunks' cache uses).
   - **Order:**
     - innerZ below 0 draws before the parent's sprite. innerZ 0 and up draws after it, because equal keys put the row first, as the queue's stable order did (N-110).
     - Without y-sort, attached decorations go after the rows, as world ones do.
   - **Place mark:** each drawn attached slot's key goes into the chunks' per-slot keys, which `entityZones` reads (`src/render/placeMark.js`).
   - **G-buffer bands:** `countBands` counts a decoration at zIndex 0, as it counted an attached queue row. A parity test holds this.
   - **Room:** the batch's capacity, as today.

8. **Culling.** Coarse culling is per parent, in pre-render (design 3). Fine culling is the GPU's clipping. A parent in view draws its whole run.

9. **Custom layers.**
   - `DecorationChunks` gets one instance per sprite-queue layer that holds a decoration. Each files the world-owned slots whose mask has its bit. A mask with no sprite-queue bit files under the entities' layer, which is `collectRenderable`'s rule.
   - The custom layers' keyed follower batches (`keyedFollowerOptions` in `pixiWorker.js`) already bind the copy and share the owner's statics. They gain three things:
     - `setDecorations`;
     - the merge, in `_uploadKeyedShared`;
     - a frame of decorations alone, the twin of `_uploadDecorationsAlone`.
   - **Attached on a custom layer:** `addDecoration` puts an attached decoration on its parent's sprite layer. That layer's expansion takes the run slots that carry its bit; each slot's mask is recorded from its mark.
   - This works in both pack modes, as E-203's merge does.

10. **Writes from game code.**
    - **`markDrawn` marks every slot.** A setter on an attached decoration costs one bit, and the next frame rewrites its copy row (and its statics, if the setter touched them). Buenos Aires' car halos, whose offsets change every frame, cost two copy rows per car per frame.
    - **Spawn** marks the slot, as today. `DecorationPool.spawn` with a parent now puts the decoration in its parent's attachment row itself.
      - Past `maxAttachedDecorationsPerEntity` it refuses, as `canAttach` does.
      - So every attached decoration is listed and despawns with its parent through `_releaseSlotResources`. This replaces the particle worker's orphan despawn.
      - `addDecorationAt` stops pushing the decoration a second time.
    - **Despawn** marks the slot (`_retire`). The copy empties the row and the run drops it.
    - **Attach** is a spawn with a parent.
    - **Detach and reparent:** none (the owner, 2026-12-14): a game despawns the decoration and spawns a new one on the other parent.
    - **Per frame,** an attached decoration itself uploads nothing. Its parent sends 32 bytes when it moves, and its instance word goes in the stream like any drawn row's.

11. **Lighting.** Faces, G-buffer ids and the light read what they read today, from the statics. Decorations cast no shadow; the parent's caster does. Decorations have no `unshaded` setting (DX-GPUBULLETS: bullets drawn as GPU particles; its open API question). Only the source of the pose changes.

12. **The sway's clock.** An attached decoration's sway moves from the particle worker's `accumulatedTime` to the copy's sim clock, with the same slot phase (slot·0.1). Its phase shifts once and its look does not change. E-196's unswayed first frame on screen goes away.

## The API

For the owner's OK:

1. **`Decoration.spawn({ parent })` registers the decoration with its parent,** as `addDecoration` does. Past `decoration.maxAttachedDecorationsPerEntity` it returns -1 with addDecoration's warning, and the decoration despawns with its parent. Today such a decoration draws but is not in the table.
2. **An attached decoration's `x` and `y` are worked out when read:** the parent's Transform plus the local scaled and mirrored by the parent, then turned, without the offset (what the particle worker wrote, plus the parent's scale and flip). `rotation` is the parent's turn times the base facing, never with the sway (the owner, 2026-12-14), the same as a world decoration's `rotation` has read since E-203. The debug tools that read these columns use the same oracle: the line to the parent in `physicsDebugRenderer.js`, and picking in `toolManager.js`.
3. **`impulseSway` after an ended impulse starts a new one,** and `sway` reads false once the impulse has ended (the fix from *Today*).
4. **A scene with decorations and no sprite entity class.** Today its decorations draw as queue rows; under one path, none would draw. Proposed: the entities' keyed batch is made whenever `maxDecorations > 0`. Step 0 lists any such scene.

No key is added and none goes. `DecorationComponent` is not in `types/weed.d.ts`, so the columns that go are internal.

## What goes

- **Particle worker:**
  - the snapshot and its ring replay;
  - `resolveAttachedDecorations` and the orphan despawn;
  - the screen tests (attached, grid and full) with the outside list;
  - `updateDecorationSway` and the swaying list;
  - `_decoOnGpu`;
  - the published visible-decoration lists (`visibleDecorationsData` and its three copies).

  That is most of the "decoration lists and screen test" and "decoration sway" sections of `particleWorker.js`, about 800 lines.
- **The sway kernel:** `src/workers/decorationSwayClient.js`, `wasm/decorationSway.c` (in the engine module of `wasm/modules.json`), its test module `wasm/test/decorationSwayDouble.c` with `tests/fixtures/wasm/decorationSway.wasm`, and the sway regions in `wasmMemoryMap.js`.
- **Pre-render:**
  - `collectVisibleDecorations`, `_collectDecorationsWasm`, `_collectDecorationJs`, `_decorationKernelPays`, `_takeVisibleDecorations`, `_decorationWorldXY` and `_decorationZ`;
  - the type-2 branches of `collectRenderable` and `_writeRenderable`;
  - `collect_decorations` in the collect kernel (E-520: a barrio's house faces, whose work moved into that kernel) and `writeDecorationCollect`;
  - the emit's decoration rows and key records (`deco_row`, `deco_key`, and the face and foot helpers only decorations use);
  - the emit's decoration column binding in `preRenderEmitClient.js`;
  - the `emitDecoKeyed` and `emitDecoChange` regions.
  - `_displayPose` and `_storeAttachedParentKey` stay.
- **DecorationPool:**
  - the change ring (`takeListChanges`, `DECORATION_RING_WORDS`, `activeDecorationsRing`);
  - LIST_EPOCH, MOVE_EPOCH, EDGE_EPOCH and SWAY_EPOCH with their counters (`_countSwayStart`);
  - `copyActiveSnapshot`.
  - The active list stays (the count, `listPos`, `despawnAll`).
- **Columns:** `isItOnScreen`, `swayPhase`, `depthFootDy`, and `rotC` and `rotS` as computed state (`rotation` reads the base, plus the parent's turn when attached).
- **Gates and rows:** the gates `decorationsOnGpu` and `decorationOnGpu(i, elsewhere)`, and Pixi's handling of queue rows of type 2.
- **Tests and benches:**
  - Node tests that go or are rewritten: `attachedDecorationList`, `attachedSwayOffScreen`, `decorationScreenGrid`, `decorationSwayWasm`, the snapshot part of `decorationChangeReplay`, and `decorationSetterMarks`, which now expects every slot marked.
  - Benches retired after step 0's record holds their numbers: `attachedSwayMicrobench`, `attachedDecorationScanMicrobench`, `decorationChangeMicrobench`, `decorationCollectMicrobench`.

**What the particle worker keeps:**

- the bullets' tick and ends (DX-GPUBULLETS);
- decal stamping, until the decals' own GPU plan;
- navigation and cell sleeping;
- its stats. `PARTICLE_STATS.ACTIVE_DECORATIONS` is read from `DecorationPool.getActiveCount()`, so a sitting's load keys still match on both sides.

The performance panel takes its visible-decoration count from Pixi's VISIBLE_DECORATIONS.

**The replay bug** goes with its code. It is still fixed first (step 1), so that DX-GPUDECO's numbers do not take credit for removing it.

## Steps

Each step is its own commit, with the suites (`npm run test:node`, `npm run test:demos`). Every sitting follows the measuring rules (`docs/internal/HOW_WE_MEASURE.md`):

- ABAB from worktrees, with STEP_MS − WAIT_MS as the primary and a baseline of at least 6 ms;
- a result counts at 3 % or more in 75 % of pairs;
- load keys are published on both sides;
- the record is written the same day.

GPU time is read with `glFrameRecorder.mjs --gpu-draws` (WebGL) and `webgpuFrameRecorder.mjs` (WebGPU). It is read on the GTX 1650 (the installed Chrome, with its clock read) and on the Radeon (Playwright's Chromium), and every number names its GPU and backend.

0. **Premise, `tests/bench/` only.** The tools get their own commit first.
   - **New knobs:**
     - decoChurnStressScene `?attached=K`: K decorations on each planted parent; the parents drift with `moves`.
     - customLayerStressScene `?decorations=N`: world decorations on the `world` layer, some attached to its sprites.
   - **New kernel cases** in `tests/bench/attachedGpuMicrobench.mjs`:
     - (a) pre-render's parents list for 2 000 parents, 5 % and 100 % in view, in ns a parent;
     - (b) Pixi's expansion, order and merge for 2 000 and 40 000 attached decorations, 5 % in view, in ns a decoration, with the sort-then-insert pass against a full sort;
     - (c) the parent rows written and the upload calls for 50 and 2 000 moving parents.
   - **Today's numbers:**
     - `attachedSwayMicrobench`, trees case;
     - decorationSwayStressScene `?decorations=150000&attached=200`: STEP_MS of the particle worker, pre-render and Pixi, plus GPU time by draws on both GPUs and both backends;
     - the same workers in Buenos Aires, the procedural tree and carScene.
   - **Check:** list every demo or test scene that has decorations and no sprite class (*The API* 4).
   - A record in the register.
   - **Size:** 0.75 h of work, about 1 h of sittings.

1. **The replay bug fixed, on today's path.**
   - **Change:** under `_decoOnGpu`, the replay stops requiring the grid's index and stops keeping the outside list.
   - **Proof:** `decorationChangeReplay`'s GPU case asserts replays as the CPU case does.
   - **Measure:** `decorationChangeMicrobench` with GPU on (copies a frame), then decoChurn with `churn` raised until the particle worker's baseline passes 6 ms.
   - **Size:** 0.25 h of work, 0.5 h of sittings.

2. **The copy's layout and the oracle; nothing drawn changes.**
   - **Change:**
     - header words ATTACH_AT and PARENTS_AT;
     - the attach and parents regions;
     - `writeRow` for an attached slot, with the FLAGS bits;
     - row-span uploads for the parents region;
     - `decoAttachedPose`;
     - a load check that the copy's texture rows fit the GPU's MAX_TEXTURE_SIZE, as `assertKeyedStaticsFit` does for keys.
   - **Proof:**
     - `decorationCopy.test.js` covers the regions, header and spans.
     - A new `decorationAttachedPose.test.js` compares the oracle with today's `resolveAttachedDecorations` and `_decorationWorldXY` on random cases: inherit on and off, every sway mode, an impulse at several times, sheared, turned parents, and x up to 20 000. The tolerance is written in the test.
   - **Measure:** the copy's bytes, in the record.
   - **Size:** 0.75 h of work.

3. **The shaders.**
   - **Change:** the attached branch in `weedDecoPose`, in GLSL and WGSL, with the lift and the depth foot.
   - **Proof:**
     - `decorationGpuSway.test.js` covers the sources.
     - `decoSwayParity.mjs` reads attached rows back from the GPU against the oracle, on both backends.
   - **Measure:** `decoGpuDrawBench` with attached rows against world rows, in GPU ms per 100 000 instances on both GPUs and both backends. This sets the premise for the three extra texel reads, measured against R-2702.
   - **Size:** 1 h of work, 0.5 h of GPU runs.

4. **The parents list and the parent rows, not yet drawn from.**
   - **Change:**
     - PARENTS_EPOCH and ATTACHED_REACH;
     - `parentPoseList.js`;
     - pre-render's writer, and the parents list in the SAME test;
     - Pixi's compare-and-upload, with the held-frame rule.
   - **Proof:**
     - node tests: a parent culled but listed; a parent without a sprite; an inactive parent; a held frame; the epoch rebuilding the list.
   - **Measure:**
     - kernel case (a);
     - Buenos Aires ABAB of pre-render and Pixi, which isolates the list's cost while the old path still draws;
     - kernel case (c)'s calls in carScene.
   - **Size:** 0.75 h of work, 0.5 h of sittings.

5. **The switch for the entities' layer.**
   - **Change:**
     - the runs, the expansion and the merge;
     - `decorationOnGpu` covers attached decorations;
     - `markDrawn` marks every slot;
     - spawn registers in the table;
     - statics for attached slots;
       - pre-render stops collecting attached decorations, and the particle worker drops its attached pass;
     - Buenos Aires' loader attaches a mirrored tree's branches in the tree's own frame (no baked sign), since the
       tree's flip now reaches them.
     - Custom-layer world decorations stay on the old path for now.
   - **Proof:**
     - `decorationStatics.test.js`: attached rows equal today's emit rows.
     - `decorationStreamMerge.test.js`: a recorded frame's order equals today's queue order (innerZ −1, 0 and 2; sortOffsetY; two parents on one key).
     - `entityZones` with attached keys, and the G-buffer bands.
     - `compareCaptures.mjs --targets all` on Buenos Aires, the procedural tree, carScene and decorationSwayStressScene `?attached`, with sway held, on both GPUs and both backends.
   - **Measure:**
     - kernel case (b);
     - decorationSwayStressScene `?attached` ABAB;
     - Buenos Aires, the procedural tree and carScene ABAB with `--early`;
     - GPU time by draws on both GPUs and both backends;
     - Predator as a guard.
   - **Size:** 1.25 h of work, about 1 h of sittings.

6. **Custom layers.**
   - **Change:** chunks per layer, the followers' merge, and frames of decorations alone.
   - **Proof:**
     - node tests: one decoration on two layers in both gathers; a mask without a sprite-queue bit on the entities' layer; an attached decoration on its parent's custom layer.
     - customLayerStressScene `?decorations` captures on both GPUs and both backends.
   - **Measure:** customLayerStressScene ABAB of pre-render, Pixi and the particle worker, plus GPU time by draws.
   - **Size:** 1 h of work, 0.5 h of sittings.

7. **The deletions** listed in *What goes*, with the wasm modules rebuilt.
   - **Proof:**
     - the suites pass;
     - captures are unchanged from step 6;
     - a grep finds no reader of the removed columns, epochs or lists;
     - the particle worker still publishes ACTIVE_DECORATIONS.
   - **Measure:** decoChurn ABAB (the particle worker, pre-render, and logic with the ring's writes gone), then Predator ABAB as a guard.
   - **Size:** 1 h of work, 0.5 h of sittings.

8. **API and docs.**
   - **Change:**
     - the getters computed on read, and the debug tools on the oracle;
     - the impulse fix;
     - `types/weed.d.ts`, `docs/guide/bible_of_weed_js.md` and `NEXT_RELEASE.md`.
   - **Films** (CDP screencast), old against new: Buenos Aires' trees and cars, and the procedural tree.
   - **Heap sampling** in Buenos Aires: the expansion allocates nothing per frame.
   - A DEVLOG entry and a record in the register.
   - **Size:** 0.5 h of work, 0.5 h of films.

**Judged by:**

- **decorationSwayStressScene `?attached`:** the particle worker and pre-render lose all their work on attached decorations, and Pixi gains less than they lose. On the GTX 1650 and on the Radeon, under WebGL and under WebGPU, an attached decoration costs the GPU no more than a queue row does today.
- **Buenos Aires and the procedural tree:** no worker is 3 % worse, and the particle worker loses the attached pass.
- **Predator:** no worker is 3 % worse.
- **Captures:** no pixel changes except through the sway's phase.
- **Uploads:** still trees send no parent row. Kernel case (c) and Pixi's stats show it.

**Size:** about 7 agent hours of work across the steps, plus about 4 hours of sittings, captures and films.

## Risks

- **Held and kept frames.** The parent rows must follow the frame that is drawn. Step 4 tests a held frame, a kept frame, and SAME with a moving parent.
- **Many moving parents.** In carScene every walking person is a parent, so every moving person sends its row each frame. Uploads are capped at one call per dirty texture row, and step 4 measures them.
- **Whole runs drawn.** A tree at the edge of the view draws all its branches, which is vertex work only. One long attachment raises ATTACHED_REACH for every parent. If step 5 shows that matters, each parent gets its own reach, raised as N-141's is.
- **Float steps.** The composition order differs from the CPU's, so captures may differ by a pixel at sprite edges. The compare thresholds are the ones E-203 used.
- **The per-frame order** at tens of thousands of visible leaves (the procedural tree). Kept frames and the insertion pass cover the common case, and kernel case (b) decides whether a radix sort is needed.
- **GPU memory:** 16 bytes a slot and 32 an entity, even in scenes that never attach (Predator). Step 2 records it.
- **Threads.** Logic workers write columns while Pixi writes the copy from them, as already happens for world decorations. A torn read is rewritten by the next mark. The runs come from the copy's own marks, never from reading the shared table.

## Decided (2026-12-14)

1. **The parent's scale and flip reach its decorations** (the owner left it to the lead, leaning yes: "si le hago flip a
   una casa q tiene un grafiti, el grafiti tambien se deberia girar para q siga estando en el lugar donde estaba"). As
   in any scene graph: the local place and the picture are scaled and mirrored with the parent (design 3 and 5).
2. **`rotation` never includes the sway** (the owner), for world and attached decorations alike.
3. **`Decoration.spawn({ parent })` past the per-entity limit returns -1** with addDecoration's warning (the lead: the
   rule `addDecoration` already has).
4. **A scene with decorations and no sprite class makes the entities' keyed batch** (the lead).
5. **No detach or reparent** (the owner): despawn and spawn a new one.
6. **The attach region is allocated with the copy**, and lazily only if step 2's memory record in Predator calls for it
   (the lead).

## Build: lanes and contracts (2026-12-14)

The owner set the order on 2026-12-14: DX-GPUDECO first, then DX-GPUDECALS (rebased onto this plan's deletions), then
E-657. Steps 2 to 7 are built at once by five agents, each on its own files and branch, against the contracts below; the
measuring is done once on the merged result against main (the premise, step 0, is read on main meanwhile). Step 1 is
done (N-672).

**Lanes (who writes what; nobody else edits a lane's files):**

| Lane | Steps | Files |
| --- | --- | --- |
| L1 copy and shaders | 2, 3, design 5–6 | `decorationCopy.js`, `decorationGpuSway.js`, `decorationStatics.js`, `spriteIndexed.js`, `opaquePass.js` and any shader source that reads a decoration row's lift, foot or face; their tests; `decoSwayParity.mjs`, `decoGpuDrawBench.mjs` |
| L2 pre-render | 4 (pre-render), 7 (pre-render, wasm) | `src/util/parentPoseList.js` (new), `preRenderWorker.js`, `preRenderEmitClient.js`, `preRenderCollectClient.js`, `sceneSharedBuffers.js`, `renderQueueMemory.js`, `wasmMemoryMap.js`, `wasm/modules.json`, `wasm/preRenderEmit.c`, `wasm/preRenderCollect.c`, `wasm/decorationSway.c` and `wasm/test/decorationSwayDouble.c` (deleted), `src/wasm/engine.wasm` (rebuilt), `tests/fixtures/wasm/*` it changes; their tests |
| L3 core and particle worker | 5 (pool), 7 (particle worker, pool), 8 (getters, impulse) | `decorationPool.js`, `decoration.js`, `decorationMarks.js`, `decorationSpatial.js`, `decorationComponent.js`, `decorationFacades.js`, `particleWorker.js`, `decorationSwayClient.js` (deleted), `physicsDebugRenderer.js`, `toolManager.js`; their tests; the retired benches |
| L4 Pixi | 4 (Pixi), 5 (runs, merge), 6 | `decorationGpuDraw.js`, `decorationStreamMerge.js`, `decorationChunks.js`, `placeMark.js`, `pixiWorker.js`, `instancedSpriteBatch.js`, the performance panel's count; their tests |
| L5 tools and demos | 0 (tools), 5 (loader) | `decoChurnStressScene.js` (`?attached=K`), `customLayerStressScene.js` (`?decorations=N`), `tests/bench/attachedGpuMicrobench.mjs` (new), `demos/buenosAiresScene/barrioLoader.js` and its test; the list of scenes with decorations and no sprite class |

The lead writes `types/weed.d.ts`, the guide, `NEXT_RELEASE.md`, the DEVLOG and the register.

**C1, the copy (L1 writes it, L4 calls it).**

- `new DecorationCopy(maxDecorations, maxEntities, ops)`. The slot rows are as today (8 words a slot, copy row 0 the
  header). The attach region (1 texel a slot) and the parents region (2 texels an entity) each start on a new texture
  row of the same 2 048-texel width.
- `DECO_HEAD` gains `ATTACH_AT` (3) and `PARENTS_AT` (4): each region's first texel, as u32.
- FLAGS gains `DECO_ATTACHED` (32) and `DECO_INHERIT` (64), exported from `decorationGpuSway.js`.
- `writeRow(i)` for a live attached slot: X and Y = localX and localY, C and S the base facing, the sway words as for a
  world slot, FLAGS | ATTACHED | (inheritParentRotation ? INHERIT : 0); its attach texel = (parent + 1, offsetX, offsetY,
  0) as bits. A slot that is not live empties both.
- `writeParent(e, x, y, c, s, lift, foot, sx, sy)` writes entity e's two texels and returns whether a word changed (it
  compares float32 bits); only a change marks the texture row, with the span of texels written in it.
- `upload()` sends the slot and attach regions by whole texture rows, as today, and the parents region by spans:
  WebGPU `writeRange` with the span's byte offset, WebGL `ops.uploadSpan(source, bits, width, rows, y, x0, texels)`
  (L4 implements it in `pixiWorker.js` beside `ops.upload`).
- `decoAttachedPose(u, f, slot, clocks, out)`, the oracle: out = x, y, rotC, rotS (the drawn facing, parent turn
  included), lift, foot, scaleX, scaleY.
- The shaders' `weedDecoPose` returns the lift and the foot too; the parent's scale and flip reach the corner as in
  design 5. A flip in x is exact (mirror the scale's sign and the facing's sine); a uniform scale is exact; a non-uniform
  parent scale scales the decoration along its own axes (exact when the decoration is not turned against its parent).

**C2, the parents list (L2 writes it, L4 reads it).**

- `src/util/parentPoseList.js`: `PARENT_POSE_FLOATS` = 9 (key, x, y, rotC, rotS, z, foot, scaleX, scaleY). Layout: Int32
  count, 12 bytes of padding, Int32 entity[capacity], Float32 pose[capacity · 9]. `createParentPoseLists(capacity)`
  (null at 0), `bindParentPoseList(buffer, capacity)`, `parentPoseCapacity(totalEntities, maxDecorations)` =
  min(entities, maxDecorations).
- `buffers.parentPoseLists` in `sceneSharedBuffers.js`, one list per render-queue buffer, reaching pre-render and Pixi
  as `meshPoseLists` does.
- Pre-render writes it before it publishes that buffer's frame; count 0 while the zoom hides decorations. key is the
  float32 key the parent's sprite sorts at in the keyed stream (what `_storeAttachedParentKey` gives), foot its sort line
  (N-450), z its composed Transform.z, scale its drawn scale with the flip as sign (1, 1 without a sprite).
- Pixi takes it with the frame (before the buffer goes back), turns z into lift with the batch's `_poseLift` and writes
  the rows with `writeParent`.

**C3, the pool (L3 writes it, L2 and L4 read it).**

- `decorationSpatial.js`: `DECORATION_PARENTS_EPOCH` = 8 and `DECORATION_ATTACHED_REACH` = 9 in the 16-word list header.
  `DecorationPool.parentsEpoch()` and `DecorationPool.attachedReach()` read them.
- The epoch moves when an entity's attached count goes 0 → 1 or drops to 0. The reach is raised by |local| plus the
  decoration's own reach, at spawn and when local changes, as MAX_REACH is.
- `DecorationPool._attachedDecorationCount` (a byte per entity) stays as it is.
- `markDrawn` marks every live slot; `spawn({ parent })` registers in the attachment row and returns -1 past the limit.
- The change ring, the list, move, edge and sway epochs, `copyActiveSnapshot`, `isItOnScreen`, `swayPhase`,
  `depthFootDy` and the computed `rotC`/`rotS` go (L3 deletes the writers, L2 and L4 their readers).

**Measuring.** None while building: agents run the node tests of their own files. The lead merges in the order L5, L1,
L3, L2, L4, runs both suites, then the captures, the sittings and the GPU draws of *Steps* against main, and the films.

## Built: what differs from the plan, and what stays open (2026-12-14)

- **Tie order.** Attached decorations with the same key and the same innerZ draw in parent order, then attachment
  order (before: pool order). The captures of decoChurn `?attached=8` differ in about 110 of 921 600 pixels, all where
  two such decorations overlap; customLayerStressScene differs in 5 or 6 pixels by 1 (float steps).
- **Stretched parents.** A parent's drawn scale reaching its decorations turned the procedural tree's leaves into
  streaks (each branch is `_white` stretched to its width and length). `branch.js` now divides a leaf's px by the
  stretch, as step 5 did for Buenos Aires. carScene's people scale 0.7 to 0.9, and their shadows with them now.
- **Getters.** `decorationPose` takes the drawn scale as the parents list does (sprite, else .lpc, else Adobe).
- **Cull of scaled parents.** A parent drawn at |scale| m > 1 grows its cull box by reach · (m − 1).
- **A slot's leftovers.** Nothing despawns an attached decoration whose parent died (the particle worker's orphan pass
  went), so a spawn that races its parent's despawn on another worker could follow the slot's next entity. The three
  pops of an entity slot (a logic worker's, the page's, a custom worker's) despawn what the row still holds.
- **Buenos Aires' mirrored trees** (`_espejo`, 1 141 of 2 196) were mirrored twice since the package came: the Editor de
  Barrios turned their numbers over and also wrote `fl: 1`, which `Arbol` turns over again. The package's 53 such
  prefabs lose `fl` and the editor stops writing it (its commit ca5eb4b); a demo test holds the package to it.
- **The order of a crowd on one row.** The insertion pass cost a group's size squared when many parents share a key
  and their decorations have different innerZ (decoChurn `?rows=20&parents=8000`: 88.7 ms of the renderer). Past
  12 moves for each decoration passed (and 4 096 ahead) `expandRuns` radix-sorts the whole list to the same order:
  5.0 ms (R-2832).
- **WebGPU's early submit.** The decorations' statics and the entities' shared the scatter's staging buffers, so the
  frame was submitted before the second scatter: each scatter of a frame now takes its own set (R-2831).
- **Alpha and tint, and unchanged values.** At the mirrored trees' spot the renderer was 0.22 ms over main: about 618
  attached slots a frame reached it as changed (the cars' beacons and halos), 202 for an alpha alone and 64 for a
  value the slot held. An alpha or a tint now marks the slot's tint word alone (DecorationMarks' tint marks, sent as
  N-521 tint updates), and a setter that writes the value its column holds marks nothing. The renderer ties main
  there (1.208 vs 1.213 ms) and 310 slots a frame are marked (R-2833).
- **Open, measured or watched:**
  - A changed local position owes the statics row again though the row holds no position (150 a frame in Buenos
    Aires). Small there; a game that moves every attached decoration each tick pays it in full.
  - Followers in a custom layer are merged again every frame, and a custom layer's parent is held one frame apart
    from the main queue's.
  - Custom layers cull their parents with the main camera's view.

## Order

- **Prerequisites:** none on main. E-203 and E-650 have landed.
- **DX-GPUBULLETS.** Its step 5 (decorations folded into the particles' path) has not run: there is no decoration code in `src/shaders` or `src/render/pixi`.
  - This plan goes first, so that step folds one decoration path instead of two.
  - It replaces that plan's line "Decorations with a parent stay on the queue path".
  - It also replaces E-203's "What stays on today's path: decorations with a parent" in `docs/internal/EXECUTION_PLAN.md`.
- **The decals' GPU plan** also edits `particleWorker.js`. Whichever lands second rebases onto the other's deletions.
- **Before step 0:** read main's head and fit steps 1 to 7 to it.

### Critical Files for Implementation

Paths are relative to the repository root:

- src/render/decorationCopy.js
- src/render/decorationGpuSway.js
- src/render/decorationGpuDraw.js
- src/workers/preRenderWorker.js
- src/workers/pixiWorker.js