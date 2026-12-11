# DX-SIMD — where else lanes can pay

Filed 2026-12-11 at the owner's word, after E-607 (`Ray.hasLineOfSight` in C): plain C was 1.46 times the JavaScript, and
a float32 screen over four candidates took it to 3.3. A read of every kernel and of the hot JavaScript for the places the
same idea reaches. Nothing here is built or timed.

**What decides (the owner, 2026-12-11):** the goal is the best engine on the web for whatever a developer builds with it: more
particles, more entities, more bullets, more rays. It is not Predator. So each row is judged in the scene that loads its
feature, and Predator only guards against a loss. The cheap rows are approved: build them. The dear ones first show that
they are worth their cost.

| Order | Row | Worker | Expected at the worker | What a game gets more of | Cost |
| --- | --- | --- | --- | --- | --- |
| 1 | E-614 the other rays on E-607's kernel | logic | −40 % in `rayStress` | rays | small, after E-607 |
| 2 | E-611 the bullets' cast with E-607's screen | particle | −10 to −20 % with compound props | bullets | small, after E-607 |
| 3 | E-613 neighbour aggregates: one division, then lanes | spatial | −2 to −4 % in Boids | flocking entities | very small |
| 4 | E-615 the scan for colliders that moved, four at a time | spatial | −20 to −40 % in `stationarySpatialWide` | entities in games without physics | medium |
| 5 | E-616 the grid rebuild: a screen drops the entities of other workers' rows | spatial | −3 to −10 % | moving entities | medium |
| 6 | W15 again: the pose publish as a SIMD walk of the slots | physics | −4 % in Boids (0.4 ms) | moving bodies | medium: columns move into Box2D's memory |
| 7 | E-609 sprites collected and persisted four ids at a time | pre-render | −15 to −30 % in `bunnyMark` | plain sprites | medium |
| 8 | E-610 compound solids: their edges in lanes | pre-render | −8 to −14 % in `compoundVisPoly` | shadow casters of many edges | medium |
| 9 | E-608 LiquidFun's contact search over particles sorted by cell | physics | −7 to −18 % in `liquidFunStress` | water | large: its first read decides |
| — | E-612 the neighbour gather's reject in lanes | spatial | −2 to −5 %, a tie is likely | entities with neighbours | medium: not worth it today |

Every gain is an estimate from reading; the premises are records.

## What E-607 taught

- **The lanes pay as a screen, not as the whole test.** Four candidates go through a cheap float32 test with slack that
  only says "surely not". The survivors take today's exact test in their old order, so the answer keeps its bits.
- It pays where most candidates are rejected and each reject costs arithmetic. Where a reject is one load and a compare, or
  the time goes into waiting for memory, it does not.
- Gathers cost four loads a column. Where the data already sits in a row (runs of ids, sorted cells), the layout gives more
  than the lanes: judge them apart.
- A call into wasm costs 4 to 5 ns. One call a ray is nothing; one call a setter is all of it.

## Rules for every row

1. **Kernel first**, from the microbench named: today's code against the variant, the same output by checksum, in d8 or
   Chrome. Node's V8 is older and misleads (R-2436). Under 1.2 times, the row closes.
2. **Then a small stress scene that does that one thing** (the owner, 2026-12-11), not only a big scene where it has a
   share: one worker, one load knob, nothing else running. The table below names each one. A row that has none gets one,
   in a commit of its own before the change.
3. **One sitting for the cheap rows together**, 4 pairs a row, with Predator at crowd 2.5 once as the guard. A row stays
   if its kernel won, its answers are the same and no worker is 3 % worse.
4. **A large row reads its premise again before any code** (E-608: the split by pass in Chrome). If the share is not there,
   it closes.
5. A variant for some scenes is a loop of its own, chosen once a call. It never goes as a branch into a loop that other
   scenes run.
6. One path at the end: the old loop leaves if the new one covers it.

| Small scene (`tests/bench/stressScenes/`) | Knobs | For |
| --- | --- | --- |
| `rayStressScene` | `?kind=sight|linecast|cast|castAll&casts=N&obstacles=N` | E-607, E-614 |
| `bulletStressScene` | `?shapes=pieces&bullets=N` | E-611 |
| `neighborAggregatesStressScene` | `?entities=N` | E-613 |
| `stationarySpatialWideScene` | `?entities=N` | E-615 |
| a moving grid with two or more spatial workers: to make | `?entities=N` | E-616 |
| `ballsHeavyStressScene`, and Boids for slots with holes | bodies | W15 |
| `bunnyMarkStressScene` | `?bunnies=N` | E-609 |
| `compoundVisPolyStressScene` | `?ringSegments=N` | E-610 |
| `liquidFunStressScene` | `?water=N` | E-608 |

## E-608 — LiquidFun finds its contacts on particles sorted by cell

`lf_particle_system.c` in the Box2D fork: `BuildGrid`, `FindContactsRange`, `FindParticleContacts`.

- **Today:** a hash of linked lists. Each particle hashes 9 cells and walks each list in scattered order.
- **Premise:** the search is 60.7 % of the LiquidFun step (LIQUIDFUN_HYPOTHESES.md, 2026-09-14, Node, 12 753 particles).
  `liquidFunStress ?water=1.5` physics is 7.3 ms (R-2395). In Chrome the step was never split by pass, and how much of the
  physics worker it is there is not on record. **Both are the first read, and can end the row.**
- **Build:** a counting sort into cells by rows, x, y and id side by side. The three cells of a grid row become one run, so
  a particle reads 3 runs instead of 9 lists. First scalar over the runs, then four lanes over them, timed apart.
- **Arithmetic:** a search 1.3 to 1.7 times as fast, less 2 to 4 % for the sort, is −10 to −22 % of the LiquidFun step.
- **Before:** H29 gathered distances four at a time from the lists: +1.6 %, dropped. Its report names this layout as the
  next step.
- **Must hold:** the same contacts in the same order (each cell keeps its ids descending); the SIMD and the no-SIMD build;
  the other readers of `cellHead` and `next`. The fork builds with `-ffast-math`: compare the contact lists, do not assume.
- **Kernel:** `liquidFunPassProfileMicrobench.mjs`. **Scenes:** `liquidFunStress ?water=1.5` and `liquidFunBodyCouple`.

## E-609 — sprites collected and persisted four consecutive ids at a time

`preRenderCollect.c` (`walk`), `preRenderEmit.c` (`persist_walk`).

- **Today:** one sprite at a time: five pose words compared and stored, then key, type and index.
- **Premise:** in `bunnyMark`, collect was 43.9 % and persist 17.0 % of pre-render (R-0903). At 350 000 sprites the worker
  is 5.9 ms (R-1998).
- **Build:** a type's active list is kept sorted, so `ids[k + 3] - ids[k] == 3` proves four neighbours, whose columns load
  and compare as lanes with no gather. For plain sprites only (no bodies, no y-sort); anything unusual in the four takes
  today's row.
- **Arithmetic:** collect 1.3 to 1.8 times and persist 1.2 to 1.5 save 1.1 to 2.1 ms of 5.9. Memory may cap it.
- **Know before starting:** the GPU limits `bunnyMark` first. This frees a worker; it may not add sprites.
- **Must hold:** identical bits, the `differs` flags and NaN included. Predator must not pay.
- **Kernels:** `preRenderCollectWasmMicrobench.mjs` (case `bunny`), then `preRenderPersistWasmMicrobench.mjs --variant keyed`.

## E-611 — the bullets' cast with E-607's screen, and polygon edges two at a time

`bulletTick.c`: `cast`, `shape_distance`, `ray_polygon`, `compound_distance`. It has no lanes today.

- **Premise:** 6.27 ms with compound props (R-2433), 3.7 with circles and boxes. In Predator, 16.8 % of a small worker
  (R-1100): nothing there. The cast's share of the tick is not on record: **read it first**.
- **Build, two changes judged apart:** (a) E-607's screen, its far limit at the closest hit so far; (b) a polygon's edges
  two at a time in doubles, since its vertices and normals are already in a row. Compound props are mostly (b).
- **Why early:** E-607 puts the screen beside these shape tests, so (a) is little new code. It starts after
  E-607 is merged.
- **Must hold:** bit for bit with `tests/reference/bulletTickJs.mjs`.
- **Kernel:** `bulletTickWasmMicrobench.mjs`, `storm` for (a), `pieces` for (b).

## E-610 — compound solids: their edges in lanes, before the bins

`solidSegments.c`, `collect_solid_f32x4`.

- **Today:** the lanes run over an edge's bins, but an edge covers 1.5 to 3 bins, so they are mostly half empty. What an edge
  costs before that is scalar, and half the edges of a closed solid face away and are dropped after paying it.
- **Premise:** 48 % of `compoundVisPoly`'s pre-render (R-1229), 7.5 ms (R-1776).
- **Build:** two edges a step in doubles through placing, facing and range. Only those that survive reach the bins.
- **Arithmetic:** 1.2 to 1.4 times the kernel is −8 to −14 % there. No demo is known to be held by it.
- **Before:** W1 tried lanes over the bins only.
- **Kernel:** `solidSegmentsWasmMicrobench.mjs`.

## E-612 — the neighbour gather's reject in lanes

`spatialGather.c`, `gather`.

- **Premise:** 42.4 % of Predator's spatial (R-1100), before R-2418. Three candidates in four are rejects.
- **Build:** four candidates tested in float32 with slack; a group with no survivor is dropped. An export of its own, so
  Boids keeps its loop byte for byte.
- **Before:** E-147 did this inside the shared loop: Predator −1.8 %, Boids 3 % worse. Since then E-329 tests the range
  before touching the marks, which was half of what stood in the way.
- **Not worth its cost today. Expect a tie:** it waits on memory, and kernel gains here have reached the scene at a tenth to a half of their size. The
  Chrome replay (`spatialGatherReplayKernel.mjs`) on a fresh capture decides; no scene unless it reads 10 % or more.

## E-613 — neighbour aggregates, four neighbours a step

`spatialPublish.c`, `publish_row_agg`.

- **Premise:** the aggregates add 3.04 ms per 100 000 boids (R-2101); Boids' spatial is 7.6 to 7.9 ms.
- **Cheaper first:** each neighbour pays two divisions. One division, still scalar, may take most of the gain.
- **Know before starting:** two lanes and a branchless form both lost on a sister kernel, and sums in lanes change the last
  bits, so the flock moves slightly differently.
- **Kernel:** `neighborAggregatesMicrobench.mjs`.

## Dropped in plain C, worth a second look in lanes

The owner asked, 2026-12-11: ideas once dropped because plain C gained little may have been dropped for want of SIMD. Read
over every C idea of the register that was not kept. Three qualify; the others either had lanes and lost (below), or lose
their time where lanes do not help (atomics, callbacks, work done once at load).

### W15 — the pose publish and its snapshot, a SIMD walk of the slots

- **Dropped 2026-10-22** on an assumed 1.3 times in plain C: 1.8 % of physics. **In lanes it read 3.2 times** (R-2434, in
  Node): 608 → 189 µs on Boids' slots, 946 → 610 in Predator's fight, 301 → 157 with every slot a body.
- **How:** 16 slots of `densePositions` at a time; only lanes with a body are written.
- **Cost:** `densePositions`, `seenBodyGeneration` and `bodyGeneration` move into Box2D's memory.
- **First:** the same trial kernel in d8, since Node's V8 flatters or hides (R-2436).

### E-616 — the grid rebuild drops other workers' entities four at a time

`rebuildOwnedRows` and `_rebuildMovedRows`, `spatialWorker.js`.

- **Dropped 2026-10-23 and 10-28 (W6, W7)**: plain C +10.9 % and then a tie, because the writes to the cells are scattered.
  True of the entities it writes. But every spatial worker reads every active entity, works out its bounds, and drops the
  ones whose rows belong to another: with three workers, two in three.
- **Build:** that reject in lanes, float32 with slack: position, half extent, rows, four ids a step. Survivors take today's
  exact path. With one worker there is nothing to drop: the scalar loop, as a loop of its own.
- **Premise:** 29 % of the spatial frame in the gather's bench (R-0685), 12.5 % in Predator (R-0508). Read it again first.
- **Bench:** `spatialRebuildWasmMicrobench.mjs`, whose C copy is stale (R-1248): port today's JavaScript first.

### E-615 — the scan for colliders that moved, in lanes

`_scanColliderBounds`, `spatialWorker.js`: with no physics worker, every frame, it works out each collider's bounds and
compares them with the ones its cells were written from.

- **Never tried in C:** the read for this plan passed over it, as its worker is 2.3 ms (R-0988). That was the wrong test: it
  is 61 % of it (R-1229), and it is what a game without physics pays for every entity, still or not.
- **Build:** most entities did not move, so nothing needs working out: compare the *inputs* (position, rotation, size,
  offset) with a copy of last time's, bits against bits, four consecutive ids a step, no arithmetic. A group that differs
  anywhere takes today's path.
- **Must hold:** the same changed list in the same order; NaN and −0 as today.
- **Cheaper first:** the same comparison of inputs in JavaScript may take part of the gain without C.

## E-614 — the other rays on E-607's kernel

`Ray.cast`, `castWithInfo`, `linecast*`, `castAll`. They are 2 to 3 times as fast on paper and 85 % of logic in `rayStress`
(R-0701). A game of guns, sight and sensors casts many. The grid walk, the screen and the shape tests are E-607's; what is
new is keeping the closest hit, whose distance becomes the screen's far limit. `castAll` returns a list: it comes too only
if little code is its own. One path: the JavaScript walk leaves with its last caller. **Kernel:** `rayMicrobench.mjs`.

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
