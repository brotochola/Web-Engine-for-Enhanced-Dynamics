# Decals stamped and kept on the GPU (DX-GPUDECALS)

**Built 2026-12-14/15 on dx-gpudecals and measured (R-2838): the particle worker does no decal work, the GPU is about level where scenes play. Open beside it: E-659 (Predator's renderer +0.16 ms), E-660 (WebGPU's first landing). Filed 2026-12-14 at the owner's request.** It reopens E-202 (Decals stamped on the GPU), which was dropped, under the owner's decision of today. It also retires N-667 (a landed particle held until its decal is uploaded), which is parked on branch fable/f6. The API below removes `Decal.getColor` and changes public keys, so the owner's OK comes before the merge.

## What the owner asked for (2026-12-14)

- **Decals entirely on the GPU.** One path, no fallback, as fast as it can be.
- **The CPU does not stamp and holds no decal tile memory.** The particle worker does no decal work.
- **`Decal.getColor` goes,** with no shim and no alias.
- **Tiles are made on demand,** with a small margin ahead (2 to 3 tiles) that follows what the scene does.
- **A cap for huge worlds,** recycling the oldest or the farthest tiles: to be weighed and recommended.
- **A GPU particle that lands is stamped on the frame it lands and is gone the frame after.** No hold, and nothing replicated on the CPU.
- **Saves read the tiles back from the GPU, and loads upload them.** A policy for a lost context, with a recommendation.
- **Proof that the path never blinks,** using the stampHoldProbe from branch fable/f6.

## Today

**Two sources stamp** (`particleWorker.js` `update()`: `_gpuDecalStamps.update()`, `Decal.drainStampRing`, `flushDecalStamps`). Since DX-ONEEMIT (every particle on the GPU) there are no CPU particles.

1. **GPU particles with `stayOnTheFloor`.** Nothing reads a GPU particle back. So the particle worker works out every landing a second time on the CPU, from the call's recipe (`gpuDecalStamps.js` over `gpuParticleLanding.js`), waits for its tick (`waitingStamps.js`) and stamps it. To give the stain time to arrive, the shaders hold the landed particle still for 16 frames:
   - `drawn = 17.0` in `gpuParticle.vert.glsl` (about lines 267-281) and `gpuParticle.wgsl`.
   - `GPU_STAMP_HOLD_FRAMES` in `gpuParticleLayout.js:173`.
   - A STAY call's END is its last flight plus 16 frames (`gpuCallRow.js:210`).
2. **`Decal.stamp(config)` from any thread.**
   - Logic workers, the page and custom workers write an 11-word record into a shared ring (8 192 slots, many writers, no garbage). E-108 (`Decal.stamp` boxed its doubles) and E-286 (spawn options objects allocated) made it so.
   - The particle worker drains the ring each tick. Inside the particle worker a stamp applies at once (`bindStampApply`).
   - Production callers: Predator's `person.js` and `explosion.js`, LPC Blast's `gore.js`, carScene's person.

**The stamp.** `flushDecalStamps` hands the tick's records to `wasm/decalStamp.c` in one call.
- It samples the nearest texel and blends straight alpha in 8 bits. Normal lerps the tile toward the texture's colour by a. Multiply darkens by e and adds e to the alpha.
- It grows each tile's changed rectangle (R-2740, below).
- The textures it samples are a CPU copy of every atlas frame. The atlas build reads them back with getImageData (`decalTexturesOfPages`, the atlas jobs' `decals` step), and the copies live in the decal memory.

**The memory.** `decalMemory.js` makes one shared WebAssembly.Memory at load, stamped or not. It holds:
- every tile of the world (tilesX × tilesY × tilePx² × 4 bytes);
- the kernel's scratch;
- the texture copies.

Predator (10 000 × 5 000, 256-px tiles at 0.5) reserves 800 tiles, about 52 MB. The barrio would need about 630 MB at resolution 1 (`buenos-aires-juego-gta.md`). Past 2 GB the scene does not load.

**Upload and draw.** In Pixi, `decalTiles.js` does two things:
- Each frame it premultiplies the dirty tiles' changed parts (`decalPremultiply.wasm`) and uploads them, at most 32 tiles a frame (`renderer.maxDecalTileUploadsPerFrame`).
- The tiles are layers of 8 MB array textures, from E-552 (decal tiles as layers, one instanced draw a chunk). Each chunk's tiles in view are drawn as one mesh, with the cull of E-175 (decal tiles re-transformed every frame) and the upload runs of E-270 (whole-tile uploads).

**Readers.**
- `Decal.getColor(x, y)` reads the CPU tiles. Only tests call it; no demo does.
- Saves read and write the tiles through `Decal.packSnapshot` / `applySnapshot`, deflated per tile (N-314: saving and loading a crowd scene is slow).
- A restart after a lost GPU, N-301 (the game stayed black after a lost context), takes such a save with raw tiles (`gameEngine.js` `_captureGpuLossSave`).

**Numbers on record:**

- **R-2699** (the CPU stamp had to stay for getColor and saves), GTX 1650, WebGL:
  - decalBlitStressScene: particle worker 1.91 ms a frame, about 1.5 ms of it `stamp_tiles`. Pixi 1.22 ms, about 0.4 ms of it decal work. GPU tile draws 1.80 ms.
  - decalStampStressScene: particle 2.65 ms (stamp about 2.5 ms). Pixi 1.57 ms, about 1 ms of it decals (1.6 MB uploaded a frame). GPU tile draw 1.40 ms.
- **R-2721** (decals in production-like scenes; CPU times, SwiftShader):
  - LPC Blast `crowd=200&autoblast=400&mega=1`: particle STEP_MS 3.6 ms. `stamp_tiles` takes 1.3 ms of it (46 %), plus about 0.2 ms of landing bookkeeping. DECAL_TILES_DIRTY averages 57 a frame and DECAL_TILES_UPLOADED 27.
  - Predator crowd 2.5: every decal part is under 0.01 ms a frame.
- **R-2736** (stain uploads in LPC Blast mega), GTX 1650, WebGL: uploads take 0.95 ms a frame of the GPU process's main thread, about 23 whole layers (5.9 MB) a frame.
- **R-2740** (only the changed part of each tile is uploaded), mega:
  - 6.2 → 3.9 MB a frame.
  - glTexSubImage3D 59.1 → 50.9 ms/s.
  - Pixi 4.21 → 3.52 ms.
- **R-2819** (the landed-drop blink confirmed), on main's 16-frame hold:
  - 400 000 drops at 30/30 Hz: 33 % of the followed drops blink, for up to 17 frames.
  - Particle worker at 20 Hz: 13 % blink.
  - 60/60 Hz: none at 200 000 drops and 0.08 % at 400 000.
  - The watermark (50b3ede1 on fable/f6) fixed it and is not merged.

R-2699, R-2721 and R-1958 (E-202 parked after E-552 and E-270) parked the GPU stamp because `getColor` and saves read the CPU tiles. The owner's decision removes both reasons.

## Design

1. **Pages of tiles.**
   - **What a page is:** a 2D RGBA8 render texture of premultiplied texels, holding tiles in slots of tilePx × tilePx.
   - **Sizes:** pages are made as needed, each bigger than the last: 2 × 2 slots, then 4 × 4, 8 × 8, 16 × 16. No page is more than 2 048 texels a side; after that, more pages of that size.
     - At Predator's 128-px tiles that is 256 KB, 1 MB, 4 MB, then 16 MB pages.
     - At LPC Blast's 256-px tiles the largest page holds 8 × 8 slots.
     - At decalBlit's 32-px tiles a page holds up to 64 × 64.
   - **Why pages and not array layers:** a render pass draws into one layer, and a burst lands over dozens of tiles in one frame. On a page, one pass stamps every slot the page holds.
   - **Why growing:** a calm scene keeps its few tiles in 256 KB, and a flood needs only a few pages, so a few passes and draws.
   - **Limit:** a tile wider than 2 048 texels is an error at load that names `decalsTileSize × decalsResolution`.
2. **The page table.**
   - On the CPU it is a Uint32Array of tilesX × tilesY words: `page << 16 | slot + 1`, 0 for none.
   - It is mirrored to an R32UI texture of the same size, which the landing stamps read (design 6). The texels written are only those of tiles given a slot this frame.
3. **Allocation and the margin.**
   - **When a tile gets a slot:** the first time something may stamp it. That is a `Decal.stamp` record's turned and scaled box, or a STAY call's box (the call row's MIN/MAX, which holds every place its particles can be), taken on the frame the renderer first reads the call.
   - **Where:** a call's new tiles go on the page that already holds its other tiles if they fit there, else on the page with the most room.
   - **The margin:** after each present, if fewer slots are free than max(3, the most tiles one frame took in the last 4 s), the next page is made then. A frame that needs more slots than are free makes its page during the frame and counts it (`DECAL_PAGES_IN_FRAME`). No stamp is dropped for want of a slot, except at the cap (design 11).
   - A new page is cleared once.
4. **The stamp pass.**
   - Each page with stamps this frame gets one render into it: clear off, blend ONE, ONE_MINUS_SRC_ALPHA.
   - It holds two instanced draws: the landings (design 6), then the ring's stamps (design 5). That keeps today's order, landings before ring records, each in the order they were written.
   - An instance is one stamp into one slot. Fragments outside the slot's rectangle are discarded, so a stamp across a tile edge is one instance per tile it reaches.
   - The fragment is the same for both draws.
5. **`Decal.stamp` on the renderer.**
   - The ring stays as it is: the record, the writers, the capacity, no garbage. Its reader moves from the particle worker to Pixi.
   - Each frame, before the stamp passes, Pixi drains the ring. For each record it finds:
     - the atlas frame of its texture id (the id GPU particles use with `uTexLut`);
     - its turned box in world px;
     - the tiles the box reaches, given slots as needed.
   - For each tile it writes one instance (about 12 floats: the slot, the centre in slot texels, the half size, rotC, rotS, tint, alpha, texture id, blend mode) into that page's instance array. The arrays are reused and grow by doubling, so there is no garbage per stamp or per frame.
   - `Decal.stamp` keeps its keys and still returns the stamps queued. A full ring drops the stamp and counts it, as today.
   - The particle worker's `Decal.stamp` queues like every other thread's.
6. **GPU landings in two stages.**
   - **The landing table.** Each ring that has a STAY call gets one, made the first time: an RGBA32UI render texture with one texel per ring slot, laid out 2 048 texels wide (16 bytes a particle; 8 MB for a ring of 524 288). A texel holds:
     - L, the time it lands, in ms on the ring's epoch, as the shader's f32;
     - x and y, world px as f32 bits;
     - one spare word.
   - **The landing pass.**
     - It runs on the frame the renderer first reads a STAY call, as one POINTS draw a ring over the fresh STAY calls' particles. Each point is one texel at its particle's slot, which WebGPU's 1-px points suit.
     - Its vertex main is a third main of the particle shader. The GLSL text up to `main` is shared, as `gpuParticleLights.js` builds the light pass's vertex from it; on WebGPU it is a new entry point in `gpuParticle.wgsl`.
     - It runs the same `travel`, `floorWalk` and `bouncesDrawn` as the colour pass, so the landing is the shaders' landing and nothing else. The shader's rule stays: it lands the frame after it came to rest (`landed`).
     - A particle whose life ends in the air gets L = +∞ and is never stamped.
   - **The stamp lists.**
     - Pixi keeps each ring's live STAY calls, oldest first, all of them and not only those in view.
     - For each page it keeps the words (row << 12 | index) of the calls that have a tile on it.
     - A call leaves when its END_F has passed, because every particle has landed and been stamped. It also leaves when a DX-GPCLEAR mark (clear a GPU particle layer) passes it: its particles in the air go unstamped, as the API says.
     - As with RingCalls, a list is rewritten only from its first change on.
   - **The window.**
     - The landing draw draws each listed particle k × k times, one for each tile it may reach. k is 2 for any stamp up to a tile wide, more for bigger ones (the call's largest stamp, from its recipe).
     - The vertex reads the particle's landing texel and draws only when `prevNow < L ≤ now`; otherwise it is degenerate.
     - For the few that pass, it then works out the look at L from the recipe (scale, tint, alpha, rotation and frame over life, as the colour pass does) and the quad in the slot the page table gives for its quadrant's tile. It is degenerate when that tile is on another page or the stamp does not reach it.
     - On a call's first frame in the list the window is (−∞, now], in a second draw with its own uniform. A particle that landed before the renderer read its call is then stamped at once.
   - **The colour passes.**
     - Every particle pass shares the vertex main (colour, solid, soft, places, light, and the y-sorted draw). There a STAY particle reads the same texel and is not drawn once `L ≤ prevNow`.
     - prevNow and now are the same f32 numbers the stamp pass gets, and this frame's prevNow is the last frame's now.
     - So on the frame whose window holds L, the particle is drawn at rest and stamped. From the next frame on only its stain is there.
     - Every L falls in exactly one window, whatever the rates of the workers and the renderer. No worker's rate enters at all, and that rate is what made R-2819's blink.
   - **What goes with it:**
     - The hold: `drawn = 17.0` and `GPU_STAMP_HOLD_FRAMES`.
     - The long END: a STAY call's END_F becomes its last flight plus one frame.
   - **With `particle.decals` off,** a STAY particle leaves as `despawnOnGroundContact` does, and nothing is listed.
   - **Cost:** each frame the vertex stage runs k² × 4 vertices for every live STAY particle with a tile on the page. Nearly all of them are degenerate after one texel read. Step 0 measures the counts and the ns a candidate, which is this design's gate. The lever, if it costs too much: a lower bound on a call's first landing (its recipe's fastest fall, worked out by Pixi once a call), so calls are left out of the lists until they can land.
7. **The frame in Pixi.** In order:
   1. `particleLayers.update`: the rings are read and the recipes uploaded.
   2. The decals:
      1. drain the ring;
      2. read the fresh STAY calls;
      3. give tiles their slots and write the page table;
      4. the landing passes;
      5. the stamp passes, one per page.
   3. The passes: the floor's tiles drawn from the pages, then the particles.
   4. Present.
   5. A page made after the present, if the margin asks for one.

   A tile that gets a slot in view goes into the tile draw's list in the same frame. Today a tile stamped for the first time shows only from the next frame's cull, and R-2819's probe counted that. On WebGPU everything records into the frame's one encoder (E-464b: one command encoder a frame), and `frameEncoder.js` already splits the frame around the page-table and instance writes.
8. **The look.**
   - **Texture:** the atlas itself, through the lookup GPU particles use (`uTexLut`, `uAnimStart`, `ATLAS_VIEW`, the atlas sampler and its mips). Any atlas frame can be stamped, and the CPU copies go.
   - **Tint, alpha, scale, scaleX/Y, rotation (rotC, rotS) and frame:** as the record gives them, or as the recipe gives them at L.
   - **Blend:** premultiplied over for both modes, in one draw.
     - Normal outputs (tex.rgb × tint × a, a), with a = tex.a × alpha.
     - Multiply outputs (0, 0, 0, e): the same black-over at e that the kernel's multiply is.
   - **`decalsResolution` and `decalsTileSize`** keep their meaning (texels per world px; world px per tile).
   - **What the picture changes, shown to the owner before the merge:**
     - Soft edges get lighter. The kernel lerps straight colour and Pixi premultiplies it at upload, so a soft edge comes out f × a²; premultiplied over gives f × a, which is the correct value.
     - Sampling becomes the atlas sampler's (linear with mips, or nearest on a nearest atlas), where the kernel took the nearest texel.
9. **The tile draw.** Each page draws its tiles in view as one instanced mesh. The `decalTile` shaders read a slot's rectangle in a page in place of a layer, with UVs clamped half a texel inside the slot so filtering never takes a neighbour's texels. A tile that got a slot from a call's box but was never stamped is drawn as well; step 3 counts these (`DECAL_TILES_DRAWN` against today's drawn tiles).
10. **Saves, loads and a lost context.**
    - **Saving.** `Decal.packSnapshot(scene)` stays the save's async call and now asks Pixi for a readback of the used slots only. There is no stall on either backend.
      - WebGL: `readPixels` into a PIXEL_PACK buffer per page, then a fence polled each frame, then `getBufferSubData`.
      - WebGPU: `copyTextureToBuffer`, then `mapAsync`.
    - **What is saved.** Pixi cuts the slots into tiles, drops the empty ones (every alpha 0) and transfers the rest to the page. The page deflates them per tile as today (N-314); a GPU-loss save keeps them raw.
    - **Format.** Tiles are saved as premultiplied RGBA8 with their tile index. SAVE_FORMAT_VERSION becomes 12. The build loads only its own format (`entitySaveSnapshot.js:684`), so there is no converter.
    - **Loading.** `applySnapshot` sends the tiles to Pixi, which gives them slots and uploads them (`texSubImage2D` / `writeTexture`) before its next drain and draw.
    - **Not in a save, as today:** stamps still in the ring, and particles in the air.
    - **A lost context: decals are lost (recommended).**
      - A lost WebGL context or WebGPU device destroys the pages before anything can read them.
      - A copy that survives would need regular readbacks into CPU memory: tile memory on the CPU again, plus the traffic, which is what the owner's decision removes.
      - `_captureGpuLossSave` therefore saves with no decals, the restart comes back with a clean floor, and the guide says so.
11. **The cap: `particle.decalsMaxMegabytes`, recommended default 128 (0: none).**
    - **What counts:** the pages count against the cap.
    - **At the cap:** a new tile takes the slot of the tile farthest from the camera that is out of view and not under a live STAY call's box. That slot is cleared with an `erase` quad and its page-table word zeroed; its stains are gone.
    - **When nothing can be taken:** if every tile is in view or under a live box, the stamp is dropped and a warning is given once.
    - **Why farthest and not oldest:** the player sees what is near, and the oldest stain may lie at his feet.
    - **What 128 MB holds:** 2 048 slots of 128 px (Predator's whole world is 800, 52 MB) or 512 of 256 px (a world of about 5 800 × 5 800 at resolution 1).
    - **Why a cap at all:** without one, a long game in the barrio grows GPU memory until the browser drops the context, and phones have far less.
12. **Stats.**
    - **New, all Pixi's:**
      - `DECAL_STAMPS`: ring records drawn.
      - `DECAL_LANDING_CANDIDATES`: landing instances drawn, k² each.
      - `DECAL_PAGES`, `DECAL_PAGES_STAMPED`, `DECAL_PAGES_IN_FRAME`.
      - `DECAL_TILES`, `DECAL_TILES_DRAWN`, `DECAL_TILES_RECYCLED`.
      - `DECAL_MB`.
      - `DECAL_STAMPS_DROPPED`.
    - **What cannot be counted:** the GPU's own landings, without a readback; the candidates and the films stand in for them.
    - **Gone:** the particle worker's `PARTICLES_STAMPED` and `DECAL_STAMP_MS`, and Pixi's `DECAL_TILES_DIRTY` and `DECAL_TILES_UPLOADED`. The bench tools that use them follow: `runPredatorAbab.mjs` `LOAD_KEYS` and `LOAD_GATE_MIN`, and the decal rows of `engineFeatureCatalog.mjs`.

## The API

```ts
export declare class Decal {
  /**
   * A floor stamp, keys unchanged (texture or spritesheet / animation / frame, x, y, scale / scaleX / scaleY, tint,
   * alpha, blendMode, count, rotation or rotC / rotS). Drawn into the floor by the renderer's next frame, from any
   * thread, the particle worker's too. Returns the stamps queued (0 with decals off or the queue full).
   */
  static stamp(config: Record<string, unknown>): number;
}
// Gone, with no replacement: Decal.getColor, Decal.bindStampApply, Decal.bindAtlas.

// SceneConfig.particle
decals?: boolean;            // unchanged
decalsTileSize?: number;     // unchanged
decalsResolution?: number;   // unchanged
/** GPU memory the floor's decal tiles may take, MB (default 128; 0: no cap). Past it a new tile takes the slot of the
 *  farthest tile out of view; with none, the stamp is dropped (warned once). */
decalsMaxMegabytes?: number; // new
```

**Changes:**

| Today | After |
|---|---|
| `Decal.getColor(x, y)` | gone |
| `Decal.bindStampApply`, `Decal.bindAtlas` (typed, engine internals) | gone |
| `renderer.maxDecalTileUploadsPerFrame` (32) | gone: nothing uploads |
| none | `particle.decalsMaxMegabytes` (128) |
| `stayOnTheFloor`: held still for 16 frames after it lands | stamped on the frame it lands, gone the next |
| `Decal.stamp` in the particle worker: applied at once | queued like every thread's |
| A stamp from logic: drawn after the particle worker's next tick and an upload | drawn by the renderer's next frame |
| Stamp textures: a CPU copy of every atlas frame | the atlas, any frame |
| Save format 11, straight-alpha tiles | 12, premultiplied tiles read back from the GPU |
| Decals in a GPU-loss restart: kept | lost |

**Open for the owner** (answered 2026-12-15):

1. The cap's default (128 MB) and the farthest-first rule. **The owner: "ok".**
2. Decals lost on a lost context. **The owner: "ok, se pierden"** (they are lost).
3. The picture: lighter soft edges and the atlas's filtering. Today's darker edge can be kept by outputting f × a² for normal (one line), but it is not right. **The owner** saw a pale border round the blood stains in the captures and asked why both sides have it: it is `demos/img/blood.png`'s own white matte (its soft edge is white at low alpha), which both paths draw texel for texel; the capture scene's random tints and multiply stamps make it show. Cleaning the PNG (and re-baking the atlases that hold it) is asked of the owner, not done.

## What goes

- **The CPU landing replica:** `src/workers/gpuDecalStamps.js`, `src/workers/waitingStamps.js`, `src/util/gpuParticleLanding.js`, and their tests.
- **The stamp kernel:** `src/workers/decalStampClient.js`, `wasm/decalStamp.c`, `wasm/decalPremultiply.c`, their entries in `wasm/modules.json` and their built modules, `src/render/decalPremultiplyClient.js`.
- **The tile memory:**
  - `src/util/decalMemory.js`;
  - the decal regions of `src/util/wasmMemoryMap.js`;
  - `src/util/decalTileRects.js`;
  - the tiles' buffer, dirty flags and rectangles in `sceneSharedBuffers.js`.
- **The texture copies:**
  - `decalTexturesFrom`, `decalTextureBuffers`, `decalTexturesOfPages` and `decalTexturesOfImages` (`atlasFrames.js`);
  - the `decals` step of `atlasBuild.js`, `atlasPackJob.js`, `bakedAtlas.js` and `atlasWorker.js`;
  - `scene.decalTextureData`;
  - the decal texture sizes sent to the workers.
- **In `Decal` and the workers:**
  - `getColor`, `bindStampApply` and `bindAtlas`;
  - the particle worker's `stampParticleToTile`, `flushDecalStamps` and its decal-texture warnings;
  - the atlas binding in `abstractWorker.js`. Every worker keeps the ring.
- **The hold:** `GPU_STAMP_HOLD_FRAMES` and the shaders' branch.
- **In `decalTiles.js`:** the premultiply, the uploads and the array-texture chunks. Also `createDecalArrayTexture`, `writeRgba8Layers` and `writeRgba8Rect` in `pinGpuTexture.js`, if nothing else uses them.
- **Keys and stats:** `renderer.maxDecalTileUploadsPerFrame` and the four stats above.
- **Their tests:**
  - `tests/reference/decalStamp.mjs`, `decalStampWired.test.js`, `decalStampWasmMicrobench.mjs`, `decalDirtyProbe.mjs`;
  - the `getColor` cases of `decalFacade.test.js`.

**What stays:**
- `Decal.stamp` and its ring;
- `Layer.decals` and its place in the floor;
- `particle.decals`, `decalsTileSize` and `decalsResolution`;
- `stayOnTheFloor` and the other floor effects;
- the deflate of saved tiles;
- the demo tests that stub `Decal.stamp`.

## What the particle worker keeps

- the bullets' tick in C (rays, impacts, `onGotShot`);
- navigation: flowfields and paths;
- cell sleeping.

DX-GPUDECO (merged 2026-12-14, c784fe85) already took the decorations to the GPU. In LPC Blast mega that is what is left of its 3.6 ms after the stamp's 1.3 ms and the landings' 0.2 ms (R-2721). The particle worker stays (the owner, 2026-12-14): with its decal and decoration work gone it keeps the bullets and navigation, and takes logic0's entity-list work (E-657).

## Steps

Each step is its own commit on a branch, with the suites (`npm run test:node`, `npm run test:demos`).
- Step 1 may merge alone.
- Steps 2 to 6 merge together after step 7, because between them neither path is whole.

Every GPU number names the GPU, the backend, the canvas and the channel: the installed Chrome draws on the GTX 1650, Playwright's Chromium on the Radeon.

0. **Premise on main, `tests/bench/` only.**
   - **Today's owners, on both GPUs and both backends, in motion:**
     - Scenes: decalStampStressScene, decalBlitStressScene, landingDecalsScene (`?drops=200000`, and `?together=1`), LPC Blast mega, and Predator's fight at crowd 2.5.
     - CPU: the particle and Pixi workers' STEP_MS and their decal shares.
     - GPU: tile draws and uploads from `glFrameRecorder.mjs --gpu-draws` and `webgpuFrameRecorder.mjs --gpu-draws`, and the upload ms/s from `gpuProcessTrace.mjs`, with the GTX's clock read.
     - Memory: the decal memory's bytes and the chunks'.
   - **The design's own counts on today's rings,** a probe in `hypothesisProbes.mjs`, in LPC Blast mega, landingDecalsScene and Predator:
     - live STAY particles a frame (the candidates);
     - landings a frame;
     - STAY calls a frame;
     - the tiles their boxes would take, and the most in one frame.
   - **The landing draw alone,** in `gpuPassBench.mjs`: N candidates × 4 quadrants, one texel read, 1 % passing. This gives ns a candidate on both GPUs. Multiplied by the counts it gives the pass's expected ms. The gate: under 0.5 ms of GPU on the GTX in mega, and under today's uploads there. If it misses, the first-landing bound (design 6) joins step 3.
   - **From fable/f6, run on main for R-2819's table as the baseline:** `stampHoldProbe.mjs` (ff261c8c, d4f23a4d; not the watermark, 50b3ede1) and landingDecalsScene's `?particleHz=` (869aaadb).
   - A record in the register.
1. **The pages and the tile draw.**
   - **What is built:** `decalPages.js` in `src/render/pixi/`: the pages, the slot allocator and its margin, the page table (array and R32UI texture), and the tile draw per page.
   - **What feeds it for now:** today's CPU tiles, each upload written into its slot in place of a layer. That is the only code meant to go (in step 4).
   - **Tests:**
     - growth 2/4/8/16;
     - the 2 048-texel limit;
     - a call's tiles kept on one page;
     - the margin after a burst;
     - the page table's words;
     - pages released with the scene, as `boundTargetRelease.test.js` does for targets.
   - **Proof:** `compareCaptures.mjs --vs main` gives 0 px on decalCaptureScene and landingDecalsScene, WebGL and WebGPU, `--targets all`.
   - **Measure:** tile draws by `--gpu-draws` in Predator and LPC Blast mega, 4 turns a side on both GPUs. They must be no worse than E-552's chunks. Pixi's ABAB is a guard (no worker 3 % worse).
2. **The stamp pass, for every stamp.**
   - **What is built:**
     - the stamp shaders, GLSL and WGSL, with the atlas lookup shared with the particle shader, tint, alpha, scale, rotation, both blend modes premultiplied, and the slot clip;
     - Pixi draining the ring into per-page instances;
     - tiles given slots from the stamps' boxes.
   - **The particle worker stops stamping.** Its landings, still worked out by `gpuDecalStamps.js` with the hold, are written as ring records for this one step. On the branch, the ring's capacity is raised if mega fills it.
   - **Proof:**
     - Node tests of a stamp's tiles and instances: turned, mirrored, across 1, 2 and 4 tiles, at a page's edge.
     - A heap test of the drain, as E-286's: no allocation per stamp.
     - `heapSampleWorkers.mjs` on Pixi in decalStampStressScene: no garbage a frame.
     - The picture, both backends, on decalCaptureScene: `compareCaptures.mjs --save` against main, then `captureLumaDiff.mjs`. Only soft-edge pixels may move, only brighter, and hard pixels stay within one level. WebGL against WebGPU at tolerance 2.
   - **Measure:** decalStampStressScene and decalBlitStressScene, ABAB `--early`. The particle worker's stamp leaving is a big plain change, and each scene's load knob is raised until its baseline is 6 ms or more.
     - CPU: the longest worker is named before the run, since work moves from the particle worker to Pixi and the GPU. Pixi's drain and instances are read against its old premultiply and upload.
     - GPU: stamp passes plus tile draws against uploads plus tile draws, on both GPUs and both backends; `gpuProcessTrace` shows the uploads gone.
3. **Landings on the GPU.**
   - **What is built:**
     - the landing table, the landing pass, the stamp lists and their windows;
     - the colour passes' hide;
     - the hold and `GPU_STAMP_HOLD_FRAMES` gone;
     - END = last flight + 1;
     - decals off meaning despawn.
   - `gpuDecalStamps.js` and `waitingStamps.js` stop running.
   - **Proof:**
     - **The landing main as JS** (`tests/helpers/gpuParticleShaderRun.mjs`, which runs the shader text itself) over random recipes: bounces, gravity up, thrown down, lives that end in the air. Its L, x and y are checked against `gpuParticleEval.mjs`'s landing, to the same frame. The colour main's hide is checked against the window.
     - **stampHoldProbe on the new path:**
       - What it runs: the renderer's real lists and uniforms in Node, with the landing texel from the landing main through the helper.
       - The blink test: a frame after the landing that shows neither the particle nor its stain.
       - The cases, all of R-2819's: 200 000 and 400 000 drops at 60/60 and at 30/30 Hz, the particle worker at 20 and at 7.5 Hz, and 500 000 at 30/30.
       - The bar: 0 blinks in every case, and the particle drawn over its stain for exactly one frame.
       - **As built:** the proof is a Node test instead (`gpuParticleLandings.test.js`, "each landing is stamped in one
         frame"): the real batch and landings over a ring that emit fills, the shaders' mains as JS, at 60 and 20 Hz with
         bursts at 7.5 Hz, every landing checked frame by frame. The drop counts of R-2819's cases measured the old
         path's upload budget, which is gone: the windows tile time whatever the count. stampHoldProbe and
         stampHoldTable measured the old path only (they load its stamp and upload code) and went with it.
     - **Films:**
       - Scenes: landingDecalsScene (`drops=200000`, `together=1`, `bounces=2`) and LPC Blast mega.
       - Tools: `filmScene.mjs --keep-frames` and `filmJumps.mjs` count spots that show, go and show again. There must be none.
       - Where: on the GTX and the Radeon, WebGL and WebGPU, old against new for the owner.
   - **Measure:**
     - **LPC Blast mega, owner pair, `--early`,** with `crowd` raised until the particle worker's baseline is 6 ms or more (up to 500):
       - the particle worker's STEP_MS should fall by about its stamp and landing shares;
       - Pixi is read beside it;
       - the GPU's landing and stamp passes are read against step 0's uploads (`--gpu-draws`, both GPUs and backends);
       - DECAL_LANDING_CANDIDATES and DECAL_TILES_DRAWN are read against step 0's counts.
     - **Predator, ABAB as a guard:** no worker 3 % worse.
4. **The deletions and the API.**
   - *What goes*, as listed above.
   - The `Decal` class, `types/weed.d.ts` and `NEXT_RELEASE.md`.
   - The guide: `docs/guide/PARTICLES.md` (its decal sections), `SAVE_GAME.md`, `MEMORY_STRUCTURE.md` §9 and `WORKERS_ARCHITECTURE.md`.
   - **Measure:** load time in LPC Blast and Predator (the scene's load marks). The decal memory and the atlas's `decals` step leave the load.
5. **Saves and loads.**
   - **What is built:** the readback, format 12, the upload on load, and the GPU-loss save without decals.
   - **Proof:**
     - `tests/bench/chrome/decalSnapshotParity.mjs` on the new path: save, load into a new scene, then 0 px in `compareCaptures`.
     - `saveGame.test.js`: format 12 and empty tiles dropped.
     - A GPU-loss restart test: decals null, and the restart runs.
   - **Measure:** in Predator after a fight, both backends:
     - save and load times (the `save decals` mark);
     - the readback's ms;
     - no frame of 16 ms or more from it, by the frame totals.
6. **The cap.**
   - **What is built:** `particle.decalsMaxMegabytes`, the farthest-out-of-view choice, and the warning.
   - **Tests of the choice:** a tile in view, a tile under a live box, the farthest.
   - **Proof:** Predator with the cap at 8 MB, walking the map. No error; the stains left far behind are recycled; filmed.
7. **Measures and the merge.**
   - **Tests:** the suites.
   - **Every owner again, as in step 0:** both GPUs and both backends, in motion.
   - **Pictures and films:** `compareCaptures` at 0 px on scenes without decals; films old against new for the owner (the landing drops, LPC Blast mega, Predator's fight by day and by night).
   - **Garbage:** heap sampling in LPC Blast mega.
   - **Records:** a DEVLOG entry, and register records: DX-GPUDECALS; R-2699 and R-2721 superseded; N-667 closed.

**Judged by:**

- **No decal work on the CPU.**
  - The particle worker has no stamp and no landing bookkeeping.
  - No decal tile memory and no texture copies exist on the CPU; Predator frees its 52 MB.
- **LPC Blast mega.**
  - The particle worker falls by about its decal share (about 1.5 ms in R-2721).
  - The GPU's decal work (landings, stamps, tile draws) costs no more than today's uploads plus tile draws, on the GTX 1650 and the Radeon, on both backends.
- **The stress scenes.** The particle worker loses `stamp_tiles`, and Pixi plus the GPU cost no more than today's premultiply, upload and draw.
- **Predator.** No worker 3 % worse, and the GPU no worse.
- **No blink.** stampHoldProbe gives 0 in every case, and the films show no spot that comes back.
- **Pictures.** Only the stated change (lighter soft edges) on decal scenes; 0 px elsewhere. Saves come back at 0 px.
- **Garbage.** None per stamp or per frame.

**Size:** about 6 to 9 hours of agent work, plus 2 to 3 hours of sittings and films.
- Step 3 is the largest, at 2 to 3 hours.
- Step 2 takes 1.5 to 2 hours.
- Steps 1 and 5 take about an hour each.
- Steps 0, 4 and 6 take half an hour to an hour each.

## Risks

- **The candidates' vertex cost.** Today the vertex stage costs a particle a few ns whether it shows or not (`gpuParticleCalls.js`). The landing draw runs k² quadrants for every live STAY particle with a tile on the page. Step 0 gates it.
  - The levers, in order: the first-landing bound; a landing box without the height drawn upward (landings are at z = 0), so fewer pages and tiles; k from the call's largest stamp.
- **Integer targets in Pixi.** Pixi's target code may clear and blend as if every colour were a float. The landing pass draws with clear off and blend off. If Pixi cannot hold an RGBA32UI attachment, the table is made and bound with direct GL and WebGPU calls, as `pinGpuTexture.js` does for the tiles today. This is checked first in step 3, together with Pixi's `point-list` topology on both backends.
- **f32 time.** Both passes compare the same f32 numbers, so the windows tile the line exactly at any epoch. A ring whose epoch never moves loses precision over hours, as the colour pass already does. The particle and its stain lose the same bits, so nothing falls between windows. A film of an hour-long run checks it.
- **Tiles a call's box takes that nothing lands on.** They cost memory and draws. Step 3 counts them; past a quarter of the tiles in LPC Blast, the landing box above comes in.
- **A burst over many pages.** Each page costs a pass. The allocator keeps a call on one page, and `DECAL_PAGES_STAMPED` shows how often that fails.
- **A save during a lost context.** The save carries decals null and warns, as a GPU-loss save does.
- **The look.** The owner may prefer today's darker edges (one line, see *Open for the owner*).
- **fable/f6's probe was written against main of that day.** Its follow-the-drop core carries over; its upload and kernel parts are replaced by the landing texel and the lists.

## Order

No plan in progress holds these files. DX-GPUBULLETS (bullets as GPU particles) is done and edited the same particle shaders, `gpuParticleLayout.js` and `gpuParticleBatch.js`. E-203 (world decorations drawn from a GPU copy) and E-650 (decorations that change while the game runs) touch the particle worker's decorations, not its decals.

- **Before step 0:** read main's head (the particle shaders, `gpuParticleBatch.js`, `gpuParticleCalls.js`, `decalTiles.js`, `pixiWorker.js`'s frame) and fit steps 1 to 3 to it.
- **fable/f6** stays unmerged. Its probe and landingDecalsScene's `?particleHz=` come over in step 0, and the watermark does not.

## Build (started 2026-12-14, the owner's word: "hace el plan DX-GPUDECALS", agents in parallel)

Branch `dx-gpudecals` in the main folder. Steps 1 to 6 are built at once by five agents, each in its own worktree and
on its own files, and merge together; so step 1's feed from the CPU tiles and step 2's landings as ring records (both
only there to keep each step whole alone) are not built. Step 0 keeps the tools and the gate (the landing draw's ns a
candidate, which decides the first-landing bound); today's owners are measured in the final pass, main against the
branch, both sides from worktrees.

| Agent | Writes (nobody else touches these) |
|---|---|
| PAGES (steps 1, 2, 6, readback) | `src/render/pixi/decalPages.js`, `src/render/pixi/decalStamps.js` (new); `src/render/pixi/decalTiles.js` (deleted); `src/shaders/decalTile.*`, `src/shaders/decalStamp.*` (new); `src/render/engineShaderFiles.js`; `src/render/webgpu/pinGpuTexture.js`; their tests |
| LANDINGS (step 3) | `src/shaders/gpuParticle.*`, `src/render/gpuParticleBatch.js`, `src/render/gpuParticleCalls.js`, `src/render/gpuParticleDepth.js`, `src/render/gpuParticleLights.js`, `src/render/gpuParticleLandings.js` (new), `src/util/gpuParticleLayout.js`, `src/core/gpuCallRow.js`, `src/util/gpuParticleRecord.js`, `src/render/pixi/particleLayers.js`, `tests/helpers/gpuParticleShaderRun.mjs`; their tests |
| DELETE (step 4) | everything in *What goes* but `decal.js` and `decalTiles.js`; `particleWorker.js`, `abstractWorker.js`, `sceneSharedBuffers.js`, `wasmMemoryMap.js`, `wasm/`, the atlas files, `configDefaults.js`, the stats' keys, `types/weed.d.ts`, the guide, `NEXT_RELEASE.md`, the bench tools that read the stats |
| SAVES (step 5) | `src/core/decal.js`, `src/core/save/*`, `src/core/gameEngine.js`, `src/render/pixi/decalSaveMessages.js` (new), `tests/bench/chrome/decalSnapshotParity.mjs`; their tests |
| TOOLS (step 0) | `tests/bench/stampHoldProbe.mjs`, `tests/bench/stressScenes/landingDecalsScene.js`, `tests/bench/hypothesisProbes.mjs`, `tests/bench/gpuPassBench.mjs` |
| me | `src/workers/pixiWorker.js` (init, frame order, stats, messages), the merges, the suites, the sittings |

**The contract between them.**

- **Pixi's init** gets `data.decals = { enabled, tileSize, tilePixelSize, resolution, tilesX, tilesY, totalTiles,
  maxMegabytes }` and the stamp ring in `data.buffers.decalStampRing` (AbstractWorker binds it, as in every worker).
- **A page** (`DecalPages.pages[p]`): square, `slotsPerSide` 2, 4, 8, 16, … with `slotsPerSide × tilePx ≤ 2048`, then
  more of the largest. Slot `s` sits at column `s % slotsPerSide`, row `s / slotsPerSide`, `tilePx` texels a side. A
  page has `renderTexture` (drawn into and sampled) and `stampRoot`, a Container rendered into it, clear off, on each
  frame the page is marked. Its children, in order: the landings' mesh (LANDINGS), then the ring's stamps' mesh (PAGES).
  `pages.onPageCreated(fn)` lets each add its mesh to a new page.
- **The page table:** `pages.tileWord`, a Uint32Array of `tilesX × tilesY` (`tx + ty × tilesX`) holding
  `page << 16 | slot + 1`, 0 for none; mirrored to `pages.pageTableSource`, an R32UI texture of the same size, its words
  sent by `pages.flush()`.
- **Claims:** `pages.claimTile(tileIndex, hintPage) → word` (0: dropped at the cap); `pages.claimBox(boxes, b,
  hintPage, pin) → page`, the box `boxes`' four numbers from `b` (min x, min y, max x, max y) in world px, with `pin`
  adding one to the pin count of every tile in the box, which the cap never recycles; `pages.releaseBox(boxes, b)` takes
  the pin off. (Built with four doubles; they boxed a heap number each per call, so the box is read where it lies.) `pages.mark(p)` asks for page p's
  stamp render this frame.
- **Page space in the shaders:** a stamp's or a landing's vertex outputs `uProjectionMatrix * uWorldTransformMatrix *
  uTransformMatrix * vec3(pagePos, 1.0)`, `pagePos` in the page's texels, so Pixi's render-target projection does the
  flip on both backends. Each page's draws get `uPage = vec4(page index, slotsPerSide, tilePx, page size in texels)`.
- **The stamp fragment** (PAGES writes it, LANDINGS uses it as is): `decalStamp.frag.glsl` and `decalStampFrag.wgsl`
  (a struct `DecalStampOut` and the entry `mainStampFrag`, no bindings: the text it is joined to declares `uTexture`
  and `uSampler` at `@group(2) @binding(0/1)`, the atlas as GPU particles bind it). Its inputs:
  location 0 `uv` (the atlas uv, vec2); 1 `page` (the atlas layer, flat); 2 `color` (tint rgb, alpha); 3 `mode` (0
  normal, 1 multiply, flat); 4 `pagePos` (vec2, page texels); 5 `slot` (x0, y0, x1, y1 in page texels, flat). GLSL
  names: `vUv`, `vPage`, `vColor`, `vMode`, `vPagePos`, `vSlot`. It discards outside the slot and writes premultiplied:
  normal `(t.rgb × tint × a, a)` with `a = t.a × alpha`, multiply `(0, 0, 0, e)`, e as `decalStamp.c` computes it.
  Blend ONE, ONE_MINUS_SRC_ALPHA.
- **The frame in Pixi** (mine): `particleLayers.update()`, then `decalStamps.drain()`, `decalLandings.update(clock)`
  (fresh STAY calls read, their boxes claimed, the landing table pass), `decalPages.flush()`,
  `decalPages.renderStamps()`; the tile draw's cull with the camera; `decalPages.afterPresent()` after the present.
- **Saves:** the page posts `{ type: 'decalReadback', id }` and gets `{ type: 'decalReadbackDone', id, indices:
  Uint32Array, bytes: ArrayBuffer }` (premultiplied RGBA8 tiles back to back, empty ones left out); a load posts
  `{ type: 'decalUpload', id, indices, bytes }` and gets `{ type: 'decalUploadDone', id, restored }`.
  `decalSaveMessages.js` answers both with `pages.readTiles()` and `pages.writeTiles(indices, bytes)`.
- **Stats** (DELETE adds the keys): each module keeps its counts in number fields; Pixi copies them a frame.

### Critical Files for Implementation

- src/render/pixi/decalTiles.js (replaced by the pages, allocator, page table and tile draw)
- src/shaders/gpuParticle.vert.glsl and src/shaders/gpuParticle.wgsl (landing main, landing stamp, colour hide, hold removed)
- src/render/gpuParticleBatch.js (landing table binding, landing and stamp programs, prevNow/now uniforms)
- src/core/decal.js (ring drained by Pixi, getColor and binds gone, snapshot through readback)
- src/workers/pixiWorker.js (frame order, `_initDecals`, stats, readback messages)