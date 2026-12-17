# Custom workers

A game can run workers of its own next to the engine's: a class that extends `WEED.CustomWorker`, listed on the scene.
Each copy runs in a worker of its own, **off the frame's path**: no frame waits for it, so a step that takes 200 ms there
leaves the game at 60 fps. Logic workers are on the path: nothing waits for them either, but a long job in an entity's
`tick` holds up that logic worker's frame, so every entity it runs moves and reacts less often until it ends; in a
custom worker it does not.

Good uses: a weather or economy simulation that steps a few times a second, a path or route service that answers
requests, a level generator, anything slow that can answer later.

The running example is the demo [`demos/customWorkerScene/`](../../demos/customWorkerScene/) ("Custom workers" in the
demo menu). Its two workers each show one way to talk: shared memory and messages.

## Declaring them

```js
import { HeatWorker } from './heatWorker.js';
import { SlowMathWorker } from './slowMathWorker.js';

export class CustomWorkerScene extends Scene {
  static sharedResources = [[HeatGrid, HeatGrid.schema]];

  static customWorkers = [
    [HeatWorker, { fixedFps: 10 }],     // ten steps a second
    [SlowMathWorker, { count: 2 }],     // two copies, each a worker of its own
  ];
}
```

Each row is `[Class]` or `[Class, options]`. The options:

| Option | Default | Meaning |
| --- | --- | --- |
| `count` | `1` | Copies of the class, each in its own worker. |
| `fixedFps` | none | Steps a second, each with the same `deltaTime` (`0.5`: one every two seconds). |
| `noLimitFPS` | `false` | As fast as it can: a step, then a 2 ms yield. |

With neither `fixedFps` nor `noLimitFPS`, `update` runs at the display's rate. All the scene's copies together are at
most 8. A mistake in the declaration (a class that does not extend `CustomWorker`, an unknown option, a class listed
twice) throws when the scene loads, saying what to write.

The engine finds the class by its name in every worker, through the scene module, so the scene's file must import it
(as above). Its file may import entity classes and `SharedResource`s like any game file; it takes engine names from
`WEED`.

## The class

```js
const { CustomWorker } = WEED;

export class HeatWorker extends CustomWorker {
  constructor() {
    super();
    this.time = 0;
  }

  update(dtRatio, deltaTime) {
    this.time += deltaTime / 1000;
    // …write the heat of every cell into HeatGrid.heat
  }
}
```

| Member | |
| --- | --- |
| `create()` | Once, before the scene starts. The scene waits for a promise it returns (load a file, build a table). With physics on, it runs once Box2D is ready, so it may use `RigidBody`. |
| `update(dtRatio, deltaTime)` | Each step, at the declaration's pace. A class without it runs no steps at all: it wakes only for messages. |
| `onMessage(data)` | What `send` brought, a copy it may keep. |
| `this.workerIndex`, `this.workerCount` | This copy (0 to `workerCount − 1`) and how many copies run. |
| `MyWorker.send(data, workerIndex?)` | Send a copy anything structured-cloneable (below). |
| `MyWorker.workerCount` | The copies the running scene declared, on every thread (0 when it declares none). |

The object is yours: its own fields and the hooks. The worker that runs it is the engine's.

## Talking to a custom worker

**Shared memory** is for data that changes all the time. `HeatWorker` writes `HeatGrid.heat` ten times a second and
each `Dot` reads its cell in its `tick`: no message, nothing copied. A `SharedResource` is one block of shared memory,
so what the worker writes is there for every thread at once.

**`send`** is for requests and events. `SlowMathWorker.send({ dot: i, n })` works the same on the page, in an entity
and in another custom worker:

- with no `workerIndex`, the engine picks the copy with the fewest unfinished messages, ties in turn. A message is
  unfinished from `send` until the copy's `onMessage` returns, so a copy busy with a long request is passed over;
- `SlowMathWorker.send(data, 1)` goes to copy 1. A `workerIndex` out of range throws;
- messages from one sender to one copy arrive in order. They wait while the game is paused and before it starts;
- `send` returns `false` and warns once on a thread with no way to the custom workers (the spatial, misc,
  pre-render and renderer workers, which run no game code you write);
- a class the running scene does not declare throws, naming the scene's `customWorkers`.

`send` is a `postMessage` with a structured clone: a few microseconds on the sending side and garbage on both (the
engine measured about 2.9 µs a message when its own path requests went that way, and clones were most of a logic
worker's garbage when its list updates did). It is for requests and events, hundreds a second. Data that changes every
frame, or in bulk, goes in a `SharedResource`, which copies nothing.

With the engine's choice of copy, one sender's messages can reach different copies, and their answers can come back
out of order. Keep per-entity state in a `SharedResource` or a component, not in the worker's own fields, or name the
copy (`RoutingWorker.send(data, i % RoutingWorker.workerCount)`).

**The way back** is the engine's messaging, from the custom worker as from anywhere: `Dot.sendFast(numbers, i)` and
`Dot.send(data, i)` to an entity, which gets `onMessage(data)` before its next `tick`, and `MyScene.send(data)` (or
`Scene.send(data)`) to the scene on the page:

```js
export class SlowMathWorker extends CustomWorker {
  onMessage({ dot, n }) {
    const result = slowSum(n, 100);          // about 100 ms, on purpose
    Dot.sendFast(this.workerIndex, dot);     // the dot flashes in this copy's colour
    Scene.send({ answeredBy: this.workerIndex, dot, result });
  }
}
```

## What else a custom worker can do

What a logic worker's game code can: read and write components and `SharedResource`s, `GameObject.get(i)` (the
instance is made on first use), `Enemy.spawn(config)` and `Enemy.despawn(i)` (the index is taken at once, and a logic
worker sets the entity up for the next frame, as for the page), `RigidBody` calls (Box2D's command ring takes any
writer), `Camera`, `Keyboard`, `rng()`. Particles are emitted from the page or a logic worker; a custom
worker's `ParticleEmitter.emit` warns and does nothing.

## The rules

- **Two writers on one field are your bug.** The engine does not check who writes what. Give each field one writer:
  a grid the custom worker writes and entities only read, as in the demo.
- **Setters do the engine's bookkeeping; raw columns do not.** A dynamic body's `Transform` is overwritten by physics:
  move it with `RigidBody`. An `isStatic` entity moved by writing `Transform` directly is not binned again. A
  decoration has no columns to write at all: change it with `Decoration`'s setters by pool index.
- **A custom worker writes whenever it runs**, so its writes land in the middle of the other workers' frames. Heat
  does not show it; entities moved that way can jitter. Move entities from their own `tick`, from data the worker
  wrote.
- **One thing for the whole world is a `SharedResource`**, with static methods if it needs code.
- **Every thread costs a core.** The performance panel shows each copy's row (its step, its messages, how many are
  unfinished). On an 8-core, 16-thread laptop (Ryzen 7 4800H), the demo with 10 000 Box2D dots and a `HeatWorker` kept
  busy two thirds of a core (`noLimitFPS`, 10 ms of work a step, 67 steps a second) moved the engine's workers a few
  percent either way against the same worker at `fixedFps: 10`: physics 4.20 → 4.35 ms a frame, logic 0.79 → 0.73 ms,
  pre-render 0.51 ms on both, 60 fps on both. That machine had cores to spare; where the engine's threads and yours
  are more than the machine's cores, each busy copy takes its time from the engine's workers.

## Life cycle

The scene starts once every copy's `create` has resolved. Pausing the game pauses the custom workers (their messages
wait), resuming resumes them, a lockstep `scene.stepFrame()` steps them after the engine's workers, and a scene change
or `destroy` ends them. A throw in `update` or `onMessage` is reported once in the console and the error overlay with
the class's name; the worker goes on. A hot swap of the class's file swaps its methods; adding or removing `update` or
`onMessage`, or changing `customWorkers`, needs a reload.

Saves keep components and `SharedResource`s. A custom worker's own fields are not saved: what a save must hold goes in
a `SharedResource`.
