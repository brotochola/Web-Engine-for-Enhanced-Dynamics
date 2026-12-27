# One against one over WebRTC

Two players, each in their own browser, in one game with thousands of units: a real-time strategy game first. One of
the two pages is the host. It runs the whole game, and the other one draws it and sends orders. There is no game server.

Decided with the owner on 26 and 27 December 2026. Aim: 4 000 units on two PCs, the client at 60 frames a second, sending
only what changed. A game with no network pays nothing.

Two branches came before, both read and neither merged: `networking` (May, a prototype) and `networking_cars` (October, a
sound connection and a demo of two cars). Stage 0 takes the October branch's connection.

## Who does what

| | Host | Client |
|---|---|---|
| Physics and logic | all of it, as in any game | no physics (`physics.enabled: false`), no `tick` in the classes with `networkSync` |
| Misc worker | compares and sends | receives |
| logic0 | as in any game | decodes, and puts each unit where it is drawn |
| Page | the connection, spawns, orders | the connection, spawns, orders |

The network runs on the misc worker (under 0.06 ms a frame, median, in the 18 scenes measured for v0.24.0), in modules
it imports only in a scene played over the network.

## What travels

`control` is one data channel for the whole connection, ordered and reliable, on the page: the greeting, scene loads,
spawns and orders, in named JSON messages. `state` is one a scene, reliable and unordered, on the misc worker: movement
and, from stage 2, fields and deaths. Ten sends a second.

A **movement packet** is at most 1 100 bytes, so it goes in one datagram and a lost one holds back nothing else. A send of
more than 32 of them goes in 32 larger ones, up to 16 KB: handing one to the browser takes as long as packing 400 units.

| Bytes | Header | | Bytes | A unit |
|---|---|---|---|---|
| 1 | type: which record its units have | | 1 | how many places after the one before (255: three more bytes follow) |
| 1 | scene | | 4 or 2 | x and y: 16 bits each over the world and an eighth of it on each side; or the last 8 |
| 2 | units in it | | 2 or 3 | velocity: 8 bits an axis, finer for the slow; or 12 |
| 4 | number of the packet | | 1 | direction, in the packets of the units that turned |
| 4 | the host's clock, in eighths of a ms | | | |
| 4 | first unit's index | | | |

So five kinds of record, a packet each: 7 bytes (8 with a direction) for a unit the client may not know, 5 (6) **near** where
it has it, and 6 for a near one that **walks on** as it was told. The client says up to which packet it has every one; a unit
last sent by then is where both say it is, and the last 8 bits of its steps are enough: it is off by less than half of what
they go round. A velocity of 8 bits leaves a walker a pixel off in half a second, so an army on the march was sent again and
again; with 12, one in a hundred goes on a send.

**What is not sent.** The client carries each unit on along its last velocity. The host does the same sum, and sends a unit
only when it is more than a tolerance (1 px) from where the client has it. One that stands or walks straight costs nothing.

**When it does not all fit**, the units furthest off go first, and the rest on the next send, with their newest position.
How many bytes a send may take follows the connection: less when the last send is still queued, more when it is not. While
too much is queued a send is left out. There is never a queue of old positions.

**Newest wins.** Each packet has a number. The client drops, unit by unit, whatever is older than what it has. A spawn
carries the same number, so a late packet about a dead unit does not move the one that took its place.

**The same index on both sides.** Both pages load the same scene with the same pools, so the host's index names the unit.
When the client is ready it says what its scene is made of (classes, pool sizes, components); if it is not what the
host's is made of, both say which class differs.

**Drawing.** The client draws the host as it was about 100 ms ago. A correction is then known before its moment comes, and
the unit goes from the old path to the new one over that time instead of jumping.

## The API

```js
const game = new GameEngine({
  network: { signaling: 'firebase', firebase: { /* web config */ }, scenes: [BattleScene] },
});
const code = await game.network.host(); // 'K7F2-Q9MX'
await game.network.join(code);          // the other PC
await game.loadScene(BattleScene);      // the host's; the client's loads by itself

class Soldier extends GameObject {
  // The other player sees this class. Where it is and which way it turns go by themselves; here, its own data.
  static networkSync = { SoldierComponent: ['hp', 'state'] }; // or true
  tick() {}       // on the host
  clientTick() {} // optional, on the client: effects, animation
}

class BattleScene extends Scene {
  create() { if (this.network.isHost) { /* make the armies */ } }
  onCommand(player, order) {} // on the host; the engine says who `player` is
}
scene.command({ type: 'move', units, x, y }); // the same call on both
```

- `scenes` is a closed list: a host cannot make a client load anything else.
- A class with no `networkSync` does not travel: each page makes its own (scenery, the mark of a click).
- A component or a field that does not exist is an error at load, with the name it may have meant.
- Making a synced entity on the client is an error that says what to do (stage 2; until then `create()` makes the same ones on
  both pages, whose rng has the same seed).
- `command` is there since stage 1, for the demos. On a page alone it goes to its own `onCommand`, as player 0's.

## SharedResources (stage 2)

They do not travel today, and nothing says so: a client reads the one its own page made. Of the 36 classes in the demos, one
class mixes four kinds of field, so what travels is said by field and there is no `true` for all of it:

| | Travels | Of the demos |
|---|---|---|
| The game's truth | yes | `WorldGrid.amount`, `Soil.ground`, `Crops.state`, `Walls.of`, `War.stock`, `Siege.money` |
| Made from the seed, and still | no: the same on both | `Land`, `TerrainMap`, `RiverBed`, `StreetGrain` |
| The page's own | never | `Fog.mine` (whose eyes), `War.eyes` (what the mouse is on) |
| The workers' scratch | never | `WorldGrid.dirtyRect` and `shotData`, `Watch.here`, `Calls` |

```js
class WorldGrid extends SharedResource {
  static networkSync = { amount: { width: COLS, tolerance: 0.02 }, material: { width: COLS } };
}

// Where a grid changed since this one last asked, whoever wrote it: this thread, another or the network. For what is made
// from it (a mesh, bodies, decorations); the rest reads the field and needs nothing.
tick() {
  const area = WorldGrid.changed('amount'); // { x, y, width, height } in cells, or null
  if (area) this.remesh(area);
}
```

- The host's misc worker keeps what it sent, compares a piece at a time and sends the pieces that changed, newest wins. At the
  start both have what the seed made, so nothing goes; one who joins later gets it whole.
- `tolerance` as for units: a soil that moves a hair in every frame would go whole in every send (`Soil.ground` is 8.4 MB).
- `width`: a grid's pieces are squares of it. `changed` works in any scene: the engine compares the grid with the last frame's,
  and a game marks nothing (`WorldGrid.dirtyRect` goes).
- One way. What a client writes there, a mailbox's `add` too, does not reach the host: that is a `command`.
- A scene played over the network with a SharedResource and no `networkSync` in it says so once.

## A player's own character (stage 3)

`Keyboard` and `Mouse` are always this computer's; in a `tick`, the host's, where most demos with a character read them. So an
entity has an **owner**, as in Unity (`IsOwner`) and Godot (its authority), said when it is made; and `this.input` in its hooks
is its owner's keyboard and mouse. The client's go to the host by themselves as they change, the mouse in the world's
coordinates. With no owner said it is this page's player: the same code for one and for two. `command` is for orders.

A client would see its own character answer after the round trip and the 100 ms: fine for orders, slow for a ship. So:

```js
class Ship extends GameObject {
  static networkSync = true;
  static networkPredict = true; // the ones this page's player owns move here at once
  tick() {
    if (this.input.w) this.addAcceleration(0, -THRUST);
    this.rotation = Math.atan2(this.input.mouse.y - this.y, this.input.mouse.x - this.x);
  }
}
Ship.spawn({ x, y, owner: 0 }); // the host's
Ship.spawn({ x, y, owner: 1 }); // the other's
```

- The client runs that one's `tick` with its own input at once; the rest is drawn 100 ms behind, as ever.
- Each input has a number, and the client keeps where it was after each. The host says "after your 57 it was there"; the client
  compares that with its own 57, not with now, and takes the difference off over a few frames, or at once past `snapDistance`.
  Nothing is run again, so any `tick` will do, and a body's.
- First those with no body. One with a body needs Box2D on the client's page: that one, the still bodies, and the others as
  kinematic bodies that go where the host has them.

## Measured before writing it (27 December 2026, a cloud machine with 2 cores and no GPU)

- **The channel moves to a worker**, on the side that makes it and on the side that receives it, in Chrome 159. It must be
  moved in the task that brought it: half a second later is a `DataCloneError`. So the host makes `state` only once the
  client says its scene is up.
- **What a link bears.** Real WebRTC between two pages through a relay that delays and drops, 12 s each. SCTP takes a lost
  packet for congestion and slows down, reliable or not:

  | Round trip | Loss | Offered | Arrived | Sends left out | Delay, median and 95 % |
  |---|---|---|---|---|---|
  | 60 ms | 0 | 2.56 Mbit/s | 2.53 | 0 of 79 | 32, 33 ms |
  | 30 ms | 0.5 % | 2.56 | 2.50 | 2 of 119 | 17, 101 |
  | 60 ms | 0.5 % | 2.56 | 2.39 | 7 of 119 | 32, 178 |
  | 60 ms | 2 % | 2.56 | 1.28 | 59 of 119 | 168, 457 |
  | 60 ms | 2 % | 0.60 | 0.59 | 0 of 119 | 32, 94 |
  | 60 ms | 2 %, one message a send | 0.60 | 0.59 | 0 of 119 | 94, 155 |

  Every unit turning on every send (2.6 Mbit/s) does not fit a poor link, so the cap on a send's bytes comes with the
  first packets (stage 1). The last two rows are why a packet fits a datagram.
- **What a battle takes.** 4 000 soldiers of Red Harvest, 20 s from the logic frames' captures, movement only:

  | Velocity | Tolerance | Units a send | Mbit/s | Mean error |
  |---|---|---|---|---|
  | exact (floats) | 1 px | 1 009 | (0.69 at 8 bytes) | 0.48 px |
  | 12 bits an axis | 1 px | 1 011 | 0.69 | 0.48 |
  | **8 bits an axis, square law** | **1 px** | **1 012** | **0.61** | **0.48** |
  | 8 bits an axis, square law | 2 px | 664 | 0.40 | 0.67 |

  The velocity over the last 50 ms asks for 3 % fewer units than over 100 ms, over 200 ms for 10 % more: 100 ms, the time
  between two sends, needs no other copy of the poses.

## How far it goes (stage 1, 27 December 2026, the same machine: two pages on 2 cores, no GPU)

`tests/bench/netTwoPages.mjs --scene netStressScene`, ten sends a second, 1 px of tolerance, a battle: a third of the units
have a new heading or a stop on each send. The error is the client's against the host at the moment it draws.

| Link | Units | Took | Mean error, 95 % | Host, a send |
|---|---|---|---|---|
| 30 ms, 0.5 % lost, cap of 1 Mbit/s | 5 000 | 0.98 Mbit/s | 0.47, 1.9 px | 0.4 ms |
| the same | 10 000 | 1.0 | 0.88, 3.8 | 0.7 |
| 30 ms, 0.5 % lost, cap of 3 | 20 000 | 2.7 | 1.0, 4.0 | 1.2 |
| the same | 40 000 | 2.5 | 5.6, 18 | 1.9 |
| 30 ms, 0.5 % lost, cap of 10 | 70 000 | 3.2 | 12, 37 | 4.4 |
| clean, no cap | 100 000 | 14.5 | 0.55, 1.9 | 6.0 |
| the same | 200 000 | 34 | 0.54, 1.6 | 22; the host's logic at 54 frames a second |
| the same | 300 000 | 49 | 0.99, 3.4 | 38; at 34 |

- **The link ends first.** With half a packet in a hundred lost, SCTP does not pass 3 Mbit/s whatever the cap: about 20 000
  units in a battle. On the march, the same link takes far more: 20 000 straight on are 0.29 Mbit/s.
- **Then the processor**, at 200 000 to 300 000 here with both pages on two cores. **Memory never:** 49 bytes a unit on the
  host, 71 on the client and its ring of 1 MB.
- The near and fine records took 28 % off the traffic and added a third to the host's send (100 000: 4.4 to 6.1 ms, the two
  versions run one after the other): each kind of record is a pass over the same memory. One pass with a packet open for each
  kind would give it back. Not done: it is 6 ms in a hundred of a worker with nothing else to do.
- The kernel alone in V8 16.2 (d8), 100 000 units in a battle, before and after the blocks of four: 2.88 and 0.99 ms a send on
  the host, 0.76 and 0.42 ms a frame on the client.

## Stages

Each one ends with its test.

- **0. Connection.** The October branch's, with two faults mended: the room's place in Firebase was the code itself, which
  is also what its key is made from; and a player whose Firebase socket dropped was thrown out of a connection that was
  fine. The state channel on the misc worker. *Ends:* two PCs connected through Firebase.
- **1. Movement.** `wasm/netState.c`; the client with no physics; the cap on a send. *Ends:* 4 000 moving units on two pages,
  the error inside the tolerance, the traffic measured.
- **2. Life.** Spawns, deaths, `networkSync` fields, SharedResources by field and `changed`, joining a game under way. *Ends:* with random spawns and deaths and
  lost packets, both pages end with the same units and the same fields. In-play spawns need a path of their own:
  `_restoreSpawn` clears the saveable classes first, and `GameObject._takeFreeIndices` walks the whole pool.
- **3. Characters.** `owner`, `this.input`, `networkPredict`. *Ends:* over a link of 100 ms one's own character answers on the next
  frame, and with nothing in its way it is never corrected by more than the tolerance.
- **4. `demos/battleScene/`.** Select, move, attack, win, in the room of `demos/network/`.
  Its soldiers have no body, as Red Harvest's, so that game can go over the network later. *Ends:* a whole game between two
  PCs.
- **5. Less still.** The client says what its camera sees: a fine tolerance on the screen and a coarse one off it. A panel in
  the debug UI. *Ends:* less traffic than stage 4 in the same battle, with nothing to see.
- **6. The rest.** The host changes tabs (the browser stops its workers): both pause and are told. A drop and a
  reconnection, TURN, the Firebase rules, `docs/guide/MULTIPLAYER.md`.

Left out for now: more than two players, fog of war against a client that
cheats, a host that changes, a server.

## Record

| Stage | Date | What |
|---|---|---|
| 0 | 27 Dec 2026 | The connection, tested with the pages of one machine. Not yet two PCs through Firebase. |
| 1 | 27 Dec 2026 | Movement, and `command` for the demos of `demos/network/`. Two pages, 10 sends a second, 2 cores and no GPU: 4 200 soldiers that steer, 0.43 Mbit/s and 0.28 px off on average (at 60 ms with 2 % lost, 0.44 and 0.28); 20 000 straight on, 0.29 Mbit/s; 100 000 in a battle, both at 60 frames a second, the host's send 3 to 5 ms; 200 000, 0.68 px off, the last that this machine bears. |
