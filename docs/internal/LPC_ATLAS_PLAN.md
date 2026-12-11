# Characters, the big atlas and its packing

Started and finished 2026-12-10 (E-606 left parked). The status of each step is its row in the register
([`hypotheses.json`](./hypotheses.json)); this file says why, how, and what decided each one.

## Why

The LPC Crowd demo (47 `.lpc` characters, 56 368 rectangles, 93 actions each) shows four costs:

| Cost | On 2026-12-10 |
| --- | --- |
| A scene with a baked atlas downloads the loose files too | about 100 MB (`.lpc` 54, JSON 28, PNG 18.5) |
| The piece animation tables repeat in every character, and every worker gets its own clone | about 37 MB a thread |
| Navigation to the first draw (Chrome, GTX 1650, localhost, medians) | baked 7.6 s; packed at load 87 s with the old packer, 10.7 s with N-539's |
| Every character keeps its own normal maps, however alike | 16.05 Mtexels; only identical ones share |

What the 47 have in common was counted the same day: 656 422 layers hold 1 023 distinct placements (x, y, rotation, scale,
alpha); the timings, events and step tables are equal in all of them; the only difference in the clips is the ground row
of the two bodies (24 male, 23 female).

## Decided by the owner

- A scene loads the baked atlas or the loose files, never both.
- LPC Crowd is baked by default; `?baked=0` stays to measure the pack.
- The `.lpc` stays complete and generic: anybody's game can use one by itself.
- A bake is a picture and a binary file read straight into typed arrays. Nothing is stored twice, in the bake or in memory.
- Nothing old is supported: a bake of another version does not load and says how to bake again.
- Normal maps that are alike enough are kept once.

## API

- `assets.bigAtlas` is `{ data: '….bin', image: '….webp' }` (it was `{ json, png, maps? }`). Two URLs, so both downloads start
  at once; the binary names the pages past the first and the maps page.
- With `bigAtlas`, the `textures`, `spritesheets`, `LpcCharacters` and `AdobeAnimateAnimations` declared beside it are the
  bake's sources: nothing of them is fetched. The binary holds a hash of that declaration, and a scene whose declaration
  changed since warns.
- `assets.shareNormalsWithinDegrees` (E-603): 0 shares identical maps only.
- Out of the types: `pieceInnerZ` (nobody read it), `pieceRotation` (its cosine and sine are what is read), and the other
  per-layer arrays, which become a layer's two indexes.

## Steps

### 0. The packer (N-539, first half)

Done: free rectangles are found by size and by place. 102.2 s to 1.0 s in Node, 78.2 s to 0.61 s in Chrome, byte-identical.

### 1. Piece tables without repeats (E-601)

`src/core/pieceTables.js`, run when the characters are compiled, so a packed scene gets it as a baked one does. One placement
table for the scene, one piece table (texture, anchor) a character, two indexes a layer, and equal arrays (timings, events,
LUT, steps) are the same array. All in one SharedArrayBuffer: a worker gets a reference.

The GPU's clip table keeps its layout and its reads a vertex; equal layer runs and equal side rows are written once. One more
indirection there (E-606, parked) would save about 8 MB of video memory and cost one to three more reads a vertex.

Decided by: a test that reads every clip, step and layer from both forms and finds the same values; exact captures of
`adobePieceCaptureScene`, `lpcCrowdScene` and `lpcDeathScene` against the commit before.

### 2. The bake as a picture and a binary (N-566, N-567, E-602)

- A CPU profile of the baked load first, a thread each: 3.6 s of its 7.6 pass between the last asset and the workers' start.
- `src/core/atlas/atlasFile.js`, on the model of `staticFlowfieldFile.js`: magic, version, aligned sections, gzip inside. A column
  a frame field, the names in one text block, step 1's tables with their texture ids resolved, and a small JSON head for what has
  no fixed length (sheets' animations, direction tables, footprints, lathe profiles, parts).
- The pictures as lossless WebP (half of the PNG; every pixel that shows is the same); a page past 16 383 px a side as PNG. The maps page is
  data: it never passes a premultiplying canvas.
- The page, `SpriteSheetRegistry` and the renderer read the columns; a character's pieces no longer travel as objects by name,
  and their names are looked up on first use (E-602).
- The bake scripts write it, the three demos are baked again, and LPC Crowd stops fetching its `.lpc` files.
- The atlas cache keeps the same binary and takes `.lpc` and Adobe files, keyed by their bytes (N-539, second half).

Decided by: packed and baked atlases equal column by column; pictures equal pixel by pixel; baked and packed captures of the three
demos; a test that a baked scene asks for no loose file.

### 3. Normal maps shared within a tolerance (E-603)

An `.lpc`'s frames say which part they draw and where its origin is; parts of the same name are compared, aligned by it.
In `paintMapsPage`, before the windows are placed: a part takes another's map when the mean angle between their normals is
within the limit, and the texels that map lacks are filled with the part's own normals, so no edge is left unlit. When the
filling costs more than a window of its own, it gets one. Sheets that say no part share identical maps only, as today.

Simulated on the 47 (same body, same part): 15 degrees keep 17 % of the texels, 7.4 degrees mean error.

Decided by: the owner, on captures of the lit crowd at exact, 10, 15 and 20 degrees, still and moving: 15.

### 4. The packer and the pixel loops in C (E-604, E-605)

`wasm/atlasPack.c` with the lists the JavaScript has now; SIMD kernels for trimming, hashing and comparing where the atlas
worker's profile says they pay, the copy into wasm memory counted. The worker makes an instance of `engine.wasm` (the page
sends it compiled) with its own memory. Parity with the JavaScript, which moves to `tests/reference/`.

The packer's ceiling is the 0.6 s the pack takes now; a kernel that does not win with its copies does not stay.

### 5. A review of it all (the owner, 10 December: dead code, two ways of one thing, repeated code, garbage)

- The builder described the atlas by name (65 304 frames, several passes over them) and then turned that into the columns.
  `packedTables.js` writes the columns from the packer's own frames and animations (`packedFrame.js`); `atlasBuild.js` went from
  1 190 lines to 146, with the files read in `sourceFrames.js` and the placing in `atlasPlacement.js`.
- The `.bin` (version 2) no longer carries every animation's full name, which nobody read: the crowd's went from 3.93 to 3.47 MB.
- A name asked for while playing (`getTextureId`, the decals) is looked up once; it made strings a call.
- Gone: the twin page's 2D canvas, the draw list for a renderer that never came, the sorting of frames by the start of their
  names, a second way to pack an atlas (`SpriteSheetRegistry.createBigAtlas`) and to ask a frame's size.

Decided by: 24 packed test scenes and the three bakes, told by name (frames, animations, order), their pixels, maps and decals:
all as before. The whole cold pack (`atlasBuildProbe.mjs`, four runs a side) got faster with it: the crowd 3 912 to 3 127 ms,
Little City 1 553 to 1 427, Buenos Aires 925 to 860.

### 6. Anybody bakes, and a smaller picture (DX-BAKEUI; the owner, 10 December: no new dependency)

- `npm run bake:atlas` is not in the npm package and needs Playwright: a game made with `npm i @weed.js/engine` could not bake, and
  version 2 of the file asks it to. The bake is the engine's now (`src/core/atlas/atlasBake.js`): the debug UI's Scene tab
  writes it to a folder, and the script is the same code from the command line. The production bundles do not carry it.
- The browser's WebP encoder takes a fixed, quick effort. The same format with all of it (ffmpeg's, which is Google's libwebp):
  LPC Crowd's picture 8.07 to 4.48 MB, Predator's 1.31 to 0.85, Little City's 9.02 to 9.95, so that one keeps the browser's. The
  texels Chrome decodes are the same bytes, and faster: 345 to 237 ms, and 47 to 36. `--ffmpeg` does it in the script; the engine
  asks nobody for it. Left out: `sharp` (20 MB of binaries a platform) and libwebp built to wasm, both the same encoder.

Decided by: the three demos baked with the button, equal byte for byte to the script's; a scene with maps and an `.lpc` baked from
the debug bundle and loaded back, the same frames and maps, with no loose file asked for.

## Results

`loadWaterfall.mjs`, three runs a side, medians to the first draw, installed Chrome on the GTX 1650, served from the same
machine; before is main at 984b56cb (N-539's packer already in), after is `opt/lpc-atlas`: the crowd's times at 0a384eb3 (with
the review), the rest at 631d1eb1.

| Scene | Before | After |
| --- | --- | --- |
| LPC Crowd, baked: downloaded | 96.5 MB, 49 files | 7.8 MB, 2 files (11.4 before step 6) |
| LPC Crowd, baked: first visit / second | 8.06 / 7.76 s | 2.13 / 2.11 s |
| LPC Crowd, `?baked=0`: first visit / second | 10.83 / 10.65 s | 5.46 / 2.46 s |
| LPC Crowd, baked: the page's process / the GPU's (one run) | 2 877 / 794 MB | 2 203 / 878 MB |
| LPC Crowd, `?baked=0`: the page's process / the GPU's (one run) | 2 894 / 875 MB | 2 190 / 875 MB |
| The 47 characters' normal maps, lit | 62.9 MB | 6.8 MB at 15 degrees |
| Predator, baked: first visit / second | 1.88 / 1.82 s | 1.92 / 1.88 s |
| Little City, baked: first visit / second | 2.34 / 2.22 s | 1.90 / 1.89 s |

The baked crowd was 7.6 s from navigation in the morning's table and 87 s packed, with the packer of that day.

Playing, the same two commits (ABAB, each worker's `STEP_MS - WAIT_MS`, medians, 60 fps on both sides; every worker is under the
6 ms a claim of speed asks for, so this says that no frame got dearer):

| Scene | Pre-render | Logic | Renderer | Spatial | Particles |
| --- | --- | --- | --- | --- | --- |
| LPC Crowd, 4 pairs | 2.73 → 2.15 ms (4 of 4) | 0.82 → 0.67 ms (4 of 4) | 0.77 → 0.82 ms | | |
| Predator, 8 pairs | 1.74 → 1.67 ms | 0.74 → 0.74 ms | 1.01 → 0.96 ms | 2.91 → 2.91 ms | 0.37 → 0.37 ms |

Predator's physics, which this work does not touch, read 1.20 → 1.24 ms.
