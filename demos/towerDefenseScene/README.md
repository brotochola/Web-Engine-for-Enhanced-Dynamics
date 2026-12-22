# Hold the Barn

A tower defense on the farm of [Cops & Crops](../survivorsScene/README.md). The police come down the road, up to 15 000 at
once, and they never stop. What the farm has lying about is built into towers. There are no bosses.

`npm run dev`, then `/demos/?scene=TowerDefenseScene`.

| | |
|---|---|
| Build | 1 to 8 choose a tower, a click by the road puts it there (Shift keeps it in hand); by touch, tap one, then its place |
| Upgrade or sell | click a tower that stands; U upgrades it |
| Napalm, the air strike, the Big One | Z, X, C, then a click; free, but each has to load again |
| Look round | drag, WASD or the arrows; the wheel or a pinch zooms |
| The next wave now | N: it pays for each second it saves |
| Faster | F: once, twice or three times |
| Pause | Esc or P |

A tower has four levels and wears its second picture from the third. The next one of a kind costs a little more. From wave 9
they come by a second, shorter road too; every fifth wave is all runners, every tenth all riot police. The title lets one
begin at wave 1, 10 or 20, with the money a player has been paid by then: from the twentieth on the road fills up.

## How fifteen thousand walk

There is no physics engine in this scene (`physics: { enabled: false }`). `route.js` cuts the field in cells and works out,
for each, the way the road goes there and how much of it is left; a cop looks its cell up, and is pushed off its neighbours
by the boids' separation, which the spatial workers sum for it (`static neighborAggregates`, `NeighborAggregates`). With too
many round it, it slows down: without that, the ones behind a jam push till all of them stand in one another.

Measured on 22 December 2026, 15 000 cops on this road, no pixels drawn, 2 cores (ms a frame of the worker that keeps them
apart, and how close they stand):

| | Worker | ms | Nearest neighbour, median | Closer than 4 px |
|---|---|---|---|---|
| Box2D bodies, one substep | physics | 13.5 | 9.6 px | 0 % |
| Separation, lists every frame | spatial | 10.6 | | |
| **Separation, lists every other frame** | spatial | **6.7** | 10.1 px | 0.2 % |

It is half the cost, and the scene has a worker less. What it gives up: nothing is solid, so a crowd pressed hard gives a
little. With 12 000 marching and nobody shooting, 1.4 % stood closer than 4 px; at triple speed with the road full, 16 %.

In the game itself (same machine, wave 27 let in for almost four minutes with next to no towers) the spatial worker takes
11.9 ms, the renderer 9.0 without its pixels, pre-render 3.3 and the two logic workers 1.7 and 1.1: all of them at 60 fps.

## The page's parameters

`?wave=24` start there, with its money · `?cops=15000` the most at once · `?money=5000` · `?god=1` · `?bot=1` it plays by
itself · `?hour=21` · `?day=7` minutes a day · `?speed=2` · `?grass=19000` · `?shadows=0` · `?backend=webgpu`. They are read
in `params.js`.

## Where things are

| File | |
|---|---|
| `route.js` | the roads, and the tables of which way to walk |
| `waves.js`, `towers.js` | who comes, and what the towers do, as data |
| `cops.js` | the police: one `tickAll` over the columns |
| `director.js` | brings the waves in, and carries out what the player threw |
| `tower.js`, `shots.js` | how each tower attacks, and what it leaves in the world |
| `building.js` | the player's side: money, prices, where a tower may stand; and the bot |
| `field.js` | what grows and stands there, and the ground's paint |
| `siege.js` | the siege's numbers, in shared memory |
| `hud.js`, `towerDefenseScene.js` | the page's side: numbers, pointer, screens, the scene |

`demos/tests/towerDefenseScene.test.js` runs the ones that touch no engine: `route.js`, `waves.js`, `towers.js` and the
layout of `field.js`.

## Art and sound

The towers (`img/<name>1.png`, and `2` for the upgraded ones) and the title's picture were drawn by Gemini; the saw blade and
`sounds/` were made with a script. The police, their gore, the crops, the barn and the rest are other demos': see
`demos/survivorsScene/README.md`.
