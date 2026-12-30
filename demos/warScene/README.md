# Red Harvest

A real-time war on the pampas: red against blue, a base each, or two armies of up to 20 000 face to face. After the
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
- **Two players** (`room.js`): a battle against a friend, each on a computer. See [Two players](#two-players).
- **Film** (`film.js`, `?mode=film&grass=200000`): nobody plays. A war at dusk, 20 000 a side across the river among the corn, told for
  the camera. `node demos/warScene/tools/film.mjs --out war.mp4` films it a frame at a time, with its sound: the engine's own mixer goes
  in step with the pictures. 84 s at 1080p and 60 frames a second take some 15 minutes on the owner's laptop.

## What there is

- **Goods:** food from the crops (a mown patch grows back in a minute or so), wood from the trees, gold from the rocks, oil from
  pumps on the seeps.
- **People:** workers, riflemen, machine gunners, grenadiers, bazookas and flamethrowers, by the squad. Medics heal the wounded
  round them now and then, mechanics mend tanks and engineers buildings and walls: they go to whoever is hurt near their place,
  and do not walk up to the enemy. The workers have nothing to shoot with, but hit with the tool in their hands.
- **Tanks:** one hull under five turrets: the APC, a light and a heavy tank, the titan (two guns, and it mends itself) and the
  rocket launcher. They drive over whoever is in the way. The APC carries twelve soldiers; when it burns, some of them get out.
- **What is left of a tank** (`wreck.js`): the hull stays, burnt black, on fire for nine seconds and smoking for forty more. It is
  a body still, one that the floor holds hard: soldiers go round it and bullets stop at it, a tank pushes it out of its way and a
  blast moves it. It lies there for good: past some four hundred the oldest goes, out of sight. The turret flies off by itself, and
  where it comes down there is another blast, on whoever is under it, of either side. It lands upright, burns for two seconds and turns
  black, and when the dust is gone it is a picture on the floor. Pieces of steel on fire fly all round. Three wrecks from rail to rail of
  a bridge do not shut it: of forty soldiers sixteen were across in twenty seconds, and a tank clears the way.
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

## Two players

*Two players* in the title, or `?room=new&mode=battle&army=2000`. Whoever makes the room plays the blue, and the war runs on that
computer; the other opens the link, or types the code, and leads the red. No server runs the game: the two pages talk to each other
([MULTIPLAYER.md](../../docs/guide/MULTIPLAYER.md)). They find each other through a Firebase database, whose address is in `play.js`;
`?signaling=local` does without it, for two tabs of one browser.

| | |
|---|---|
| Told by the host | where each soldier, tank and wreck is, its health, its order and at whom it aims (`unit.js`, `TOLD`), and the war's numbers (`war.js`) |
| Made by each page | shots, blasts, blood, smoke and noise, from that and by the same functions; only the host's hurt anybody (`unit.js`, `hurt`) |
| Asked by the other | its orders, each a message; the host gives them to those units that are that player's and alive (`room.js`, `obey`) |
| Each page's own | the camera, what is selected and the marks |

- One that dies keeps its place 0.9 s, out of sight, so that the other page hears of it and sees it fall (`unit.js`, `leave`).
- The turret of a tank that blows up kills where it falls, so it flies by chances that come from the tank's index, the same on both
  pages (`wreck.js`, `chance`).
- If the other player leaves, the machine leads the red, and they may come back in the middle of the war. If the host leaves, it is over.
- There is no pause, no other speed and no debug panel. It is the battle only: the skirmish, with its bases, is for one.

With 2 000 soldiers and 48 tanks a side, 60 ms there and back and one packet in a hundred lost, both pages had the same ones 1 to
7 px apart, and the host sent some 50 KB a second (one run between two pages of one PC, 29 December 2026).
`node demos/warScene/tools/twoPages.mjs` plays a short one from the room to the end and checks that both see the same.

## The debug panel

F2, the pause menu or `?panel=1` opens it, in any mode and while the war goes on (`debug.js`).

- **Units:** pick a picture and click on the field: soldiers, tanks, buildings, walls (drag them), gates or a bomb, of either
  side; how many, whether they stay, attack or hold, their rank and their health. *Kill* and *Take away* take a click or a drag
  too. What is selected can be healed, halved, promoted, killed or taken away. Under the pictures, the numbers of the one that
  is picked: health, speed, reach, damage, price and what its weapon does to each skin.
- **War:** the clock stands still or goes at any speed, nobody wins, the fog; which side one plays; everything free or at once;
  goods; how much damage each side takes; the field cleared.
- **Rival:** asleep, attacking now, its truce, its level and each number of the level.
- **Numbers:** the crowd, the tanks and what is left of them, the work, the bullets, the ranks, the gore and the view.
- **Light:** the hour, and the sun's shadows.

A number that was turned is yellow, and a click on its name puts it back. *Copy link* gives the page with every one that was
turned (`?knobs=rifle.speed:80,crowd.slim:5`), and *Copy list* the same as text, to be written into the tables.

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
    nearest: { ofType: RedSoldier, count: 8 },
  };
}
```

`aim.js` reads the 8 from `NeighborAggregates.nearestIndex` and takes one of the nearest, not always the first, so that a rank
spreads its fire. The tanks and the towers, which are few, ask `Grid.overlapCircle`. Nothing here reads a soldier's list of
neighbours, and `list: false` says so: the engine gathers none, and looks for the enemies apart.

Before it did, the game had a way of its own: invisible scouts, one on each 80 px, with lists of 900, whose nearest the soldiers
round them shared. On the owner's laptop (Ryzen 7 4800H), battles in which nobody dies, 27 December 2026, two rounds, ms a frame
of each worker, 60 frames a second in all:

| | Spatial (2) | Logic (3) | With an enemy in reach, told there is none |
|---|---|---|---|
| 20 000 soldiers, scouts | 5.5, 5.8 | 5.2, 5.4 | 12 % |
| **20 000, each its own nearest** | **4.4, 4.3** | **5.1, 5.0** | **0 %** |
| 100 000, scouts | 16.5, 16.4 | 17.5, 20.7 | 0.2 % |
| **100 000, each its own nearest** | **16.8, 17.2** | **18.2, 18.9** | **0 %** |

Without `list: false` the 100 000 took 28.5: the ranks behind the front, who see nobody, each gather a list as far as they see.
[nearestEnemyStressScene](../../tests/bench/stressScenes/nearestEnemyStressScene.js) has the other ways that were tried.

## How many, and how large

`?army=` goes to 20 000 a side, which is what Box2D bears here at 30 steps a second, and `?size=` to 4 (25 600 × 19 200 px); past
16 000 a side the world grows by itself, and the title opens the page again when what is picked does not fit. `?mode=bench` finds
what a machine bears: battles of more and more with nobody dying, looked at from near and from far, and a table of frames a second
and ms of each thread.

On the owner's laptop (Ryzen 7 4800H, GTX 1650, Chrome, 1536 × 738), 29 December 2026, one run, the physics' ms a step and its
steps a second, of 30; 60 frames a second drawn in every row:

| Soldiers a side | Physics' threads | Near | Far |
|---|---|---|---|
| 20 000 | 4 | 30.7, 28.5 steps | 34.5, 24.4 steps |
| **20 000** | **8** | **27.5, 29.8 steps** | **31, 27.8 steps** |
| 50 000 | 4 | 77 to 85, 8 to 9 steps | |

So an army of more than 12 000 a side takes 8 threads where the processor has 16, and 20 000 is the most there may be: a step late
now and then, and the battle goes a little slower than the clock. With 50 000 it would go at a third.

Each frame of a soldier is one picture (`tools/flatten_lpc.py`), not its generator's pieces (head, chest, legs, gun: six to a dozen
quads); only the loose parts of a burst are apart. With 20 000 soldiers from far the renderer's ms went from 22.2 to 13.2, and with
40 000 from 34.6 to 18.2 (the same laptop, 26 December 2026, one run of each).

## Bodies, and how they get by one another

The soldiers are circles of Box2D's and the tanks kinematic hulls: 2 substeps, 30 steps a second, and what is drawn goes smoothly
from one to the next (`preRender.interpolation`). Nobody stands on anybody and nobody walks through a tank. What a body costs is
the way: whoever is in it has to be gone round, so each soldier looks before its feet when it thinks, every 165 ms (`dodge.js`):

- **Head on,** each keeps to its own right, and turns a shoulder: its circle is slimmer for a moment.
- **Somebody of its own who stands** is gone round by the nearer end of the line, and asked to step aside: it does, for a quarter
  of a second. **A tank,** wider still. A tank asks its own men too, before it is on them.
- **Behind somebody slower** it goes at the other's pace; shut in, it waits, and tries the other side.
- **Near where it was sent,** with others standing there already, it has arrived.
- **A worker** hands over from the door of the depot, and works from where it stands if the last steps are taken.
- **The legs** go as fast as the feet do, not as fast as they would.

With those rules and without (`?knobs=` turns them off: `crowd.toRight:0`, `crowd.roundOne:0`…), 29 December 2026, one or two runs of
each, soldiers that walked for two seconds and got nowhere:

| | Without | With |
|---|---|---|
| Four blocks of 600 that cross in the open | 47 % | 4 to 9 % |
| A battle of 5 000 | 37 % | 19 % |
| Workers bringing something in, at 3 minutes | 6 % | 2 to 4 % |

In that battle 47 % fire at once and not 54: those who do not get there wait farther back. Two armies head on in the halls of a
maze still jam, by the tanks above all; and bases earn about four fifths of what they did when people went through one another
(21 300 and 20 200 in 3 minutes, both sides together, and 25 400).

How Box2D steps was measured in a maze and in the open, there and back (`tools/compare.mjs`), 28 and 29 December 2026. `?maze=1`
fills the world with a maze (`maze.js`), `?armies=` says how many a side, `?substeps=` and `?physicsfps=` how it steps. Physics, ms a
step, from near / from far:

| Soldiers in all | Maze, 4 substeps | Maze, 2 | Open field, 4 | Open field, 2 | Maze, 2, 30 steps a second |
|---|---|---|---|---|---|
| 5 000 | 4.1 / 4.2 | 3.8 / 3.8 | 4.2 / 4.2 | 3.6 / 3.8 | |
| 10 000 | 7.1 / 7.5 | 6.5 / 6.8 | 7.1 / 7.2 | 6.5 / 6.5 | 5.9 to 9.2 |
| 20 000 | 13.5 / 14.9 | 11.8 / 13.7 | 12.9 / 13.8 | 11.5 / 12.0 | 14.5 to 16.4 |
| 30 000 | | 20 / 23, 43 to 50 steps a second | | | 22 to 28, all 30 steps |
| 40 000 | 35 / 41, 24 to 28 steps a second | 31 to 37 | | | 30 to 35, 23 to 28 steps |

A maze costs what an open field does. A step at 60 a second has 16.7 ms and one at 30 has 33, so 30 000 fit only at 30. One substep
gains nothing over two (20 000: 11.7 to 13.7) and lets more stand on another: 18.5 % of 10 000 at 30 steps a second, and 3 % with two.

`?mode=bench&compare=1&army=20000` runs the ways one after another on one page. It takes the cap off the frames, and then the
renderer's ms are its wait for the GPU (22 to 63); with the cap they are 6 from near and 14 from far with 20 000.

## How the rest goes

- **The way.** An order is one flow field (`NavGrid`) for everyone it was given to; over open ground they go
  straight, so an army keeps its ranks, and round whatever is just ahead (`nav.js`, `wayTo`). Whoever chases somebody, digs or
  goes to a vehicle shares the field of its 256 px square: the navigation keeps 64, and an army's would be thrown away.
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
  through a tank's roof. The corn is not, and a tank lays down what it drives over (`vehicle.js`, `flatten`). `tools/tankWalls.js` and `tools/tankOrder.js` set it all up to be looked at, and `tools/tankEnd.js` blows one of each up.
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
| `wreck.js` | a tank's end: the burnt hull, the turret that flies off, the pieces on fire |
| `flames.js` | every fire, the fireballs of the blasts and the flamethrower's jet: tongues and balls of fire that look drawn, each one a particle |
| `aim.js` | whom to fight |
| `watch.js` | who is where, on a coarse map: for the fog, and for whoever has a tank or a building near |
| `arms.js` | the weapons, what a bullet does where it hits, the blasts and the fires |
| `nav.js`, `dodge.js` | the way there, and round whoever is on it |
| `crowd.js` | how people walk, stand and turn |
| `maze.js` | `?maze=1`: a battlefield of walls, to measure on |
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
| `film.js`, `tools/film.mjs` | the war as a film: its shots, what falls and when; and what records it |
| `tools/play.mjs`, `gait.mjs`, `sim.mjs` | pictures of the game as it is told to go; how people walk; a whole war with nobody drawing |

`demos/tests/warScene.test.js` runs the ones that touch no engine: the map's layout, how people get by one another, the river, what a tank leaves, the numbers, the levels, the queues, the walls' lines, the gates, the missions' steps, the
formations, the debug panel's numbers and the files.

## Art and sound

The APC is the owner's (Facundo Saiegh's), painted in two colours; the other turrets were drawn over it by a script. The people come from
his generator, [characters.lpc](https://github.com/brotochola/characters.lpc) (each file holds its LPC credits), without their light
maps and flattened by `tools/flatten_lpc.py`, which also puts the workers' pickaxe, axe and scythe and the menders' hammer in
their hands (LPC's; the files credit them). The buildings, the gold and the title were drawn by Gemini; the bridge, the water and
the walls, with their heights (`tools/walls.py`), the tanks' heights (`tools/tanks.py`), what is left of them (`tools/burnt.py`) and the flames and the balls of fire (`tools/flames.py`), by scripts. `sounds/` was made with a script. The farm, the crops, the
trees and the smoke and the dirt of the blasts are other demos'.
