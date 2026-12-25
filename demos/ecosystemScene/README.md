# Ecosystem

A land made with Perlin noise, and the plants and animals that live on it. It is to look at: a few of each are let loose, and
the panel shows what becomes of them. It starts from the idea of `ecosystem_simulator` (2022), on WeedJS.

`npm run dev`, then `/demos/?scene=ecosystem`. Drag, WASD or the arrows move the view; the wheel or a pinch zooms.

## The rules

- **Soil** (`soil.js`): the land is cut in plots of 32 px, and one plant fits in each. What a plot can give is its fertility (by
  rain, warmth and height: `land.js`) less what was taken from it. Under a plant it is spent; bare, it comes back.
- **Genes** (`genes.js`): a genome is a sequence of numbers, 24 for an animal and 16 for a plant, and no gene means anything by itself.
  A fixed table mixes them: every trait, and the colour, is a sum of some genes and of some pairs multiplied. A child has each gene
  from one parent or the other, now and then changed. Two whose genomes are too far apart cannot breed: that is all a species is.
- **What each trait costs** is in `animalBody.js` and `plantBody.js`. An animal's speed, sight, bite, digestion, resistance to poison
  and long life share one budget. A plant that stands many climates is never at its best in one; one that grows fast spends its
  soil fast; poison slows it; its seeds are many and weak or few and strong.
- **A plant** (`plant.js`) grows by what its plot gives and how the climate suits it, and shrinks by what living costs. Adult, it throws
  seeds, crossed with a neighbour of its species if there is one. It dies when its soil is spent, or when it is eaten whole.
- **An animal** (`animal.js`) spends energy to live, more with its size and its age, and to walk. Hungry, it goes to the nearest
  plant worth it; with none in sight, towards where more grows. At no energy it dies. With energy to spare it looks for a mate, and
  the two give the young part of theirs.
- **Leaves or meat**: one gene mix says what an animal lives on, and one half way gets little out of both. Who hunts wears a dark
  rim. It goes for the bodies of the dead and for the living of other species that it dares to attack (its bite, its size and its
  boldness against the other's size), runs faster than it walks, and pays for it.
- **The hunted** see a hunter from as far as their fear says, drop what they were at and run. Struck, a bold one strikes back. The
  strikes take energy; at none, it falls.
- **A body** lies where it fell, with less on it if it starved. It is eaten or it rots, and then it feeds its plot.
- **Seeds travel in dung**: one that ate a plant whole carries a seed of it and leaves it wherever it goes. On sand, on tired soil
  or under another plant the seed is lost. The dung feeds a bare plot.
- What holds them down is food and soil. The pools (`?maxAnimals`, `?maxPlants`) are meant to be out of reach, and the panel says
  so when one is not.

**To tune it**, every number of these rules is in `rules.js`, and each can go in the page's URL by its name:
`?plant.growsIn=12&animal.rest=40`. The rest of the page's parameters (how many, the land's size, the seed) are in `params.js`.

## What there is

| Stage | |
|---|---|
| 1. The land, and everyone on it | done |
| 2. Energy | done: plants, soil, eating, hunger, age |
| 3. Genes | done: of animals and plants |
| 4. Hunting | done: attack, flight, carrion |
| 5. Balance | runs of many generations, until it holds by itself |

## How it runs

- **The land** is a `SharedResource`, four bytes a cell of 16 px (height, wet, warm, fertile); the ground's shader draws the same
  bytes as a picture. The page makes it as the scene loads.
- **An animal decides once in 10 frames, a plant once in 200** (`static tickInterval` and `static tickAll`), a share of them each
  frame. Without a physics engine nothing would move an animal between its ticks, so `Walk` (`walk.js`), one pinned to each logic
  worker, adds every animal's velocity to its place every frame.
- **A plant never moves**, and says so (`static isStatic`): the spatial grid and the culling look at the few that sprout or die on
  a frame, not at all 200 000.
- **A bite does not wait for the plant's tick**: the animal takes the life off the plant's column there and then. The plant only
  removes itself, in its own tick.
- **A strike does wait for the struck one's tick**: it adds to its `hurt`, and that animal alone takes it off its energy and falls. So
  no two workers settle one death.
- **Neighbour lists last 20 frames** and only animals have one. A list says who is near; their places are read as they are.
- **Keeping apart**: an animal looks at where it and each neighbour will be at its next tick. If they would stand too close it
  gives half of the way, and the neighbour the other half. It is not solid as bodies are: some still touch in passing.
- **The counts** (`census.js`) are mailboxes any worker adds to; the averages on the panel (`hud.js`) come from a sample.

## Art

The corn is Cops & Crops' (`demos/survivorsScene/img`). `img/` holds single pictures cut from sheets in `demos/img/objetos`: the
wheat and the tuft from `gandalfhardcore_platformer`, the sunflowers from `cainos_village_props` (their credits are in
`demos/img/objetos/credits`). Which one a plant wears, and its tint, come from its genes (`plantBody.js`).
