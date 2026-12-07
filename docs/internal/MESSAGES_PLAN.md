# DX-MESSAGES — one way to message anything: `Recipient.send(data)` and `sendFast`

Filed 2026-12-06 with the owner's decisions from a talk about DX-CUSTOMWORKER (a game's own workers). It removes
public calls and adds others, so the owner approves the shape before anything merges; the decisions below are his, and
he answered every open question the same day (at the end). A second agent reviewed the plan on
2026-12-06; its findings that held up on a check of the code are folded in. Do it **before** DX-CUSTOMWORKER, so custom
workers are born with the final way to message.

## State (2026-12-07)

Built on branch `dx/messages`, not merged: MSG-1 (b83ee3c0, the bench tools), MSG-2 (e2a0e724, the ring of records
of any length) and MSG-3 to MSG-6 (8a65982c, send, sendFast, SceneCore and Scene.send, the hooks, the removals, every
caller, the guide, the types, the tests); 8c81d022 keeps the storm scene's own garbage out of its heap sample. MSG-7
(measured 2026-12-07): in `messageStormScene` (128 000 messages of four numbers a frame, two logic workers) each logic
worker's step fell from 16.2 to 14.8 ms (−9.3 %, every pair), and `sendFast` made nothing on the message path; the
kernel is faster at one, sixteen and mixed lengths (+21 to +129 %) and a tie at four; Predator neutral. The full
numbers are in the register's record of the sitting. Merging waits for the owner's OK on the API (exports, types,
config key).

## What changes

Today a game has six calls to send a message, and two of them do the same thing:

| To | Today | After |
| --- | --- | --- |
| an entity | `this.sendTo(other, name, a, b, c, d)`, `GameObject.sendTo(i, other, name, ...)`, `scene.sendToEntity(i, name, ...)`: a name from `static messages` and up to 4 numbers | `MySoldier.send(data, i)` (anything) or `MySoldier.sendFast(numbers, i)` (numbers, no garbage) |
| the scene | `this.emit(name, data)` → `scene.on(name, fn)`, and `this.sendMessageToScene(data)` → `scene.onMessageFromGameObject(...)`: both a `postMessage` with any data | `PredatorsScene.send(data)` |
| a custom worker | nothing | `RoutingWorker.send(data, workerIndex)` (DX-CUSTOMWORKER) |

The receiver's class is the address, as `Enemy.spawn(cfg)` is: the same call on every thread (an entity with or
without an instance, the scene, the page, a custom worker). Every receiver has one hook, `onMessage(data)`.

## What the owner decided (2026-12-06)

- **The engine's own flows keep their own roads.** Spawns, list updates (E-208 (list updates through a ring)), Box2D
  commands, path requests (E-213 (path requests through a ring)), impacts and decal stamps go through the rings the
  engine already has. The engine solves its plumbing the fastest way it can. This plan only touches the messages a game
  sends.
- **A game's messages: the receiver's class is the address.** `MySoldier.send(data, index)`, `GameObject.send(data,
  index)` for an entity whose class the sender does not know (a collision's `other`), `PredatorsScene.send(data)`,
  `RoutingWorker.send(data, workerIndex)`.
- **`send` takes anything** (structured-cloned), as `sendMessageToScene` does today, because a game may send a piece of
  data once. No names table (`static messages` goes) and no sender (`from` goes): a game puts in `data` what it needs,
  its own enum of message kinds included.
- **`sendFast(numbers, index)` exists for entities only.** It is today's entity message ring, freed from the names
  table and from the four-number limit. The name is the owner's.
- **Data sent every frame between the same parties goes in a `SharedResource`**, not in messages. The guide says so
  and gives three recipes (below).
- **One API, no legacy:** the old calls are deleted and their callers migrated, with no aliases.

## Why `sendFast` exists for entities only

- **What a `postMessage` costs** (from the register): E-213 measured about 2.9 µs a message on the sending side. In
  E-208 the clones were 25.8 of logic0's 33.5 MB/s of garbage, and the ring that replaced them left 35 KB/s.
- **The scene and custom workers** get two kinds of traffic: data every frame between the same two parties (a
  `SharedResource`: it copies nothing, has atomics and can have methods) and occasional requests and notices (`send`).
  Neither needs a fast message.
- **Entities get bursts:** many senders, many targets, every event with its own data, delivered on the worker that runs
  the target so nothing else writes its components. The games in `D:\weed-games` do exactly this: noche-eterna's area
  attack sends `'dmg'` with damage and knockback to every enemy it touches; thechaosmachine's panic spreads from each
  civilian to its neighbours (`sendTo(ni, 'panic', x, y)`), hundreds or thousands of messages in one frame in a crowd;
  weedcraft2's missiles and towers send `'hit'` and `'burn'` with the shooter; neon-swarm's scene sends `'dive'` and
  `'shoot'` to each ship of its formation. A panic wave of 2 000 messages through `postMessage` would cost the senders
  about 6 ms, plus the clones' garbage.
- **Three kinds of event**, and what fits each:
  1. events that add up (damage, a push, a count): a `SharedResource` with an integer mailbox per entity, one atomic
     `add`. No queue and no garbage; cheaper than a message;
  2. events where the last one wins ("panic at (x, y)", "you were seen"): a flag and data in a `SharedResource`;
  3. events handled one by one, each with its own data (each hit with its shooter for a combo, a list of orders): they
     need a queue, which is the ring.
  `sendFast` serves the third kind, and the one-line convenience a game's hit loop wants. The ring exists and is tested:
  keeping it costs nothing, and a game whose hit loop could only use `send` would get slower exactly in its bursts.
- **No `sendFast` for the scene or custom workers** until a game shows the need, measured first.

## The API

```js
// send: anything, to any receiver
MySoldier.send({ quest: 'rescue', reward: 50 }, soldierIndex);
GameObject.send(data, other);                          // the class of `other` unknown
PredatorsScene.send({ event: 'wave', n: 3 });
RoutingWorker.send({ car: i, from: a, to: b }, 1);      // DX-CUSTOMWORKER; workerIndex optional

// sendFast: numbers, entities only
MySoldier.sendFast(PING, i);                            // a single number
const hit = new Float64Array(3);                        // made once, reused: the sender makes nothing either
hit[0] = HIT; hit[1] = 10; hit[2] = attacker;
MySoldier.sendFast(hit, i);
MySoldier.sendFast([HIT, 10, attacker], i);             // a plain array works too (the literal is made each call)
```

```js
class MySoldier extends GameObject {
  onMessage(data) {                                     // with an instance
    if (data === PING) return this.pong();
    if (data[0] === HIT) this.health.hp -= data[1];     // a Float64Array: a view valid during this call
    if (data.quest) this.startQuest(data);              // an object from send: its own copy, keep it if you like
  }
  static onMessage(i, data) { /* ... */ }               // without an instance, like the other static hooks (E-528)
}

class PredatorsScene extends Scene {
  onMessage(data) { /* main thread */ }
}
```

**`send(data, index)`**
- `data`: anything structured-cloneable. The receiver gets its own copy and may keep it.
- Through `postMessage` over `MessagePort`s; a target on the sender's own logic worker gets a `structuredClone` queued
  locally, so a message is a copy wherever the target runs.
- For data sent once or now and then: a clone and garbage on both sides.
- The index is required for an entity: `MySoldier.send(data)` with no index throws (only the scene and custom workers
  take none).
- Returns `false` when nothing was sent (no class defines `onMessage`, or the index is neither a live entity nor one
  being spawned: N-507), else `true`.

**`sendFast(numbers, index)`**
- `numbers`: a number, any numeric typed array (`Float64Array`, `Float32Array`, `Int32Array`, `Uint8Array`…) or a
  plain array of numbers, up to 256 numbers per message. Strings and objects throw and point
  to `send`; `BigInt64Array` throws.
- Through the entity message ring in shared memory: nothing is made to send or deliver.
- It arrives as a number when a number was sent, otherwise as a `Float64Array` of the exact length (any integer or
  float32 value is exact as a double). That array is a view the engine reuses: valid during `onMessage`, copied by a
  receiver that wants to keep it. The engine keeps one view per length used, so after the first message of a length it
  makes nothing.
- Returns `false` when not sent (the inbox is full: it warns once and drops, as today; or no class defines
  `onMessage`).

**Delivery to an entity** (both kinds, as entity messages work today)
- On the logic worker that runs the target (its pinned worker, else `target % numberOfLogicWorkers`), in the next frame,
  before its tick.
- Dropped when the target despawns before delivery, even if a new entity took its index (the sender stamps the target's
  spawn generation).
- In order within one kind from one sender. **No order between a `send` and a `sendFast`**: they travel by different
  roads.
- **To an entity spawned and not set up yet** (N-507, the owner on 2026-12-07: "habría que guardar ese mensaje hasta
  que la entidad esté activa"): held by the receiving worker and delivered on the first frame the target is active,
  before the messages sent to it after; dropped if the target despawns first. One rule for both kinds and every sender
  (the page, the logic workers, the custom workers). How:
  - The generation says the slot's state by its value mod 4: 0 free, 1 reserved (taken from the pool, not set up), 2
    live. The thread that takes the index moves it to the next reserved value (`_spawnFromPage`, `spawnRemote`,
    `_spawnAt`'s own pop), the logic worker that sets it up to live just after `Transform.active`, and a despawn or a
    spawn undone in `onSpawned` to the next free value. A value names one life of its slot.
  - A sender stamps a reserved target with 0x10000 on top of its generation. No generation equals that stamp, so the
    receiver's usual test (active, the same generation) sends it down its own road with no new test on the live path:
    the record's life ended (the generation is neither the stamp's nor its live value) → dropped; the target active and
    nothing of that kind held for it → delivered; else held. The stamp costs the sender three integer operations.
  - Held `sendFast` records go to a ring of the worker's own, as large as its inbox and made on the first one held;
    held `send` envelopes to a list. Each frame releases them first, in order, before the inbox and the queue. A count
    per target makes a new message wait behind the held ones, and a release that holds one again holds that target's
    later ones too, so a target that turns active in the middle of a delivery (set up on another worker) cannot take a
    later message before an earlier one.
  - Bounds: a message waits at most 60 of the receiving worker's frames (a spawn is set up within two; one that never is
    was lost on its way), then it is dropped with one warning. A full `sendFast` hold warns once and drops. `send`'s
    hold has no count cap, as its queue has none, but nothing stays past the 60 frames. Nothing runs per frame when
    nothing is held (two integer tests).
  - `send` takes a reserved target (true); a free slot still returns false. `sendFast` still checks nothing at the
    sender: one to a free slot is dropped where it arrives.
- In debug mode, `MySoldier.send(data, i)` or `sendFast` with an `i` that is not a `MySoldier` (or a subclass) throws
  and names its class. `GameObject.send` and `GameObject.sendFast` take any entity.

**Delivery to the scene:** on the main thread, as it arrives (as `scene.on` handlers run today).
- From the page too, the scene gets a copy (`structuredClone`) in a microtask, so the rules are the same wherever the
  sender runs. Today `emit` from a page instance calls the listeners at once with the sender's own object.
- A throw in the scene's `onMessage` is caught and reported with the scene's class. Today a throw in a `scene.on`
  listener (`Scene._dispatchEntityEvent`) escapes the port's message handler.

**While the game is paused** the logic workers do not tick, so `send`s to entities wait in the receiving worker's queue.
Messages are occasional by design, so the queue has no cap; in debug mode it warns once past 10 000 waiting messages.

## The three `SharedResource` recipes (for the guide)

```js
// 1. Events that add up: one atomic add from any thread, read and cleared by the target
static sharedResources = [[Hits, { damage: { type: Int32Array, length: ENTITY_COUNT, mailbox: true } }]];
Hits.damage.add(10, hero);                          // many senders, many threads, at once
const damage = Hits.damage.exchange(0, this.index); // the hero, in its tick
// a push: fixed point in integers (Math.round(dx * 1000)), divided back by the reader

// 2. The last one wins: data, then a flag
Panic.x[i] = fromX; Panic.y[i] = fromY;   // Float32Array fields: plain writes
Panic.flag.store(1, i);                   // an integer mailbox: publishes the writes above
if (Panic.flag.exchange(0, this.index)) this.flee(Panic.x[this.index], Panic.y[this.index]);
// with several writers in one frame the fields may mix two of them: use it when any of them will do

// 3. Any data from one writer, read whenever: a version around it
Weather.version.add(1);                    // odd: being written
Weather.windX[0] = 3.7; Weather.windY[0] = -1.2;
Weather.version.add(1);                    // even: done
// the reader reads the version, the data, the version again, and keeps the data when both are the same even number
```

Atomics work on integer arrays only (a JavaScript rule, so `SharedResource` refuses `atomic` on float fields); plain
fields take any value, float included, and an integer flag or version published after them makes them visible to the
reader that sees it.

## What it removes (MSG-0 checks the list)

- **GameObject:** `sendTo` (instance and static), `emit` (instance and static), `sendMessageToScene` (instance and
  static), the `sceneBridge` getter.
- **Scene:** `sendToEntity`, `on`, `off`, `onMessageFromGameObject`, `static messages`.
- **Entity hooks:** `onMessage(name, from, a, b, c, d)` and `static onMessage(entityIndex, name, from, a, b, c, d)`
  become `onMessage(data)` and `static onMessage(i, data)`.
- **Tween:** `onComplete: 'faded'` (a `static messages` name, arriving as `onMessage('faded', -1, slot)`) goes, replaced
  by the `onTweenEnd(slot)` hook. That is its own item, DX-TWEENEND (a tween's end as an entity hook), done before this
  plan or inside MSG-5.
- **Config:** `logic.maxMessages` counts messages; it becomes `logic.messageInboxNumbers`, which counts numbers (16 384 by default).
- **Inside:** the names table in `Messages` and `messageNames` in the init data; the warning in `Scene`'s setup for a
  class with `onMessage` in a scene without `static messages`; `SceneBridge` (its two postMessages fold into
  `Scene.send`), with its public export (`weedNames.js`, `types/weed.d.ts`); the `onMessage` entry in
  `src/core/entityHooks.js` (regenerated by `scripts/syncEntityHooks.mjs`, pinned by `entityHooksSync.test.js`);
  `'messages'` in hot swap's shape statics (`src/core/debug/hotSwap.js`); `logic.maxMessages` in
  `src/util/configDefaults.js` and `sceneSharedBuffers.js`.
- **Docs and types:** `types/weed.d.ts`, `src/index.js`, `bible_of_weed_js.md` ("Messages between entities", the
  tween options, the instance/static tables), `WORKERS_ARCHITECTURE.md` and `MEMORY_STRUCTURE.md` (the inbox layout);
  the guide's first game (`first-game/coinRushScene.js`, `FIRST_GAME.md`), `COMING_FROM.md`, `SAVE_GAME.md`.
- **Demos:** lightBenchScene (5 `onMessage(name, from, a, b)` handlers, `static messages`, 2 `sendToEntity` calls);
  4 `sendMessageToScene` calls and the 5 `onMessageFromGameObject` overrides that get them (box2dQueryAabbScene,
  bunnyMarkScene, liquidFunQueryScene, predatorScene, proceduralTreeScene); `demos/tests/firstGameGuide.test.js`.
  No demo sends `emit` to the scene: every `.emit(` in the demos is a `ParticleEmitter` or `LiquidFun` emit, which
  stays.
- **Outside the repo:** the games in `D:\weed-games` (neon-swarm, noche-eterna, thechaosmachine, weed-lpc-local,
  weedcraft2) use `sendTo`, `sendToEntity`, `sendMessageToScene` and `static messages`. They run on the npm package and
  migrate when they upgrade; NEXT_RELEASE.md carries a table from each old call to its new one.

## Items, in order

### MSG-0: the inventory

Every call above in `src/`, `demos/`, `docs/guide/`, `types/` and `tests/`, with its count; where `scene.on` handlers
run today; which tests pin the old behaviour. The games in `D:\weed-games` are listed for the release notes, not
changed. The review already found these tests on the old calls: `entityMessages`, `gameObjectIndexStatics`,
`pinnedCallbacks`, `staticHooks`, `tweenOptions`, `tweenPool`, `hotSwap`, `spawnDespawnApi`, `entityHooksSync`, and
the bench scene `liquidFunQueryChurn.js`; MSG-0 completes the list.

### MSG-1: the measurement tools (their own commit)

- `tests/bench/messageRingMicrobench.mjs`: push and drain, today's 48-byte slots against records of any length, with
  1, 4 and 16 numbers and a mixed case (lengths 1 to 16 interleaved, so the reader's per-length views and the skip
  records are timed too), one writer and four.
- `messageStormScene`: N entities sending K messages a frame to random targets, `?kind=fast|send`, two logic workers.
  It times MSG-2 in a scene, and gives the guide its numbers for `send` against `sendFast`. It must run on both sides
  of an ABAB: side A has no `sendFast`, so the scene feature-detects it and sends through today's `sendTo` there (or the
  pair runs with `--full-rev`). It reports a load key (messages delivered per frame) and a probe that says which road
  side B took.

### MSG-2: `sendFast`'s ring

`messageRing.js` from fixed slots (seq, target, from, name and generation, four doubles) to records of any length: a
header (the publish word, the length, the target, its spawn generation), then the numbers as doubles. A writer claims
header plus length with the compare-exchange on WRITE that claims a slot today; a record never wraps (a skip record
fills the end). The reader keeps a `Float64Array` view per length used.

What a variable-length ring needs that today's fixed slots did not (from the review):
- **A stale header can look published.** A record's header may land where an earlier lap left a body's numbers or
  another header. The reader zeroes each record's space as it consumes it, and the publish word is never 0 (the record's
  length plus one, or a lap number), so only a finished write reads as published.
- **Positions wrap.** WRITE and READ are Int32 counters that run for the whole session. Fullness is `(write - read) | 0`
  and the index is `pos & mask` on a power-of-two capacity, never `pos % cap` (a negative position past 2^31 would
  index below 0). Today's three rings (entity messages, Box2D commands, spawns) use `write % cap`: filed as N-484 (the
  rings' Int32 counters past 2^31), not changed here.
- **READ is freed record by record, not after the whole drain** (as today's `drainMessages` does). A message's
  `onMessage` may send more messages to the same inbox; with READ held back until the drain ends, a burst could find the
  ring full and drop. Each record is
  copied into the reader's private view for its length (a view over the shared buffer cannot move without making a new
  object), READ moves past it, and then `onMessage` runs.
- **Size.** `logic.messageInboxNumbers` counts numbers, but each record also has a header. The inbox's bytes are
  `8 × messageInboxNumbers + 16 × (header slots)`, with header slots = messageInboxNumbers / 4 (today's four numbers a
  message), rounded up to a power of two, and never less than two records of 256 numbers plus their headers. The guide
  states it in numbers and in messages of one, four and 16 numbers.

A parity test: the same messages of up to four numbers arrive in the same order with the same values as through today's
ring.

### MSG-3: `send` to entities

`MessagePort`s from the page and each logic worker to each logic worker (custom workers join in DX-CUSTOMWORKER); a
target on the sender's own worker gets a `structuredClone` queued locally. The sender stamps the target's spawn
generation; the target's worker queues what arrives and delivers it before the tick of its next frame, with the ring's
messages; pins as today.

A message travels in its own envelope, `{ msg: 'weedSend', target, gen, data }`, with its own branch where the worker
reads its ports. It does not go through `AbstractWorker.handleWorkerMessage`, which routes by `data.msg` and writes
`_fromWorker` into the data: a game's object would be changed, and a game field named `msg` would be routed as an
engine message.

### MSG-4: `Scene.send`

A static on `Scene`, so `PredatorsScene.send(data)` works wherever the scene module is loaded (every worker loads it).
From a worker it goes through the `postMessage` `SceneBridge` uses today; on the page, a copy in a microtask (above).
It calls `onMessage(data)` on the scene instance.

**The bundle's workers do not have the real `Scene`** (from the review). `src/workers/workerWeed.js` gives them an
empty `class Scene {}` stand-in (commit c670831c, 2026-10-21: workers only read a scene class's statics, and the real
`scene.js`, 3 400 lines with 109 imports, many of them page-only, would ride in every worker blob). So a
`static send` written only on the real class is undefined there. Source workers, on the other hand, get the real
`Scene` through `/src/index.js`: today a scene's base class differs between source and bundle.

The fix (owner, 2026-12-06): **a small base class, `SceneCore`** (`src/core/sceneCore.js`, no page imports), holds
what a scene class needs on every thread, `static send(data)` for now. The real `Scene` extends it, and the bundle
workers' `WEED.Scene` is `SceneCore` in place of the empty stand-in. A scene then has the same statics in source and
in the bundle, and what later needs them (DX-CUSTOMWORKER) goes in one place. `SceneCore` is not a public name: games
keep writing `extends Scene`. Tests: `workerWeed.test.js` (the worker's `Scene` is `SceneCore`, and the real `Scene`
extends it), a `test:bundle` case that calls `PredatorsScene.send` from an entity in a bundle worker.

**An entity that imports its scene** to call `PredatorsScene.send` closes an import cycle (the scene imports the
entity for `static entities`). That works in all three loaders, checked on 2026-12-06: on the page and in source
workers the scene module is the entry (`collectWorkerScriptsToLoad` loads only the scene's URL for an ES module
scene), so the entity module runs first and reads `PredatorsScene` later, inside its methods; in bundle workers an
import of the same name reads the worker global when the code runs (`blobImportBinding`), in any order. Predator
already has such a cycle (MySoldier → soldierBehaviorFsm → Destination → MySoldier). The one rule, as for any ES
module cycle: the entity names the scene only inside functions, never at its module's top level (no
`static x = PredatorsScene.y`). The guide says it beside the example. `Scene.send(data)` is the same inherited static,
for code that does not want the import.

### MSG-5: the hooks and the removals

`onMessage(data)` and `static onMessage(i, data)` for entities, resolved once per type like the other static hooks
(E-528 (every entity hook has a static form)). Delete everything in "What it removes"; if DX-TWEENEND (a tween's end as
an entity hook) is still open, it is done here, since removing `static messages` leaves `onComplete` without its names.
`logic.maxMessages` becomes `logic.messageInboxNumbers`, the types and exports follow.

### MSG-6: migration and docs

The demos, the tests, the guide (with the three recipes and the rule "data every frame goes in a `SharedResource`",
with MSG-1's numbers), NEXT_RELEASE.md (the old → new table), a DEVLOG entry.

### MSG-7: the checks

- The kernel decides MSG-2, against the revision before it (`runKernelsVsRev.mjs`, HOW_WE_MEASURE's verdict: 3 % and
  23 of the 25 round comparisons): no case with one to four numbers, nor the mixed case, slower than today's ring.
- `messageStormScene` `?kind=fast`, ABAB from worktrees (`--src`), primary the logic worker's `STEP_MS − WAIT_MS` with
  a baseline of 6 ms or more (N and K raised until it is), the session's A/A first, the load key within 5 %, the probe
  showing side B on the new ring: kept unless logic is 3 % or more worse.
- `heapSampleWorkers.mjs` on `?kind=fast`: the receivers make nothing per message after the first of each length.
- One Predator `--early` run as a guard.
- `test:node`, `test:demos`, `test:bundle`, `test:node:bundle`.

## Not in this plan

- `sendFast` for the scene or custom workers (see above).
- A sender added by the engine, or names: a game puts them in `data`.
- Promise-style requests (`await X.request(...)`).
- The engine's own rings: they stay as they are.

## Decided on 2026-12-06 (owner)

1. **`sendFast`'s cap per message:** 256 numbers.
2. **`logic.maxMessages`** becomes `logic.messageInboxNumbers`: the numbers each logic worker's inbox holds between
   two frames, 16 384 by default (today's 4 096 messages of four numbers).
3. **When the scene's `onMessage` runs:** as the message arrives, as `scene.on` handlers do today.
4. **The debug check:** `MySoldier.send(data, i)` or `sendFast` with an `i` that is not a `MySoldier` (or a subclass)
   throws in debug mode and names the class it is.
5. **The tween's `onComplete`** (`{ onComplete: FADED }`, "a horrible API") is replaced by a hook, in his words:
   `onTweenEnd(slot) { this.despawn(); }` with an instance, `static onTweenEnd(i, slot) { ... }` without. Filed as its
   own item, DX-TWEENEND (a tween's end as an entity hook), whose register row holds the details. Today's users: the
   guide's first game (the coin's `onComplete: 'gone'`) and three in thechaosmachine (`D:\weed-games`), all "fade out,
   then despawn"; none in the demos.
6. **`SceneCore`:** a small base class with what a scene class needs on every thread (`send`), extended by the real
   `Scene` and given to the bundle workers as their `Scene`, in place of today's empty stand-in (MSG-4).

## Open questions for the owner

None open.

## Done when

The six old calls and `static messages` are gone from `src/`, the demos, the guide and the types; `send` reaches
entities, the scene and (with DX-CUSTOMWORKER) custom workers; `sendFast` reaches entities with any length up to the
cap and makes nothing; the four suites pass; MSG-7's checks hold; NEXT_RELEASE.md tells a game how to move.
