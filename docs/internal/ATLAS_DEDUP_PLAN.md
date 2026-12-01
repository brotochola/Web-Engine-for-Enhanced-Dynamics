# DX-ATLASDEDUP — identical pictures packed once in the bigAtlas

Filed 2026-11-30 at the owner's request; nothing built or measured yet. When a scene loads several spritesheets (or
images) that hold the same drawings, the packer (`src/core/atlas/atlasBuild.js`, `buildBigAtlas`) places each copy in
the atlas. It should notice identical pictures, pack one and point every frame that shows it at that one rectangle.

## What it changes, and what it does not

- **Changes:** where a frame's `frame` rectangle points. Two frames with the same pixels get the same rectangle; the
  atlas gets smaller (fewer texels to draw at load, to upload and to keep in GPU memory, and fewer scenes that need a
  second page or a raised `maxAtlasWidth/Height`).
- **Does not change:** frame names, their order, spritesheet ids, animation indices, texture-table slots. Each frame
  keeps its own json entry: its trim offset (`spriteSourceSize`), `sourceSize`, pivot, base, footprint, maps window,
  unshaded mark. So nothing after the packer needs to know (the json already allows two frames on one rectangle), and
  saves and hot reload keep their ids.
- **Exact only:** same width, height and RGBA, byte for byte. No near-duplicates (lossy), no rotations.

## How

1. **What counts as the same picture.** The texels the frame would put in the atlas: its trimmed rectangle (the whole
   frame when trimming is off), w × h, RGBA. Texels with alpha 0 count as 0 whatever their colour (the renderer
   premultiplies on upload, so their colour never draws); a sheet exported with stray colour under transparent texels
   still matches.
2. **Pixels already in hand.** With `trimImages` (the default) the sheet path reads each sheet's pixels once
   (`sheetPixels`) and individual images are scanned by `getTrimBounds`: hash those, no extra readback. With trimming
   off, read each sheet once the same way (one `getImageData` a sheet, not a frame: the per-frame readback cost the
   Buenos Aires demo 0.6 s for 4 386 frames).
3. **Hash, then confirm.** A 32-bit hash of each frame's texels (FNV-1a or Murmur3 over a `Uint32Array` view, row by
   row) into a `Map` keyed by `w × h + hash`. On a hit, compare the bytes exactly: a collision never merges two
   different pictures. Cheap shortcut first: the same image URL and the same source rectangle are the same pixels
   without hashing (a sheet declared twice, two jsons over one png).
4. **Pack the first, alias the rest.** Before the packer loop, each group keeps its first frame (declaration order) as
   the one packed; the others are marked `aliasOf` and skipped by `packer.insert`. After packing, each alias copies
   its canonical's rectangle into its own json entry. `atlasComposeList` emits no draw for an alias (the GPU compose
   path draws the same list), so each picture is drawn once.
5. **Twin page (maps).** The colour rectangle and the maps window are separate fields (E-496 already shares maps
   windows for sheets naming the same map files), so sharing colour leaves the twin page as it is. Check, in the
   renderer and pre-render, that nothing keys on a colour rectangle being unique to one frame (texture table, decal
   textures, opaque inner rectangles, the shadow footprint).
6. **Log and inspector.** The build log says how many frames share how many pictures and the KB saved (as trimming
   does). `bigAtlasInspector.js` shows which frames share a rectangle.
7. **No config key.** It changes no picture on screen, only where texels live, so it is always on. A key to turn it off
   would be an API change (owner's OK); propose none unless a case needs it.
8. **Cache.** The atlas cache key hashes the packing code (source build) or the bundle's inputs, so an old cached atlas
   is rebuilt by itself; no `ATLAS_CACHE_FORMAT` bump needed.

## Premise and measurement (before any code)

- **Count first.** A small script that runs over the demos' and `D:\weed-games`' asset configs and counts identical
  frames (same rule as above) and the atlas area they take. If almost no scene has duplicates, the row says so and
  waits; the owner's case (several sheets that repeat drawings, e.g. LPC layers, tile sets, recoloured or
  re-exported sheets) is the one to find a real scene for.
- **What to report.** Atlas size (w × h, pages) and texels drawn, before → after, per scene with duplicates; the cold
  build time (`loadMark` 'atlas sources' → 'atlas built', atlas cache off) on the Buenos Aires demo (4 386 frames)
  must not get worse past noise; GPU memory of the atlas texture. No `STEP_MS` change is expected (frames per draw do
  not change).
- **Pictures.** Captures of a scene with duplicates, before vs after, pixel-identical (`compareCaptures.mjs`), on
  both renderers.

## Tests

- `tests/node/startupAtlasPack.test.js` style, behavioural on `buildBigAtlas`: two sheets built in the test that share
  some frames → shared frames have one rectangle, different frames do not, the atlas is smaller; each alias keeps its
  own trim offset and `sourceSize`; a frame with the same hash but different bytes (forced collision) is not merged;
  trimming off works the same; aliases emit no compose draw; frames with maps keep their maps windows.
- A golden for a scene without duplicates: json and atlas texels bit-identical to before.

## Later, not in this row

- **Mirrored duplicates** (a walk left that is the walk right flipped): needs a flip bit per frame in the texture table
  and the shaders; its own row if the count shows many.
- **One texture-table slot per picture**: aliases keep their own slot now; sharing it would also lower the frame count
  under the texture-table cap, but touches ids and animation indices.
