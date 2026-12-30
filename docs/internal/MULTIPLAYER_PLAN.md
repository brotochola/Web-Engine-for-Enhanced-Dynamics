# Several players over WebRTC

Two players or more, each in their own browser, in one game with thousands of units: a real-time strategy game first. One of
the pages is the host. It runs the whole game, and the others draw it and send what their players press and ask for. There is
no game server.

Decided with the owner on 26 and 27 December 2026. Aim: 4 000 units on two PCs, the client at 60 frames a second, sending
only what changed. A game with no network pays nothing.

Two branches came before, both read and neither merged: `networking` (May, a prototype) and `networking_cars` (October, a
sound connection and a demo of two cars). Stage 0 takes the October branch's connection.

## Who does what

| | Host | Client |
|---|---|---|
| Physics and logic | all of it, as in any game | no physics (`physics.enabled: false`), no `tick` in the classes with `networkSync` |
| Misc worker | compares and sends, for each client; hears its controls | receives; sends its player's controls |
| logic0 | as in any game | decodes, and puts each unit where it is drawn |
| Page | the connection, the messages | the connection, the messages |

The network runs on the misc worker (under 0.06 ms a frame, median, in the 18 scenes measured for v0.24.0), in modules
it imports only in a scene played over the network.

## What travels

`control` is one data channel for the whole connection, ordered and reliable, on the page: the greeting and the scene loads, in
named JSON messages, and the game's own messages, in bytes (`messageCodec.js`: whole numbers in as few as they need, a list of
them by their differences, an entity as its index; a selection of 500 units is 1 KB). `state` is one a scene, reliable and
unordered, on the misc worker: movement and the controls and, from stage 2, spawns, deaths and fields. Ten sends a second.

**The controls** (`netControls.js`). A client sends the words of its keyboard, mouse and gamepads that changed, 60 times a second
at most and nothing while nothing changes, and only the kinds that the host's game reads. Every packet has all that changed
since the last one the host said it has, so a lost packet's press comes with the next one, 16 ms later, or with itself again 20
and 50 ms later when nothing else changes; and an old packet that comes late is passed over. A press is a count that went up: one made and let go between two packets is a press. On the host they
are in shared memory, a seat for each player, read by `Keyboard`, `Mouse` and `Gamepad` themselves over that seat's table.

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

**Who there is** (`netSpawns.js`). A logic worker writes down what each spawn of a synced class was given, and it goes with where
the unit is: `Sheep.spawn({ player })` makes a sheep on every page with the same `onSpawned`. About 20 bytes a unit; a packet says
the names of the keys once. A unit goes with 3 or 4 bytes. Both happen on a client when it draws the moment they did on the
host, but a place that another takes meanwhile is that one's at once. Until the client says that it has a new unit, what is
told of it goes in packets that wait there for the one it was told in (**young** records), so it moves from its first send.
Every life of a place has its number, and the older one never wins, whatever comes first.

**What `create()` makes is on both pages already**, when nothing in it is random but the engine's `rng`. The client says a hash of
each block of 64 places (who is there, what it was given, where it began); what is the same on the host is not told. Where the
host's own `create()` made the same (it keeps who that was) it tells only who went and who came since; any other block is cleared
and told. So a scene costs nothing to begin, one who comes late gets what changed, and a `create()` that is not the same on both
is mended and not refused. Until one who comes has all of that, `Network.isCatchingUp` is true on its page: what spawns and despawns
there meanwhile did not happen now, so an `onDespawned` asks it before its smoke and its noise. From then on a synced class's `spawn` and `despawn` do nothing on
a client, and say what to do instead.

**The same index on both sides.** Both pages load the same scene with the same pools, so the host's index names the unit.
When the client is ready it says what its scene is made of (classes, pool sizes, components); if it is not what the
host's is made of, both say which class differs.

**Drawing.** The client draws the host as it was about 100 ms ago. A correction is then known before its moment comes, and
the unit goes from the old path to the new one over that time instead of jumping.

## The API: `Network`, `PlayerInput`, `tickOnAllScreens`

Agreed with the owner on 27 December 2026, and its names chosen again the same day so that each says what it is: a player is told by
its number, always called `playerId`. One static class for connecting, players and messages, read from any thread as `Camera` and
`Mouse` are; a component for who drives what; a second tick for what is only seen.

| | |
|---|---|
| `await Network.createRoom({ maxPlayers, roomCode })` | makes a room for that many (4, the host among them); its code, `'K7F2-Q9MX'` |
| `await Network.joinRoom(roomCode)`, `Network.leaveRoom()` | |
| `Network.isHost` | whether this page runs the game |
| `Network.isCatchingUp` | on a client, until it has all that there was when it came |
| `Network.myPlayerId` | this page's player: 0 the host's; the lowest free one when it came, the same until it leaves |
| `Network.playerIds` | the numbers of everyone who plays, oneself too |
| `Network.connectionState`, `roomCode`, `playerCountInRoom` | for the page's menu |
| `Network.isPlayerConnected(playerId)`, `isPlayerAway(playerId)`, `getPlayerPing(playerId)` | |
| `Network.getPlayerInput(playerId)` | its `keyboard`, `mouse` and `gamepad`, used as `Keyboard`, `Mouse` and `Gamepad` |
| `Network.sendToHost(name, data)` | from a player to the host |
| `Network.sendToAllPlayers(name, data)` | from the host to everyone, itself too |
| `Network.sendToPlayer(playerId, name, data)` | from the host to that one alone: its hand of cards, its gold |
| `Network.onMessage(name, (data, playerId) => {})` | what to do when one comes; gives back what stops it, as the rest of these do |
| `Network.onPlayerJoined((playerId) => {})`, `onPlayerLeft` | |
| `Network.onConnectionStateChanged((connectionState, playerCountInRoom) => {})`, `onError((error) => {})` | |
| `Network.getStats()` | what the debug UI's tab shows |

`static networkSync` stays on the entity's class, the rooms' signaling in `GameEngine`'s `network`, and its `scenes` are all the game's: the
room plays those with something in `networkSync` (30 December 2026).

```js
class Sheep extends GameObject {
  static components = [SpriteRenderer, PlayerInput]; // PlayerInput: which player drives it, and what that player presses
  static networkSync = true; // where it is and which way it turns; or { Unit: ['health'] } for fields of its own too

  onSpawned({ playerId }) {
    if (playerId === Network.myPlayerId) Camera.followEntity(this.index);
  }

  tick(dtRatio) { // decides: on the host, and at once on its player's page
    if (this.playerInput.keyboard.d) this.x += 3 * dtRatio;
  }

  tickOnAllScreens() {} // optional, shows: on every page, after every tick; or static tickAllOnAllScreens(list, count, dtRatio)
}

class Field extends Scene {
  create() {
    this.sheep = new Map();
    Network.onPlayerJoined((playerId) => this.sheep.set(playerId, Sheep.spawn({ playerId, x: 200, y: 300 })));
    Network.onPlayerLeft((playerId) => this.sheep.get(playerId).despawn());
  }
}
```

- **The host is one of the players**, so a thing is written once, for each of `Network.playerIds`. A page on its own has one player
  in the list, and the same code is a game for one.
- **An entity has no owner but the one it is given.** `PlayerInput` is for the classes that a player drives; in most scenes
  (`ballsScene`, `burningBoxesScene`) either of them may touch anything, and those read `getPlayerInput` of each.
- **`PlayerInput.playerId`** is a byte an entity, -1 for nobody. It travels by itself, and the host may write it: the entity is
  then another's.
- **`onPlayerJoined` comes for everyone**, the host itself and those already there too, **and on the host alone**; so does
  `onPlayerLeft`. The host makes the sheep and the engine makes it on the other pages.
- **What `spawn` is given goes with the entity**, so `onSpawned` reads the same on every page. One who comes late gets those alive.
- **`Keyboard` and `Mouse` are always this computer's.** A player's keyboard on the host is that player's, the mouse in the world's
  coordinates; on a client only its own is filled. Changes go in their order, and each is there for one frame at least: a short
  press is not lost. What is typed into a text field does not go.
- **A held thing is a control; a thing done once is a message.** A message is obeyed once, by the scene's `onMessage`, however many
  entities there are. Any thread sends; `onMessage` is the scene's, and in a worker it is an error that says so.
- Messages are reliable and in their order. What a player says is whatever its page says: check it.
- Reading a control is reading shared memory, as `Mouse` does; the players and what they hold are the same objects every frame.
  A name sent 150 times in a second says so once: what changes all the time is a control or a field.
- `scenes` is a closed list: a host cannot make a client load anything else.
- A class with no `networkSync` does not travel: each page makes its own (scenery, the mark of a click). A component or a field
  that does not exist is an error at load, with the name it may have meant.
- `create()` runs on every page and makes the synced entities there too; after it, making one on a client gives null and says what
  to do.
- What a synced entity makes in its own `onSpawned` (a tank's turret, with `parent`) is of a class with no `networkSync`: each page
  makes its own.
- Inside, the connection stays on the page (`roomConnection.js`, `networkPage.js`), the sending on the misc worker
  (`netWorker.js`) and the packing in C (`netState.c`).

### Tried on paper: Red Harvest for two

*Its battle is written: `demos/warScene/room.js` and that folder's README. The skirmish, with its bases, is still paper.*

It has no control to send: selecting, the camera and the keys are each page's own. It is all messages.

- Each side is a `Commander`, and the machine (`rival.js`) plays by the same calls as the player. So a second player is a red
  commander whose calls come from `Network.onMessage`, and `rival.asleep`, which is there already, puts the machine to sleep; if that
  player leaves, it wakes up.
- `controls.js` calls `command(units, order, x, y, aim)` in nine places: each is a `Network.sendToHost`, and the host drops the units that
  are not that player's. An index names the same unit on both pages.
- What the bar shows (the queue, the building under way, the powers) is in the `Commander`'s plain fields, on the host's page
  alone, and `War.stock` has both sides' goods: the host tells each one its own with `Network.sendToPlayer`.
- `Fog.mine` is `Network.myPlayerId` on each page, and never travels.
- **The work is in the effects.** Shots, blood, smoke and sounds are made in the units' `tick`, which a client does not run. Not a
  message each: `networkSync = { Unit: ['health', 'order', 'target'] }`, and `tickAllOnAllScreens` makes them from that.
  `sendToAllPlayers` for what is rare and large: an air strike, a building that falls.

## A component's fields (stage 2)

```js
static networkSync = { Health: ['hp', 'armor'], Turret: { aim: { smooth: 'angle', tolerance: 0.01 } } };
```

The host's misc worker compares each field with what it last told each client (`netFields.js`; 100 000 values, 0.1 ms) and sends
the cells that differ, in runs: a health is 3 bytes. The client has them when it draws the moment they were told at, as it
does what else happened then; a `smooth` one goes there from the one before, so a turret told ten times a second turns at
sixty. They go in their order, and what is told of a unit waits for the unit. Those that a new unit has go with its spawn.

## SharedResources (stage 2)

One that has no `networkSync` does not travel, and says so once. Of the 36 classes in the demos, one class mixes four kinds of
field, so what travels is said by field and there is no `true` for all of it:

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

- It goes as a component's fields do: the cells that changed, in runs, with a share of each send's room, and what does not fit on
  the next. At the start both have what the seed made, so nothing goes; one who joins later says a hash of each 4 096 cells
  as its own `create()` made them, and gets what is not so any more (the host keeps a copy of what `create()` made for that).
- `tolerance` as for units: a soil that moves a hair in every frame would go whole in every send (`Soil.ground` is 8.4 MB).
- `width`: a grid's pieces are squares of it. `changed` works in any scene: the engine compares the grid with the last frame's,
  and a game marks nothing (`WorldGrid.dirtyRect` goes).
- `changed` costs about a ms for a million cells: once a frame, in one place.
- One way, and whoever writes it on the host must not on a client: its class has `networkSync`, or it asks `Network.isHost`. What a client writes there, a mailbox's `add` too, does not reach the host: that is a `Network.sendToHost`.

## A player's own character (stage 3)

A client would see its own character answer after the round trip and the 100 ms: fine for orders, slow for a ship. So the
entities with a `PlayerInput` of this page's player move here at once (`netPredict.js`), with nothing said on the class;
`network.predictOnClient: false` in the scene's config turns it off.

- The client runs that one's `tick` with its own controls at once; the rest is drawn 100 ms behind, as ever. The host runs the same
  `tick` for the same entity, so there what it spawns, despawns (of synced classes) and sends does nothing (`Network._predicting`):
  one shot makes one bullet with nothing asked. What it writes of anybody else's still asks: `if (Network.isHost)`.
- The client's logic0 gives each change of its controls a number, and keeps when it was and where its own were in the last 256
  frames, their fields too. The host says "I had read your 57 for 80 ms, and it was there"; the client compares that with where
  it had it 80 ms into its own 57, not with now, and takes the difference off over a few frames, or at once past `snapDistance`.
  Nothing is run again, so any `tick` will do.
- **A key is held on the host for as long as on its page.** Two packets do not take the same, so a key of 200 ms was one of 185 or
  215 there, and each change of direction a correction. Each change says when it was, and the host reads it that long after the
  one before (two and a half times what the packets are late by on average, 25 ms at most). All its threads read the same one in
  the same frame, and none changes in the middle of one.
- A field of its own that the host tells is news when it is not what this page's own tick had made of it then: a wound is, and it is
  heard at once; its aim is not.
- 64 at most for a player, those with no body. *Not done:* one with a body needs Box2D on the client's page (that one, the still
  bodies, and the others as kinematic bodies that go where the host has them). It is drawn where the host has it, as the rest.

## What the client looks at (stage 6)

- Its misc worker says what its camera sees, with room around it, when it goes past that or its zoom changes by a quarter
  (`netView.js`, 28 bytes, ten times a second at most).
- `tolerance` (1) is a pixel of its screen: from afar, at a zoom of 0.25, a unit is told when it is 4 px of the world off. What is
  off the screen is told past `offScreenTolerance` (8 px), its turns not at all, and a `smooth` field when it is looked at.
- When not everything fits, what is on the screen goes first: a unit off it waits as one four times nearer to its place.

## Hidden pages, cuts, and somewhere to meet (stage 7)

- **The host's page may be hidden: its game goes on.** A hidden page has no animation frames and one timer a second, but its workers
  have theirs, and their messages arrive. So the workers that play take their frames from a timer (`AbstractWorker.setUnseen`), and
  the page's loop from the misc worker's frames (`Scene._playUnseen`). With nobody else in the game it rests, as before.
- **A client's page hidden** says so: nothing is sent to it, its controls hold nothing down, and when it is back it is told all that
  is not as it has it: the host knows what that is, so nothing else is needed.
- **Silence.** The host sends ten times a second, if only its clock. A second and a half without a packet, and the client's state is
  `'waiting'`; without an answer, and the host lets go of that player's keys (`isAway`).
- **A cut** is not the end: the connection is kept for 30 s, and every 3 s the host asks for an ICE restart through the store, which
  finds a way from another network too. The channels live through it, with what was said meanwhile.
- **The store holds nothing after a room:** the host's page removes all of it as it goes, or the store when it is cut off. The rules
  for a Firebase database (`demos/network/firebase.rules.json`) let a page read and write one room, by its 32 digits, with the
  shapes the engine writes; nobody can list the rooms.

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
- **2. `Network`, and life.** The class above, with the demos moved to it (not `burningBoxesScene`: its fire is a compute layer and
  its oil LiquidFun, and neither travels), and `demos/digTogetherScene/` for a terrain that all of them dig. Then spawns, deaths, `networkSync` fields, SharedResources by field and `changed`, joining a game under way. *Ends:* with random spawns and deaths and
  lost packets, both pages end with the same units and the same fields. In-play spawns need a path of their own:
  `_restoreSpawn` clears the saveable classes first, and `GameObject._takeFreeIndices` walks the whole pool.
- **3. One's own character.** `PlayerInput`, `network.predictOnClient`. *Ends:* over a link of 100 ms one's own character answers on the next
  frame, and with nothing in its way it is never corrected by more than the tolerance.
- **4. Several clients.** The connection, the seats and the packing take several from stage 2: the host keeps what it sent
  each one (33 bytes a unit) and packs once for each. *Ends:* the sheep of four pages that come and go.
- **5. `demos/battleScene/`.** Select, move, attack, win, in the room of `demos/network/`.
  Its soldiers have no body, as Red Harvest's, so that game can go over the network later. *Ends:* a whole game between two
  PCs.
- **6. Less still.** The client says what its camera sees: a fine tolerance on the screen and a coarse one off it. A panel in
  the debug UI. *Ends:* less traffic than stage 5 in the same battle, with nothing to see.
- **7. The rest.** The host changes tabs (the browser stops its workers): both pause and are told. A drop and a
  reconnection, TURN, the Firebase rules, `docs/guide/MULTIPLAYER.md`.

Left out for now: fog of war against a client that cheats, a host that changes, a server.

## Record

| Stage | Date | What |
|---|---|---|
| 0 | 27 Dec 2026 | The connection, tested with the pages of one machine. Not yet two PCs through Firebase. |
| 1 | 27 Dec 2026 | Movement, and the demos of `demos/network/`. Two pages, 10 sends a second, 2 cores and no GPU: 4 200 soldiers that steer, 0.43 Mbit/s and 0.28 px off on average (at 60 ms with 2 % lost, 0.44 and 0.28); 20 000 straight on, 0.29 Mbit/s; 100 000 in a battle, both at 60 frames a second, the host's send 3 to 5 ms; 200 000, 0.68 px off, the last that this machine bears. |
| 2, `Network` | 27 Dec 2026 | The class, its players and their controls, the messages, up to 64 players in a room (`tests/bench/netRoom.mjs`: four pages, 80 ms and 3 % lost: who comes, each one's keys and mouse on the host, the messages every way, who leaves, who takes its place, a room that is full). The two demos moved to it: the hands of `pushBallsScene` read their players' mice where they tick, with no message at all. |
| 2, who there is | 27 Dec 2026 | Spawns, deaths, a game under way joined, and what `create()` made not told (`tests/bench/netLives.mjs`, and 150 runs of `networkLives.test.js`'s wire with late and crossed packets: every page ends with the same units, each as it was given and where it is). 3 000 births a second among 20 000 places, two clients: both have the 12 604 there are at the end. A spawn costs the host 0.2 µs. The kernel, 100 000 units in a battle: 1.26 ms a send before, 1.21 to 1.30 now. |
| 2, fields | 27 Dec 2026 | Components' fields and SharedResources by field, `changed` (`tests/node/networkFields.test.js`: 120 runs with births, deaths, late and crossed packets end with the same fields; a hole of 437 cells of 5 bytes costs 2.25 KB; a grid that changes whole on every frame shares a link of 400 kbit/s with the units and is whole when it stops). `demos/digTogetherScene/`. |
| 3 | 27 Dec 2026 | One's own character with no body (`netPredict.js`, `tests/bench/netOwn.mjs`: a runner among pillars whose player presses keys at random, 25 s). At 100 ms with 1 % lost it answers in the frame that reads the key, where it took 11 (184 ms); it goes 0.11 px a frame from what its keys ask on average, for 3.2, is put right 31 times by 0.5 px, and ends 0.1 px from where the host has it. At 200 ms with 3 % lost, the same frame too. In a wire of 45 to 60 ms a way, a minute of turns is never over 2 px off (10 before the host held each key for as long as its page did). |
| 4 | 27 Dec 2026 | Came with stage 2: four pages in `netRoom.mjs`, 64 seats at most. |
| 2, late | 27 Dec 2026 | One who comes in the middle is told who went and who came since `create()`, not the whole blocks they are in, and `Network.isCatchingUp` until it has it. |
| 5 | 27 Dec 2026 | `demos/battleScene/`: two sides, or up to four players in two; a headquarters each that trains; the machine plays the side nobody has. Of a soldier go its place and three fields (health, what it does, at whom), and each page makes its walk, its shots and its fall from them (`tickAllOnAllScreens`, `onDespawned`). Played whole between two pages, with another battle after it and a third player in the middle. 600 soldiers that fight, 0.08 Mbit/s; 12 600, 0.2 to 0.4. Not yet two PCs. |
| 6 | 27 Dec 2026 | What the camera sees, and the debug UI's **Network** tab: the room, what goes to each player and what it is made of, which fields cost most, a client's corrections. `netTwoPages.mjs`, a battle, the camera on part of it: 20 000 units with room to spare, 2.8 Mbit/s before and 1.5 now. A link of 3 Mbit/s with 0.5 % lost, the error of what is on the screen: 40 000 units, 1.5 px before and 0.8 now; 100 000, 0.95 px on the screen, where the rest is 31 px off. The kernel, 100 000 units: 1.09 to 1.25 ms a send, as before. |
| 7 | 27 Dec 2026 | `netHidden.mjs`, two tabs of one window: the host's hidden page goes at 60 frames a second, its client's keys work there; the client's page hidden, its key is let go of, and it finds what moved when it is back; a host that pauses is waited for. `netCut.mjs`: 8 s with nothing through, back 2 s after; the way it went gone for good, back over another in 9 s, with what was said meanwhile heard once; 30 s, and the player has left, and joins again. Through a TURN server alone (node-turn on the same machine). The database's rules tried against all that a room writes with an evaluator (targaryen), not yet in a Firebase project. `docs/guide/MULTIPLAYER.md`, its first example run as it is written. |
| All of it | 27 Dec 2026 | The limits again (`netTwoPages.mjs --scene netStressScene`, the same battle and machine as above, the camera at a zoom of 0.5 on a part of it; the error of what it sees, in px of the world). A clean link with no cap: 100 000 units 7.4 Mbit/s (14.5 before stage 6), 0.6 px; 200 000, 15 Mbit/s (34), 0.7; 300 000, 23 Mbit/s (49), 0.8, the host's logic at 51 frames a second and the client's at 59. At 30 ms with 0.5 % lost and 3 Mbit/s at most: 20 000, 1.5 Mbit/s, 0.6 px; 100 000, 2 px on the screen and 36 off it. The four games of `demos/network/` played from the built bundle. In the traces of both sides nothing of the network's is given up by V8 once it is warm. |
| The API again | 27 Dec 2026 | Names that say what they are, `PlayerInput` for a component that each game wrote and for `networkPredict`, `tickOnAllScreens` for `clientTick`. One's own circle in `pushBallsScene` moves on its own page: 16 to 18 ms from the hand, at 0 and at 100 ms there and back (84 to 99 and 200 to 216 before). `netOwn.mjs` at 100 ms with 1 % lost: the same frame, 0.15 px from the host's at the end. d8 16.2, the engine's own files, 10 000 entities of 4 players, the median of 3: `Keyboard.d` 2.6 ns an entity, `this.playerInput.keyboard.d` 5.7, four keys 6.7, the mouse 11.3; nothing given up by V8 once warm and no collection. A `for...of` over the players in a `tick` makes an iterator an entity there: the guide says by index, the players outside. |
| With v0.25.0 | 29 Dec 2026 | Main brought in: each logic worker lists its own living entities (E-726), so the network's frame goes before they list them, and `tickOnAllScreens` runs on each worker's lists. **Two faults mended.** A client was not told of the units born since the last death: a birth moves `Transform.life` now (N-751), and a capture keeps the number from before it, so the host read a newborn's life as the one its client had (`capturedLife`, `logicCapture.js`). And `despawnAll()` of a class with `networkSync`, on a client, ended the host's units on that page alone; it does nothing and says so. The six checks in a browser pass (`netRoom`, `netLives`, `netOwn`, `netTwoPages`, `netCut`, `netHidden`), and the four demos played between two pages at 60 ms with 1 % lost end the same on both. |
| Demos apart | 30 Dec 2026 | The page of `demos/network/` is gone: `pushBallsScene` is `ballsMultiplayerScene` and `digTogetherScene` is `destructibleTerrainMultiplayerScene`, each with its page and a `play.js` that writes the demos' Firebase database, as `warScene/play.js` does; `twoArmiesScene` and `battleScene` are deleted, as Red Harvest for two does their work. The three through the real database, between two browser contexts of one machine: they connect, play and end the same, and the room is removed. The rules are published there: the root and the list of rooms are refused. Not yet two computers. |
| First visits | 30 Dec 2026 | On GitHub Pages 6 of 8 first visits by a room's link never got an answer: the page reloads once for its headers, and Firebase's SDK, cut while it connected, goes over to long polling for good in that browser, which COEP blocks. `FirebaseStore` asks for WebSockets alone (`forceWebSockets()`, before the database is opened): 0 of 8. |
| One list of scenes | 30 Dec 2026 | `scenes` went from `network` to `GameEngine` itself and took the place of `registerScenes`; `maxPlayers` went to `createRoom`. The class of the scene says whether the room plays it (`isPlayedByAll`: `networkSync`, or a `network` in its config), so the host tells the others once its module is in, by the scene's name. The two demos are entries of `demos/menu.js` with a `multiplayer`, on the one engine it has; an invitation is `/demos/?join=CODE`, whichever the demo. Through the real database, between two contexts: the one who comes makes its scene once; the host goes from the mine to the balls and back with the room open and the other follows; Boids it plays alone. |
