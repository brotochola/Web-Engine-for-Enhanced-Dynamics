# DX-ONEPATH — clean up multiple paths and multiple ways to do the same thing, review each

Filed 2026-11-30 at the owner's request. Nothing reviewed or measured yet: this note holds what was known when it was
filed, from the DX-GPUANIM work, so the review starts from it. Each path below gets reviewed on its own: who uses it,
whether it is still faster anywhere, what deleting it takes. Removing a config key or value is an API change: the
owner's OK before the merge.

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

- Pre-render keeps a JS persist path (`_type0PersistHit`, `_writeType0PosesOnly`) beside the kernel's
  (`persist_frame`); the tests compare them.
- Sun and lamp frames: the kernel's `keyed_sun_frame` and a JS path (`applySunFramesFor`, `applyLampFramesInto`) that
  rewrites the frames it leaves.
- `tests/reference/preRenderEmitJs.mjs`: a JS reference of the emit kept in step with the kernel (a test oracle, may
  be worth keeping).
- Adobe Animate's `AdobeAsset` directory and `preRender.adobeTablesMB`: DX-GPUANIM phase 5 replaces them with clip
  tables if nothing else needs them.
- WebGL and WebGPU sides of every GPU path: necessary, not a double.

## A first proposal (to review, not decided)

1. Measure keyed frames as the default on the scoreboard scenes (`npm run bench:scoreboard`), still-camera and small
   scenes first. If none is 3 % or more worse, keyed becomes the only sprite path.
2. Delete the pre-render pack (`packGpuSprites`), indexed frames without keys, the plain pack, and the slower of the
   keyed pose forms.
3. Shrink split frames to the least fallback, or remove them by fixing why keyed frames fall back (the 30 s pause, the
   declined frames, custom layers and render targets).
4. Then the other doubles, one by one.

A cheap first step: an inventory (which scenes and options use each path, who falls back to split and why, the lines
each deletion removes), read by a Sonnet agent.
