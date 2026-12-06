# DX-MESSAGES — one way to message anything: `Recipient.send(data)` and `sendFast`

Filed 2026-12-06 with the owner's decisions from a talk about DX-CUSTOMWORKER (a game's own workers). Nothing is built
yet. It removes public calls and adds others, so the owner approves the shape before anything merges; the decisions
below are his, and the questions still open are at the end. Do it **before** DX-CUSTOMWORKER, so custom workers are
born with the final way to message.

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

**`sendFast(numbers, index)`**
- `numbers`: a number, any numeric typed array (`Float64Array`, `Float32Array`, `Int32Array`, `Uint8Array`…) or a
  plain array of numbers, up to a cap per message (256 proposed, open question 1). Strings and objects throw and point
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
- In debug mode, `MySoldier.send(data, i)` or `sendFast` with an `i` that is not a `MySoldier` (or a subclass) throws
  and names its class (open question 5). `GameObject.send` and `GameObject.sendFast` take any entity.

**Delivery to the scene:** on the main thread, as it arrives (as `scene.on` handlers run today; open question 4).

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
- **Tween:** `onComplete: 'faded'` (a `static messages` name, arriving as `onMessage('faded', -1, slot)`) becomes
  `onComplete: FADED`, a number, arriving as `onMessage(FADED)` through `sendFast`'s ring (open question 3).
- **Config:** `logic.maxMessages` counts messages; with records of any length it counts numbers (open question 2).
- **Inside:** the names table in `Messages` and `messageNames` in the init data; devChecks' warning for a class with
  `onMessage` in a scene without `static messages`.
- **Docs and types:** `types/weed.d.ts`, `src/index.js`, `bible_of_weed_js.md` ("Messages between entities", the
  tween options, the instance/static tables), `WORKERS_ARCHITECTURE.md` and `MEMORY_STRUCTURE.md` (the inbox layout).
- **Demos:** lightBenchScene's `sendToEntity` (2 calls), 28 `emit` calls, 4 `sendMessageToScene` calls.
- **Outside the repo:** the games in `D:\weed-games` (neon-swarm, noche-eterna, thechaosmachine, weed-lpc-local,
  weedcraft2) use `sendTo`, `sendToEntity`, `sendMessageToScene` and `static messages`. They run on the npm package and
  migrate when they upgrade; NEXT_RELEASE.md carries a table from each old call to its new one.

## Items, in order

### MSG-0: the inventory

Every call above in `src/`, `demos/`, `docs/guide/`, `types/` and `tests/`, with its count; where `scene.on` handlers
run today; which tests pin the old behaviour. The games in `D:\weed-games` are listed for the release notes, not
changed.

### MSG-1: the measurement tools (their own commit)

- `tests/bench/messageRingMicrobench.mjs`: push and drain, today's 48-byte slots against records of any length, with
  1, 4 and 16 numbers, one writer and four.
- `messageStormScene`: N entities sending K messages a frame to random targets, `?kind=fast|send`, two logic workers.
  It times MSG-2 in a scene, and gives the guide its numbers for `send` against `sendFast`.

### MSG-2: `sendFast`'s ring

`messageRing.js` from fixed slots (seq, target, from, name and generation, four doubles) to records of any length: a
header (the publish word, the length, the target, its spawn generation), then the numbers as doubles. A writer claims
header plus length with the compare-exchange on WRITE that claims a slot today; a record never wraps (a skip record
fills the end); the reader publishes READ after it drains. The reader keeps a `Float64Array` view per length used.
A parity test: the same messages of up to four numbers arrive in the same order with the same values as through today's
ring.

### MSG-3: `send` to entities

`MessagePort`s from the page and each logic worker to each logic worker (custom workers join in DX-CUSTOMWORKER); a
target on the sender's own worker gets a `structuredClone` queued locally. The sender stamps the target's spawn
generation; the target's worker queues what arrives and delivers it before the tick of its next frame, with the ring's
messages; pins as today.

### MSG-4: `Scene.send`

A static on `Scene`, so `PredatorsScene.send(data)` works wherever the scene module is loaded (every worker loads it).
From a worker it goes through the `postMessage` `SceneBridge` uses today; on the page it is queued. It calls
`onMessage(data)` on the scene instance.

### MSG-5: the hooks and the removals

`onMessage(data)` and `static onMessage(i, data)` for entities, resolved once per type like the other static hooks
(E-528 (every entity hook has a static form)). Delete everything in "What it removes", the tween's `onComplete` takes a
number, the config key changes as open question 2 decides, the types and exports follow.

### MSG-6: migration and docs

The demos, the tests, the guide (with the three recipes and the rule "data every frame goes in a `SharedResource`",
with MSG-1's numbers), NEXT_RELEASE.md (the old → new table), a DEVLOG entry.

### MSG-7: the checks

- The kernel decides MSG-2: no case with one to four numbers slower than today's ring past the noise.
- `messageStormScene` `?kind=fast`, ABAB on the logic worker: kept unless logic is 3 % or more worse.
- One Predator `--early` run as a guard.
- `test:node`, `test:demos`, `test:bundle`, `test:node:bundle`.

## Not in this plan

- `sendFast` for the scene or custom workers (see above).
- A sender added by the engine, or names: a game puts them in `data`.
- Promise-style requests (`await X.request(...)`).
- The engine's own rings: they stay as they are.

## Open questions for the owner

1. **`sendFast`'s cap per message:** 256 numbers (recommended: a record of about 2 KB, enough for any event), or
   another number.
2. **`logic.maxMessages`:** it counts messages today (4 096 of four numbers each). With records of any length it would
   count numbers. Recommended: a descriptive new name, `logic.messageInboxNumbers`, defaulting to 16 384 so today's
   room holds.
3. **The tween's `onComplete`:** a number arriving as `onMessage(number)` (recommended), or the number and the tween's
   slot as today.
4. **When the scene's `onMessage` runs:** as the message arrives, as `scene.on` handlers do today (recommended), or at
   the start of the scene's next update.
5. **The debug check:** `MySoldier.send(data, i)` with an `i` of another class throws in debug mode (recommended), or
   the engine does not check.

## Done when

The six old calls and `static messages` are gone from `src/`, the demos, the guide and the types; `send` reaches
entities, the scene and (with DX-CUSTOMWORKER) custom workers; `sendFast` reaches entities with any length up to the
cap and makes nothing; the four suites pass; MSG-7's checks hold; NEXT_RELEASE.md tells a game how to move.
