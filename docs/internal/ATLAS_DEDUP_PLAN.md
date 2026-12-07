# DX-ATLASDEDUP — identical pictures packed once in the bigAtlas

Filed 2026-11-30 at the owner's request; **built 2026-12-06** (56a25739, premise R-2248, result R-2249; the result is
below the plan). When a scene loads several spritesheets (or images) that hold the same drawings, the packer
(`src/core/atlas/atlasBuild.js`, `buildBigAtlas`) placed each copy in the atlas. Now it notices identical pictures,
packs one and points every frame that shows it at that one rectangle.

## Result (2026-12-06, branch `dx/onepath-sprites`)

- **Where the repeats are** (R-2248): inside a sheet more than across sheets. An Adobe Animate sprite map lists one
  piece under many names (willian: 1 507 sprites on 511 rectangles), an LPC sheet repeats frames across its
  animations, and the `.lpc` crowd's characters carry the same weapons and parts. Other demos: none or a handful.
- **How it was built** (`src/core/atlas/atlasDedup.js`, called from buildBigAtlas): each frame's texels hashed from the
  pixels the trim reads (two multiply-rotate lanes and Murmur3's finalizer, 1.1 ns a texel); frames of one sheet that
  hash alike compared there, pixels in hand; the rest grouped before packing in declaration order
  (`markSharedPictures`: the same file's same rectangle without a compare, else a byte compare after one re-read of each
  source involved, keeping only each group's first picture). Maps must match too (height, normal and relief texels,
  and the sheets' map settings). Aliases skip the packer and the compose list; every frame keeps its json entry, in the
  order it had, so frame ids do not move. The inspector outlines a shared rectangle once and names its frames.
- **Atlas, before -> after** (one page each; `tests/bench/atlasBuildProbe.mjs`): adobeAnimate 2520x4094 -> 1854x1854
  (-66.7 %), adobePieceCapture -62.8 %, Predator's sources 4094x1161 -> 2014x2014 (-14.7 %), Predator `?light3d=1`
  -10.0 %, sunStreet -9.7 %, lpcCrowd `?variety=7` -2.7 %, `?variety=38` -3.9 %, `?variety=70` 8190x8190 both (43.2 ->
  41.6 M texels packed). Buenos Aires shares 6 of 2 563 frames and its atlas came out 9 px wider (the packer's layout).
  A scene with no repeat packs the same json and texels as before (golden test).
- **Build time**: the dedup's own work is about 1 % of a cold build where nothing repeats (lightBench 8.6 ms of hashing
  and 1 ms of grouping in a 1 000 ms build; rati 2.9 ms of 125). The rest of the before/after differences is the packer,
  whose MaxRects time moves with the layout (?variety=38's content-sized bin 35 -> 55 s with 10 % fewer rectangles;
  ?variety=70's build 182 -> 137 s).
- **Pictures**: every frame shows the same texels (`atlasBuildProbe --frame-texels`). Captures with no repeated picture
  are identical to the pixel on WebGL and WebGPU; those whose atlas changes size differ by sampling, as the base does
  when its atlas only grows one row (see Later).
- **Bakes and cache**: no format change. Old bakes load; a new bake with shared rectangles loads; an atlas-cache hit
  gives the shared atlas back (test). Tracked bakes were not rebaked (Predator's would go 4094x1161 -> 2014x2014).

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
- **The packer's time on the crowd** (found 2026-12-06): MaxRects' cost depends on the layout more than on the count
  (?variety=38 packs 10 % fewer rectangles and its second bin took 55 s instead of 35). The crowd's measurements use
  bakes, so it only costs a cold build of a big cast.
- **A sprite's pixels depend on the atlas's size** (found 2026-12-06): the base's atlas one row taller, nothing moved
  or shared, changes light3dCompare `?still=1` at 620 620 px (max 61) and adobePieceCapture `?lit=1` at 63 928 px (max
  58), WebGL and WebGPU; shifting every rectangle 4 px changes 65 365 px by at most 2. Anything that adds or removes a
  picture moves them, not only this row. Not looked into (a guess: UVs normalised by the atlas size, sampled near
  texel edges).
