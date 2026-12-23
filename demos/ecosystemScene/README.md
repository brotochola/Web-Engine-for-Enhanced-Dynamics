# Ecosystem

A land made with Perlin noise, and the plants and animals that live on it. It is to look at: there is nothing to play, no one
to follow and no charts. It starts from the idea of `ecosystem_simulator` (2022), on WeedJS and with many more of everything.

`npm run dev`, then `/demos/?scene=ecosystem`. Drag, WASD or the arrows move the view; the wheel or a pinch zooms.

By default 100 000 animals and 200 000 plants on a land 32 768 px wide. The engine's ceiling is 1 048 575 entities:
`?animals=300000&plants=700000&land=4096` loads. The rest of the page's parameters are in `params.js`.

## What there is

| Stage | |
|---|---|
| **1. The land, and everyone on it** | done: the land, plants that grow, animals that wander, keep apart and stay out of water and rock |
| 2. Energy | animals spend it to live and to move, eat plants, and die without it |
| 3. Genes | a sequence of numbers; how they combine gives the colour and every trait; two parents, mutation |
| 4. Hunting | attack, flight, carrion |
| 5. Balance | runs of many generations, until it holds by itself |

## How it runs

- **The land** (`land.js`) is a `SharedResource`: four bytes a cell of 16 px (height, wet, warm, fertile). Four copies of
  `LandWorker` make it before anything spawns. The ground's shader draws the same bytes as a picture.
- **An animal decides once in 10 frames, a plant once in 20** (`static tickInterval`), a share of them each frame. Without a
  physics engine nothing would move an animal between its ticks, so `Walk` (`walk.js`), one pinned to each logic worker, adds
  every animal's velocity to its place every frame.
- **Keeping apart** (`animal.js`): an animal looks at where it and each neighbour will be at its next tick. If they would
  stand too close it gives half of the way, and the neighbour the other half. It uses each one's own size, which
  `NeighborAggregates` (one radius a class) does not. It is not solid as bodies are: some still touch in passing.
- **Plants are not in the spatial grid** (`plant.js`): the grid holds what has a sprite or a collider, and a plant is an entity
  drawn by a decoration. `Decoration.queryCircle` finds them.
- **Ids follow the land** (`EcosystemScene.settle`): both are spawned in the order of a Z-order curve, so those who live close
  are close in memory.

Measured on 23 December 2026 on 2 shared cores with nothing drawn, 100 000 animals and 200 000 plants, one spatial worker,
ms a step of the spatial worker (its wall time: the machine has more threads than cores, so read them against each other):

| | Spatial worker, ms |
|---|---|
| Plants in the grid, ids at random | 54 |
| Plants in the grid, ids along the curve | 41 |
| Plants out of the grid, ids along the curve | 24 |
