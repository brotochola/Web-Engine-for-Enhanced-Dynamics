# Logic0's entity lists kept by the particle worker (E-657): a plan

Status: closed on 2026-12-28 by E-726, with nothing of it built: logic0 keeps no list of the living any more, so there is
no merge to move. Each thread that wants a list looks at `Transform.active` itself (`src/core/livingList.js`). What follows is
the plan as it stood. Register row E-657. Its split with the lighting worker
(E-563) was decided on 2026-12-14: see "The MiscWorker and the lighting worker".

**Where it stands (R-2875):** the merge is 6.3 / 10.8 / 7.1 % of logic0's step in Predator calm / fight / night (0.15,
0.54 and 0.21 ms a frame), over the 3 % bar. The particle worker does not start late: it starts on the vsync, 0.1 ms
before main's frame, and R-2507's "16 ms late" was `tests/bench/criticalPath.mjs` putting steps in the frame before
(fixed). LTP-1 is dropped. Since R-2872 no worker waits for another inside a frame, and LTP-2 as written makes logic
wait for the particle worker's merge: the owner chooses between that bounded wait, the lists a frame later with no
wait (a spawn of F ticks at F+2), and parking the row.

The owner's proposal (2026-12-14): the entity lists that logic0 keeps today could be kept by the particle worker.
After DX-GPUDECALS (decals entirely on the GPU) and DX-GPUDECO (every decoration on one GPU path), the particle worker
keeps only the bullets and the navigation, so it will have little to do. The two GPU plans stand: one path for each
job. This plan covers the lists only: one path, in the particle worker, and no copy of the merge left in logic0.

Related:
- DX-GPUDECALS ([`GPU_DECALS_PLAN.md`](./GPU_DECALS_PLAN.md)) and DX-GPUDECO
  ([`GPU_DECORATIONS_PLAN.md`](./GPU_DECORATIONS_PLAN.md)): what takes the particle worker's other jobs away.
- E-646 (the particle worker's free time, answered 2026-12-12): no share of spatial or pre-render pays (R-2507, R-2522,
  R-2676).
- E-208: list updates through a SAB ring.
- E-125: the spawn batch sorted by index, an index reused at once kept once.
- E-344: a despawn batch compacts each list once.

## In short

- **What logic0 does with the lists today.** At the start of each frame, logic0 takes every logic worker's spawns and
  despawns from the last frame, merges them into the entity lists, and publishes the precomputed queries. No game
  code runs in it, and it runs in series on one worker, so it can move.
- **What changes.** The particle worker does that merge instead, between the end of the logic workers' frame and the
  start of the next one. Logic0 keeps what calls the game's code: setting up the page's spawns (`onSpawned`) and
  despawning orphaned children (`onDespawned`).
- **One path.** The particle worker always exists (`scene.js` connects it to every logic worker without a
  condition), so the lists have one writer, the particle worker, in every scene.
- **What stands in the way.**
  - (Wrong, R-2875: it starts on the vsync; the tool misread it.) The particle worker starts its frame about 16 ms late
    on a third of Predator's frames (R-2507): it must be woken
    by logic's bell. Since R-2872 no worker sleeps on that bell by default (physics's `waitForLogic` is gone; only
    `spatial.startOn: 'logicDone'` reads it), and a wake inside the vsync is the hand-off the owner's rule of R-2869
    forbids: the wake needs his word first.
  - The writer of the lists moves: every path that merges today (the frame, `despawnAll`, `clearAll`, `restoreSave`,
    the start's spawns) has to go through the particle worker.
- **Measure first (LTP-0).** On record, logic0 had all 4 of the 361 frames over 16.7 ms in Predator light3d by night
  (R-2497). It is not yet known how much of logic0's step the merge is.

## What logic0 does with the lists today

From `LogicWorker.update` (Phase 0, logic0 only) and the other logic workers' frame end.

1. **During the frame,** every logic worker queues its own spawns and despawns (`queueSpawnListUpdate`,
   `queueDespawnListUpdate`).
2. **At the end of its frame,** each worker but logic0 pushes them through its ring (`sendListUpdatesToLogic0`,
   E-208), or by message when the ring is full.
3. **At the start of the next frame, logic0:**
   - `_drainOrphanedChildren`: despawns the children whose parent physics found gone (DX-PARENT). The game's
     `onDespawned` runs. **Stays in logic0.**
   - `_drainSpawnCommandRing`: sets up the spawns from the page, and those with no owner, at their reserved index. The
     game's `onSpawned` runs. **Stays in logic0.**
   - `_drainListUpdateRings`: the other workers' rings into logic0's queues. **Moves.**
   - `processListUpdates`. **Moves.**
     - It takes the batches that came by message.
     - Despawns first, then spawns.
     - Each batch is sorted by index (the typed array's own sort), then merged into `activeEntitiesData` and each
       type's active list.
     - Then the query version moves and the precomputed active queries are published
       (`_publishPrecomputedActiveQueries`).
4. **By message, logic0 also merges for** `despawnAll`, `clearAll`, `restoreSave` and the start's
   `drainSpawnCommands`. **They move with it.**

Readers of the lists: every logic worker reads the type lists in its ticks; spatial, particle and pre-render read
`activeEntitiesData` (`docs/guide/MEMORY_STRUCTURE.md`).

## The proposal

**Frame F, after the logic workers:**
1. Every logic worker, logic0 included, pushes its spawns and despawns of F through its own ring. Logic0 gets a ring
   like the others.
2. It rings the frame chain's bell, as today (`afterUpdate`).
3. The particle worker wakes on the bell once every logic worker is done (the count `spatial.startOn: 'logicDone'`
   reads).
4. It drains every ring, merges (despawns, then spawns, the same sort and the same order rules), publishes the queries,
   and stores a "lists of F" word.

**Frame F+1:** logic0 and the other logic workers check the word before their ticks. If the lists are not ready, they
wait with a bound under 1 ms (the Windows rule for waits).

**The message paths** (`despawnAll`, `clearAll`, `restoreSave`, the start's spawns): the instances' hooks stay on their
logic worker, and the list part becomes a batch in the same rings, merged by the particle worker. No second merge
anywhere.

**Unchanged:**
- the order rules: despawns before spawns, and an index that was freed and reused at once (the LIFO free list) is
  skipped, as today (E-125, the comment on `_processDespawnSoA`);
- the lists' content and order: bit-identical to today's, with a parity test.

## What stands in the way

- **The wake.** The particle worker starts about 16 ms late on 37 % of Predator's frames and on nearly all of Boids'
  (R-2507). Its wait was not read then.
  - Until R-2872 physics slept on logic's bell (the frame chain's `[2]`); the bell is now read only by
    `spatial.startOn: 'logicDone'`, off by default.
  - The particle worker would wait on the same bell: a worker handing off to another inside one vsync, which R-2869
    rules out. The owner decides before LTP-1.
- **When the lists are read.**
  - Today the merge of F's updates happens at the start of F+1. In `logicWorker.js` I found no wait between it and the
    other logic workers' ticks: they seem to start together. LTP-0 confirms this from the code.
  - With the merge in the particle worker, the lists are ready earlier than today on most frames. The word and its
    bounded wait cover a late one.
- **The particle worker's other work.** After DX-GPUDECALS and DX-GPUDECO it keeps the bullets' tick and the
  navigation.
  - A flowfield or A* request comes in bursts.
  - The merge runs first after the bell, so a navigation burst does not delay the lists.
- **No spare core.** In Predator's worst case, physics (4 threads) and spatial (2) are near full (R-2719).
  - The merge then shares the cores with them.
  - A win has to show in the frame's critical path, not only in logic0's step.
- **The phone.** The Moto g84 (Snapdragon 695) has 2 big cores and 6 small ones. A thread woken each frame by the bell
  may land on a small core. Measure there before keeping anything ([`PHONE_PLAN.md`](./PHONE_PLAN.md)).

## The order of work

### LTP-0: measure, no engine code

- **Scenes:**
  - Predator: `crowd=2.5` (calm), `crowd=2.5&mix=1` (fight), `crowd=2.5&light3d=1&hour=22` (where R-2497 saw
    logic0's long frames);
  - `spawnStormScene` with `?logicWorkers=2` (the list updates from another worker, E-208's load);
  - `queryChurnScene`.
- **For each scene:**
  - `tests/bench/runFramePhase.mjs`: which worker finishes last, logic0's and logic1's finish (p50, p95, p99), and
    which worker owns the frames over the period;
  - a CPU trace of logic0 (`summarizeChromeCpuTrace.mjs`): the merge (`_drainListUpdateRings`, `processListUpdates`,
    the queries' publish) against the rest of its step, on average and on its long frames;
  - logic0's `STEP_MS − WAIT_MS` against logic1's. The difference is logic0's work in series.
- **Read in the code:**
  - the particle worker's wait at the start of its frame (why it starts 16 ms late);
  - whether the logic workers wait for logic0's merge today.
- **What it decides.** The plan goes ahead if the merge is a share of logic0's step that matters: 3 % or more on
  average, or 1 ms or more on its long frames. Otherwise the row closes with the numbers.

### LTP-1: the particle worker woken by logic's bell (dropped, R-2875: it already starts on the vsync)

- A change of its own: the particle worker starts its frame on the bell, as `spatial.startOn: 'logicDone'` does.
- `runFramePhase` shows it starting with the bell. It stays if no primary worker gets 3 % or more worse.

### LTP-2: the lists in the particle worker

- Logic0 gets a ring of its own. The particle worker drains every ring after the bell, merges, publishes the queries
  and stores the "lists of F" word. The logic workers check the word, with the bounded wait.
- The message paths go through the same rings. Logic0's merge code is deleted, not kept as a fallback.
- **Tests:**
  - a parity test: the lists identical to today's over a recorded sequence, with an index reused at once and a
    despawn then a spawn of the same index;
  - `npm run test:node` and `npm run test:demos`.
- **Measure:** ABAB on the scene LTP-0 found. Primary: logic0's `STEP_MS − WAIT_MS` and the critical path's p95 and
  p99 (`runFramePhase`). Predator as the regression guard.

### LTP-3: the phone

LTP-1 and LTP-2 on the Moto g84 with DX-ANDROID's tools.

## Not in this plan

Reading `logicWorker.js` found two more pieces of logic's engine work that call no game code. Neither is proposed;
each would get its own row only if LTP-0's traces show it costing.
- **The contact ring.** With N logic workers, each walks the whole contact ring and keeps its share. One walk split
  by worker would do it once; the callbacks would stay on the logic workers.
- **Smaller pieces.** `Tween.tick`'s arithmetic, and `GpuParticleFollow.tick`, which writes to its worker's own emit
  ring.

The rest of logic's engine passes (collisions, messages, screen, directions, animation ends, impacts) end in a call to
the game's code. That code lives on its logic worker, so those passes stay there.

## The MiscWorker and the lighting worker

Decided by the owner on 2026-12-14: **two plans, two workers.** This plan is the MiscWorker's (the particle worker
turned into the engine's chores worker). The light's CPU work goes to a worker of its own, E-563
([`LIGHTING_WORKER_PLAN.md`](./LIGHTING_WORKER_PLAN.md)), one or two frames behind the sprites. That plan's section
"The lighting worker and the MiscWorker" holds the inventory of work a helper could take, with what each piece reads,
when it can start and the delay it tolerates.

- **The MiscWorker's work:** the entity lists' merge and the queries' publish (this plan), bullets, navigation (flowfields,
  A*, the walkability rebuild) and cell sleeping. Later, only if LTP-0's trace shows it: the contact ring's split (see
  "Not in this plan").
- **Not the MiscWorker's:** anything of the light or the render queue. E-646 (the particle worker's free time) left "a
  part of pre-render" as a candidate; the lighting worker takes it.
- **Why not one worker for both:** their deadlines clash. The lists must be merged between logic's bell (about 2 ms into
  the vsync) and the next logic frame, which waits for them under 1 ms. The light pass starts at the vsync's start and
  holds its thread 1 to 4 ms, up to 2 ms inside one kernel call. Their wake, memory and tolerance differ too.
- **What the two plans share:**
  - **The first sitting.** LTP-0 and LW-0 use the same tools and three of the same scenes (Predator calm, fight, and
    light3d by night): one sitting, two records.
  - **The order of the worker-kind edits.** Both touch the same lists of worker kinds (`LIGHTING_WORKER_PLAN.md`,
    "Appendix: adding a worker kind"). LW-5 (the lighting worker's kind) goes first; the rename to `MiscWorker` after
    it, never at once.
  - **One run at the end** with both built, on 4 cores and on the phone.

## A question for the owner

With decals and decorations gone and the lists added, the particle worker becomes the engine's chores worker:
bullets, navigation and the entity lists. Its name says less of what it does. A rename touches the stats and the docs,
and any public name is the owner's decision. It is not part of this plan.

The owner proposed `MiscWorker` (2026-12-14). **Decided 2026-12-15 (R-2854): the name is `MiscWorker`.** The plan
starts right after the lighting worker's plan is done (R-2853).
