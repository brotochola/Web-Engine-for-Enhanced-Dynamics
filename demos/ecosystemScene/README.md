# Ecosystem

A land made with Perlin noise, and the plants and animals that live on it. It is to look at: a few of each are let loose, and
the panel shows what becomes of them. It starts from the idea of `ecosystem_simulator` (2022), on WeedJS.

`npm run dev`, then `/demos/?scene=ecosystem`. Drag, WASD or the arrows move the view; the wheel or a pinch zooms.

## The rules

- **Soil** (`soil.js`): the land is cut in plots of 32 px, and one plant fits in each. What a plot can give is its fertility (by
  rain, warmth and height: `land.js`) less what was taken from it. Under a plant it is spent; bare, it comes back.
- **A plant** (`plant.js`) grows by what its plot gives and shrinks by what living costs. Big enough, it throws seeds: most near, a
  few far. It dies when its soil is spent, or when it is eaten whole.
- **An animal** (`animal.js`) spends energy to live, more with its size and its age, and to walk. Hungry, it goes to the nearest
  plant worth it; with none in sight, towards where more grows. At no energy it dies. With energy to spare it gives birth, alone,
  and gives part of it to the young, which takes after it in size, speed and colour.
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
| **2. Energy** | done: plants, soil, eating, hunger, age; births without genes, so that there is something to watch |
| 3. Genes | a sequence of numbers; how they combine gives the colour and every trait; two parents, mutation |
| 4. Hunting | attack, flight, carrion |
| 5. Balance | runs of many generations, until it holds by itself |

## How it runs

- **The land** is a `SharedResource`, four bytes a cell of 16 px (height, wet, warm, fertile); the ground's shader draws the same
  bytes as a picture. The page makes it as the scene loads.
- **An animal decides once in 10 frames, a plant once in 200** (`static tickInterval` and `static tickAll`), a share of them each
  frame. Without a physics engine nothing would move an animal between its ticks, so `Walk` (`walk.js`), one pinned to each logic
  worker, adds every animal's velocity to its place every frame.
- **A bite does not wait for the plant's tick**: the animal takes the life off the plant's column there and then. The plant only
  removes itself, in its own tick.
- **Neighbour lists last 20 frames** and only animals have one. A list says who is near; their places are read as they are.
- **Keeping apart**: an animal looks at where it and each neighbour will be at its next tick. If they would stand too close it
  gives half of the way, and the neighbour the other half. It is not solid as bodies are: some still touch in passing.
- **The counts** (`census.js`) are mailboxes any worker adds to; the averages on the panel (`hud.js`) come from a sample.

## Art

The corn is Cops & Crops' (`demos/survivorsScene/img`). `img/` holds single pictures cut from sheets in `demos/img/objetos`: the
wheat and the tuft from `gandalfhardcore_platformer`, the sunflowers from `cainos_village_props` (their credits are in
`demos/img/objetos/credits`). Which one a plant wears goes by the rain and the warmth where it sprouts (`plantKinds.js`).
