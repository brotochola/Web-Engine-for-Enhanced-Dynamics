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

A **movement packet** is at most 1 100 bytes, so it goes in one datagram and a lost one holds back nothing else:

| Bytes | Header | | Bytes | A unit |
|---|---|---|---|---|
| 1 | type | | 1 | how many places after the one before (255: three more bytes follow) |
| 1 | scene | | 4 | x and y, 16 bits each over the world and an eighth of it on each side |
| 2 | units in it | | 2 | velocity, 8 bits an axis, finer for the slow |
| 4 | number of the send | | 1 | direction, in the packets of the units that turned |
| 4 | the host's clock, in eighths of a ms | | | |
| 4 | first unit's index | | | |

**What is not sent.** The client carries each unit on along its last velocity. The host does the same sum, and sends a unit
only when it is more than a tolerance (1 px) from where the client has it. One that stands or walks straight costs nothing.

**When it does not all fit**, the units furthest off go first, and the rest on the next send, with their newest position.
How many bytes a send may take follows the connection: less when the last send is still queued, more when it is not. While
too much is queued a send is left out. There is never a queue of old positions.

**Newest wins.** Each send has a number. The client drops, unit by unit, whatever is older than what it has. A spawn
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
- Making a synced entity on the client is an error that says what to do.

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

## Stages

Each one ends with its test.

- **0. Connection.** The October branch's, with two faults mended: the room's place in Firebase was the code itself, which
  is also what its key is made from; and a player whose Firebase socket dropped was thrown out of a connection that was
  fine. The state channel on the misc worker. *Ends:* two PCs connected through Firebase.
- **1. Movement.** `wasm/netState.c`; the client with no physics; the cap on a send. *Ends:* 4 000 moving units on two pages,
  the error inside the tolerance, the traffic measured.
- **2. Life.** Spawns, deaths, `networkSync` fields, joining a game under way. *Ends:* with random spawns and deaths and
  lost packets, both pages end with the same units and the same fields. In-play spawns need a path of their own:
  `_restoreSpawn` clears the saveable classes first, and `GameObject._takeFreeIndices` walks the whole pool.
- **3. Orders and `demos/battleScene/`.** `command` and `onCommand`; a room with a code and a link; select, move, attack, win.
  Its soldiers have no body, as Red Harvest's, so that game can go over the network later. *Ends:* a whole game between two
  PCs.
- **4. Less still.** The client says what its camera sees: a fine tolerance on the screen and a coarse one off it. A panel in
  the debug UI. *Ends:* less traffic than stage 3 in the same battle, with nothing to see.
- **5. The rest.** The host changes tabs (the browser stops its workers): both pause and are told. A drop and a
  reconnection, TURN, the Firebase rules, `docs/guide/MULTIPLAYER.md`.

Left out for now: more than two players, prediction of one's own character (cars, shooters), fog of war against a client that
cheats, a host that changes, a server.

## Record

| Stage | Date | What |
|---|---|---|
