# DX-CUSTOMWORKER — a game's own workers (`WEED.CustomWorker`)

Filed 2026-12-05 at the owner's request, after a talk about the DX. **Built on `dx/customworker` on 2026-12-07
(CW-0 to CW-7, "State" below); not merged.** It changes the public API (a new export, a new scene static, new message
calls), so the owner approves the shape before anything merges. He
answered every open question on 2026-12-07 (at the end). It comes after DX-MESSAGES (MESSAGES_PLAN.md: one way
to message anything, `send` everywhere and `sendFast` to entities), whose calls a custom worker uses.

## What it is

A game declares workers of its own next to the engine's. A **weather** worker updates temperature and light per floor
cell, a floor shader draws them, and it swaps the grass decorations' sprites as the seasons turn. An **economy** worker
steps prices twice a second. A **routing** worker answers "route from A to B" requests from vehicles. A **map** worker
generates the next part of the world.

What it gives that the engine lacks today: **work off the frame chain**. The nearest thing today is a manager entity
pinned to one logic worker (`forceProcessOnLogicWorker`) that writes a `SharedResource`. But the logic workers are in
the frame chain: physics waits for every logic worker's frame on every vsync (`physics.waitForLogic`), so a 40 ms tick
holds up the whole frame, or turns the chain's waits off for 120 frames. A custom worker runs at its own pace and
never holds up a frame. A 200 ms step there leaves the game at 60 fps.

## What the owner decided (2026-12-05)

- **A class.** The game writes `class WeatherWorker extends WEED.CustomWorker` and declares it on the scene. The engine
  makes the Worker, loads the game's module into it and runs it. The game never writes `new Worker`, a script path or
  `onmessage`.
- **Full access, the developer's responsibility.** A custom worker reads and writes what a logic worker can: every
  shared buffer, `Camera`, `Mouse`, `Keyboard`, `Gamepad`, `Sun`, `Decoration`, `TileMap`, `Layer`, every component
  (`Transform`, `RigidBody`, `Collider`, `SpriteRenderer`, `DecorationComponent`…) and every `SharedResource`.
  The engine does not guard against two writers on one field: that is the game's bug, and the game's to avoid.
- **No instances by default.** The worker uses the index statics (`Transform.setPosition(i, x, y)`,
  `RigidBody.setVelocity(i, vx, vy)`, `Decoration.setAlpha(id, a)`, `MySoldier.send(data, i)` from DX-MESSAGES).
  `GameObject.get(i)` makes the instance the first time code asks for it, as on the page and in logic.
- **A single world thing is a `SharedResource`, not an entity.** Entities are for many things of one kind. World state
  (weather, the map's cells, the economy) goes in a `SharedResource` subclass with static methods, which every worker
  already loads with the scene module. No "WorldEntity" with a "WorldComponent".
- **Same names, same API** as the engine's workers: `fixedFps` and `noLimitFPS` mean what they mean in
  `config.logic` or `config.spatial`, and `rng()` is the random source (each worker already gets its own seeded stream:
  `AbstractWorker.initSeededRandom`).
- **Messages to a custom worker (owner, 2026-12-06): `WeatherWorker.send(data, workerIndex)`.** A static on the
  game's class, the same call from an entity (with or without instances), the scene, the page or another worker.
  `data` is anything, as with every `send` of DX-MESSAGES: a number, a string, an object, an array (structured-cloned). The
  engine imposes no names table (`static messages` is not needed) and adds no sender: a game that wants one puts it in
  `data`, and its own enum of message kinds if it wants one. `workerIndex` is optional.
- **Not a job system.** No task pool, no job stealing, no job handles with dependencies. A custom worker lives as long
  as its scene.
- **No thread priorities.** Each developer decides how to use their threads; the web has no priority control anyway.

## The API (the proposal)

```js
// worldMap.js: the world's state, one per scene, read and written by any thread
export class WorldMap extends WEED.SharedResource {
  static temperatureAt(cell) {
    return WorldMap.temperature[cell];
  }

  static setSeason(season) {
    WorldMap.season.store(season);
    // ...recompute temperature[] and light[] per cell
  }
}
```

```js
// weatherWorker.js
export class WeatherWorker extends WEED.CustomWorker {
  async create() {
    // every buffer is bound: Transform, Decoration, Camera, WorldMap... A worker may load its own wasm here.
  }

  update(dtRatio, deltaTime) {
    WorldMap.setSeason(this.seasonAt(Time.simNowMs));
    Layer.get('floor').updateTexture('temperature', WorldMap.temperature); // the floor shader samples it
    for (const id of this.grassIds) DecorationComponent.textureId[id] = this.grassFor(id); // raw column: mine alone
  }

  onMessage(data) {
    // data is whatever the sender passed; this game sends { kind, entity, cell }
    if (data.kind === COLD) Farmer.sendFast([FREEZE, WorldMap.temperatureAt(data.cell)], data.entity); // DX-MESSAGES
  }
}
```

```js
// the scene
class FarmScene extends WEED.Scene {
  static sharedResources = [[WorldMap, { temperature: { type: Float32Array, length: CELLS }, /* ... */ }]];
  static customWorkers = [
    [WeatherWorker, { fixedFps: 2 }],
    [RoutingWorker, { count: 2 }],
  ];
}

// from an entity (with or without an instance), the scene, the page or another worker
WeatherWorker.send({ kind: COLD, entity: i, cell: 12 });  // one copy: it gets it
RoutingWorker.send([FIND_ROUTE, i, from, to]);            // the engine picks the copy
RoutingWorker.send([FIND_ROUTE, i, from, to], 1);         // copy 1, chosen by the sender
RoutingWorker.send(42);                                   // anything structured-cloneable
```

- **Declaration options:** `count` (copies, 1 by default), `fixedFps`, `noLimitFPS`. With neither of the last two the
  worker runs on the display's frames, like every engine worker. `fixedFps: 0.5` is one step every 2 s with a constant
  dt.
- **Hooks**, named like the scene's: `create()` (may be async, and the scene starts once it resolves),
  `update(dtRatio, deltaTime)` and `onMessage(data)`. A class with no `update` gets no frames: it sleeps until a
  message arrives (the message event wakes it), so a request/answer worker needs no extra option.
- **On the instance:** `this.workerIndex` and `this.workerCount` (the copy and how many there are, like a logic
  worker's). It answers an entity, the scene or another worker with DX-MESSAGES's calls (`Farmer.send(data, i)`,
  `Farmer.sendFast(numbers, i)`, `FarmScene.send(data)`, `OtherWorker.send(data)`). On every thread the
  engine sets the class's `workerCount` static to the declared count, so a sender can pick a copy
  (`RoutingWorker.send(data, i % RoutingWorker.workerCount)`).
- **`WeatherWorker.send(data, workerIndex)`**, the one way to message a custom worker:
  - `data`: anything structured-cloneable, as every `send` of DX-MESSAGES takes. It arrives as `onMessage(data)`, a copy the
    worker may keep. The engine adds nothing to it: no name, no sender.
  - It travels by `postMessage` over a `MessagePort` from each thread that runs game code (the page, every logic worker,
    every custom worker copy) to each custom worker copy; `AbstractWorker` already keeps such ports
    (`workerPorts`, `sendDataToWorker`, `handleWorkerMessage`). Messages from one sender to one copy arrive in order.
  - What it costs, from the register: E-213 (path requests moved from a postMessage each to a ring) measured about
    2.9 µs a message on the sending side, and E-208 (list updates moved from a postMessage a frame to a ring) found the
    clones were most of logic0's 33.5 MB/s of garbage. So `send` is for requests and notices, hundreds a second; data
    every frame or in bulk goes in a `SharedResource`, which copies nothing. The guide says so with those numbers.
  - Calling `send` on a class the scene did not declare throws, naming the scene's `customWorkers`.
- **`workerIndex`** (owner, 2026-12-06: the sender may choose, otherwise the engine does):
  - Given (0 to `workerCount - 1`), the message goes to that copy; out of range throws.
  - Left out, it goes to the copy with the **fewest unfinished messages**: sent to it and not yet through its
    `onMessage`. Ties go round robin. The count includes the message a copy is working on, so a copy busy with a 200 ms
    request is skipped; plain round robin would keep giving it its turn while a queue grows behind it. One small SAB
    holds a counter per copy: the sender adds 1, the copy subtracts 1 when `onMessage` returns. The cost is one
    `Atomics.load` per copy on each send.
  - With the engine's choice, one sender's messages can reach different copies and their answers can come back out of
    order. A worker keeps per-entity state in a `SharedResource`, not in its own fields, or the sender picks the copy.
    The guide says so.

## Why a façade and not the worker itself

The owner's starting idea was a `CustomWorker` that extends `AbstractWorker`. Inside, it does: one engine worker
(`customWorkerHost.js`) is an `AbstractWorker` and runs boot, init, pause, the frame clock and the buffers. It makes the
game's class and calls its hooks. The game's class does not inherit `AbstractWorker`, for three reasons:

- Its methods and fields (`initialize(data)`, `handleCustomMessage`, `update(deltaTime, dtRatio, resuming)`, `config`,
  `stats`, `isPaused`…) would become public API. A game field named like one of them breaks the worker, and every
  internal refactor breaks games.
- The worker classes follow the shape rules (every field declared in the constructor, `workerShape.test.js`). A game's
  fields added later would change the worker's map and deoptimize the engine's methods in that thread.
- The game's object stays small and readable: its own fields and the hooks above.

## Items, in order

### CW-0: the survey

Read every place listed in LIGHTING_WORKER_PLAN.md's "Adding a worker kind: every list it touches" (the engine has no
registry of worker kinds; each kind is written into about fifteen lists by hand) and mark which ones a custom kind
needs. Estimate the rest in hours from that. Nothing is measured: no premise is needed, because a scene without custom
workers runs no new code on any hot path.

**The survey (2026-12-07).** Of the lighting plan's lists, a custom kind needs:

- creation, the ready states and `totalWorkers`, the early error handlers, `bootedWorkers` and the boot messages: yes,
  a worker per copy, every one running `customWorkerHost`, named after its class and copy;
- `buildSceneSharedBuffers` (the stats rows and the unfinished counters), the init data (the routes table, the thread
  count), `initializeSceneWorkers` and `maxWorkers`: yes;
- `setupWorkerCommunication`: each copy gets a port to every logic worker (spawns by message) and to particle
  (`NavGrid`'s requests); the lockstep `stepFrame` steps the copies last;
- the frame clock: `custom0`…`custom7` after the spatial slots (`MAX_CUSTOM = 8`, the declaration's check names it);
- stats: `CUSTOM_STATS`, `WORKER_ROW_ORDER`, `WORKER_DISPLAY_CONFIG`, `statsCollector.js`, `performancePanel.js` (a
  `MULTI_TYPES` set in place of three checks), `debugUi.css`, `readWorkerStepMs`: yes;
- build: `webpack.config.js`'s entry and `SCENE_WORKER_NAMES`: yes; one entry for every class;
- tests: `workerShape.test.js` yes; `startupBundleFileMode.test.js` reads the list and needs no change;
- config: no section (the declaration is a scene static); `types/weed.d.ts`'s `SceneWorkers` gets `customWorkers`;
  `sceneBridge.js` is gone (DX-MESSAGES);
- the name: `AbstractWorker` reads a config section named `customworkerhost`, which no config has; the host sets its
  pace from the declaration after that;
- bench: CW-7 compares the engine's workers, which the readers have already; a custom kind in them can come later.

Lists the lighting survey did not have, which a kind that runs game code needs: the physics pool's thread sum
(`physicsHostImpl.js`, E-298 (the pool spins only where each engine thread has a CPU)), the scene module's graph
(`sceneScript.js`'s `bindSceneGraph` and its scriptless check), hot swap's `SHAPE_STATICS` and `ENGINE_STATICS`,
`GameObject`'s spawn and despawn branches for a thread that is neither the page nor a logic worker, DX-MESSAGES'
`createPorts` (a copy's ports to the logic workers), and the routes every thread binds in `AbstractWorker`.

Per logic worker (CW-4): the spawn and despawn rings and Box2D's command ring take any writer; the sync queries claim
their slot with a compare-exchange; pool exhaustion is one shared word; `NavGrid`'s requests go to particle by port;
the list update queues are logic0's own. A custom worker's GPU particle emit is refused by the warning that names the
threads with a ring (the page, a logic worker, the particle worker).

Estimate: about ten hours for CW-1…CW-5 with their tests, and three for the demo, the guide and CW-7.

### CW-1: the host worker and the class

- `src/workers/customWorkerHost.js`: an `AbstractWorker` subclass with every field in its constructor. After init it
  imports the scene module (as every worker does), finds the declared class by name (missing → throw, naming the
  scene's `customWorkers` and the import, like a missing `SharedResource`), makes it, awaits `create()`, then reports
  ready. Its `update` calls the game's; with no game `update` it never schedules a frame.
- `src/core/customWorker.js`: the public `CustomWorker` (the instance API above, and the static `send(data,
  workerIndex)` every subclass inherits, which works on the page and in every worker). It goes in `src/weedNames.js`,
  the names the page's `WEED` and the workers' share (a game's worker class is read by entity code and the scene in
  every worker, so a page-only export in `src/index.js` would leave it undefined there), and is typed in
  `types/weed.d.ts`.
- Hot swap: `customWorkers` joins `SHAPE_STATICS` in `src/core/debug/hotSwap.js` (a change to the declaration needs a
  reload, as `sharedResources` does).
- The rate: the host reads `fixedFps` and `noLimitFPS` from its declaration where `AbstractWorker` reads a section of
  the config named after its class, so the pacing code is the engine's (`scheduleNextFrame`, `nextFixedDeadline`). Test
  a `fixedFps` under 1.
- `GameObject.get(i)`: set `GameObject._makeAt` in the host as the logic worker does, so instances are made on first use.

### CW-2: the declaration

- `static customWorkers = [[Class, options]]` on `Scene`. Checks at load, each with a message that says what to write:
  the class extends `CustomWorker`, the options are known (`count`, `fixedFps`, `noLimitFPS`), `count` is 1 or more,
  no class twice.
- Source builds: the host imports the scene module. Bundle: the host is one more embedded worker entry, evaluating the
  scripts' texts the page fetched (the blob path every worker uses). One entry however many custom workers a scene has.

### CW-3: a custom kind in every list

From CW-0's survey, each list gets the custom workers, named after their class (`WeatherWorker0`, `RoutingWorker1`):

- creation, the ready count, the early error handlers, boot and init messages (`sceneWorkerBootstrap.js`, `scene.js`);
- `getAllWorkers`, so pause, resume, barrier, lockstep `step`, hot reload and teardown reach them;
- the frame-rate rows (`maxWorkers`) and the frame clock: custom slots go after the spatial slots
  (`frameClock.js`'s fixed table; `frameClock.test.js` pins `logic0 = 5` and `spatial0 = 13`, which must not move),
  with a cap like `MAX_LOGIC`, and the declaration's check names the cap;
- stats: one generic schema (STEP_MS, WAIT_MS, IDLE_MS, MSG_MS), rows in the performance panel, `readWorkerStepMs`, the
  bench readers (an optional kind for `runIntegratedWorkerBenchmark.mjs` and the ABAB scripts);
- **the thread count**: Box2D's pool spins through a step only where every engine thread has a logical CPU
  (`PhysicsConfig.stepSpinPays`, E-298 (the pool spins only where each engine thread has a CPU)). The sum in
  `physicsHostImpl.js` counts spatial, logic, three more and physics: it must count the custom workers too, or the pool
  spins on the cores they use.

### CW-4: what must be one per worker

These are the engine's job, not the game's. Without them it is not the game's data that breaks but the engine:
spawns lost, answers crossed.

- **`send`'s ports**: a `MessageChannel` from the page, each logic worker and each custom worker copy to each custom
  worker copy, and every one of those threads learns, by class name, which port reaches which copy.
  `setupWorkerCommunication` (`src/util/utils.js`) only wires worker to worker, so the page's channels are made apart
  (the page keeps one end, the copy gets the other in its init). `send` posts `data` there in DX-MESSAGES' envelope
  (`{ msg: 'weedSend', … }`, its own branch, not `handleWorkerMessage`, which writes `_fromWorker` into the data and
  routes by `data.msg`); the host calls `onMessage(data)` between its frames (a worker with `update`) or as the message
  arrives (a worker without one: the message event is what wakes it, so no wait word is needed).
- **The unfinished counters** for the engine's choice of copy: one small SAB, an `Int32` per copy. `send` adds 1 to the
  copy it picks; the host subtracts 1 when `onMessage` returns, not when the message arrives.
- **The way back** uses DX-MESSAGES (built first): a custom worker's `sendFast` to an entity is one more writer on the
  entity ring, which already takes several; its `send` to an entity needs a port from each custom worker copy to each
  logic worker, and its `send` to the scene is DX-MESSAGES' `Scene.send`, which lives on `SceneCore`, the base class
  of the real `Scene` and the bundle workers' `Scene`, so the host has it in source and in the bundle.
- **Spawn and despawn**: the spawn command ring is multi-writer with logic0 consuming it (`spawnCommandRing.js`), so
  a custom worker is one more writer, and its spawns are live on the next frame like the page's. Check what
  `Enemy.spawn(cfg)` returns there (the instance through `GameObject.get`) and `noteSpawned`'s per-worker checks.
- **Box2D commands**: the command ring is multi-writer already (GameObject, logic, main), so `RigidBody` setters work
  from a custom worker. Check that nothing on the writer side assumes a logic worker index.
- **Sync physics queries** (ray casts, AABB, overlap): their slot is claimed with a compare-exchange
  (`box2dSyncSlotImpl.js`), so a custom worker can call them. Check that physics serves them while it waits for logic,
  and add a test with a custom worker and a logic worker casting at once.
- **Anything else the survey finds per logic worker** (list update rings, nav request rings, pool exhaustion) gets a
  slot for each custom worker, or a check that refuses the call with a message.

### CW-5: life cycle

The engine's pause pauses them, resume resumes them, and a scene change or `destroy` terminates them. Hot reload swaps
the game class's methods (`AbstractWorker.hotSwap` already does it for a module the worker loaded). An error shows in the
error overlay with the worker's name. Saves: a `SharedResource` is saved whole already. The worker's own JS fields are
not saved (the owner, 2026-12-07: a worker keeps what a save must hold in a `SharedResource`).

### CW-6: guide, demo, tests

- A guide page, `docs/guide/CUSTOM_WORKERS.md`, plus a short section in `bible_of_weed_js.md` and
  `WORKERS_ARCHITECTURE.md`. It covers the rules a game has to know:
  - two writers on one field are the game's bug;
  - setters do the engine's bookkeeping, raw columns do not. A dynamic body's `Transform` is overwritten by physics
    (use `RigidBody`). An `isStatic` entity moved by writing `Transform` directly is not binned again (staticScenery.js
    says so). Fields the engine recomputes every frame (`isItOnScreen`, `rotC`) are overwritten;
  - a custom worker writes whenever it likes, so its writes land mid-frame for the other workers. Weather does not show
    it; entities moved that way can jitter;
  - single world things are `SharedResource`s with static methods;
  - every thread costs a core: the overlay shows each custom worker's STEP_MS.
- **A new, very simple scene that shows how to use a custom worker** (owner, 2026-12-06): `demos/customWorkerScene/`,
  "Custom workers" in `demos/menu.js`. It is small enough to read in one sitting, with comments on the why, and each
  of its two workers shows one way to talk:
  - About 200 `Dot` entities wander slowly.
  - **`HeatWorker`** (`fixedFps: 10`) moves a warm spot around the world and writes a small `HeatGrid`
    `SharedResource` (32 × 18 cells). Each dot reads the heat of its cell in its tick and tints itself from blue to red.
    This shows the declaration, an `update` at its own pace, and shared memory written by the worker and read by the
    entities.
  - **`SlowMathWorker`** (`count: 2`, no `update`). Space makes 20 random dots call
    `SlowMathWorker.send({ dot: i, n })`; each copy works about 100 ms on purpose and answers the dot with its
    `workerIndex` (`Dot.sendFast(this.workerIndex, data.dot)`), and the dot flashes in that copy's colour. Keys 1 and 2 send the same requests to copy 0 or copy 1
    (`SlowMathWorker.send(data, 0)`). This shows `send` with any data, the way back, the engine's choice of copy against
    the sender's, a worker that only wakes for messages, and the game staying at 60 fps while a copy works for 100 ms.
  - An HTML line on screen says what each key does and which copy answered last.
- Later, as a showcase and not part of the first version: the weather scene above (a `WorldMap` with temperature and
  light per floor cell drawn by the floor shader through `updateTexture`, grass decorations swapped by season).
- Tests on real code (`tests/bench/workerHarness.mjs`): the host's boot and init; `create` awaited; the rate with
  `fixedFps` 2 and 0.5; a class without `update` that wakes only on messages; `send` with a number, a string, an
  object and an array, from the page, a logic worker and another custom worker, in order from one sender; the way back;
  `send` with a `workerIndex` reaching that copy and one out of range throwing; the engine's choice skipping a copy busy
  with a long message and going round robin among idle ones; `GameObject.get(i)`; a `SharedResource` written by the custom worker and read in logic; a spawn and a
  `RigidBody` command from it; the declaration's errors. `workerShape.test.js` covers the host. Then `test:node`,
  `test:demos` (the new scene enters the demo tests: imports, first view, a quiet console), `test:bundle` and
  `test:node:bundle` (the bundle's embedded entry).

### CW-7: the check that nothing else got slower

A scene with no custom workers runs no new per-frame code, so the suites decide, plus one Predator `--early` run as a
regression guard: the frame clock and frame-rate tables grow. In `customWorkerScene`, on this PC (16 threads), compare
logic, physics and pre-render's STEP_MS with `HeatWorker` at `noLimitFPS` and without it. Write down what a busy custom
worker costs the engine's workers; that number goes in the guide.

## Not in this plan

- A job system, a task pool, job stealing, job handles (owner, 2026-12-05).
- Thread priorities (owner, 2026-12-05).
- `this.random()`: the source is `rng()` (owner, 2026-12-05).
- Custom workers inside the frame chain. They always run off it; per-frame work belongs in a logic worker.
- A Promise-based request from the page (`await RoutingWorker.request(...)`). Later, if a game asks.
- Workers made or removed while the scene runs (DX-ELASTIC (workers parked and woken at run time)).
- Editing a `TileMap`'s tiles at run time: there is no call for it today, with or without custom workers. It gets its
  own row if a game needs it.
- Moving the engine's own worker kinds onto a registry. CW-3 adds one kind to the lists as they are. A registry
  would help E-563 (the lighting worker) too, but it is a refactor of its own.

## State (2026-12-07)

Built on `dx/customworker`, on top of DX-MESSAGES:

- **CW-0**: the survey above.
- **CW-1, CW-2**: `src/core/customWorker.js` (`CustomWorker`, in `weedNames.js` and `types/weed.d.ts`),
  `src/core/customWorkerRoutes.js` (the declaration's checks, the ports, the least busy copy, `send`),
  `src/workers/customWorkerHost.js`; hot swap's statics; the bundle's entry.
- **CW-3**: the lists of the survey, and `types/weed.d.ts`'s `SceneWorkers.customWorkers`.
- **CW-4**: the send ports and the unfinished counters; the way back through DX-MESSAGES (a copy's port to each logic
  worker, the entity rings, `Scene.send`); spawns and despawns as the page's (`bindRemoteRealm` in
  `gameObject.js`); `RigidBody` through the command ring; `GameObject.get(i)` on first use. Not done: the test of a
  custom worker and a logic worker casting rays at once (it needs two real threads; the slot is claimed with a
  compare-exchange, `box2dSyncSlotImpl.js`).
- **CW-5**: pause, resume, lockstep `step`, teardown through `getAllWorkers`; errors through `reportWorkerError`; a
  `box2dReady` that comes while a copy's init still waits creates at the init's end.
- **CW-6**: [`docs/guide/CUSTOM_WORKERS.md`](../guide/CUSTOM_WORKERS.md), sections in `bible_of_weed_js.md` and
  `WORKERS_ARCHITECTURE.md`, `demos/customWorkerScene/` ("Custom workers"); the dots are Box2D bodies, so
  physics has a step to compare and `create` runs after `box2dReady`. Tests: `customWorkerRoutes.test.js`,
  `customWorkerHost.test.js` (the rate with `fixedFps` 50 and 0.5, not 2: the same code, a shorter test),
  `workerShape.test.js`, `demos/tests/customWorkerScene.test.js`.
- **CW-7**: the Predator guard, `--early`, base `ec090ba1` against `0ee4541f` (both from worktrees, 4 pairs, Ryzen 7
  4800H): NEUTRAL at crowd 1 and at crowd 2.5, every worker under the 6 ms floor. At crowd 2.5, STEP_MS − WAIT_MS
  base → branch: logic 1.82 → 1.81 ms, spatial 4.24 → 4.27, physics 3.38 → 3.50 (pairs −2.5, +13.1, +7.9, −2.6 %),
  renderer 2.21 → 2.25, particle 0.48 → 0.48, pre-render 3.36 → 3.41 (+0.6 to +1.6 %, 4 pairs of 4); 60 fps and the
  load keys alike. A scene without custom workers runs no new per-frame code (the frame clock has 8 more slots; the
  stats buffers, the counters and the ports exist only with copies). What a busy custom worker costs:
  `customWorkerScene` at `?dots=10000`, `heat=on` (`fixedFps: 10`, 0.03 ms a step) against `heat=busy`
  (`noLimitFPS`, 10.0 ms a step at 67 steps a second, the grid still written ten times a second), one build, 4 pairs:
  NEUTRAL, under the floor; physics 4.20 → 4.35 ms (+3.6 % paired, 3 pairs of 4), logic 0.79 → 0.73 (−7.5 %, 4 of 4),
  spatial 0.55 → 0.53, renderer 0.36 → 0.37, pre-render 0.51 → 0.51, 60 fps on both. On 16 logical CPUs the busy
  core costs the engine's workers no more than the pairs' noise; the guide says so, and that it costs more where
  the threads outnumber the cores.

## Decided on 2026-12-07 (owner, R-2278)

1. **A façade.** `CustomWorker` is what a game's developers extend, with everything they need; `AbstractWorker` stays
   the base of every engine worker (init and the rest they share), and the host that runs a game's class is one of
   them (see "Why a façade" above).
2. **`static customWorkers`** (`scene.workers` is already the engine's map of Worker objects).
3. **The engine's choice of copy** when `send` gets no `workerIndex`: the copy with the fewest unfinished messages,
   ties round robin. The counts live in a SharedArrayBuffer, a counter per copy (the sender adds 1, the copy subtracts
   1 when `onMessage` returns), so any sender sees at once which copy has the fewest.
4. **Options beyond `count`, `fixedFps`, `noLimitFPS`:** the worker's own counters in the performance panel (its
   STEP_MS and the like, as the engine's workers show), and nothing else: no running while paused, no start without
   waiting for an async `create()`, no `writes:` check ("free what each worker writes: the developers' problem").
5. **Saves:** only what is in `SharedResource`s and components; a worker's own fields are not saved.
6. **The way back:** settled on 2026-12-06 by DX-MESSAGES (one way to message anything: `send` everywhere, `sendFast`
   to entities), which is built before this plan.

## Open questions for the owner

The owner's answers of 2026-12-07 settle the plan's own questions. These came up in the build (2026-12-07), and each
was built the conservative way:

1. **A copy without `update` in the panel.** It runs no frames, so it publishes each message's time as its STEP_MS
   (and its LOAD against a 60 fps frame) until the next message: a copy that took 100 ms reads 100 ms while it idles.
   The other choice: the share of the last second it spent working. Recommendation: keep, it is what a step is for it.
2. **A `create()` that throws** stops the scene's start, with the error on screen, as an engine worker's failed init
   does. The other choice: start without that copy. Recommendation: keep.
3. **At most 8 copies** in a scene (a fixed table of frame-clock slots). Recommendation: keep; a 16-thread machine
   already runs about nine engine threads.
4. **Lockstep `scene.stepFrame()`** steps the copies after the engine's workers, and a step delivers the messages a
   paused copy holds. Recommendation: keep.
5. **`send` from a thread with no ports** (spatial, particle, pre-render, renderer) warns once and returns false.
   Recommendation: keep; they run no game code of the kind that sends.

## Done when

A scene declares `static customWorkers`, `customWorkerScene` runs from source and from the bundle with its three worker
copies in the overlay, every CW-6 test passes with the four suites, the guide page exists, and Predator's `--early` run shows no
primary worker 3 % or more worse.
