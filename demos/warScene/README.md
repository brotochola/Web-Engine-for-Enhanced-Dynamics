# Red Harvest

A real-time war on the pampas: red against blue, a base each, or two armies of up to a hundred thousand face to face. After the
first Red Alert, with the fields of [Cops & Crops](../survivorsScene/README.md) to harvest and the
[APC](../apcScene/apcScene.js) as its tanks.

`npm run dev`, then `/demos/warScene/`, a page of its own with nothing but the game, or `/demos/?scene=WarScene`, with the
engine's debug bar.

| | |
|---|---|
| Select | left: a click, a box (soldiers before workers), a double click for all of a kind in view; Shift adds or leaves out |
| Order | right: go, attack, harvest, or where a building sends its own; on the map too |
| Attack-move | A, then a click (or Ctrl and the right button): go there, and fight whoever is on the way |
| Stop, hold | S, H |
| Carry | soldiers selected, the right button on an APC: they get in, twelve in each; U, or the button, lets them out |
| Groups | Ctrl or Alt and 1 to 9 makes one, Shift adds to it, the number takes it, twice goes there |
| The bar | Q W E R its pages, Z X C V B N M its things; right click cancels; Shift, five at a time; ∞ (or Ctrl), one after another with no end |
| Build | click it, then where it goes: anywhere there is floor for it. A wall is drawn with a drag, and the right button lets go of it; a gate goes where one clicks, on a wall too. Del takes the selected one down |
| Find | F the whole army, I the next idle worker, Space the last alarm, Home the base |
| The view | the edges, the arrows, the middle button or the map; the wheel zooms to the pointer |
| Pace | + and -, Esc or P to pause |
| The debug panel | F2, or Menu |

By touch: a tap selects or sends, a drag moves the view, a held finger draws a box, two zoom.

## The ways to play

- **Campaign** (`missions.js`): five missions, each open once the one before it is won; the best time of each is kept in the
  browser. *First Harvest* teaches to select, to move, to build and to fight. *Hold the Bridge* is seven minutes of waves. *Behind
  Their Lines* has two APCs, twenty-four soldiers and no base. In *Before the Titans* there are ten minutes to break two
  factories. *Red Harvest* is their whole base. `?mission=harvest`, `bridge`, `raid`, `titans` or `red` starts one.
- **Skirmish:** a base each, on a small, large or huge map, with the fog of war or without it. The rival's level, how long it
  attacks nobody at first and how much one starts with are picked before (`levels.js`).
- **Battle:** two armies and nothing else.

## What there is

- **Goods:** food from the crops (a mown patch grows back in a minute or so), wood from the trees, gold from the rocks, oil from
  pumps on the seeps.
- **People:** workers, riflemen, machine gunners, grenadiers, bazookas and flamethrowers, by the squad. Medics heal the wounded
  round them now and then, mechanics mend tanks and engineers buildings and walls: they go to whoever is hurt near their place,
  and do not walk up to the enemy. The workers have nothing to shoot with, but hit with the tool in their hands.
- **Tanks:** one hull under five turrets: the APC, a light and a heavy tank, the titan (two guns, and it mends itself) and the
  rocket launcher. They drive over whoever is in the way. The APC carries twelve soldiers; when it burns, some of them get out.
- **Rank:** who lives through half a minute of fighting hits harder, and after a minute and a half harder still, and mends. The
  gold stripes tell.
- **Buildings:** headquarters, power plant, barracks, depot, oil pump, factory, radar, lab, guard tower, gun bunker and coil
  tower. Without enough power everything takes twice as long and the coils go out. Each barracks and each factory makes its own
  at the same time, from one queue. The grass, the trees and the rocks where something is built go away.
- **Walls** (`walls.js`): wooden ones, and concrete ones seven times as hard, a piece every 32 px. They stop whoever walks and
  every bullet, but whoever stands at one shoots over it: soldiers go up to their own wall to fire, and so do the towers from
  farther back. An army that finds no way round breaks through.
- **Gates:** of wood or steel, three pieces or more in a row, on their own or in place of a piece of wall. They go down into the
  ground when somebody of their side comes near, on foot or in a tank, and nobody of the other treads there, open or not: they
  have to break it. The navigation has one floor for both sides, and a gate is floor to it (`nav.js`, `Gates`), so an army that
  is on its way in goes for the gate first.
- **The river** (`river.js`): between the two bases, with a bridge and two fords, where people wade more slowly. Nobody crosses
  it anywhere else; in a battle it is low, and everybody wades it.
- **Fog of war** (`fog.js`): what nobody of ours sees now is dark, and what nobody ever saw is black. It is counted on cells of
  80 px (`watch.js`), so it costs next to nothing. The radar sees a third of the land, and a launcher needs somebody to see its target.
- **Night:** a day lasts twelve minutes. By night the bases light their lamps and the tanks their headlights.
- **The sky:** napalm, an air strike and the Big One, once the radar or the lab stands.
- **The rival** plays by the same rules with the same money (`rival.js`). Its waves come by the bridge and by the fords, and now
  and then an APC full of soldiers goes round to the workers.
- **Five levels** (`levels.js`). *Easy*: it is slow, keeps a few dozen soldiers and two tanks, sends eight after ten minutes of
  truce and a few more each three minutes, throws no bombs, and hits half as hard. *Normal*: the same, larger, after five
  minutes. In *Hard*, *Super hard* and *Mega hard* it trains all it can and sends them all. In the campaign the level changes how
  many of them there are, the player's purse and the clock.

## The debug panel

F2, the pause menu or `?panel=1` opens it, in any mode and while the war goes on (`debug.js`).

- **Units:** pick a picture and click on the field: soldiers, tanks, buildings, walls (drag them), gates or a bomb, of either
  side; how many, whether they stay, attack or hold, their rank and their health. *Kill* and *Take away* take a click or a drag
  too. What is selected can be healed, halved, promoted, killed or taken away. Under the pictures, the numbers of the one that
  is picked: health, speed, reach, damage, price and what its weapon does to each skin.
- **War:** the clock stands still or goes at any speed, nobody wins, the fog; which side one plays; everything free or at once;
  goods; how much damage each side takes; the field cleared.
- **Rival:** asleep, attacking now, its truce, its level and each number of the level.
- **Numbers:** the crowd, the tanks, the work, the bullets, the ranks, the gore and the view.
- **Light:** the hour, and the sun's shadows.

A number that was turned is yellow, and a click on its name puts it back. *Copy link* gives the page with every one that was
turned (`?knobs=rifle.speed:80,crowd.push:500`), and *Copy list* the same as text, to be written into the tables.

Each logic worker has its own copy of the tables, so the page writes what is turned into shared memory (`knobs.js`) and each
worker brings its own up to date at its next frame. A new knob is a line there: what it is called, where the number lives and
how far its slider goes. In a battle of 20 000 the two logic workers take 5.56 ms a frame together, and took 5.51 with the numbers as
constants (six pairs, 2 cores, 27 December 2026): the same.

## Who is near: the engine says it

Thousands that each look for the nearest enemy in reach are the dearest thing here, and the engine does it. A soldier says whom
it looks for, and its `Collider.visualRange`, a little more than its weapon's reach, how far (`soldier.js`):

```js
static get neighborAggregates() {
  return {
    list: false,
    separation: { radius: 15, floor: 3, falloff: 'linear', ofType: BlueSoldier }, // only without Box2D
    nearest: { ofType: RedSoldier, count: 8 },
  };
}
```

`aim.js` reads the 8 from `NeighborAggregates.nearestIndex` and takes one of the nearest, not always the first, so that a rank
spreads its fire. The tanks and the towers, which are few, ask `Grid.overlapCircle`. Nothing here reads a soldier's list of
neighbours, and `list: false` says so: the engine gathers no more of them than push it, and looks for the enemies apart.

Before it did, the game had a way of its own: invisible scouts, one on each 80 px, with lists of 900, whose nearest the soldiers
round them shared. On the owner's laptop (Ryzen 7 4800H), battles in which nobody dies, 27 December 2026, two rounds, ms a frame
of each worker, 60 frames a second in all:

| | Spatial (2) | Logic (3) | With an enemy in reach, told there is none |
|---|---|---|---|
| 20 000 soldiers, scouts | 5.5, 5.8 | 5.2, 5.4 | 12 % |
| **20 000, each its own nearest** | **4.4, 4.3** | **5.1, 5.0** | **0 %** |
| 100 000, scouts | 16.5, 16.4 | 17.5, 20.7 | 0.2 % |
| **100 000, each its own nearest** | **16.8, 17.2** | **18.2, 18.9** | **0 %** |

Without `list: false` the 100 000 take 28.5: the ranks behind the front, who see nobody, each gather a list as far as they see.
[nearestEnemyStressScene](../../tests/bench/stressScenes/nearestEnemyStressScene.js) has the other ways that were tried.

## How many, and how large

`?army=` goes to 100 000 a side and `?size=` to 4 (25 600 × 19 200 px); past 16 000 a side the world grows by itself, and the
title opens the page again when what is picked does not fit. `?mode=bench&army=50000` finds what a machine bears: battles of
more and more with nobody dying, looked at from near and from far, and a table of frames a second and ms of each thread.

The first seconds of a battle on 2 cores of a cloud machine with no graphics card (`--no-draw`: the renderer's ms are its CPU
work alone), 26 December 2026, ms a frame, with each soldier one picture (below):

| Soldiers in all | Spatial (1 worker) | Logic (2 workers, each) | Pre-render | Renderer |
|---|---|---|---|---|
| 4 000 | 2.4 | 2.6, 2.8 | 1.0 | 10.3 |
| 10 000 | 6.3 | 3.4, 4.8 | 1.9 | 15.9 |
| 20 000 | 12.2 | 4.2, 7.6 | 1.8 | 14.8 |
| 40 000 | 15.4 | 7.1, 12.3 | 3.8 | 19.5 |
| 100 000 | 71 | 23, 35 | 6.9 | 15.5 |
| 200 000 | 156 | 65, 90 | 12.3 | 10.4 |

The light has been on every other frame since (`lighting.updateInterval: 2`): with 20 000, the renderer's 14.8 ms are 8.8 (one run).

`?mode=bench&army=50000` on the owner's laptop (Ryzen 7 4800H, GTX 1650, Chrome, 1920 × 953), the same day. Near is a zoom of
1; far, the farthest the view goes. Frames a second and the renderer's ms, with the soldiers still in pieces and with each one
picture (one run of each):

| Soldiers in all | Near: fps, pieces → one | Renderer, ms | Far: fps, pieces → one | Renderer, ms |
|---|---|---|---|---|
| 10 000 | 60 → 60 | 9.1 → 7.2 | 58 → 60 | 14.7 → 10.2 |
| 20 000 | 60 → 60 | 9.8 → 6.8 | 39 → 59 | 22.2 → 13.2 |
| 40 000 | 60 → 60 | 10.7 → 6.9 | 29 → 46 | 34.6 → 18.2 |
| 60 000 | 58 → 60 | 13.0 → 6.7 | 21 → 39 | 47.7 → 23.4 |
| 100 000 | 56 → 60 | 14.3 → 7.7 | 20 → 39 | 50.3 → 23.3 |

With 100 000, each of the 2 spatial workers took 14.2 ms near and 16.6 far, still with the scouts, and each of the 3
logic workers 9.7 and 12.9.

From near the crowd is no trouble; from far the renderer was what ended first, with each soldier in its generator's pieces
(head, chest, legs, gun: six to a dozen quads). Then `tools/flatten_lpc.py` made each frame one picture, and only the loose
parts of a burst are apart. The renderer's own ms on
the cloud machine, 20 000 a side from far (`?zoom=0.35`, 6 s): 40.7 with the pieces and 20.1 without; what is drawn, 279 000 and
48 000; the sun's shadow map, 10.5 ms and 1.6.

## Box2D, or the separation

The soldiers are circles of Box2D's and the tanks kinematic hulls: 2 substeps, 30 steps a second, and what is drawn goes smoothly
from one to the next. The separation, which was there before, let them stand on top of one another. `?bodies=0` puts it back, and a
battle of more than 15 000 a side has it by itself: Box2D does not keep up with many more (below; `params.js`, `BODIES`).

A battle as the two armies march and meet, no pixels drawn, 2 cores (so Box2D has one thread), 4 substeps each frame, 27 December
2026, ms a frame, the mean of three runs:

| Soldiers in all | Spatial, the separation → Box2D | Logic (2 workers together) | Physics |
|---|---|---|---|
| 4 000 | 1.6 → 1.4 | 2.9 → 2.5 | 2.7 |
| 10 000 | 3.5 → 3.5 | 5.5 → 5.2 | 10.5 |
| 20 000 | 6.5 → 7.2 | 7.8 → 8.9 | 19.3 |
| 40 000 | 8.5 → 8.3 | 12.5 → 8.5 | 43.1 |

The spatial worker saves nothing: each soldier still looks for its nearest enemies there. How they walk
(`tools/gait.mjs`), 3 000 in a battle and 160 that cross each other, the separation → Box2D: sharp turns in 2.6 → 6.4 % and 1.5 → 3.0 % of the
tenths of a second; backwards 3.0 → 4.8 % and 1.9 → 10.2 %; walkers that get nowhere 1.7 → 3.8 % and 0.6 → 9.6 %. With Box2D nobody
walks through a tank that stands (`tools/tankWalk.js`: 0 of 60; with the separation, 35).

On the owner's laptop (Ryzen 7 4800H, GTX 1650, Chrome, 1536 × 738), 28 and 29 December 2026, each way run there and back
(`tools/compare.mjs`). `?maze=1` fills the world with a maze (`maze.js`), `?armies=` says how many a side, `?substeps=` and
`?physicsfps=` how Box2D steps. Physics, ms a step, from near / from far; 60 frames a second drawn in every row:

| Soldiers in all | Maze, 4 substeps | Maze, 2 | Open field, 4 | Open field, 2 | Maze, 2, 30 steps a second |
|---|---|---|---|---|---|
| 1 000 | 1.6 / 1.6 | 1.4 / 1.4 | 1.2 / 1.3 | 1.1 / 1.2 | |
| 2 500 | 2.6 / 2.6 | 2.4 / 2.3 | 2.5 / 2.4 | 2.1 / 2.2 | |
| 5 000 | 4.1 / 4.2 | 3.8 / 3.8 | 4.2 / 4.2 | 3.6 / 3.8 | |
| 10 000 | 7.1 / 7.5 | 6.5 / 6.8 | 7.1 / 7.2 | 6.5 / 6.5 | 5.9 to 9.2 |
| 20 000 | 13.5 / 14.9 | 11.8 / 13.7 | 12.9 / 13.8 | 11.5 / 12.0 | 14.5 to 16.4 |
| 30 000 | | 20 / 23, 43 to 50 steps a second | | | 22 to 28, all 30 steps |
| 40 000 | 35 / 41, 24 to 28 steps a second | 31 to 37 | | | 30 to 35, 23 to 28 steps |

A maze costs what an open field does. One substep gains nothing over two (10 000: 6.5 to 7.8; 20 000: 11.7 to 13.7). A step at 60
a second has 16.7 ms and one at 30 has 33, so 20 000 fit either way, 30 000 only at 30 (drawn between steps,
`preRender.interpolation`), and 40 000 do not.

What it is for, 10 000 in the maze, one run, near / far. On top: nearer than half a body to another. Stuck: walked for two seconds
and got nowhere:

| | On top of another, % | Stuck, % |
|---|---|---|
| The separation | 68.6 / 72.2 | 4.0 / 7.5 |
| Box2D, 4 substeps | 0.1 / 0.1 | 15.1 / 24.4 |
| 2 substeps | 0.3 / 0.6 | 13.5 / 22.9 |
| 1 substep | 2.1 / 2.8 | 12.0 / 15.5 |
| 2 substeps, 30 steps a second | 3.0 / 2.0 | 11.7 / 20.2 |
| 1 substep, 30 steps a second | 18.5 / 16.4 | 7.2 / 12.5 |

What it costs is the way: nobody goes through anybody. Sent across the maze (`?march=`), there after a minute, the separation →
Box2D: an army of 2 500 alone, 89 → 81 %; one of 10 000, 76 → 42 %; two that come head on, 2 500 in all, 77 → 35 %, 10 000, 34 →
10 %, and 20 000, 24 → 2 %. Without tanks it is the same: men against men. How they step aside is not tuned for bodies yet.

The whole game, the machine for both sides (`?bot=1`), 6 minutes, one run each: with Box2D the bases work, but slower. At 5 minutes
red had 236 of food in store and had sent 2 waves; with the separation 5 774, and 2.

`?mode=bench&compare=1&army=20000` runs the ways one after another on one page. It takes the cap off the frames, and then the
renderer's ms are its wait for the GPU (22 to 63); with the cap they are 6 from near and 14 from far with 20 000.

## How the rest goes

- **The way.** An order is one flow field (`NavGrid`) for everyone it was given to; over open ground they go
  straight, so an army keeps its ranks, and round whatever is just ahead (`nav.js`, `wayTo`). Whoever chases somebody, digs or
  goes to a vehicle shares the field of its 256 px square: the navigation keeps 64, and an army's would be thrown away.
- **Without Box2D they keep apart by the boids' separation**, but nobody is carried by it: a walker steps aside at most at 0.42 of its pace,
  slows down behind somebody and never walks backwards; one that stands makes room only for who is on top of it. Before, in a
  battle of 16 000, a walker turned sharply in 24 % of the tenths of a second and went backwards in 12 %; now, 5 % and 5 %.
- **Bullets are the engine's** (`BulletPool`): each flies, and hits the first thing on its way, a tree, a wall or a man of
  either side. So nobody fires with one of its own before it (`aim.js`, `barrier`: three rays, as it takes aim and again as
  the shot leaves): it steps aside for a clear line, or goes round the wall. Whoever crosses later is hit: 3 % of the hits, in a
  battle of 3 000. The logic workers' part with 20 000 soldiers: 3.2 ms a frame before, with a die for each shot, and 3.6 now.
  Shells, rockets, grenades and missiles are entities.
- **The page thinks for both sides** (`commander.js`): it writes an order into the units' own columns and each unit takes it at
  its next tick, so nothing is sent.

- **Nothing is drawn by the page over the world.** The health bars, the rings, the goals and the marks of the orders are sprites
  that hang from their unit or stand on the land (`marks.js`), and the fog is a layer with a shader. On a canvas of the page they
  ran ahead of the soldiers as the view moved: the renderer is a frame or two behind the page.

- **The walls cast what they show.** Their sheet brings how high each pixel is (`img/walls_h.png`, the engine's `heightMap`) and
  the floor each piece takes, so the sun's shadow of a line of them is one, and a gate's goes down with it. When each piece
  cast a block of its own, turned to the sun, the shadow was a saw.

- **What stands before what is worked out pixel by pixel** (`renderer.pixelDepth`; `?depth=0`, whole pictures by their feet). The
  tanks' sheets bring how high each pixel is (`img/apc_h.png`, `img/turret_*_h.png`): `tools/tanks.py` cuts the shape out of a block
  by the sixteen outlines of its pictures. So a wall hides a tank's wheels and not its gun, and people stand before and behind it.
  A bunker's turret has no heights: it stands on a roof. No grass is sown on the gold, and the tall one is low enough not to come out
  through a tank's roof; the corn does. `tools/tankWalls.js` and `tools/tankOrder.js` set it all up to be looked at.
  With 20 000 soldiers on the owner's laptop, there and back, the renderer takes 5.4 → 5.6 ms from near and 13.5 → 14.2 from far.

## The page's parameters

`?mode=base`, `?mode=battle` or `?mission=bridge` starts at once, `?mode=bench` measures · `?army=10000` a side, in the battle · `?size=2` as wide
and as deep · `?zoom=0.4` · `?bias=0` · `?side=red` · `?level=0` to `4` · `?truce=5` minutes · `?purse=0` to `3` ·
`?bot=1` the machine plays both sides · `?rich=1` · `?speed=2` · `?hour=21` · `?day=12` minutes a day · `?seed=7` ·
`?grass=26000` · `?shadows=0` · `?fog=0` · `?panel=1` the debug panel · `?knobs=rifle.speed:80` numbers turned · `?backend=webgpu`. They are read in `params.js`.

## Where things are

| File | |
|---|---|
| `units.js`, `buildings.js` | who fights, what is built, the weapons and the prices, as data |
| `map.js` | the land, both halves alike; what is harvested, and how it grows back |
| `war.js`, `unit.js` | the war's numbers in shared memory; what a soldier, a tank and a building have in common |
| `soldier.js`, `vehicle.js`, `base.js` | the three of them at work |
| `aim.js` | whom to fight |
| `watch.js` | who is where, on a coarse map: for the fog, and for whoever has a tank or a building near |
| `arms.js` | the weapons, the blasts and the fires |
| `nav.js` | the way there |
| `commander.js`, `rival.js`, `levels.js` | a side's head, the machine's, and how hard it is |
| `walls.js` | the walls and the gates |
| `controls.js`, `hud.js` | the player's hands, and the page's side, in HTML |
| `marks.js` | the rings, the health bars, the goals, the orders' marks and what is about to be built, as sprites |
| `tuning.js`, `knobs.js`, `debug.js` | the numbers that are nobody's in particular; every number that can be turned; the debug panel |
| `river.js`, `fog.js` | the water and its crossings; who sees what |
| `missions.js` | the campaign, as data, and what runs a mission |
| `index.html`, `play.js` | the game's own page |
| `director.js` | what grows back, who is where, and what falls from the sky |
| `bench.js` | how many this machine bears |
| `tools/play.mjs`, `gait.mjs`, `sim.mjs` | pictures of the game as it is told to go; how people walk; a whole war with nobody drawing |

`demos/tests/warScene.test.js` runs the ones that touch no engine: the map's layout, the river, the numbers, the levels, the queues, the walls' lines, the gates, the missions' steps, the
formations, the debug panel's numbers and the files.

## Art and sound

The APC is the owner's (Facundo Saiegh's), painted in two colours; the other turrets were drawn over it by a script. The people come from
his generator, [characters.lpc](https://github.com/brotochola/characters.lpc) (each file holds its LPC credits), without their light
maps and flattened by `tools/flatten_lpc.py`, which also puts the workers' pickaxe, axe and scythe and the menders' hammer in
their hands (LPC's; the files credit them). The buildings, the gold and the title were drawn by Gemini; the bridge, the water and
the walls, with their heights (`tools/walls.py`), and the tanks' heights (`tools/tanks.py`), by scripts. `sounds/` was made with a script. The farm, the crops, the
trees and the blasts are other demos'.
