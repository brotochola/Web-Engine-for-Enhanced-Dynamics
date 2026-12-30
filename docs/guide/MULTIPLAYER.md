# Multiplayer

Two or more pages play the same scene, connected to one another by WebRTC: there is no game server to run. One of the players **hosts**: the game runs on that page, and the others send what they press and see what happens there. A game for one becomes a game for several by saying three things: which classes the others see, which player drives each thing, and what a player may ask for.

Try it: `npm run dev`, open `/demos/`, choose [Balls multiplayer](../../demos/ballsMultiplayerScene/ballsMultiplayerScene.js) or [Destructible terrain multiplayer](../../demos/destructibleTerrainMultiplayerScene/destructibleTerrainMultiplayerScene.js), make a room, and open its link in another tab or on another computer. [`demos/menu.js`](../../demos/menu.js) has the engine's set-up, and [`demos/network/room.js`](../../demos/network/room.js) the form.

## In a minute

The page:

```javascript
import WEED from '@weed.js/engine';
const { GameEngine, Network } = WEED;

const meadow = new URL('./meadowScene.js', import.meta.url).href;
const game = new GameEngine({
  autoResize: true,
  scenes: [meadow], // all the game's scenes, the same list on every page
  network: { signaling: 'local' }, // tabs of one browser, to develop
});

hostButton.onclick = async () => {
  codeLabel.textContent = await Network.createRoom({ maxPlayers: 4 }); // 'K7F2-Q9MX', to give to the others
  await game.loadScene(meadow);
};
joinButton.onclick = () => Network.joinRoom(codeInput.value); // the host's scene loads here by itself
```

The scene, `meadowScene.js`:

```javascript
const { Scene, GameObject, SpriteRenderer, PlayerInput, Camera, Network } = WEED;

export class Sheep extends GameObject {
  static components = [SpriteRenderer, PlayerInput]; // PlayerInput: a player drives each one
  static networkSync = true; // the others see it: that it is there, where, and which way it turns

  onSpawned({ playerId }) { // on every page, with what the host's spawn was given
    this.setSprite('_whiteCircle_64x64');
    if (playerId === Network.myPlayerId) Camera.followEntity(this.index);
  }

  tick(dtRatio) {
    const { keyboard } = this.playerInput; // its player's, wherever that player is
    if (keyboard.d) this.x += 3 * dtRatio;
    if (keyboard.a) this.x -= 3 * dtRatio;
  }
}

export class MeadowScene extends Scene {
  static config = { worldWidth: 2000, worldHeight: 1200 };
  static entities = [[Sheep, 8]];

  create() {
    this.sheep = new Map();
    // For everyone who plays, the host too, and on the host alone: the engine makes the sheep on the other pages.
    Network.onPlayerJoined((playerId) => this.sheep.set(playerId, Sheep.spawn({ x: 1000, y: 600, playerId })));
    Network.onPlayerLeft((playerId) => this.sheep.get(playerId).despawn());
  }
}
```

A page that is in no room plays the same scene alone: `Network.playerIds` is `[0]`, `Network.isHost` is true, and `onPlayerJoined` is told of that one. There is no second version of the game to write.

## Which scenes the room plays

A game has one `GameEngine` and one list of `scenes`, those for one player and those for several together. When the host calls `loadScene`, the engine looks at the scene:

| The scene | |
|---|---|
| has something in `networkSync` (an entity's class or a `SharedResource`) | the whole room plays it: the others load it by themselves, with the host's `data` and `params`, and so does whoever comes later |
| has nothing in it | it is that page's alone, and the others stay where they are |
| has nothing in it and plays by messages alone, as chess might | `static config = { network: {} }` says that it is for the whole room |

The others find it in their own `scenes` by its name, and load nothing else, whatever the host's page says. The name is the class's or the file's, or one of yours: `scenes: [MenuScene, '/game/meadowScene.js', { name: 'The war', url: '/game/war.js', export: 'WarScene' }]`.

## `Network`

One static class, read from any thread, as `Camera` and `Mouse` are.

| | |
|---|---|
| `await Network.createRoom({ maxPlayers })` | makes a room for that many, the host among them (4 if it is not said, 64 at most); gives its code. `roomCode: 'ABCD-2345'` for one of your own |
| `await Network.joinRoom(roomCode)`, `await Network.leaveRoom()` | |
| `Network.isHost` | whether this page runs the game |
| `Network.myPlayerId`, `Network.playerIds` | this page's player, and everyone who plays: numbers. 0 is the host's; one who comes takes the lowest that is free and keeps it |
| `Network.getPlayerInput(playerId)` | what a player presses: its `keyboard`, `mouse` and `gamepad` |
| `Network.getPlayerPing(playerId)`, `isPlayerConnected`, `isPlayerAway` | how it is: ms there and back; whether it plays; whether its page is hidden or out of reach |
| `Network.sendToHost(name, data)` | from a player to the host |
| `Network.sendToAllPlayers(name, data)`, `Network.sendToPlayer(playerId, name, data)` | from the host to everyone, itself too; to one alone |
| `Network.onMessage(name, (data, playerId) => {})` | what to do when one comes, and from whom. In the scene: in a worker it is an error that says so |
| `Network.onPlayerJoined((playerId) => {})`, `Network.onPlayerLeft((playerId) => {})` | on the host: somebody comes to play, or goes |
| `Network.connectionState`, `Network.roomCode`, `Network.playerCountInRoom` | for the page's menu |
| `Network.onConnectionStateChanged((connectionState, playerCountInRoom) => {})`, `Network.onError((error) => {})` | for it too |
| `Network.isCatchingUp` | on a client, until it has all that there was on the host when it came |
| `Network.getStats()` | what goes and comes (a promise); the debug bar's **Network** tab reads it |

## What each player presses

`Keyboard`, `Mouse` and `Gamepad` are always this computer's. Another player's are used in the same way: `keyboard.w`, `keyboard.isPressed(' ')`, `mouse.x` (in the world, wherever that player's camera looks), `mouse.isButton0Down`, `gamepad.leftX`. Three questions say where to read them:

| | |
|---|---|
| Does one player drive this entity? | the `PlayerInput` component |
| Does any of them act on it? | `Network.getPlayerInput(playerId)`, for each of `Network.playerIds` |
| Is it something done once? | a message: `Network.sendToHost` |

**`PlayerInput`** goes in the class's components, and the spawn says whose each entity is: `Sheep.spawn({ playerId, x, y })`. In its `tick`, `this.playerInput.keyboard`, `.mouse` and `.gamepad`. A spawn with no `playerId` is nobody's (`-1`), and nothing is ever pressed for it. On the host `this.playerInput.playerId = 2` gives it to another: a car that somebody gets into.

**A thing that any player acts on** goes through the players. With many entities, the players outside and the entities inside:

```javascript
static tickAll(list, count) {
  const { playerIds } = Network;
  for (let p = 0; p < playerIds.length; p++) {
    const { mouse } = Network.getPlayerInput(playerIds[p]);
    if (!mouse.isButton1Down) continue; // nobody presses: no ball is looked at
    for (let k = 0; k < count; k++) Ball.push(list[k], mouse.x, mouse.y);
  }
}
```

By their places, not with `for...of`: in a `tick` that runs for each of thousands, a `for...of` makes an object for each one, every frame.

**A held thing is a control; a thing done once is a message.** Where a character walks and aims: the controls, read in `tick`. "Build a barn here": a message.

```javascript
// Anywhere, on any page and any thread:
Network.sendToHost('build', { what: 'barn', x: Mouse.x, y: Mouse.y });

// In the scene's create():
Network.onMessage('build', ({ what, x, y }, playerId) => {
  if (this.gold[playerId] < 50) return Network.sendToPlayer(playerId, 'no', 'not enough gold');
  Barn.spawn({ x, y, playerId });
});
```

Messages are reliable and in their order. They carry numbers, texts, arrays, objects, typed arrays and entities (`{ target: this.enemy }`), up to 256 KB each. A message says whatever that player's page says: check it, as above.

On a client, only its own player's controls have anything: another's are the host's to know. Only the kinds that your game reads travel, and nothing while nothing changes.

## `static networkSync`

A class with it is on every page. The host's `spawn` makes one on the others with the same `onSpawned` and the same values, its `despawn` ends it there (`onDespawned` runs too), and where it is and which way it turns go by themselves. A class without it is each page's own: scenery, the ring under what one has chosen, the mark of a click.

The rest of what the others must see is said field by field:

```javascript
export class Tank extends GameObject {
  static networkSync = {
    Health: ['hp'],
    Turret: { aim: { smooth: 'angle' }, target: true },
  };
}
```

- A field goes when it changes: a health is 3 bytes. `tolerance` (in its own units) leaves small changes out; `smooth: true`, or `'angle'` for radians, takes it to each new value over the time between sends: for what is seen, so of an entity off the screen it waits until it is on it.
- What only the host thinks with (a path, a timer) and what only one page knows (whether its player has chosen it) stay out.
- A client's `spawn`, `despawn` and `despawnAll` of such a class do nothing and say so. Ask the host with `Network.sendToHost`.

A `SharedResource` says which of its fields go, and `changed` says where one did, whoever wrote it:

```javascript
export class Earth extends SharedResource {
  static schema = { left: { type: Uint8Array, length: 240 * 160 } };
  static networkSync = { left: { width: 240 } }; // width: the cells of a row, of one that is a grid
}

// On every page: what is made from it, once a frame, in one place.
const area = Earth.changed('left'); // { x, y, width, height } in cells, or null
if (area) Layer.get('earth').updateTexture('left', Earth.left, area.x, area.y, area.width, area.height);
```

It goes one way. What a client writes there reaches nobody.

## `tick()` decides, `tickOnAllScreens()` shows

`tick()` (or `static tickAll`) of a class with `networkSync` runs on the host alone, and so does the physics: what happens is decided once. What is only seen or heard, a flame's flicker, smoke, the noise of a shot, goes in `tickOnAllScreens()`, or for a crowd in `static tickAllOnAllScreens(list, count, dtRatio)`. It runs on every player's page, the host's too, each frame, after every `tick()`. **Send what happens, not what it looks like**: with a soldier's `act` and `target` on every page, each one makes its shots, their smoke and their noise.

```javascript
export class Soldier extends GameObject {
  static networkSync = { Unit: ['health', 'act', 'target'] };

  static tickAll(list, count, dtRatio) { /* the war: who shoots whom */ }
  static tickAllOnAllScreens(list, count, dtRatio) { /* their walk, their shots, the smoke */ }

  static onDespawned(i) {
    if (Network.isCatchingUp) return; // who fell before this page came
    Fallen.spawn({ x: Transform.x[i], y: Transform.y[i] });
  }
}
```

It is of any class and any scene: in a game for one it is a second `tick()`, after the first. The classes with no `networkSync` tick on every page, and so does the scene's `update`: ask `Network.isHost` there before what is of everybody.

## One's own character

What a client sees is the host a moment ago: 100 ms, and what the packets take. That is right for orders and for the others' characters. One's own would answer late, so an entity with a `PlayerInput` runs its `tick()` on its player's page too, at once, with that page's controls. The host's word on where it is comes later, and what differs is taken off little by little: somebody pushed it, or a door had closed. Nothing has to be said for it; `static config = { network: { predictOnClient: false } }` in the scene turns it off.

- **What that `tick` spawns, despawns (of a class with `networkSync`) and says to the network happens once.** On the player's page those calls do nothing, since the host runs the same `tick` for the same entity: `if (mouse.isButton0Pressed) Bullet.spawn({ x: this.x, y: this.y })` makes one bullet, which every page sees. There `spawn` gives `null`.
- **What it writes of anybody else's is the host's to do**: the ground, another's health. `if (this.miner.digs && Network.isHost) Earth.dig(this.x, this.y)`.
- It moves by its place (`this.x`). One with a `RigidBody` is drawn where the host has it, a moment late: a client has no physics.
- It is for the few that answer to one's keys: 64 for each player at most. An army takes orders, by messages, and needs no `PlayerInput`.

## `create()` is the same on every page

`create()` runs on every page, and what it makes is not sent: with nothing random in it but the engine's `rng`, whose seed is the scene's, it is there already. So a scene costs nothing to begin, and one who comes in the middle hears only what changed since. Where it is not the same (`Math.random`, the clock, what that page's player chose) the host's wins.

- What a spawn needs to be the same everywhere goes in what `spawn` is given, not in a `rng()` inside `onSpawned`: in the middle of a game each page's has gone its own way.
- A part made in `onSpawned` (a tank's turret, with `parent: this`) is of a class with no `networkSync`: each page makes its own.
- The URL's parameters, read with `WEED.params`, are the host's on every page.
- Both pages must have the same version of the game. If a class, a pool's size or a component is not the same, both say which.

**What does not travel:** particles, decals, bullets of `BulletPool`, fluids, joints, sounds, the camera, `Time.scale`. The host's bullets do hit, and what they did is in your fields; for the others to see one fly, make it from those, or give it a class of its own.

## Hidden pages and cuts

- **The host may go to another tab:** its game goes on for the others, at 60 frames a second. A phone puts a hidden page to sleep; then the others wait for it.
- **A player whose page is hidden** lets go of its keys (`Network.isPlayerAway(playerId)`) and finds everything in its place when it is back.
- **A cut** is mended by itself: the pages look for another way for half a minute, from one network to another too, and what was said meanwhile comes then. Until then the client's `Network.connectionState` is `'waiting'`, as it is when the host pauses the game. After that the player has left: `onPlayerLeft` on the host, `'disconnected'` on its page, which may `joinRoom` again with the same code.

```javascript
Network.onConnectionStateChanged((connectionState) => {
  banner.hidden = connectionState !== 'waiting' && connectionState !== 'disconnected';
  banner.textContent = connectionState === 'waiting' ? 'Waiting for the host…' : 'The host left';
});
```

## Two computers

Two pages need somewhere to find each other, for a moment. The engine uses a Firebase Realtime Database, whose free plan is enough: a room writes a few KB there, encrypted with its code, and removes them when it ends.

1. Make a project in the [Firebase console](https://console.firebase.google.com), and in it a **Realtime Database** (not Firestore).
2. In its **Rules** tab paste [`firebase.rules.json`](../../demos/network/firebase.rules.json) and publish. They let a page write a room whose code it knows, and nothing else; nobody can list the rooms.
3. Give its address to the game, on every page:

```javascript
const game = new GameEngine({
  scenes: [meadow],
  network: { firebase: { databaseURL: 'https://my-game-default-rtdb.firebaseio.com' } },
});
```

The demos do it in [`demos/menu.js`](../../demos/menu.js) with a database of theirs, which is for them: a game of yours needs its own.

`signaling` may also be a store of your own, with the methods of `src/core/network/signalingStore.js`.

**When they do not connect.** Some networks (offices, some mobile ones) block direct connections. Those need a TURN server, through which the traffic then goes: a service that rents one, or your own (coturn). `iceTransportPolicy: 'relay'` uses it alone, to see that it works.

```javascript
network: {
  firebase: { databaseURL },
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'turn:turn.example.com:3478', username: 'player', credential: 'secret' },
  ],
}
```

As any game of the engine, the page is served with the headers of [DEPLOY.md](./DEPLOY.md), over HTTPS.

## How much it takes

The defaults are for a game of thousands over a home link. `static config = { network: { … } }` in the scene:

| | |
|---|---|
| `sendsPerSecond` (10) | the client fills the frames between them |
| `delayMs` (100) | how far behind the host it draws: at least the time between two sends |
| `tolerance` (1) | px of the client's screen that a unit may be off before it is told again |
| `offScreenTolerance` (8) | the same, px of the world, for what its camera does not see |
| `maxKbps` (3000) | the most for each player. A link that bears less gets less, what is on the screen first |
| `maxSpeed` (1000) | px a second, the fastest a unit goes |
| `snapDistance` (200) | px: a correction past it is a jump |
| `predictOnClient` (true) | one's own character answers at once ([One's own character](#ones-own-character)) |
| `inputsPerSecond` (60) | how often a client says what it pressed |

A unit that stands or walks straight costs nothing. 600 soldiers that fight take 0.1 Mbit/s; 20 000 that turn all the time, 1.5; 100 000 fit a link of 3 Mbit/s, with those on the screen within a pixel. The host sends to each player apart: with three guests, three times that goes up from its house.

In a debug build the bar's **Network** tab says what goes to each player, how much of it is places, births and deaths or fields, and which fields cost most. To try a bad link, throttle nothing: play with somebody far away, or run `node tests/bench/netTwoPages.mjs --rtt 120 --loss 0.02` in the engine's repository.

## Trust

The host's page decides everything, and whoever plays there could change it; a client can only say what it presses and send messages, so it cannot give itself gold if you check what it asks for. Everything with `networkSync` is on every page, though the screen does not show it: a fog of war hides nothing from a client that looks at its memory. For a game among friends that is enough. A ranked game needs a server.
