# Isometric Prisms demo: pictures

| File | What it is | Camera it was drawn for (`meta.artCamera`) |
| --- | --- | --- |
| `cornerHouse.png` | A corner house, cut out of an illustration by Coen Pohl (his mark was on it), supplied by the owner for testing: the peach background, the drawn drop shadow and the signature removed. | true isometric: floor 0.577, height 0.816 |
| `brickBuilding.png` | A brick building in 2:1 isometric, supplied by the owner for testing (source not known): the white background removed. | 2:1 pixel isometric: floor 0.5, height 0.866 |
| `barn45.png` | The light bench's barn, frame `granero_4` (turned 45°) of `../../lightBenchScene/assets/granero.png`, without its maps. | the bench's renders: floor 0.736, height 0.752 |

Each json has one frame whose `pivot` is the centre of the plan the engine infers (for the barn, the bench sheet's own
anchor, so the inferred plan and the render's sit on the same point). The pictures were cut out with a flood fill of the
background from the image border (the drop shadow is the background colour darkened) and only the largest opaque part
kept; nothing else was painted.
