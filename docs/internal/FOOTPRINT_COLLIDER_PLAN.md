# DX-FOOTCOLLIDER — the collider from the footprint a picture shows

Filed 2026-12-10 at the owner's request. A plan: nothing is built. The status of each step is its row in the register
([`hypotheses.json`](./hypotheses.json)); steps 1 and 2 share this plan's.

## Why

`isometricPrism: true` (DX-PRISM, `src/core/atlas/prismInference.js`) already reads, from an isometric picture alone, the
polygon a building stands on and its height. Renders bring the same polygon in their json (`meta.footprints`, or
`meta.light3d.footprints`: the bench's barn, the cars). Only the light uses it. A game that wants the building to stop
bodies still types its collider by hand.

Buenos Aires does not solve this: its houses' colliders are polygons the Editor de Barrios exported (`col`), not read from
the pictures. All 4 446 are one polygon of 4 to 8 vertices through `makePolygon`. 123 are slightly concave, and Box2D's hull
adds at most 2.7 % to their area.

## What there is

| Piece | Today |
| --- | --- |
| The footprint | up to 16 vertices, floor px around an anchor, y towards the camera; on the frame's entry in the bigAtlas (`frames[name].footprint`) |
| Who reads it | the Pixi worker (shadow columns) and the debug view (3D world, Solids) |
| Logic workers | get each frame's width and height only (`SpriteSheetRegistry.frameDimensions`) |
| `collider.fitToSprite()` | a box or a circle of the whole drawn frame, walls and roof included |
| One convex polygon | `makePolygon`: 3 to 8 vertices, positive winding, refuses the rest |
| Several pieces | `replacePolygons`, from the pool `physics.maxFixturePoolSize` (default 0) |
| Triangles of an outline | `triangulateSimplePolygon` (`src/render/meshTriangulate.js`): no holes, no crossings |
| Convex hull in 2D | none in `src/` (only `convexHull3D.js`) |

The inference on the Isometric Prisms demo's three pictures, their outlines taken to screen px (2026-12-10, Node):

| Picture | Vertices | Area its convex hull adds | Triangles |
| --- | --- | --- | --- |
| `barn45` | 4 | 0 % | 2 |
| `brickBuilding` | 8 | 0 % | 6 |
| `cornerHouse` | 16, concave | 13.7 % (a hull of 8 vertices) | 14 |

**What limits it.** A picture does not show the back of a building, so the inference turns the front half a turn. On
`cornerHouse` the bay that juts out in front is repeated behind. Exact pieces are worth their cost on an outline somebody
knows (a render's, one corrected by hand), less on an inferred one.

## A long house, and where its lowest point falls

The owner asked whether a house of 10 x 3 m works, whose lowest point is not in the middle of the picture. It does: the
front corner is the lowest column wherever it is, and each side is walked from there to its own end. Checked on 2026-12-10 in
Node with the inference as it is, on clean silhouettes (no eaves) drawn at 30 px a metre with walls of 3 m, for the 2:1
camera and the barn's:

| Turned | Lowest point, % of the width | Area read | Worst corner | Height read |
| --- | --- | --- | --- | --- |
| 5° to 75° (six angles) | 48 to 92 | 95 to 99 % | 0.04 to 0.16 m | 3.00 to 3.10 m |
| 2° | 87 to 90 | 84 % | 0.46 to 0.48 m | 3.23 to 3.41 m |
| 0° (the long wall to the camera) | - | no prism | - | - |
| 90° (the short wall to the camera) | 10 | 25 % | 7.5 m | 4.39 to 5.41 m |

## Front-on pictures (N-571)

The last two rows are a defect of DX-PRISM, and the light has it today. Seen front-on, the silhouette is a rectangle: the
columns that give the wall's height hold the roof's depth too, and nothing in the outline tells one from the other. At 0° the
frame gets no prism; at 90° it gets a wrong one, silently. No reading of the alpha can fix it. Proposed: when the bottom
contour is level or nearly so, infer nothing and warn, naming the frame and the way out (a footprint and a height written in
the sheet's json).

Built 2026-12-12: a side of the bottom contour (the front corner out to a floor corner) within 3° of level, or with no
columns, gives no prism (`inferPrism`'s `frontOn`, `LEVEL_DEGREES`), and the sheet warns once naming its frames. There is no
height in a sheet's json to point to yet, so the warning names what exists: draw it turned 4° or more, or a volume by hand
(`shadowCaster.setBox`, `addLevel`, `setHull`). The same house now reads 85 to 101 % of its area from 4° to 86°, and nothing
from 0° to 3° and 87° to 90°. The three demo pictures read bit for bit as before (golden in the demo's tests).

## The API

```js
this.setSpritesheet('cornerHouse');
this.setAnimation('cornerHouse');
this.collider.fitToFootprint();                  // one convex polygon
this.collider.fitToFootprint({ concave: true }); // the exact outline, in convex pieces (N-568)
```

Beside `fitToSprite`, with its static by index (`Collider.fitToFootprint(i)`). A call, never automatic. It returns false and
warns once per class when the frame has no footprint, and leaves the collider as it was.

## Step 1. The footprint reaches the logic workers

- A frame's entry in `SpriteSheetRegistry.frameDimensions` carries its footprint, the floor scale its picture was drawn with
  (`base.artFloor`, else the scene's) and, for an inferred one, the anchor it was read around (the frame's pivot, else 0.5,
  1). Only frames that have a footprint carry them.
- Wait for [`LPC_ATLAS_PLAN.md`](./LPC_ATLAS_PLAN.md)'s step 2: it turns the atlas's entries into columns, with the footprints
  among them (`footprintFrame`, `footprintRows`). Built before it, this step is written twice. After it, the logic workers
  read those columns.

Decided by: a test that a packed and a baked atlas give a worker the same footprints, and that a scene without any sends
nothing more than today.

Built 2026-12-13, on the atlas's columns (N-567 merged): the footprint texture's row already reached every worker, and its
texel 0 held the vertex count alone. It now holds the floor the footprint's y is in (the art camera's, else the scene's) and,
for an inferred one, the pivot it was read around (NaN: a render's, around the sprite's anchor); the shaders read the count
alone. `SpriteSheetRegistry.footprintOf(sheetId, animIndex)` reads it back. A bake from before has zeros there: its
footprints are read around the sprite's anchor, on the art's floor. Frames whose footprint has no row (a render without
height maps) get none, as the light.

## Step 2. `fitToFootprint()`, convex

A pure function turns a footprint into a collider's outline, then `makePolygon` takes it:

1. Floor px to screen px, where Box2D works: y times the floor scale of the picture's camera, so the collider sits under
   the drawing even when the scene's camera is another.
2. Shifted by the difference between the sprite's anchor and the one the footprint was read around, then the sprite's scale.
3. Positive winding: the inferred outlines come the other way round, the cars' do not, and a mirrored sprite turns either.
4. Its convex hull, a small 2D one. Past 8 vertices, the one whose loss changes the area least goes, until 8 are left.

A frame that turns (`DirectionalSprite`) has a footprint a direction, each direction being an animation of its own: call it
again in `onDirectionChanged`, as `demos/buenosAiresScene/cars.js` does with its box. The floor is foreshortened, so a
footprint cannot be turned by the body's angle. The guide says so.

Decided by: tests on the three pictures above and a car (mirrored, scaled, drawn on another anchor, winding both ways), each
compared with the outline worked out by hand; the 10 x 3 m house at several angles; a test that a body stops at the drawn wall. Then in the Isometric Prisms demo:
the buildings get their colliders, something walks around them, and the physics debug view is filmed over the pictures. It
runs at spawn, off the hot path: no speed sitting.

Ships with: `types/weed.d.ts`, the guide (beside `fitToSprite` and in the `isometricPrism` entry), `NEXT_RELEASE.md`.

Built 2026-12-13 (`src/core/footprintCollider.js`, `Collider.fitToFootprint`; tests: `tests/node/footprintCollider.test.js`).
On the demo's pictures packed as a scene packs them: the barn 4 vertices and the brick building 8, both exact; the corner
house's hull 8 vertices, 13.7 % larger, as the table above. The 10 x 3 m house reads 85 % or more of its plan from 5° to 75°.
In the shipped Box2D twelve balls rolled at the brick building from every side stop at its drawn walls. The warning is once
a sheet's animation, not once a class (a static by index does not know the class; the sheet and animation name the frame).
The demo's buildings get their colliders and ten walkers wander between them; filmed on the PC.

## Step 3. Concave plans in convex pieces (N-568)

For an L, a U or a bay worth walking into. `{ concave: true }` triangulates the outline and merges neighbouring triangles
while the piece stays convex and within 8 vertices, then calls `replacePolygonsFlat`. Merging matters twice: fewer slots of
the pool (14 triangles on `cornerHouse`) and fewer inner seams, where a body sliding along a wall can catch.

- The pool is 0 by default. With no room, it keeps the convex polygon and warns with the number of slots it needed.
- Left out: a closed chain (`setChain`) has no seams, but it has no inside and no mass, and it never stops light as a wall.

Decided by: tests that the pieces cover the outline exactly, without overlap; a body pushed along each wall of an L without
catching. If triangles alone pass that one and the merge saves few slots, the merge is not built.

Built 2026-12-13 (`cleanOutline`, `convexPieces` in `src/core/footprintCollider.js`; tests: `tests/node/footprintConcave.test.js`).
The merge is Hertel-Mehlhorn's greedy pass over the ear-clipped triangles. It saves enough to keep: the corner house 14
triangles to 4 pieces (5, 6, 6 and 5 vertices), an L 2, a U 3, a convex plan 1 (`makePolygon`, no slot). The pieces cover
the L, the U, a comb, two stars and the corner house exactly (areas to 1e-4, 1 600 points each in exactly one piece). In the
shipped Box2D a box pushed along each wall of an L, past its seam, keeps 90 % of its speed and goes 95 % of its way. An
outline that crosses itself keeps the convex polygon and warns. The demo's `?concave=1` fits its buildings so (a pool of 32).

## Step 4. The footprint in the visual editor (N-569)

Draw the inferred polygon over the placed sprite, let the author move its vertices (the back is the part to correct), and
save it with the sheet, so the light and the collider read the corrected one. The branch `visual_editor` has handles for a
polygon collider's vertices (its ED-20), but not for compound pieces.

A footprint written in the sheet's json has to win over the inferred one: today the inferred one wins in `atlasBuild.js`.
The owner agreed. That change is worth having without the editor: it lets anybody correct a back by hand.

The json half built 2026-12-13 (`sourceFrames.js`; tests: `tests/node/footprintJson.test.js`): a frame's entry may hold its
own `footprint` ([[x, y], ...], floor px around the frame's pivot, y towards the camera, on its art's floor, up to 16
vertices), which wins over `meta.footprints` by its place, and either wins over the inferred one; the prism's height and maps
stay inferred. That is the format the editor saves. The editor's half waits for the `visual_editor` branch (PR 9, the
owner's, not on main): draw the frame's footprint (`SpriteSheetRegistry.footprintOf`, or the atlas json's `footprint`) over
the placed sprite as a polygon with handles (ED-20's), and write the moved vertices into the sheet's json as that frame's
`footprint`, in the same units (undo the sprite's anchor, scale and the floor: `footprintToLocal` backwards).

## Step 5. The camera's angle read from the picture (N-570)

Today the engine does not detect it: the sheet's `artCamera`, or the scene's camera, says it. A building with a square
front corner gives it away. If its two bottom edges fall `a` and `b` px a px of width on the screen, the floor's scale is
`sqrt(a * b)`. Worked out by hand from the footprints above:

| Picture | Read | Its `artCamera` |
| --- | --- | --- |
| `barn45` | 0.736 | 0.736 |
| `brickBuilding` | 0.505 | 0.5 |
| `cornerHouse` (bays on its front) | 0.543 | 0.577 |

Not exact enough to replace `artCamera` silently. The use proposed is a warning at load when the two are far apart, with the
number read. It says nothing about a round plan or one without a square corner.

Built 2026-12-13: `floorScaleFromCorner(footprint, floorScaleY)` in `prismInference.js` (the front corner the lowest vertices,
a level run at its middle; the sides out to the leftmost and the rightmost vertex), and one warning a sheet in
`sourceFrames.js` when the median over its frames is more than `ART_CAMERA_SLACK` (15 %) from the camera they were read
with. The demo's pictures read 0.736, 0.498 and 0.540 (by hand above: 0.736, 0.505, 0.543), whatever camera they are read
with; boxes drawn here with four cameras, turned 10° to 80°, read within 6 %. Tests: `tests/node/prismArtCamera.test.js`.

## Order

Step 1 waits for the atlas's columns. Step 2 follows it, and the two are useful by themselves. Steps 3, 4 and 5 are
independent of each other; 3 and 4 need 2, 5 needs nothing. The front-on warning needs nothing either.

## Decided by the owner (2026-12-10)

1. The API as proposed: `fitToFootprint()` and `{ concave: true }`.
2. Pictures loaded straight into a game come first (steps 1 to 3), the visual editor after (step 4).
3. A footprint written by hand in the json wins over the inferred one.
4. Nothing starts until he says so.
