# DX-SIMD — where lanes paid

Filed and done on 2026-12-11, at the owner's word, after a float32 screen over four candidates took `Ray.hasLineOfSight`
(E-607) from 1.46 times the JavaScript to 3.3. Every kernel and the hot JavaScript were read for the places the same idea
reaches. Eleven rows were built and stayed, one was built and left out, one was not worth building.

**What decided (the owner):** the goal is the best engine on the web for whatever a developer builds with it, not a faster
Predator. Each row was judged in a small scene that does only that one thing, made when it was missing; Predator only
guarded against a loss.

| Row | What | Worker, on the owner's PC (Chrome, 4 pairs, ms a frame) | Small scene |
| --- | --- | --- | --- |
| E-607 | `Ray.hasLineOfSight` in C | logic 5.88 → 3.16 | `rayStressScene ?kind=sight` |
| E-614 | the casts and linecasts on the same kernel | logic 7.69 → 4.00 and 6.57 → 3.50 | `?kind=linecast`, `?kind=cast` |
| E-611 | the bullets' cast with the same screen | particle 2.48 → 1.79 | `bulletStressScene ?props=8000` |
| E-608 | water's contacts on particles sorted by cell | physics 6.92 → 5.03 | `liquidFunStressScene ?water=1.5` |
| E-617 | water's queries sort only when a particle moved | physics 10.08 → 3.28 | `liquidFunQueryStressScene` |
| W15 | the pose publish | physics 4.62 → 3.98 | `boidsScene`, `freeBodiesStressScene` |
| E-609 | plain sprites four ids at a time | pre-render 1.58 → 0.65 | `bunnyMarkStressScene ?bunnies=60000` |
| E-618 | the collect's cull | pre-render 3.17 → 2.00 | `bigWorldCullStressScene ?sprites=200000&view=0.1` |
| E-610 | compound solids' edges | pre-render 2.23 → 1.76 | `compoundVisPolyStressScene ?ringSegments=64` |
| E-613 | neighbour aggregates | spatial 6.54 → 5.13 | `neighborAggregatesStressScene` |
| E-615 | what moved, in a scene without physics | spatial 4.00 → 3.71 | `stationarySpatialWideScene` |
| E-616 | the grid rebuild's screen with several spatial workers | dropped: 0.1 ms, and none with the default of one | `gridRebuildStressScene`, on `refs/keep/simd-e616` |
| E-612 | the neighbour gather's reject in lanes | not built: it waits on memory, and a tie is likely | a fresh capture for `spatialGatherReplayKernel.mjs` decides |

Each row's numbers, GitHub's machines included, are in its records.

## What they taught

- **The lanes pay as a screen, not as the whole test.** Four candidates go through a cheap float32 test with slack that
  only says "surely not". The survivors take the exact test in their old order, so the answer keeps its bits.
- It pays where most candidates are rejected and each reject costs arithmetic. Where a reject is one load and a compare, or
  the time goes into waiting for memory, it does not.
- **The layout gives more than the lanes.** A gather costs four loads a column. The two largest gains came from data already
  in a row: particles sorted by cell (E-608), and entities whose ids follow each other (E-609).
- **A run of ids needs a way out.** With half the entities dead, tries that find no run cost more than they save: wait 4, 8 …
  256 rows after each failed one, in a function apart from the other scenes' loop. A screen that
  only shortens the list, before the walks, needs no second copy of them (E-618).
- A test that stops early beats lanes that finish it: a polygon's edges two at a time were 1 to 6 % slower (E-611).
- **What was closed on plain C is worth a second look with lanes** (the owner): W15 had been dropped on a guess of 1.3 times.
  E-616 had tied, and stays out.
- **Comparing is cheaper than being told.** A query keeps the positions it sorted and compares them, some microseconds, in place
  of a flag that every writer would have to raise (E-617).
- A call into wasm costs 4 to 5 ns. One call a ray is nothing; one call a setter is all of it.

## Looked at and left alone

- **The facing pass** (logic): an addition to E-597, about 0.1 ms of a worker under 2. E-597's own next step goes first.
- **Had lanes, and lost:** the light stamp's candidate test (E-195, 7 to 10 % slower), the sprite pack's transpose (E-18),
  LiquidFun's distances gathered from lists (H29), the plain neighbour publish (W8a). Not to be tried again as they were.
- **The audio mixer** (W20): lanes would fit, but 128 voices take 0.1 ms of 2.67 on a thread nothing waits for.
- **The command ring's drain** (W17) is atomics, **contact dispatch** (W18) is the game's callbacks, and **triangulation and
  the atlas bake** (W21) run once at load.
- **Box2D:** the contact solver and the tree rebuild are four wide already. Finalize, collide and recycling wait on
  scattered memory. The integrate loops are small at one substep.
- **The rest of LiquidFun** (solvers, pressure, weight): order matters, 1 to 11 % each.
- **The lights' kernels, particles, sway, decals, painter radix, atlas pixels:** in lanes already; R-2348 found no light
  kernel left to widen.
- **`publish_batch`, `emit_rows`, `meshCorners`:** loads and stores, no arithmetic to widen.
- **The grid rebuild, flowfield, A\*, tweens, contact dispatch, state machines:** scattered writes, queues, or a game's own
  code.
