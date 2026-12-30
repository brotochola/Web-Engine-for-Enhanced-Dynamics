# Changes in behaviour for the next release

What changed in behaviour since the last release. Whoever writes the release's notes reads this file, then
empties it.

In the next release (since v0.25.0):

- **A shadow comes into the view from its edge, not all at once** (N-758). A tree past the edge of the screen under a low sun was
  left out by its picture alone, so its long shadow appeared of a sudden, well inside the view, when the tree came near enough.
  Now what casts is drawn on while its shadow, from its foot to its top, may fall in the view: sprites, characters of pieces and
  static scenery, with the frame a caster casts for its own (`shadowCaster.setSprite({ frame })`) and its `heightMultiplier`; and
  by a lamp past the edge too. A scene with shadows has a few more rows for it (Predator 2.7 %) and pre-render costs 0.1 to 0.15 ms
  more a frame (Buenos Aires 1.10 → 1.25 ms, Predator 1.91 → 2.01); one without shadows costs as before. One case is still short:
  in a camera from above, a caster by its height map that is much taller than its picture. No API change.
- **Multiplayer**, new and optional: `new GameEngine({ scenes, network: { … } })` and the static class
  `Network`. One player's page hosts and runs the game, the others are connected to it by WebRTC. On a class, `static networkSync`
  (its entities are on every page); on a `SharedResource`, `networkSync` and `changed(field)`, which works in any scene. The guide's
  `MULTIPLAYER.md`, and two demos: Balls multiplayer and Destructible terrain multiplayer. A game with no `network` runs as before.
- **Red Harvest for two** (a demo): *Two players* in its title makes a room, and whoever opens its link leads the red. It is the battle;
  the war with bases is for one. The pages meet in the demos' Firebase database, whose address is in `demos/menu.js` and in the war's `play.js`.
- **`new GameEngine({ scenes: [...] })`**: the game's scenes, each a class, a module's URL, or `{ name, url }`. The debug bar's Scene tab
  lists them, and a room's pages find in it the scene that their host loads. `registerScenes` is gone: this is what it did.
- **`PlayerInput`**, a new component: which player drives an entity (`Sheep.spawn({ playerId })`) and what that player presses
  (`this.playerInput.keyboard`). In a game for one the player is 0 and the keyboard this computer's. Over the network one's own answers
  at once (`config.network.predictOnClient`).
- **`tickOnAllScreens()`** and `static tickAllOnAllScreens(list, count, dtRatio)`, new and optional: a second tick, after every
  `tick()`, for what is only seen or heard. In a scene played over the network it runs on every player's page. A class of a game that
  has a method of that name already will find it called each frame.

In v0.25.0 (since v0.24.0):

The engine reviewed from one end to the other, and what the review found put right. With several logic workers each entity has its own:
every tick is given once, and no hit is lost. Bullets have sides (`hits`) and go through (`pierce`), and none ends without telling whom it
hit. A soldier finds the nearest enemy in any crowd, and a type that reads no neighbour list says so (`list: false`). Pre-render does less
for each sprite in view, for each animated one and for each decoration. What a tick asks of a body counts once, whatever physics is doing.
One default follows another now (`bullet.maxImpactsPerFrame`), and two calls are gone (`Query.queryActiveEntitiesSlow` and
`Query.queryPublishedFrame`): `Query.queryActiveEntities` does their work.

- **`nearest` finds the enemy in a crowd, whatever `spatial.maxNeighbors` is** (E-724). `static neighborAggregates`'
  `nearest: { ofType: Enemy }` looked in the entity's neighbour list, which holds `maxNeighbors` ids (128 by default): in a crowd
  friends filled it, and the answer was "nobody" with an enemy in sight. 20 000 soldiers in two crowds with 180 px of
  `visualRange`: 71 % of those with an enemy in range were told there was none. Now a list that was cut has its nearest searched
  apart, over the whole `visualRange` and never past it. A scene whose lists were cut pays for the search (Red Harvest, 20 000
  soldiers: spatial 5.6 → 6.2 ms a worker) and may lower a `maxNeighbors` it had raised for this (900 → 128 there: 5.4 ms);
  the others cost as before.
- **`list: false` in `static neighborAggregates`** (E-724), new and optional: no code reads this type's neighbour list
  (`Grid.getNeighbor`, `neighborCount`), only `NeighborAggregates`. The spatial workers then gather no more than the `separation`
  sums, whatever the `visualRange`, and look for the `nearest` apart, as far as the `visualRange`. In a crowd the lists are most of
  the cost: Red Harvest with 100 000 soldiers, spatial 28.5 → 17 ms a worker. It saves nothing with a `cohesion`, or with a
  `separation` that has no `radius`; an entity whose light casts shadows from walls keeps its list.
- **Red Harvest asks the engine who is near** (E-724). Each soldier declares its `nearest` and its `visualRange`; the invisible
  scouts that did it for the soldiers round them are gone, and `spatial.maxNeighbors` is 128. Nobody with an enemy in range is told
  there is none (6 to 12 % were, with 20 000). In battle, spatial ms a worker: 20 000 soldiers, 5.6 → 4.3; 100 000, 16.5 → 17.0.
- **Shadows follow their owners when the renderer is slower than the logic** (N-726). With `lighting.updateInterval: 1`
  (the default) and a GPU that could not draw every frame, the shadow maps were drawn in the first frames and never
  again, or on some frames only: whoever walked left the shadow behind. At a longer interval a camera jump could start
  it. Now each frame draws its own. Such a scene does the shadow maps' work it was skipping, and draws fewer frames for
  it: Predator filled with shadows on an integrated Radeon, which skipped them on about half of its frames, goes from 38
  to 35 frames a second. A GPU that keeps up draws as before, at the same cost. No API change.
- **`shadowCaster.setHeightMap()` on a sheet of one view casts its own solid** (N-727). In a scene where another sheet has
  footprints, the sun's shadow of such a sprite stretched back to that sheet's footprint. Its solid now goes from the floor to
  its heights, as the guide says. Sheets of eight directions or more, and the lamps' shadows, are as they were. No API change.
- **A pool hands out its ids one after another** (E-722). An entity type's ids used to come 8 apart (and a decoration's
  after a `despawnAll`), so a pool with room to spare kept 2 entities on each cache line that holds 16, and a type with an
  even `tickInterval` had frames with twice the ticks and frames with almost none. Now what lives is together in memory,
  and the ticks are spread over the interval as `tickInterval` says. The emptier the pool, the more it gives: the
  ecosystem demo (20 000 animals and 200 000 plants) pre-render -29 %, spatial -35 %, logic -24 %; balls pre-render -32 %;
  a full pool as before. A long `tickInterval` in a small scene can cost logic about 10 % more on average, for lower
  peaks. A game that counted on the order of the ids sees another one. No API change.
- **A long `tickInterval` costs only the frame it ticks on** (E-717, N-725). A birth or a death in a type with a
  `tickInterval` made each logic worker build every one of the interval's lists again; now each list is built on the frame
  that ticks it, and takes its share of the pool, not all of it. 200 000 plants on an interval of 200: logic 6.19 → 3.88 ms
  on the first worker and 3.23 → 0.27 on the second, and 353 MB less committed on Windows. No API change.
- **A type with `static isStatic` costs only what changes** (E-720, E-721). The spatial workers leave its sprites in their
  cells, and pre-render looks again only at the blocks of 64 ids where one was born, died, moved or was resized. 200 000
  still sprites with 300 births and 300 deaths a second: spatial 10.0 → 6.9 ms, pre-render 8.8 → 0.6. No API change.
- **Two logic workers may despawn the same decoration** (N-730). With `logic.numberOfLogicWorkers` above 1, a decoration that two
  workers despawned at once (two blasts that reach one tuft) went back to the pool twice, and the pool then gave its place to two
  decorations for the rest of the scene. Now one of them takes it and the other is told `false`. The rows of the decorations attached
  to an entity had the same fault. No API change.
- **A moving lamp's shadows start at what casts them** (N-731). They lay beside it, as far off as the lamp moves in a step: 20 px
  at 1 200 px/s. No API change.
- **A contact, a hit or a broken joint is never two events mixed** (N-732). With logic more than a whole ring behind physics, a
  callback could get the bodies of one event and the point of another (2 in 55 million in a stress test). What is that late is now
  lost as a whole, and counted. Telling an event also costs less than it did: 22 → 3 ns where a step has thousands, 22 → 13 where it has four.
- **`SoundManager.play` warns of a name no scene audio has** (N-733), once a name, with the one it looks like. It was silent. No API
  change.
- **The memory report charges the bullets their own block** (N-733), not the whole render-queue memory. No API change.
- **The guide says how to step physics at 30 and draw at 60** (N-733): `physics.fixedFps: 30` with `preRender.interpolation: true`,
  what it saves and what to watch ([PHYSICS.md](../guide/PHYSICS.md#physics-at-30-steps-a-second-drawn-at-60)).
- **Scenes with normal or height maps load a little sooner** (N-738): the smaller copies of a 4 096 px map page take 21 to 24 ms
  instead of 57 to 73. No API change.
- **With WebGPU, no more "the resource 'uDecoCopy' matches no binding"** in the console of a scene with shadows (N-737). It was
  harmless.
- **No bullet's hit is lost** (N-734). Past `bullet.maxImpactsPerFrame` a bullet that hit was taken out and nobody was told: of volleys
  of 16 384 landing at once, logic heard half. Now a bullet with no room waits where it was and hits a frame later, or a few; its
  lifespan counts distance, so waiting costs it none. The console says once that hits wait, and which key gives them room.
- **`bullet.maxImpactsPerFrame` follows `bullet.maxBullets` when you do not set it** (N-734): a quarter of it, from 64 to 4 096 (it
  was 64). A number of yours stays. The impacts' memory grows with it: 98 KB with 2 048 bullets, 786 KB from 16 384 on (12 KB before).
- **`hits` in a bullet preset** (E-725), new and optional: `hits: [ENEMY, WALL]`, the collision layers its bullets hit. They fly
  through every other collider, their own side's too, and nobody's `onGotShot` has to ignore them. Without it they hit every
  layer, as before.
- **`pierce: n` in a bullet preset** (E-725), new and optional: a bullet hits n targets and flies on, and the next one stops it.
  Each is told once, nearest first, also when one step crosses several. A wall stops it whatever it has left: with physics a chain, a
  static body, and anything with a Collider and no RigidBody; without physics, a chain.
- **An entity whose despawn is running is hit by no bullet** (E-725), and a shot whose `ownerId` is no entity is nobody's:
  `onGotShot` hears -1 (N-734).
- **Cops & Crops and the Buenos Aires game**: shots fly past the shooter's own side, so more of the cops' reach the hero.
- **Animated sprites on a still scene cost pre-render a third less** (E-727). When only sprite-sheet animations moved in a frame (no sprite came into view or
  left it, nothing was set), pre-render went over every sprite to send nothing: the GPU picks those frames by itself. 100 000 animated sprites, pre-render
  2.9 → 1.8 ms a frame; one animated in a hundred, 1.0 → 0.2. A frame in which sprites come and go costs as before. No API change.
- **A huge decoration no longer has the others drawn** (E-728). The renderer grew the view by the reach of the largest decoration of the scene, wherever it
  was, and drew every other one that far out of the picture. Now only those near it look that far: 300 000 tufts and one decoration of 2 000 px in a corner,
  40 000 → 6 500 drawn a frame; Cops & Crops 5 200 → 1 700, the Buenos Aires game 6 000 → 3 900. No API change.
- **A decoration that leans shows to its last corner** (E-728). One with `skewX`/`skewY`, or swaying with `swaySkew`, was dropped at the screen's edge with
  its top still in the picture. No API change.
- **A first visit waits less for its first lit frame on WebGL** (N-739). The engine compiles its GPU programs while a scene loads, so that no
  frame waits for one. Three of the light's were not on that list and compiled in the first lit frames: the one that lights a crowd, and
  the shadow maps' for rendered sheets with heights and for round volumes (`shadowCaster.setLathe`). With nothing in the browser's cache,
  Hold the Barn took 1.5 to 1.8 s from ready to its first frame, now 0.6; the longest first frame of Cops & Crops, 0.5 to 1.0 s, now 0.2. No
  API change.
- **A decoration whose `x` or `y` is not a number shows nowhere, and takes no other with it** (N-743). It cost the frame it was
  spawned in, and the decorations spawned after it in that frame did not show. No API change.
- **What a tick asks of a body counts once, whatever physics is doing at that moment** (N-744, N-745, N-747). Physics steps while logic
  ticks, and both write a body's position and velocity in the same columns. So since v0.21.0 `addVelocity` often counted twice
  (24 on top of 60 gave 108), a body moved and stopped in one tick could say its old place for as long as it stood there, and an entity born in the slot of one
  that had just died could start where that one was, with its velocity. Physics now takes nothing from those columns: a kick is added to
  the velocity the body has. A kick tuned by eye while it counted twice pushes half as much. No API change.
- **What a tick asks of its entity after despawning it no longer reaches the next one born in its slot** (N-751), a velocity or an impulse.
- **`this.rigidBody.vx`, `vy`, `angularVelocity` and `sleeping` reach the body when you set them** (N-748), as the entity's own setters
  do; before, the next step wrote over them. A body with an acceleration starts by itself, whatever its `sleeping` says: Car Scene's car
  leaves 20 to 32 ms after the key (47 to 384 before). By index the setters are the way, as they were: `RigidBody.setVx(i, v)`, not
  `RigidBody.vx[i] = v`, which nobody reads.
- **A kinematic body that hangs from a parent stays on it** (N-749). When logic was a frame ahead of physics, a turret with a body of its
  own was put a frame ahead of its hull, and shook; and a platform given a new place while `moveKinematicTo` was still on its way flew off.
- **A body whose rotation is locked stands upright** (N-746), also when it had turned before `fixedRotation` was set.
- **The Buenos Aires game brakes.** The handbrake, a car nobody drives and the traffic's brakes wrote the velocity's column, so none of them
  braked. The traffic now touches 52 people a minute where it touched 275.
- **What a tick asks of a body costs the physics worker less** (N-744): a velocity 59 → 31 ns, an impulse 54 → 35, a position 113 → 84.
- **One logic worker runs an entity's code** (E-726). With `logic.numberOfLogicWorkers` above 1, `tick`, `onGotShot`, `onCollisionEnter`,
  `Stay`, `Exit` and `Hit`, `onJointBreak`, `onMessage` and the screen and animation hooks run on the logic worker that owns the entity, the same
  one all its life, one tick a frame. They ran on two or three, sometimes at once, and while others were born and died some entities had two ticks
  in a frame and some none. A hit that writes another entity's number still needs `Atomics.sub`, or a message. The two of a contact are told each
  on its own worker, so do not end or change `other` in that hook because you touched it; who takes a thing is said by the call that takes it,
  `if (Coin.despawn(coin))`, in ONE of the two hooks. With one logic worker nothing changes.
- **`Coin.despawn(coin)` says whether this call ended it** (E-726). When several logic workers despawn one entity at once, one gets `true`:
  `if (Coin.despawn(coin)) score++` counts a coin that two players touch once. All of them got `true`.
- **No list of the living is shared any more** (E-726). A worker that asks who is alive (`getAllActive()`, a query, the spatial grid, the
  sprites) lists them for itself in the frame after a birth or a death, 16 slots a step in WebAssembly on the threads that do it every frame.
  A list holds for the whole frame of the thread, so a loop over it may spawn and despawn; a newborn shows in it from the next frame.
  `active = false` takes an entity out of the lists, the queries and the spatial grid from the next frame, and `true` puts it back.
- **`Query.queryActiveEntitiesSlow()` and `Query.queryPublishedFrame()` are gone** (E-726). Every query of the living is a list of the
  thread that asks, made the same way, so there is one call: `Query.queryActiveEntities([A, B])`, with the combination in the scene's
  `static queries = [[A, B]]`. One component of the engine (`[RigidBody]`) needs no declaring. To know whether the list changed, compare it
  with the one you had: it is another object when it did.
- With `onCollisionStay` in the scene, an entity born in a slot in the frame its last one died in, that touches what that one was touching,
  hears its `onCollisionEnter`: it was lost.
- **Two sprites with their feet on one line keep who is in front** (N-740). With `renderer.ySort` and the camera moving, they could swap
  for a frame whenever two frames in a row drew as many sprites. Now a tie is settled by the entities' ids, in every frame the same way.
  Sorting costs less too, but for one case: with 100 000 sprites and the camera moving 1.87 → 0.52 ms of pre-render a frame, with 13 000 of
  which one moves 0.05 → 0.08. No API change.
- **Pre-render does less work for each sprite in view** (E-730). What did not change since the last frame is no longer read again: sprites are
  looked at in blocks of 256, a row that never turned nor left the floor keeps those words, and the frame of an `.lpc` or Adobe character is
  worked out by the GPU alone. Pre-render, ms a frame: bunnyMark with 500 000 bunnies 6.4 → 4.9, LPC Crowd with 20 000 people 2.7 → 2.2,
  ecosystem 2.8 → 2.4, Predator with 37 900 in view 4.2 → 3.8, Red Harvest 4.2 → 3.9. The engine's WebAssembly grows by 8 KB gzipped. The
  same picture, and no API change.

In v0.24.0 (since v0.23.0):

**In short.** Logic copies less of each frame for pre-render. The copy is a WebAssembly SIMD kernel, a position moves
without its rotation, and still children, still bodies and a still world cost almost nothing (bunnyMark's logic −18 %
and −13 %, parentStress −29 %). Box2D takes half the machine's logical CPUs by default, so a 2-core laptop holds more
of Predator. A cached floor under a moving camera is shifted instead of painted again (the barrio's GPU frame −28 to
−32 % on an integrated GPU). Agents waiting for a path stopped reading the clock (navStress holds four times the agents).
The free camera keeps the point you move it to and eases its wheel zoom in one place. On WebGPU, explosion scorches are
drawn where they hit. Seven loops that looked at every entity every frame now ask a WebAssembly SIMD kernel which few
need work: onScreenEnter / onScreenExit −71 %, .lpc step events −60 %, characters that stand facing −21 %, animation
ends −14 % (logic), bullets over empty floor −22 % (misc), children of drawn parents −23 % (pre-render, and a scene at
rest is still again), the atlas's normal-map bake −30 % at load. The guide, the README and the types were read against the code
and fixed: every example runs as written.

- **The guide and the types say what the code does.** Every page a game developer reads (the README, docs/guide/)
  and types/weed.d.ts were read against the code. Examples take the engine from `WEED` as a game does, declare the
  layers they use, and type-check against the types. The types gained what the code had (Transform's instance pose,
  `tick`'s four arguments, the 32-bit id arrays of Grid and Query, `Camera.initialize`'s `heightScaleY`, LiquidFun's
  query results). Each key and layer value has one spelling: `physics.numberOfPhysicsWorkers`, the `LAYER_*` values.
  A key `BulletPool.define` or `Tween.to` does not read throws and names the ones it does.
- **The frame drawn copies what moved in WebAssembly SIMD** (E-697). Logic's copy of each frame for pre-render
  (E-692's: only the entities that moved) is a WebAssembly kernel, sixteen entities at a time. bunnyMark with 400 000
  bunnies, every one moving every frame: logic 7.3 → 6.0 ms a frame (−18 %), so the 15 % E-692's methods cost there is
  gone (6.6 ms before E-692). 600 000 bunnies with 90 % standing still: logic 2.1 → 1.6 ms. No API change.
- **An entity that only moved copies its position, not its rotation** (E-699). That copy now marks x and y apart from
  the rotation and the height (z): `setPosition`, `moveBy`, `x` and `y` copy 8 of an entity's 20 bytes, the rotation
  and z setters the other 12, a spawn or a child both. bunnyMark with 400 000 bunnies (setPosition only): logic 5.5 →
  4.8 ms a frame (−13 %). In the copy alone, at 400 000 entities: everything moving 1 779 → 1 335 µs, 10 % rotating
  1 265 → 1 048; a world standing still pays a third byte an entity to scan (52 → 83 µs), and entities that both move
  and turn every frame 4–8 % more. No API change.
- **Pre-render's sprite pass keeps a sprite's height and turn together** (N-722). The WebAssembly that writes each
  sprite's draw word held its height and its turn in two registers, and one spilled to memory every four sprites. Now
  they share one. In the kernel, 700 000 sprites: 3.20 → 3.03 ms, 5–8 % less in the other cases. The scenes it touches
  are bound by other work, so the gain is not visible there. No API change.
- **The free camera keeps the point you move it to** (N-716). With `Camera.setFree(true)`, `Camera.setPosition` and
  `Camera.x = …` / `Camera.y = …` were undone at the next frame: the view went back to the free camera's point. Only
  `centerOn` worked. Now every way of setting the position moves the free camera's point. The docs of `setFree`,
  `setFreeTarget` (eases to a point while the keys still pan), `centerOn` (jumps) and `setPosition` say how the free
  camera works. No API change.
- **The free camera's wheel zoom is eased by the drawn camera** (N-717). The free camera used to ease the zoom
  itself: each frame it set the zoom and the position, so the zoom was drawn a frame late. Now the wheel sets the target
  zoom and a zoom anchor at the pointer, and the camera that draws eases toward it, keeping the point under the pointer
  on its pixel. The zoom is eased in one place only, and nothing changes for a game. No API change.
- **Columns never share an address modulo 4 KB** (E-691). Each column of a component, and each region of the engine's
  memory, starts a cache line past the line after the one before. With an entity count that was a multiple of 1 024,
  a store to one column and a load from another could look alike to the processor, and the load waited (4K
  aliasing). In the kernels: the sprite emit at 16 384 sprites −16.5 %, the cull −1 to −3.5 %; the scenes measured
  are unchanged. Each column takes up to 128 bytes more. No API change.
- **A child that logic animates under a body stays on its frame** (N-714). A body-less child under a parent with a
  body (a turret on a hull) whose local pose logic changes every tick was drawn with its newest local pose on the
  parent's drawn pose: one or two ticks ahead, jumping between the two (up to 2.4 px in the probe). Logic now copies such
  a child's local pose with the frame, for a few frames after any local write, and pre-render places it with that one:
  the same frame as everything else drawn from logic, no jump. Costs nothing while local poses stand still, about 9 ns
  a child under a body in a frame that writes one; the scenes measured are unchanged. Writes through
  `Transform.localX[i]` (no setter) still draw the live pose. No API change.
- **Children under still parents cost logic nothing** (E-698). Every body-less child was marked moved each frame, so
  logic's copy of the frame for pre-render copied every child even when nothing moved. The WebAssembly walk that places
  children now compares each one's new pose with the old one and marks only those that changed. parentStress with
  360 000 entities under still parents: logic 5.5 → 3.9 ms a frame (−29 %). With moving parents nothing changes; children
  whose ids are not consecutive pay about a nanosecond more each in the walk. No API change.
- **Bodies that did not move are not copied** (E-695). Logic's copy of each frame for pre-render took every body's pose
  every frame, because physics moved bodies without marking them. Physics now marks the bodies it moved after each
  step, and the copy takes only those: in Predator about 300 bodies of 15 300 move in a frame. predatorCrowd without
  drawing: logic 2.22 → 2.01 ms a frame; physics pays nothing measurable for the marks. No API change.
- **A still world's copy reads only its marks again** (E-701). Since E-699 the copy of each frame read three bytes an
  entity even when nothing moved. Now it keeps a byte for each 4 096 entities that says whether any of them still has a
  copy pending; a block with none reads only its marks. In Chrome, 400 000 entities standing still: 106 → 68 µs a frame
  (−36 %), back where E-697 left it; with everything moving, unchanged. The scenes measured do not see it. No API change.
- **Pre-render no longer walks every row to find an entity's drawn pose** (E-702). A halo, a light, an attached
  decoration or a child is drawn at the pose its entity's sprite was collected at; pre-render found that row by indexing
  every row of the frame in JavaScript. Now the collect kernel writes the index beside the rows, in the frames that read
  it (a scene that never asks pays nothing). In predatorCrowd that walk cost 8.5 ms a second; it is gone, and the scene's
  total does not see it. No API change.
- **Box2D takes half the machine's logical CPUs unless the game sets a count** (E-663). `physics.numberOfPhysicsWorkers`
  left unset is now half of `navigator.hardwareConcurrency`, from 1 to 4 (4 when it is unknown): 2 threads on a
  2-core / 4-thread laptop, 4 from 8 logical CPUs up, so most desktops see no change. Every worker starts its frame on
  the vsync, and on 4 logical CPUs Box2D's four threads took cores the other workers needed. On an i7-7500U laptop
  (Intel HD 620) Predator held 11 200 characters at 60 FPS with 4 threads and 12 000 with 2; ballsHeavy (7 500 balls)
  and freeBodies (32 000 bodies) held the same with either. A game that sets the count keeps it. The demos that set 4
  now leave it to the engine (`?physicsWorkers=` still sets it). The key is the same; only its default changed.
- **A floor that a moving camera shows is shifted, not painted again** (E-703). A cached `worldRect` layer (E-504)
  drew straight to the screen, its fragment shader on every pixel, as soon as the camera moved for two frames. Now a
  camera that only moves (no zoom, no roll) shifts the cached texture by whole screen pixels, and only the strip that
  came into view is painted. The layer is placed at whole screen pixels for this, as sprites are. The barrio under a
  drifting camera, GPU time a frame: Radeon iGPU WebGL 15.1 → 10.9 ms (−28 %), WebGPU 14.8 → 10.0 ms (−32 %); GTX
  1650 WebGL 4.6 → 3.7 ms, with the floor's 2.1–2.6 ms draw gone. A zoom, a roll or a layer that changes every frame
  keeps the old rule. No API change.
- **Fixed: on WebGPU a picture's rectangle went up at the picture's top left** (N-723). `Layer.updateTexture` with a
  rectangle (and a compute layer's picture uploads) wrote it at (0, 0) of the picture on WebGPU: lpcBlast and
  Blastforge with `?backend=webgpu` drew each explosion's scorch in blocks at the world's top left. WebGL and
  whole-picture uploads were right. No API change.
- **Agents waiting for a path cost almost nothing a frame** (E-704). An agent whose flowfield or A* path was not ready
  read the browser's clock every frame to know whether to ask again. It now reads the frame's time, noted once a frame.
  navStress (agents with a new target every frame), GTX 1650: logic 10.0 → 3.2 ms a frame at 25 856 agents, and the
  scene holds 101 888 agents at 60 FPS instead of 25 856. No API change.
- **onScreenEnter / onScreenExit ask only who crossed the edge** (E-710). Every frame logic asked the camera about
  every listener, though almost none crosses the screen's edge in a frame. A WebAssembly kernel now tests four ids at a
  time, in doubles with the camera's own arithmetic, and stops at the first one that crossed; the hook runs as before,
  in the same order. The bytes that remember who was on screen moved into the engine's shared memory. 350 000
  listeners: logic 8.25 → 2.42 ms a frame (−71 %). No API change.
- **A .lpc character's step events cost only when one is due** (E-711). onAnimationEvent is unchanged. Each .lpc
  character now keeps the time of its next step with an event (`LpcAnimComponent.eventNext`, reset by play, loop,
  turn, asset and restore), and a kernel skips, sixteen at a time, everyone whose next event has not come.
  lpcCrowdScene with 100 000 characters shooting in a loop: logic 9.96 → 4.02 ms a frame (−60 %). No API change.
- **Characters that stand cost the facing pass almost nothing** (E-706). A directional character that faces its
  velocity and stands keeps the direction it had; a kernel now hands the facing pass only the ids that may turn, four at
  a time, and backs off for up to 32 chunks when most of them move. 200 000 characters with bodies, 97 % standing:
  logic 11.37 → 8.98 ms a frame (−21 %); GitHub's x64 and ARM machines −15 % and −13 %. No API change.
- **The animation-end pass skips what loops** (E-709). A type that listens for onAnimationEnd made logic test the
  clock of every animated entity every frame. A kernel reads the loop byte of sixteen entities at a time; only those
  that play once get the clock test. lpcCrowdScene with 100 000 characters listening for ends: logic 7.49 → 6.39 ms a
  frame (−14 %). No API change.
- **A bullet over empty floor casts no ray** (E-708). Each bullet cast a ray along its step. When the step stays in
  one grid cell with nothing in it, the bullet now moves on without the ray (two thirds of the steps in the bullet
  storm). bulletStormScene with 150 000 bullets: misc 10.79 → 8.42 ms a frame (−22 %), the same hits; −20 % and −15 %
  on GitHub's x64 and ARM machines. No API change.
- **Children of drawn parents are placed in one kernel, the way logic composes them** (E-712). Pre-render placed each
  child in doubles while logic composed the same pose in floats, so the two differed in the last bit: a scene at rest
  with turned children was drawn again every frame. Both passes now run in one WebAssembly kernel, four children of a
  parent at a time, with logic's arithmetic: the rows match logic's to the bit and a still scene stays still. The
  passes cost 74–84 % less; parentStressScene's pre-render 2.08 → 1.59 ms a frame (−23 %). About 110 bytes an entity
  of shared memory more, and engine.wasm 32 KB larger. No API change.
- **The atlas bakes its normal maps in WebAssembly** (E-714). At load, each sprite's height map has its outline fixed
  and its normals derived pixel by pixel; both loops now run in a kernel, four pixels of a row at a time, and write the
  same bytes. A cold bake of the heights set 330 → 230 ms (−30 %). No API change.

In v0.23.0 (since v0.22.0):

**In short.** Every frame is drawn from one logic frame, whole, and the camera follows what is drawn in one call: an
entity, its children and the camera following it hold still against each other, with a body, without one or without
physics, and an input reaches the screen as fast as before. A game can ask physics without waiting for it: an entity's
`...NextFrame` query is answered in its `onPhysicsQuery` the next frame, and `Grid.queryAABB` and `Grid.overlapCircle`
answer a box or a circle from the spatial grid on the calling thread. `Ray` and the grid give Box2D's answers on the
same bodies. At 595 000 bunnies on a GTX 1650 the renderer's own work a frame went from about 12.6 to 4 ms, and on
WebGPU bunnyMark draws 60 frames a second instead of 49. An LPC or Adobe character takes about a quarter of the memory
it took. Decorations, lights and particle trails are drawn where their sprite is, and compound bodies keep their
settings.

- **The camera follows what is drawn, in one call.** `Camera.followEntity(index, smoothing, lookAheadSec = 0)` and
  `Camera.follow(x, y, smoothing)` start a follow that lasts until another follow, a position set or
  `clearFollowTarget()`: call them once (in `onSpawned`) or every tick, the same.
  - The view eases toward where the entity is drawn, with a body, without one, and without physics.
  - `smoothing` is the share of the way closed in a 60 Hz frame (1 locks), the same share a second at any refresh rate.
  - A new follow starts on its target, then eases.
  - The getters (`x`, `y`, the edges and centre) and the screen helpers (`worldToScreen`, `screenToWorld`,
    `isOnScreen`, `getViewportBounds`) read the camera on the screen, on every thread.
  - A position set (`x`, `y`, `centerOn`, `setPosition`) ends a follow; `setZoom` keeps the centre and the follow.
  - A follow of an entity ends when the entity despawns, the view staying where it is drawn.
- **`Camera.setWorldBounds` and the `Camera.worldWidth` / `worldHeight` setters are gone** (N-721). The camera's bounds
  are the scene's `worldWidth` and `worldHeight`, on every thread; a call on the page changed only the page's camera,
  so the drawn view and the page's disagreed. The getters stay.
- **Each frame is drawn from one logic frame, whole** (N-701). Pre-render draws the logic frame of the vsync before:
  every pose, every child and the camera from the same tick, so a camera following an entity without a body and the
  entity hold still against each other. An input reaches the screen as fast as before (Predator 35.6 → 35.3 ms,
  parentFollowScene without physics 33.6 → 33.5 ms). The copy costs logic about 7 µs a frame for every 1 000 live
  entities (BunnyMark with 60 000 bunnies: 0.66 → 1.10 ms; Predator 0.55 → 0.79 ms; E-692, the next item, copies only what moved). The
  debug overlay draws the same frame: a selected entity's box holds still around its sprite (N-718).
- **The pose is written with Transform's methods, and the frame drawn copies only what moved** (E-692). An entity's
  x, y, z, rotation, rotC and rotS are read from Transform's columns as before (`Transform.x[i]`) and written with
  `Transform.setPosition(i, x, y)`, `setX`, `setY`, `setZ`, `setRotation`, `setRotationCS`, the new
  `Transform.moveBy(i, dx, dy)` (`x[i] += dx` as one call), or the entity's setters (`this.x = v`). Each marks the
  entity moved, and logic's copy for the frame drawn copies only the marked ones: an entity that moved once is copied
  three times, then never until it moves. 600 000 bunnies with 90 % standing still: logic 5.5 → 2.1 ms a frame (−62 %),
  the browser's CPU a frame −12 %. bunnyMark, where every bunny moves every frame, pays for the method and the mark:
  logic +15 % at 400 000 (6.6 → 7.5 ms). Predator unchanged (logic 0.83 → 0.86 ms).
  - A pose written into a column by index (`Transform.x[i] = v`) is seen by the game's logic and **not drawn**. The
    types declare the columns read-only, the lint rule `weed/no-pose-column-write` reports it, and the debug build
    warns once per class that does it.
  - `entity.transform.x = v` (and `y`, `rotation`) now does what `entity.x = v` does: a body hears of it.
  - Every other column (alpha, scale, velocity, frame) is written by index as before.
  - Classes with a RigidBody or a Collider are still copied whole each frame: physics moves them.
- **Children are placed by logic, with physics or without** (N-711, N-700). A `transform.parent` child is posed right
  after logic's ticks, in the same frame as its parent: a scene without physics places its children too. The walk is
  WebAssembly, four children at a time in SIMD: 4 000 children take 19 µs a frame (70 in JavaScript), 25 µs when they
  turn (126).
- **Fixed: a body moved by its setters jumped** (N-712). `this.x = …` or `this.rotation = …` on an entity with a
  RigidBody was overwritten by physics with the pose of the step before: the body jumped 0, 4 or 8 px a frame. Physics
  keeps its own copy of each body's pose (16 bytes a body), a resting body keeps its pose bit for bit, and Predator's
  physics step got 4.5 % cheaper (2.43 → 2.32 ms).
- **A new demo, the APC** (`demos/apcScene`): a hull driven by `this.x` and `this.rotation`, its turret a child aiming
  at the mouse, the camera following it.
- **Physics queries answered the next frame, with no wait.** `Box2d.queryAABBNextFrame`, `overlapCircleNextFrame`,
  `castRayClosestNextFrame`, `castRayAllNextFrame`, `LiquidFun.queryAABBNextFrame` and `rayCastNextFrame` take the
  asking entity, a number of the game's own and the sync form's arguments, and return at once. The answer comes to the
  entity's `onPhysicsQuery(requestId, count, hits)` on the same logic worker, before the next frame's ticks (two frames
  when physics' step outlasts one). Nothing is allocated.
  - `physics.queryRingCapacity` is how many a logic worker may ask a frame: `'auto'` gives 1024 when a type defines
    `onPhysicsQuery` (about 540 KB a logic worker), none otherwise. A call past it returns false.
  - 48 LiquidFun queries a tick: logic waited 6.5-7.1 ms a frame with the sync forms, 0.1 ms with these. 1 536 Box2D
    ray casts a tick: logic's step 6.7-7.1 → 0.3 ms, physics' own time 4.2 → 2.7 ms.
  - A sync query beside the same worker's unanswered `...Async` call of it throws and names the forms that share its
    slot. It waited forever.
- **Box and circle queries on the spatial grid** (`Grid.queryAABB`, `Grid.overlapCircle`), in `Box2d.queryAABB`'s form
  (an `Int32Array` the caller keeps, a count back), on the calling thread, waiting for no worker. Each collider is
  tested by its shape: over 10 000 test queries none differ from Box2D's answer. At 256 box queries a tick logic takes
  1.29 ms a frame, against 12.6-13.3 ms with Box2D's sync query. The grid is one or two frames behind physics.
  `Ray.hitNormal(hit)` gives the surface's normal at a `castWithInfo` hit, as Box2D does, when asked (in every cast it
  cost `castWithInfo` 16 to 24 %).
- **`Ray` and the grid answer as Box2D does.**
  - Each takes a last `category` (default 1, layer 0): a target whose `Collider.collisionMask` leaves out the query's
    layers is passed over. 340 of 1 500 test rays disagreed with Box2D before, none now.
  - A shape that holds the ray's start is passed over by the closest casts (a shooter in a bush sees past the bush);
    `castAll` lists it at distance 0. A surface exactly at the ray's end is hit. Bodies outside the world rectangle are
    found. A polygon's skin (`Collider.radius`) is met where Box2D meets it.
  - A mask of 0 finds nothing everywhere: `Box2d`'s queries with `maskBits: 0` found every layer.
  - 12 288 rays a tick read the ray stress scene's logic worker the same (+0.4 %); `hasLineOfSight` alone is about 4 %
    slower in its kernel, as it walks on to the ray's end.
- **Fixed: compound and re-shaped bodies lost their Collider's settings.** Every shape takes its Collider's filter,
  trigger flag, friction and restitution, a compound's pieces and a re-made shape included. A re-shaped wall hit layers
  its filter left out (it pushed a crate 0.9 to 1.4 px in 20 steps), a compound trigger was solid, and a compound's
  pieces had Box2D's friction of 0.6, not `Collider.friction` (default 0). Physics is no slower in three scenes.
- **bunnyMark's renderer does about a third of the work it did.** At 595 000 bunnies on the GTX 1650 (WebGL unless
  said) the limit was Pixi's own CPU work. Seven changes, each measured alone:
  - The sprite pack takes four rows at a time with SIMD: the pack 75 % shorter, Pixi 12.56 → 10.99 ms (-13.5 %);
    `DirectionalSprite` at 200 000, -19.5 %.
  - Only the pose blocks that changed are sent: Pixi -12.9 %; on WebGPU 15.5 → 12.1 ms, 49 → 60 frames a second.
  - The opaque pass's rows are built, copied and sent only when they change: with a still camera Pixi 11.2 → 7.4 ms
    (-30 %), 9.8 → 7.7 ms on WebGPU. Their copy fits the memory sized for it: another -4.1 %.
  - 5.3 MB go to the GPU a frame instead of 15; every picture is the same to the pixel on both GPUs. LPC and Adobe
    characters get the pose blocks. With a camera that moves, the roaming bunnyMark measured within its noise.
  - A row whose words and slot already hold the frame's is not written again (E-686): Pixi -3.9 % at 595 000, -8.6 %
    at 700 000.
  - A pose block that moved goes from the queue straight into Pixi's copy, once, and a frame whose sprites neither
    turn nor change their z skips both checks (E-687, E-688, E-689): Pixi 6.4 → 4.0 ms at 595 000 (-38 %), -39 % at
    700 000, where pre-render pays 0.35 ms more (+5 %).
  - Once every 16 frames the opaque pass worked out what covers what in one go; it is now spread over the frames
    (E-690): Pixi's slowest frames (p99) at 595 000 went from 14.8 to 12.4 ms, and a still scene does none of it.
- **LPC and Adobe characters take about a quarter of the memory** (E-678, N-704, N-713, N-719). A piece character is
  one row of the render queue, whatever its layers: only the sprite instances count its layers, and every region a
  frame fills a row at a time is sized by rows. lpcCrowdScene with 8 looks: the engine's block took 10.7 KB a
  character and kept the scene from loading past about 180 000 characters (Box2D's memory and the block share 2 GB).
  At 179 000 the block is now 463 MB, 2.7 KB a character (592 MB with Box2D's own), and 588 MB lit with
  `preRender.packGpuSprites: 'preRender'`, which did not load at 179 000 before.
- **WebGPU submits each render call again, and the light edges draw without dual-source blending.** Two Pixi patches
  go. The frame's one command encoder cost the heavy Predator on the Radeon 11 % of the renderer's step (7.38 → 6.45
  ms without it). The light edges' dual-source blend measured even: the unshaded layer is drawn as two halves, as on
  GPUs without the feature, and the engine no longer asks WebGPU for `dual-source-blending`.
- **Things attached to a sprite are drawn where the sprite is.** Logic writes the next frame while this one is drawn,
  and some parts read the newer pose. Filmed at 1 200 px/s (a frame is 20 px), GTX 1650:
  - An attached decoration was a frame off in 19 frames of six seconds (26 on the Radeon): none now.
  - A light's halo is in place in 357 of 359 frames (193 before); its pool of light sat 17 px ahead, 0.2 px now.
  - A `follow` trail's newest dot is in place in 293 of 360 frames (124 before), never ahead. A frame's particles step
    with the logic frame its sprites come from: at `sceneFixedFps` 30 on a 60 Hz screen they hold as the sprites do.
  - A reused slot is not drawn for one frame where its last owner stood.
- **WebGPU's first landing burst drops no frame.** The first `stayOnTheFloor` landing lost about 20 frames on both GPUs:
  five pipelines were made at first use and an 18 MB buffer was copied whole. The pipelines are built at load and the
  buffer sends only what was written: none lost, the worst frame 58-73 → 11-16 ms on the GTX 1650.
- **A cold load draws sooner.** The atlas pages reach the renderer before the cache's PNGs are encoded: the first
  frame comes 181 ms sooner in LightBench (-4.3 %), 293 ms in Buenos Aires (-3.9 %). LightBench's atlas bake is 16 to
  20 % shorter.
- **The decal stamp queue holds 65 536 stamps between two frames** (8 192 before): past the renderer's own edge, 34 000
  `Decal.stamp` a tick at 60 frames a second on the GTX 1650. It takes 2.9 MB of shared memory with decals on (360 KB
  before).
- **Fixed in the shaders.** Odd whole numbers past 2^23 read one high: an entity with `shadowCaster.selfShadow = false`
  and an odd id had its own shadow painted on it (19 % of a stress scene's light texels, all brighter now), and odd
  face heights, normals and decoration feet sat a fraction of a px off. An LPC or Adobe character turned into a plain
  sprite cast texture 0's frame as its shadow for two frames.
- **Smaller fixes.** Past the 2 GB Box2D and the engine share, the boot names the sum and the settings to lower. A
  thread waiting on a held lock spins 2 048 turns, then sleeps (six waiting 300 ms burned 1 875 ms of CPU).
  Predator's rare warning about a missing animation was a slot read while reused: it warns only for a pair really
  missing. With lighting off, the halos added (`lighting.lightGlow: 'add'`: flashes, a `LightEmitter`'s glow) were not
  drawn where pre-render packs the sprites (`preRender.packGpuSprites: 'preRender'`): they are. The scene's end
  releases what the engine made: its WebGPU device, replaced depth programs, the opaque pass once pixel depth is on,
  the collider and mesh-UV fill batches, LiquidFun's splats and the shadow maps' caster rows (N-703). A WebGPU device
  lost while the scene runs is a loss whatever its reason (N-706). The types declare every held-key getter of
  `Keyboard` (`Keyboard.a`, `Keyboard.space`, `Keyboard['0']`).
- **The physics worker is a module worker**, Box2D's glue an ES module. Physics' step within 1 % in four scenes; from
  source Box2D is ready about 80 ms later on a cold visit, and the first frame moved +34 ms, inside the noise.
- **For the engine's own work:** the sprite batch and the Pixi worker split into modules, pre-render's sprite pack and
  pose lists into classes, two Pixi patch families and 762 lines gone, shader tests that run the shaders on the CPU
  (375 asserts on shader text down to 129),
  kernel tables and particle-shader numbers written once, new stress scenes and load knobs mapping where 37 scenes
  break, the Buenos Aires demo up to 100 000 people (`?people=`, `?view=`), and the WebGPU demos drawn on CI.

- **Measured on GitHub** (measure:all, v0.22.0 against v0.23.0, 64 virtual machines). The production bundle is 2 %
  smaller, engine.wasm 9 % larger. The suites pass on Linux and Windows, x64 and ARM, and no thread race shows. The
  engine's 108 kernels have a median within 0.2 %. The keyed GPU pack runs 1.8 to 2.9 times as fast, the opaque rows 8 to
  18 % faster, the spawn ring 10 % faster. The lock wait is 17 to 21 % slower in its kernel (it spins 2 048 turns, then
  sleeps), and the particle shot 8 %. Without drawing, logic costs more in every scene with entities, the price of
  drawing each frame from one logic frame: bunnyMark 0.56 → 1.23 ms, predatorCrowd 1.54 → 2.40 ms (Linux x64). Pixi's
  step in bunnyMark went 1.13 → 0.44 ms.

In v0.22.0 (since v0.21.0):

**In short.** The renderer keeps up to three frames on the GPU instead of two where the GPU keeps up, so a scene whose
frames take long to reach the GPU draws every frame: bunnyMark holds about 10 to 15 % more bunnies on a GTX 1650. A
full GPU keeps two on WebGL and draws what it drew. Three fixes from the measures of v0.21.0 come with it.

- **Up to three frames in flight on the GPU** (E-675). The renderer used to submit a frame only once the GPU had
  finished the one from two frames before. One long frame of the renderer on top of the GPU side's 19-20 ms then made
  it skip a tick, in bursts, with neither the CPU nor the GPU full. It now waits on the frame from three before.
  - On WebGL it counts its held ticks over two seconds. With three in flight, more than a third held means the GPU
    itself is full, and it goes back to two. Fewer than a quarter held with two, and it goes back to three. On a
    full integrated Radeon a third WebGL frame drew nothing more and slowed every worker.
  - WebGPU keeps three.
  - GTX 1650: bunnyMark holds 570 000-595 000 bunnies (520 000-545 000 before), and its limit is now the renderer's
    own frame. The sun-shadow stress scene draws 3.3 % more frames.
  - The full Radeon: unchanged on WebGL (bunnyMark 250 000 at 33.7 frames a second, the heavy Predator at 37.5). WebGPU
    draws 11-21 % more frames.
  - An input reaches the screen no later, and sooner where ticks were held: 47 instead of 51 ms in the sun-shadow
    scene.
- **Physics' `QUERY_WAKE_MS` counts only its own work** (E-665). The time a burst of queries answered between steps
  spends waiting for the caller's next request is a wait now, as it is inside the step: a scene that casts many sync
  rays reads physics near its real cost (box2dRayJs 3.75 ms a frame in v0.21.0, about 0.35 ms of it physics' own).
- **Fixed: ending a bullet threw the misc worker's bullet loop out of its optimized code** (E-668). The end was made
  right after a loop over every live bullet, and V8 dropped that loop's optimized code at every call: 322 times in 14 s
  of bulletStressScene. The loops now only count the ends, and a function with no loop makes them. The same bullets
  end in the same order.
- **Fixed: the animation clock made garbage every frame** (E-673). Setting an animation's speed boxed each rate it
  capped: 13 KB a frame in littleCity, whose walkers set it every frame. None now.
- **Fixed: the decal pages made garbage once a frame on Node 22** (E-670). They count the frame's bucket as an integer
  each frame instead of dividing the frame count.

In v0.21.0 (since v0.20.0):

**In short.** No worker waits for another inside a frame any more: physics, pre-render, the light and the renderer each
get the whole refresh and work on the newest thing the one before published, one to three frames apart. Where two
stages did not fit a frame together they now do (bunnyMark holds 15 % more bunnies, keyedPack 11 to 18 % more sprites);
an input reaches the screen about a frame later. The light's CPU work runs in a worker of its own: in Predator's heavy
case pre-render's step fell 35 to 40 % (21 % on the Radeon). The particle worker is called the misc worker.

- **The particle worker is the misc worker** (`src/workers/miscWorker.js`, `scene.workers.misc`, the performance
  panel's Misc row). Only the name changed: it still runs the bullets and the navigation (flow fields, paths,
  walkability).

- **A lighting worker** (E-563, `src/workers/lightingWorker.js`). A scene whose light is on with shadows or walls
  (`lighting.shadows`, `lighting.walls`) starts one; there is no setting for it.
  - It packs the shadow casters for the sun and the lamps and sweeps the walls, from the newest render queue
    pre-render published. It steps on each publish.
  - The renderer draws the light it finished the frame before. Pre-render does no light work.
  - `scene.workers.lighting` is the worker (`null` without one), and the performance panel has a Lighting row.
  - Predator, about 50 000 entities in view and 48 lamps that cast: pre-render 8.74 → 5.27 ms a frame at interval 2,
    7.64 → 4.98 at interval 1, 11.15 → 8.26 on the Radeon. The lighting worker takes 1.4 to 3.5 ms beside it.
  - On a machine held to four cores, physics and spatial read about 10 to 15 % slower: the light's thread takes a core
    they used.
- **Shadows are cast from where the casters were two frames before.**
  - A moving caster's shadow trails it by two frames: about 20 px at 600 px/s.
  - At `lighting.updateInterval` N a shadow is up to N + 1 frames old (N − 1 before).
  - With `lighting.walls`, a new lamp (a flash) shows a frame or two late, until its walls are swept.
  - A camera cut shows the old view's shadows for two frames.
- **The walls are swept only on the frames the light is drawn**, with `lighting.updateInterval` at 2 or more (E-658). A
  light frame drawn in between (a camera jump, a resize) uses the last sweep. In visPolyStressScene at interval 2, the
  sweep in pre-render went from 6.00 to 3.10 ms a frame; the lighting worker now does it.
- **The performance panel shows each worker's mean step over the frames since its last refresh**, not the last
  frame's: a worker that works every other frame no longer reads 0.01 ms.
- **No worker waits for another inside a frame** (R-2869). Physics, pre-render and the renderer each have the whole
  refresh for their own work: physics steps what the logic workers wrote by the time it starts, pre-render draws the
  newest pose, the renderer the newest queue.
  - An input reaches the screen about a frame later: 33 to 39 ms in the scenes measured.
  - Where pre-render and the renderer together did not fit a frame, it now draws 60: keyedPack holds 11 to 18 % more
    sprites (345 000-370 000 to 400 000-430 000, two sittings), bunnyMark 15 % more bunnies (475 000-495 000 to
    550 000-570 000), and at 400 000 keyed sprites it draws 60 frames a second instead of 58.7.
  - Elsewhere the frames are the same and Predator holds as many people, but the workers now run at the same time and
    share the cores: in Predator with 38 000 entities each worker's own step grows (physics 3.3 to 4.3 ms) and the CPU
    a frame 13 to 18 % (measured with Box2D's threads spinning, which they no longer do by default: `physics.stepSpin`
    below).
  - Physics keeps the last six poses it published (two before). Pre-render and the renderer each hold two of them for
    as long as they draw from them, the renderer up to three frames behind the newest, and physics skips a publish
    rather than write over one. Bodies drawn as meshes no longer jump to a pose from another frame. The poses take 96
    bytes for each entity the scene can hold, 64 more than before: 6.4 MB more at 100 000.
  - Box2D's synchronous queries (`Box2d.queryAABB`, `overlapCircle`, the ray casts, LiquidFun's) make the logic
    worker wait for physics's step when asked during it. `Ray` and the neighbour lists wait for nothing.
- **`physics.stepSpin` is `false` by default** (it was `'auto'`). Box2D's pool threads sleep between their parts of a
  step instead of spinning through it. With no worker waiting for another, a spinning thread takes a core another
  worker needs: in Predator at the same load the CPU a frame is about 4.5 ms (11 %) lower without the spin, and as many
  people fit (2.75 either way). `'auto'` still spins where every thread the engine starts has a CPU of its own, the
  lighting worker's now counted; `true` always spins.
- **Fixed: a teleport could be lost.** `this.x = a; this.y = b` sent the second command with the x read back from a
  column physics may just have written; each setter now sends only what it changed.
- **Fixed: a velocity set during physics's step could undo that step.** `this.vx = v` sent the vy read back from its
  column, and `addVelocity` and `scaleVelocity` a sum of those columns, which physics writes as it steps: setting vx
  every frame lost the step's gravity on vy. `vx` and `vy` now send their own axis, and `addVelocity` and
  `scaleVelocity` a change physics applies to the body's velocity when it takes the command. `this.vx = this.vx * 0.9`
  still reads a velocity physics may replace: `scaleVelocity(0.9)` does not.

In v0.20.0 (since v0.19.0):

**In short.** The floor's decals live on the GPU: the renderer stamps every `Decal.stamp` into pages of tiles in GPU
memory, and a `stayOnTheFloor` particle is stamped by its own shader on the frame it lands. The particle worker does no
decal work (LPC Blast with 500 characters: 5.4 ms a frame to none, the renderer 4.7 to 3.5 ms), nothing is uploaded, a
landed drop no longer waits 16 frames for its stain, and `particle.decalsMaxMegabytes` caps the floor in a big world.
Every decoration is drawn by one path on the GPU, the ones attached to an entity too, with their parent's scale and flip.

**Measured against v0.19.0** (measure:all on GitHub's machines, 2026-12-15; each worker's own ms a frame, nothing drawn;
Linux x64 / Linux ARM; - is better; the decals scene changed with the release). The whole of it:
`measures/2026-12-15-measure-v0-19-0-v0-20-0.json`.

| | v0.19.0 | v0.20.0 | |
|---|---|---|---|
| decals*, particle | 1.52 / 1.32 ms | 0.01 / 0.01 ms | -99.6 / -99.6 % |
| decals*, renderer | 0.89 / 0.84 ms | 0.52 / 0.54 ms | -41 / -39 % |
| Predator crowd, physics | 11.91 / 6.43 ms | 11.31 / 6.14 ms | -4.7 / -1.5 % |
| Predator, renderer | 0.83 / 0.91 ms | 0.97 / 1.08 ms | +17 / +13 % |
| littleCity, renderer | 0.52 / 0.63 ms | 0.56 / 0.72 ms | +12 / +12 % |
| Predator crowd, renderer | 3.32 / 2.12 ms | 3.50 / 2.24 ms | +3 / +8 % |
| engine.wasm | 388.6 KB | 355.7 KB | -8.5 % |
| production bundle (ESM) | 1671 KB (gzip 1255) | 1673 KB (gzip 1256) | +0.1 % |

Of 114 kernels none moved on two machines (the median of all 0.0 %). What the renderer added in Predator and littleCity is
open (E-659).

- **Every decoration is drawn by one path on the GPU, the attached ones too** (DX-GPUDECO). The GPU places an attached
  decoration on its parent's pose of the frame, and sways it, as it already did for world decorations; no worker places
  or sways a decoration any more (the particle worker keeps the pool's count only). A decoration in a custom layer sways
  on the GPU too, and an impulse starts when it is called, on screen or off.
- **A parent's scale and flip reach its attached decorations**, their place and their picture: a flipped house keeps its
  graffiti where it was on the wall. The scale is the parent's drawn one: its sprite's `scaleX`/`scaleY`, else an
  `.lpc` or Adobe Animate character's, the flip being its sign. Buenos Aires' procedural trees (a
  `_white` square stretched to each branch) place their decorations in the branch's stretched frame, `localY = -8 *
  along` following the branch as it grows, and no longer bake a mirrored tree's sign into their branches. A person's shadow in carScene is as small as the person now.
- **An attached decoration's `x` and `y` are worked out when read**: the parent's position plus the local scaled,
  mirrored and turned with it, without the offset. Its `rotation` is the parent's turn times its own facing, never with
  the sway (a world decoration's `rotation` has never had the sway).
- **`Decoration.spawn({ parent })` past `decoration.maxAttachedDecorationsPerEntity` returns -1**, with
  `addDecoration`'s warning, instead of spawning a decoration that follows nothing.
- **Ties:** attached decorations with the same sort key and the same `innerZ` draw in their parents' order, then in
  attachment order (before: in pool order). Where two such overlap, a few pixels can change.
- **Fixed:** a decoration attached to an entity on one worker while another despawned it no longer follows the next
  entity spawned into that slot.
- **The floor's decals are stamped and kept on the GPU** (DX-GPUDECALS). The renderer keeps them in pages of tiles in GPU
  memory and stamps into them: the `Decal.stamp` calls of every thread, and each `stayOnTheFloor` particle on the frame
  it lands (the GPU works out where from the recipe it draws the particle from). The particle worker does no decal work,
  and no copy of the floor stays on the CPU: the stamp kernel, the tile memory in the shared WebAssembly memory and the
  CPU copies of the atlas frames are gone. What changed:

  | Before | Now |
  |---|---|
  | `Decal.getColor(x, y)` | gone |
  | `Decal.bindStampApply`, `Decal.bindAtlas` (typed, engine internals) | gone |
  | `renderer.maxDecalTileUploadsPerFrame` (32) | gone: nothing uploads |
  | none | `particle.decalsMaxMegabytes` (128; 0 for no cap): past it a new tile takes the place of the farthest tile out of view, and with none to take the stamp is dropped (warned once) |
  | `stayOnTheFloor`: held still for 16 frames after it lands | stamped on the frame it lands, gone the next |
  | `Decal.stamp` in the particle worker: applied at once | queued like every thread's |
  | A stamp from logic: drawn after the particle worker's next tick and an upload | drawn by the renderer's next frame |
  | Stamp textures: a CPU copy of every atlas frame | the atlas, any frame |
  | Save format 11, straight-alpha tiles | 12, premultiplied tiles read back from the GPU |
  | Decals in a GPU-loss restart: kept | lost: the restart comes back with a clean floor, and a save made then carries none |

  `Decal.stamp` keeps its keys and still returns the stamps queued. A tile wider than 2 048 pixels (`decalsTileSize` times
  `decalsResolution`) is an error at load. Stamps sample the atlas the way particles do (its filter and mips) where the
  kernel took the nearest texel, and the edge of a soft stamp comes out lighter (the right value for premultiplied
  blending; the CPU path darkened it).
- **The decal stats changed** (DX-GPUDECALS). Gone: the particle worker's `PARTICLES_STAMPED` and `DECAL_STAMP_MS`, the
  renderer's `DECAL_TILES_DIRTY` and `DECAL_TILES_UPLOADED`. New, all the renderer's: `DECAL_STAMPS`,
  `DECAL_LANDING_CANDIDATES`, `DECAL_PAGES`, `DECAL_PAGES_STAMPED`, `DECAL_PAGES_IN_FRAME`, `DECAL_TILES`,
  `DECAL_TILES_DRAWN`, `DECAL_TILES_RECYCLED`, `DECAL_MB` and `DECAL_STAMPS_DROPPED`. The Performance tab's GPU row shows
  three of them, and the bench tools that read the old ones follow.

In v0.19.0 (since v0.18.0):

**In short.** New: one `ParticleEmitter.emit`, every particle on the GPU (streaks, unshaded particles, `follow`, `clear`),
sorted with the entities pixel by pixel; bullets drawn by the GPU as tracers. Sound declared once per name, with living
voices, pause, a channel that muffles as the camera rises and music that makes room. An opt-in quality governor and
`renderScale` for weak GPUs. `collider.fitToFootprint()`, `shadowCaster.addBox()` and `footLength`,
`Decoration.despawnMany`, a static flowfield by handle. Scene changes keep the workers. Four bundles again. A new game by
copying three files (docs/guide/START.md). Faster: SIMD all over (sight rays and linecasts about twice as fast, water,
plain sprites, neighbours), world decorations drawn by the GPU, a large atlas packed in a fraction of a second instead of
over a minute, a baked atlas that downloads nothing else, less memory for many characters. Fixed: well over a hundred
faults (spawns, despawns, loads, rays, bullets, queries, joints, the camera, pause, input, tilemaps, saves, a
scene that inherited the last one's state), angles that
never reached Box2D, small casters' shadows on WebGL, lamps whose shadows came out in blocks, the lines at a repeated
texture's repeats, an `.lpc` character's layers out of order, a long sound that drifted at a pitch other than 1. One unit set across the API: px, ms, px/s, px/s², radians.

**Measured against v0.18.0** (measure:all on GitHub's machines, 2026-12-14; each worker's own ms a frame, nothing drawn;
Linux x64 / Linux ARM; - is better; scenes marked * changed with the release, their particles above all). The whole of
it: `measures/2026-12-14-measure-v0-18-0-main-12-14.json`.

| | v0.18.0 | next | |
|---|---|---|---|
| Predator crowd*, logic | 4.72 / 3.52 ms | 1.35 / 1.07 ms | -72 / -70 % |
| Predator crowd*, renderer | 4.73 / 3.82 ms | 2.25 / 2.16 ms | -53 / -45 % |
| Predator crowd*, pre-render | 7.39 / 5.58 ms | 5.85 / 4.09 ms | -22 / -27 % |
| Predator crowd*, particle | 1.00 / 0.87 ms | 0.07 / 0.09 ms | -93 / -90 % |
| particles stress*, renderer | 1.70 / 1.75 ms | 0.26 / 0.30 ms | -85 / -82 % |
| bunnyMark, pre-render | 0.97 / 1.09 ms | 0.38 / 0.39 ms | -61 / -65 % |
| Boids*, pre-render | 1.51 / 1.16 ms | 0.90 / 0.69 ms | -40 / -40 % |
| Boids*, physics | 3.11 / 2.76 ms | 2.79 / 2.55 ms | -10 / -10 % |
| sight rays*, logic | 2.08 / 2.15 ms | 1.63 / 1.62 ms | -22 / -25 % |
| littleCity*, spatial | 3.35 / 2.77 ms | 3.03 / 2.40 ms | -12 / -11 % |
| Predator*, spatial | 1.26 / 0.97 ms | 1.28 / 1.10 ms | 0 / +13 % |
| Predator crowd*, spatial | 9.29 / 6.76 ms | 9.28 / 7.35 ms | +1 / +8 % |
| decals, particle | 1.19 / 1.25 ms | 1.23 / 1.32 ms | +4 / +7 % |
| engine.wasm | 410.4 KB | 388.6 KB | -5.3 % |
| production bundle (ESM) | 1591 KB (gzip 1194) | 1671 KB (gzip 1255) | +5.1 % (gzip +5.1 %) |

Of 113 kernels, 15 to 23 are faster on each machine and 4 to 8 slower (the median of all +0.1 %). Slower on two machines
or more: a crowd's sight rays -30 % (`rayLosCrowd`), the audio mixer -10 to -24 %, the opaque keyed rows -11 %, a
prismatic joint -8 to -10 % (it now slides along its axis, N-557), a spawn's path -8 %, rays -5 %. The suites passed on
Linux x64 and ARM, Windows x64 and ARM (one timing test failed once on one Linux VM); the race stress broke no engine
case.

On a laptop (Ryzen 7 4800H, each scene drawn in a window on its GTX 1650 / its Radeon integrated GPU; the whole of it:
`measures/2026-12-14-pc-v0-18-0-main-12-14-*.json`): Predator's crowd, logic 5.3 / 5.7 → 1.8 / 2.1 ms (-66 / -64 %),
renderer 5.3 / 6.0 → 3.6 / 3.6 ms (-32 / -39 %), pre-render 8.8 / 9.0 → 6.0 / 6.8 ms (-32 / -24 %), physics -4 / -9 %,
spatial +11 / +9 %; bunnyMark's pre-render -58 %; the particles stress -75 to -98 % in every worker. Slower: bunnyMark's
logic and renderer +12 to +16 %, littleCity's renderer +22 to +28 %, and the balls scene on the Radeon, every worker +18
to +56 % (physics 4.6 → 5.4 ms, renderer 0.30 → 0.46 ms). The kernels on its CPU agree with GitHub's (the median +0.3 %).

- **Every thread imports the game's files as the ES modules they are** (N-657). A bundle's workers no longer fetch the
  scene's files and rewrite their imports with text patterns: the page and each worker, from source or from a bundle,
  `import()` each file by its URL, so any module syntax works (`import * as`, re-exports, `import.meta`) and an error
  names the file the browser could not load. A game file does not import the engine: it reads the global `WEED`, which
  the page and every worker define before they load it, so the page loads the engine first. Gone: classic (non-module)
  game files by URL, which only a bundle's workers read. A scene declared in an inline `<script>` still works: the
  workers import it as a module from a `blob:` URL (an inline script that imports something does not load there, and
  says so). Hot reload tells the scene's files by what each worker loaded, not by reading imports.
- **One `ParticleEmitter.emit`, and every particle on the GPU** (DX-ONEEMIT). The CPU particles are gone, with
  `ParticleComponent`, their pool, their slots and the passes that moved and sorted them. An emit writes one row for up to
  4 096 particles and nothing runs on the CPU for them afterwards: the GPU draws each one's numbers from the row, every frame. What a game
  changes (the keys are in [PARTICLES.md](../guide/PARTICLES.md)):

  | Before | Now |
  | --- | --- |
  | `emitGpu({ layer, heighted: true, … })` | `emit({ layer, … })`: height and a floor are the default |
  | `emitGpu({ layer, … })`, `emitFlat({ … })` | `emit({ flat: true, … })`: in the screen plane, no height, no floor, gravity 0 unless given |
  | `emitZenithal({ … })` | `emit({ … })`: a camera that looks straight down (`heightScaleY: 0`) makes what is high larger and fainter |
  | `emitAlongLine({ x0, y0, x1, y1, … })` | `emit({ flat: true, x, y, toX, toY, count, … })`: `count` is 1 unless given (it was 8) |
  | `defineFlat({ … })`, `defineZenithal({ … })` | `define({ flat: true, … })`, `define({ … })` |
  | `layers: ['a', 'b']`, `renderOnly` | an emit for each layer |
  | `LAYER_KIND.GPU_PARTICLES` (`'gpuParticles'`) | `LAYER_KIND.PARTICLES` (`'particles'`) |
  | a `SPRITES` layer an emit named | a `LAYER_KIND.PARTICLES` layer with a `maxParticlesPerThread` of its own |
  | `sortY`, `gpuRings`, `renderer.maxPainterSplits` | gone: nothing to set |
  | `lighting.maxParticleLights: 256` | `lighting.particleLights: true`, with no cap |
  | `CAMERA_TYPES`, `PARTICLE_SORT_BIAS` | gone: the view is the camera's |

  - **An emit with no `layer` goes among the entities**, sorted by its place on the floor where `renderer.ySort` is on and over
    the sprites where it is not. `particle.maxParticlesPerThread` is how many of those each thread that emits has room for (0: none).
  - **A layer's `maxParticlesPerThread` is for each thread that emits**, rounded up to a power of two: how many of its particles are
    drawn at once, in view. Past it the oldest are left out, with one warning. It was shared out between the threads and
    rounded down.
  - **Nothing reads a particle back**: `ParticleComponent.x[i]` and the pool's counts have no successor. The debug UI
    says how many are drawn (its Performance tab) and no longer paints or erases them: the Pools tab has no particles, and an emit no longer feeds a `DENSITY` or a `COMPUTE` layer (a look
    over a particle layer does what a density layer of sprites did). `shader.maxParticles` of a density layer does nothing
    now and warns: `physics.liquidFun.maxCount` is its limit.
  - **A seeded game sees other particles than before**: an emit takes one number from `rng()` (one for every
    4 096 particles, and one for a `count` range), not several a particle.
  - **The floor**: a particle with no `vz` and no `z` is born on it and stays where it is; with a `vz` above 0 it takes off
    (it stopped on its first frame). One that comes down rests where it lands. `stayOnTheFloor` (a decal) and
    `despawnOnGroundContact` are as they were. `bounces` goes to 15 (it went to 255), `bounciness` and `bounceFriction` are
    kept to hundredths and to 1 at most, and `fadeOnTheFloor` in steps of 16 ms, up to 65.5 s.
  - **`lifespan: 0` is over at once**; it meant no end. `Infinity` is no end, and so is any life past 17 minutes.
  - **`rotation` adds to the facing**: it is counted from `faceDirection`, or from `rotC` and `rotS`, which left it out. And
    `faceDirection` with only `vx` and `vy` turns the picture to where the particle goes; it did nothing.
  - **A preset's own `x`, `y` and `z` are kept**: what `emitPreset` is given is added to them; it took their place.
    Presets and the overrides (`withVz`, `withScaleFactor`…) reach every particle; `emitGpu` had neither.
- **Particles sort with the entities one by one** (DX-PARTICLEOPTIONS): each pixel stands where its own particle does, its `y`
  on the floor. Whoever is in the middle of a cloud is hidden by its front and hides its back, with any number of explosions.
  Two see-through particles over each other blend in the order they were emitted. A lamp's halo in front of a particle shines
  over it (N-640): while particles show, the halos are drawn after them, hidden only by what stands in front of them; where
  the entities do not sort by y, the halos go over the entities' own particles.
- **Particles gain `streakMs` and `unshaded`** (DX-GPUBULLETS): `streakMs` stretches the picture from where the particle was
  that many ms ago to where it is, facing its flight (sparks, rain, tracers); `unshaded: true` leaves it out of the light, by
  night as by day, where it stands among the entities. Nothing a game wrote before changes.
- **Bullets are drawn by the GPU as tracers** (DX-GPUBULLETS): each shot is a particle, a streak that grows out of the muzzle,
  keeps its length in flight and is gone where it hit (white-hot head, yellow body, unshaded); the trail line is gone. The
  hit test is the CPU's, as before. What a game writes differently:
  | Before | Now |
  |---|---|
  | `spawnPreset(preset, x, y, offsetY, vx, vy, ownerId)`, `offsetY` negative up | `spawnPreset(preset, x, y, z, vx, vy, ownerId)`, `z` the muzzle's height, positive up |
  | `trailWidth`, `anchorX`/`anchorY`, `rotation`, `spriteRotation`, `spriteRotC`/`spriteRotS`, `offsetY`, `layers` | gone: each throws, naming what took its place |
  | a bullet with no `texture` drew nothing | `'_tracer'`, the engine's (`BulletPool.DEFAULT` is every default) |
  | a bullet flew until it hit or left the world and the screen | also ends after its preset's `lifespan` (1000 ms); one standing still ends at once |
  | `layer` a sprite layer | a particle layer (`LAYER_KIND.PARTICLES`); the entities' by default, which now holds at least four times `bullet.maxBullets` |
  New keys: `lifespan`, `speedFactor` (a number or `{ min, max }` drawn per shot), `streakMs` (100), `unshaded` (true),
  `lightRadius`. A baked atlas from before does not load (the `_tracer` built-in): bake it again.
- **A particle's light ends at its radius, as a lamp's** (`lightRadius`, up to 1 024 px); its square edge showed at 1 % of it.
- **On WebGL a thread that never emits takes no video memory for particles** (E-647): its ring's textures (about 9.6 MB at
  100 000 particles) are made at its first emit, which costs that frame about 1 ms once.
- **Two demos**: Big Blast, one explosion of as many particles as you pick (a thousand to two million), and Misty Field,
  a crowd, cows and camp fires in the mist before sunrise.
- **A baked atlas must be baked again, and is two other files** (N-566, N-567): `assets.bigAtlas` is
  `{ data: '….bin', image: '….webp' }`, no longer `{ json, png, maps }`. An older bake does not load, and the error says how
  to bake again.
- **A game bakes its atlas from the debug UI** (DX-BAKEUI): the Scene tab's **Bake** packs the scene's atlas and writes its files in a
  folder you pick. It took the engine's repository before: `npm run bake:atlas` is not in the npm package.
- **A scene with a baked atlas downloads nothing else of it** (N-566): the `textures`, `spritesheets`, `LpcCharacters` and
  `AdobeAnimateAnimations` beside `bigAtlas` are the list it was baked from. A list that changed since warns. The LPC Crowd
  demo went from 96 MB to 8, and from 8.1 s to 2.1 to its first frame (GTX 1650, served from the same machine).
- **The atlas of a scene with `.lpc` or Adobe characters is kept for the next visit** (N-539), as any other: the 47
  characters packed on the spot take 5.5 s the first time (10.8 before) and 2.5 s from then on.
- **A large atlas packs in a fraction of a second** (N-539, E-604, E-605). The time grew with the square of the pictures: the
  LPC Crowd demo's 47 characters (56 000 pictures) took 78 s to pack and take 0.2 s. The packer and the reading of each
  frame's pixels are WebAssembly now; the atlas is the same picture.
- **Many characters take less memory** (E-601, E-602): their animation tables are in memory once, for all the characters and
  all the workers. The page of the LPC Crowd demo went from 2 877 to 2 203 MB.
- **Normal maps that are alike are kept once** (E-603): lit, the 47 characters' went from 63 MB of video memory to 7.
  `assets.shareNormalsWithinAngle` (π/12, 15°, by default) says how alike; 0 shares identical maps only.
- **Gone from `SpriteSheetRegistry`**, the loader's own pieces: `register`, `registerProxy`, `setDecalFrameMapping`,
  `frameDimensions`, `decalFrameNameToId`, `buildFrameDimensionArrays`, `MaxRectsPacker`, `createBigAtlas` (a scene's
  `assets` make its atlas, and the debug UI bakes it), `getFrameDimensions` and `getFrameDimensionsById` (the same
  as `frameSizeOf`, with a new object a call); and from `Scene`, `prepareAdobeAnimateAssets` and
  `finalizeAdobeAnimateAssets`. `Scene.bigAtlasJson` describes the atlas by name.
- **`CAST_VIEW` is exported** (N-537), beside `CAST_KIND`: `AUTO`, `FROM_LIGHT` and `FROM_CAMERA`, the values of the
  column `ShadowCaster.view` (bits 0-1 the sun's, 2-3 the lamps'), for code that reads it in bulk.
- **`Decoration.despawnMany(ids, count)`** (E-650): many decorations despawned in one call, as that many `despawn` calls
  would, with the decoration list's lock and the grid's taken once for up to 1 024 of them. `spawnMany` now does the same
  (its slots taken in one go, its texture looked up once), and so does an entity's despawn for its attached decorations.
  Nothing a game wrote changes; a loop of `despawn` can become one call.
- **The frame at a share of the canvas, and a quality governor** (DX-AUTOQUALITY, new; nothing changes by default).
  `renderer.renderScale` (0.25 to 1, default 1) draws the frame at that share of the canvas's width and height and the
  browser stretches it; the game's coordinates, the camera and the mouse stay the canvas's. `renderer.autoQuality`
  (default false) lowers the quality a step while the drawn frames stay under `renderer.autoQualityMinFps` (default 55):
  the light at half its resolution, the light and shadows every other frame, the frame at 3/4 and 1/2 of renderScale; it
  raises it again after 5 s with the rate back, and a step that fails waits longer before the next try. The three keys
  are live through `Scene.config`; `AutoQuality.level` and `AutoQuality.maxLevel` read where it is, on any thread, and
  the renderer's stats carry it (`RENDERER_STATS.QUALITY_LEVEL`, a new slot). On a Radeon iGPU at
  1920 x 1080 the self-shadow stress scene went from 38 to 58 drawn frames a second (level 1) and, with 64 lamps, from 18
  to 58 (level 4). A wrong value throws at load or at the write. The page's canvas, without a container, now has its CSS
  size set to the canvas's from the start (it was left to the pixel size, the same numbers).
- **`ParticleEmitter.clear(layer)`** (DX-GPCLEAR): every particle of a layer gone at once, from any thread, for a level
  that restarts without loading the scene again; left without a layer, the entities' particles. Nothing a game had changes.
- **`ParticleEmitter.follow(entity, preset, { rate, offsetX, offsetY, offsetZ, dirX, dirY, turn })`** (DX-GPFOLLOW): a
  preset emitted from an entity every frame with no call from the game (a trail, exhaust, a smoking wreck), until the
  entity despawns; `unfollow(handle)` and `setFollowRate(handle, rate)`. Nothing a game had changes.
- **A footprint written in an `isometricPrism` sheet's json wins over the inferred one** (N-569): the frame's own
  `footprint` (new), else `meta.footprints` by its place. The inferred one won before, so a sheet that had both now casts
  and collides with the written one.
- **An `isometricPrism` sheet drawn for another camera warns at load** (N-570): its pictures' square front corners give the
  `floorScaleY` they were drawn for; more than 15 % from the camera they are read with (the sheet's `artCamera`, else the
  scene's), the sheet warns once with the number read. Nothing else changes: the warning names the `artCamera` to write.
- **`collider.fitToFootprint()`** (DX-FOOTCOLLIDER): the collider from the footprint a picture shows (a sheet with
  `isometricPrism: true`, or a render's `meta.footprints`), one convex polygon under the drawing, on the floor of the camera
  it was drawn for. A building's collider was typed by hand, or `fitToSprite`'s box of the whole picture. An atlas baked
  before it still loads: its footprints are read around the sprite's anchor; bake it again for a sheet whose pivot is not
  the sprite's anchor.
  `fitToFootprint({ concave: true })` (N-568) keeps a concave plan (an L, a bay) exact, as convex pieces of the body,
  slots of `physics.maxFixturePoolSize`; with no room it keeps the convex polygon and warns how many slots it needed.
- **`shadowCaster.addBox(width, depth, bottom, top, { offsetX, offsetY, topScale, floorScaleY })`** (DX-ADDBOX): a box
  added to the volume, from `bottom` up to `top` (a tower on a house, a chimney, a second wing), where `setBox` replaces
  it. Also `ShadowCaster.addBox(i, …)` and `.sun.addBox`. Nothing a game had changes.
- **Saves are format 11; earlier ones do not load** (N-546). v0.18.0 changed what a save holds and left the number at 10, so
  a save of v0.17.0 loaded half right. A save of v0.17.0 or v0.18.0 is refused now, with the version it has.
- **A save survives an update that reorders the game's lists.** Characters (`.lpc` and Adobe), their clips and actions, layers,
  textures (a mesh's, the liquid's, a shadow's own frame), directionless animations and FSM states are found by name at a
  load, as sprites were: adding a character or a layer ahead of the others gave an older save other characters on other
  layers. What the game dropped is not drawn, or gives way to the default (a character's first clip, the `entities` layer,
  the FSM's `initial`), with one warning; a dropped sprite kept its old number, which is another sprite now.
- **A save keeps more of the liquid**: each particle's lifespan (it dies on time after a load, and a fading one goes on from
  the alpha it had; it lived for ever) and the viscous scale given to single particles. A save whose liquid was all gone
  leaves none: what `create()` emits stayed. A payload kept in memory (a checkpoint) loads any number of times with its
  liquid; it was lost from the second one on.
- **A save keeps the logic worker a spawn pinned an entity to** (`forceProcessOnLogicWorker` in the spawn config, `-1`
  included). With fewer logic workers the pin wraps; a save made with one has no spawn pins. On a hot reload, an edited
  `static forceProcessOnLogicWorker` applies to the entities already there.
- **On WebGL the shadows of small casters are whole** (N-547). Since the atlas has mip levels (v0.16.0) the shadow maps cut
  a caster by a blurred level of its picture there, so a person's feet, head or thin legs could cast nothing and the
  shadow started off the feet. They read the full picture now, as WebGPU always did.
- **A lamp whose shadows reach past the screen casts sharp ones** (E-593). Its shadow tile spreads its texels over the
  floor in view, not over its whole reach: a moon or a floodlight with a radius of thousands of px drew shadows in blocks
  some 50 px wide and people cast none. Lamps whose reach ends in view look as they did.
- **A lit scene loads 29 whole `.lpc` characters and more** (N-540): with their normal maps v0.18.0 stopped at load
  ("does not fit"). The maps' page grows up to 8 192 px a side and equal normal maps share their place, so the 47 of the
  LPC Crowd demo fit; past the GPU's own limit the load says what to leave out.
- **A fixed `lighting.lampShadowTile` that does not fit shrinks**, with one warning: with 1024 and the 20 lamps of the
  default `maxShadowCastingLights`, the ninth lamp on read another's shadows.
- **What flies keeps its shadow at the screen's edge** (N-541): an entity with a `Transform.z` past the view's side casts
  as long as its shadow lands in view; it popped off before, and an `.lpc` or Adobe character in the air vanished when
  its floor point left the screen.
- **With the camera straight down or from the side (pitch π/2 or 0), height is right in the light and the meshes** (N-543,
  N-544): what flies is lit at its height, not as the floor under it, and a mesh stays on its sprite instead of z px over
  it (with the lighting off, at any pitch).
- **A decoration that changes owner takes the new owner's light** at once (N-542).
- **The grab takes the entity drawn nearest the cursor**, so of two at different heights it is the one under the hand.
- **`onDirectionChanged` is not called with `null`** for an `.lpc` character whose file did not load.
- **A directional sprite that stands is not looked at every frame** (E-597): one that faces its velocity and stands keeps
  its direction without the logic worker reading it. `setAnimationState` and `flip` on it put back its direction's
  animation and flip at once (they were put back on the next frame).
- **On WebGL, what WebGPU drew already** (N-550): a spark that fades past 0 with a BACK ease stays dark; a layer's
  `rgba8unorm` picture keeps its colours when updated after a resize; and the engine's float tables (lights, poses,
  texture table) ask for full precision, which a phone's GPU may not have given them.
- **A worker that cannot start ends the load** (N-554): `loadScene` rejects, naming the worker and the reason, the notice
  shows on the page, and the engine takes another scene. Before, the promise stayed pending for good and every other
  scene was refused; only physics showed a notice.
- **Rays and bullets hit what they cross** (N-555). A turned box is hit where it stands (it was tested as if it were
  straight). A ray or bullet that starts on a grid cell's edge and goes left or up no longer passes through walls and
  entities. `Ray.cast` and `Ray.castAll` with a target farther than `maxDist` look as far as `maxDist`, as the guide
  says (they answered no hit); `castWithInfo` still refuses a longer ray.
- **Particles live the time they are given** (N-555): a 500 ms life lasted 533 ms at 60 Hz and 580 at 144, and in slow
  motion none ended. Effects tuned by eye end a little sooner. A `lifespan` past 65 s lasts what it says (70 000 ms
  lasted 4.5 s), a spinning particle starts from the facing it was given, and a hitstop no longer lands the ones that
  bounce.
- **Queries read each scene's own components** (N-555): in a second scene `Query.query([Health])` could return entities
  of another component. A query for a component no entity of the scene has finds nothing (it was left out of the query,
  so `[Armor]` returned everyone). A component that extends another one has its own id and its own columns.
- **A* paths longer than `navigation.maxPathLength` start at the agent** (N-555); they held the cells nearest the target,
  and the agent walked straight to the first of those, through the walls. An unreachable target is searched once.
- **Keys are let go when the window loses the focus** (N-555), through `onKeyUp`, and a key pressed before Shift is let
  go under the name it went down with.
- **A Tiled map saved as base64, or infinite, is refused** (N-555) with the setting to change; it gave a wrong or empty
  floor with nothing in the console.
- **Also fixed** (N-555): a respawned entity saw the neighbours of the one that had its slot; a decoration spawned while
  the frame ran could stay invisible until the camera moved; a one-shot animation could show its last frame first; a
  sound still loading at a scene change took another sound's place; no sound until a page reload after the mixer failed
  to load once; the wheel turned during a pause jumped the camera's zoom at the resume; `Grid.getCellIndex` gives -1
  just left of and above the world, and `Grid.getEntitiesInRadius` works from outside it.
- **What was sent for an entity that died no longer reaches the one that takes its slot** (N-556). The new one was born
  where the dead one was, moving as it did, when a physics step was running; it took the velocity, knockback or
  kinematic target still on its way to physics; Grab dragged it; `onScreenEnter` was not called for it; `onGotShot` ran
  on an entity already dead, once per pellet left.
- **`despawn` and `despawnAll` mean the entities that are there when they are called** (N-556). `Enemy.despawnAll()`
  followed by `Enemy.spawn(...)` from another worker or the page lost the new wave, or gave a living entity's slot away.
  A despawn right after the spawn, before its setup, was lost and the entity lived for good; it calls the spawn off
  now: no `onSpawned`, no `onDespawned`. Entities the logic workers spawn after the page's `despawnAll()` stay alive.
- **An `onDespawned` that throws is reported and the entity goes all the same** (N-556); it stayed drawn and solid for
  good.
- **A load brings the world back whole** (N-556): every entity's angle (ramps and crates came back flat), its class when
  `static entities` changed order, parents and tweens counted right, and nothing left of the world it replaces: no coins
  dropped by the entities it clears, no second wave from a custom worker's `create()`.
- **At `Time.scale` 0 the children of a parent without a body follow it**, and go when it despawns (N-556).
- **`spawn({ parent: this })` across workers** works when the parent has a function in a field (N-556); it threw and lost
  the slot.
- **No lit rim round a sprite over its own shadow** (N-510). The light is drawn at a quarter of the canvas
  (`lighting.resolution`), and in a top-down or plain 2D view it was stretched over the picture: the shaded floor beside a
  person took the person's light, two to four pixels wide. Now the floor keeps its own light up to the outline, and what is
  uncertain falls inside the sprite, a little dark. Leaves at the very edge of a lit tree are darker than before. It costs
  about 0.2 ms of GPU a frame in Predator (GTX 1650, 1080p); `lighting.lightEdges: false` stretches the light as before. In
  oblique views a sprite seen at zoom 5 to 8 loses the thin line it still had.
- **A spawn that fails no longer costs a slot, or the game** (N-556). A setter, a constructor or a state's first `onEnter`
  that throws, or a config that cannot be sent to another thread (a function in it), kept the slot for good. When the
  spawn came from the page, logic0 met the same error at the start of every frame and nothing it runs moved again. The
  slot goes back now and the error is told once, with the entity's class.
- **An impulse, a `moveKinematicTo` or a `setAwake` given in `onSpawned`** reaches the body also when physics reads it
  before it made one (N-556): the rocket hung where it spawned.
- **A bullet's hit is for the entity it hit** (N-556): when that one died in the same frame, the next entity in its slot
  took the damage.
- **A load brings back which bodies feed a layer's compute shader** (N-556): a crate on fire came back with no fire.
- **A circle's `offsetX` / `offsetY` turns with its body everywhere** (N-555), as it already did in the physics: rays,
  bullets, neighbours, lights and the debug drawing looked for it unturned.
- **An entity that comes back to a spatial worker, or gets its `visualRange` back, sees its neighbours at once** (N-555);
  it could have an old list, or none, for up to 12 frames.
- **A particle `lifespan` drawn under 1 ms, or negative, ends at once** (N-555); it lived 65 s or for ever.
- **`navigation.cellSize` may have a fraction** (N-555): the part cut off it left a strip at the world's right and bottom
  with no paths.
- **A ray that starts far outside the world reaches what is in it** (N-555); it answered no hit, and a line of sight from
  there was clear through a wall.
- **An entity with a body keeps the angle it spawns at** (N-557). `Crate.spawn({ x, y, rotation: 0.7 })` stood at 0 as
  soon as physics made its body, and so did a turn given in `onSpawned`, since v0.15.0: the Box2D module read every
  angle it was given as 0 (its build's fast arithmetic cancelled the constant Box2D rounds an angle with).
- **A slider slides along its `axisAngle`, through both anchors** (N-557). `Joint.addPrismatic` always went along x, for
  the same reason, and left out `localAnchorBX/BY`: its limits were measured from wherever B stood when the joint was
  last made. They are now the distance between the two anchors along the axis, which turns with A. With
  `worldAnchorX/Y` a slider starts at 0, as before; with no anchors, B's centre slides on the line through A's.
  `addPrismatic`, `forceThreshold` and `torqueThreshold` are in the types.
- **`Joint.update` changes the live joint** (N-558): a limit, a motor, a length or a spring. It destroyed the joint and
  made it again, at every call, so a wheel driven each frame lost its impulses each frame. The same values again do
  nothing, and let the bodies sleep. Anchors and `axisAngle` still make the joint again.
- **A joint that breaks gives its slot back** (N-558). Each one took a slot of `physics.maxJoints` for good, and
  `Joint.hasBetween` and `getJointCount` went on counting it.
- **The camera** (N-559). A save taken after a shake no longer plays the shake again at every load, and one loaded in a
  bigger window stays inside the world. `Camera.setFree` pans at one speed on every display (it was 2.4 times as fast at
  144 Hz) and along the screen in a turned view. `Camera.maxZoom`, the smoothing and the free camera's options do not
  pass to the next scene.
- **Sprites and facing** (N-559). An animation of one frame played once ends, so `onAnimationEnd` is called.
  `setAnimation` plays after a one-frame `setSprite`. `setSpritesheet` on a directional sprite goes on with the animation
  asked for, by its name. `bakeWorldTileToLocal` keeps the crop for any anchor.
- **Adobe Animate and `.lpc` characters** (N-559). A nested symbol exported as single frame or play once no longer runs
  as a loop. A piece scaled to nothing is not drawn at its full size, and a layer that ends before its timeline shows
  nothing after it. `setAsset` with a scale keeps `flipX`. A looping `.lpc` action told to play once finishes its pass.
  A character or a clip that does not exist is said once, with the names there are. The colour effect Advanced fades a
  piece as Alpha does, and an animation of no frames in the atlas no longer shifts the pieces after it by one picture.
- **Fixed: an `.lpc` character's layers out of order with pixel depth** (N-656): long hair could go behind the torso, by
  turns, walking up or lying dead, as other entities came and went. A character's layers now keep their file's order
  wherever it falls in the batch, on WebGL and WebGPU.
- **Tweens, static scenery and the sun** (N-559). A tween of `x` and `y` moves a static body and static scenery with the
  entity, and `setPosition` on static scenery (`static isStatic`) draws it where it went.
  Cancelling entity 0's tweens leaves the camera's zoom. A day cycle as long as the real day keeps the clock.
- **LiquidFun** (N-559). Two workers that emit at once no longer take each other's tint, lifespan or user data.
  `createParticle`'s `tint` paints the sprite, and black is black. A group that is split or extracted keeps its light.
- **State machines** (N-559). A state class used by two FSMs is said by name: its `this.fsm` can be only one of them.
- **Layers and particles** (N-559). With `Camera.setAngle` a layer keeps its parallax. A tilemap's `cache: false` works
  in `config.layers`. An `i32` uniform reaches a compute layer as an integer. Particles that turn or overshoot are not
  cut at the edge of the screen.
- **Sheets exported with trimming draw each frame in its place** (N-559). The engine read where the cut frame was in the
  sheet and not where it had been in the picture, so each frame was centred on what was left of it: an explosion jumped
  up to 73 pixels from one frame to the next. Anchors and sizes are the untrimmed frame's now, so **a game that moved
  such a sprite by hand to hide it has to take that out**, and a prebaked atlas (`assets.bigAtlas`) has to be baked
  again. A sheet with `rotated` frames, which the engine does not turn back, is said by name.
- **Pausing and saving** (N-559). A resize while the game is paused redraws the picture (the canvas stayed black on WebGL
  and squeezed on WebGPU). `pause()` and `resume()` while the scene loads are obeyed. A save stops the world every time,
  two saves at once do not cut each other, and a `pause()` or `resume()` during one takes effect at its end. A game paused when
  the GPU was lost comes back paused.
- **Keyboard, mouse and gamepad** (N-559). On a canvas shown at another size than it draws, the pointer is where the picture
  says. A key or a button held while the scene changes is down in the next one, not pressed again. Custom workers get
  the mouse's presses, releases and movement, and every notch of the wheel reaches a tick or a custom worker once (a frame
  that came late lost some). A body tossed with `Grab` leaves at the hand's
  speed on any display, not only at 60 Hz. A page that forbids the gamepad, and the keydown Chrome sends when it fills in a form,
  no longer stop the game.
- **The page's `Scene.update`** (N-559). An error in it is told once and the game goes on, as it does in a worker; it
  stopped the page's loop. Its `deltaTime` is 0 to 100 ms, and the first one no longer counts the load.
- **Ticks and state machines** (N-559). A `tickInterval` past 256 is kept on pinned entities and with
  `CameraInOutListener` (they took it modulo 256). `tickInterval = 0` stops a class's `tickAll` too. Without
  `logic.staggeredUpdates` the time in a state is real time, not multiplied by the class's `tickInterval`.
  `Query.queryActiveEntities` with a component no entity has answers an empty list; it threw.
- **Bullets** (N-559). One that leaves the world without a hit gives its slot back: after `bullet.maxBullets` misses
  nobody could shoot. `onGotShot` hears `ownerId` -1 for a bullet with no shooter, not some entity's id.
- **Particles and decals of one frame of a sheet are drawn** (N-559): `spritesheet` with `animation` and `frame`, or a
  frame's name, in a particle or a mesh drew nothing. A flipped particle lands flipped on the floor, and
  `Decal.stamp` takes a negative scale. One with an alpha past 1 lands in its own colour, not a brighter one.
- **Meshes** (N-559). `tint`, `alpha`, `setTileWorld` and `setLayer` of an entity reach its mesh on the screen, and a mesh
  that fills its collider follows the collider's new size, shape and offset.
- **Tilemaps** (N-559). A map whose tileset is a file of its own (Tiled's default) draws its tiles. An isometric map, a
  tileset with margins or a second tileset, which come out wrong, say so in the console. `getTileIdAt` and `hasTileAt` take
  a fraction as the tile it falls on.
- **A new game by copy and paste:** docs/guide/START.md has three files to save in an empty folder and one command,
  `node server.mjs`. The page takes the engine from the CDN, saving the game puts the new code into the running one, and the
  same files go online. `npm create weed-game` was never published and its package is gone.
- **Coin Rush's side walls hold their whole height:** the player could leave the world through their lower half.
- **A particle high in the air is drawn while it is in the view** (N-561), not while its floor point is: the top of a smoke
  column whose foot is under the screen went missing.
- **`meshRenderer.setPolygon` and `collider.makePolygon` take an outline closed by its first point again**, as map and vector
  formats write it, and a polygon `makePolygon` refuses leaves the collider the one it had (it kept half of the new one).
- **A free camera starts where the camera is** (N-564): `Camera.setFree(true)` after a `centerOn` flew to the world's corner
  unless the game also called `setFreeTarget`. And `centerOn` on a free camera stays: it was eased back.
- **A repeated texture has no line at its repeats** (N-563), on sprites and on a collider's fill with `setTileWorld` or
  `setTileLocal`. Since the atlas has mip levels (v0.16.0) each repeat's edge drew one or two pixels of the texture's mean
  colour. While such a sprite is on screen the sprites' colour costs the GPU more: 0 to 4 %, but 72 % on a GTX 1650 with
  WebGPU, and 12 to 23 % with pixel depth. Scenes with none pay nothing. The light's line at a small tile's repeats in a
  lit oblique scene with walls is gone too. On WebGL such a scene starts about 0.27 s later (GTX 1650), every time,
  patterns or not: the light's second programs draw once at the start, so a pattern that comes into view later no longer
  stops the game for that long.
- **Characters made of pieces cost pre-render less** (E-598): their cull and collect run in C. The Adobe Animate demo, 6
  pairs on a GTX 1650: pre-render 0.54 to 0.44 ms a frame.
- **Sprites cost the GPU less a pixel** (E-600): the colour pass of sprites that cover the screen takes 15 to 27 % less (GTX
  1650 and a Radeon integrated GPU, WebGL and WebGPU). A scene of many small sprites gains next to nothing.
- **A static sprite that changes to a picture of the same size costs nothing more** (N-560): a house that turned its lit
  window on made pre-render bin every static sprite of the world again.
- **The types say what the engine has** (N-553): LiquidFun's particle calls, `Ray.castDir` and `linecastDir`, Box2d's
  hits, `Collider.setChain`, `Layer`'s own methods (`setStatic`, `setCover`, `setTiling`, `clear`, `updateTexture`,
  `updateBuffer`), `SoundManager.channel`. Gone from the types, as from the engine long ago: `Layer.setStaticBackground`
  and its sisters, `Layer.ENTITIES` and the like (`Layer.entities`), `Query.bindWorker`. Code only the types accepted
  stops compiling; it threw when run.
- **No warnings for the directions a game excludes** (N-549): `excludeAnimations` with a `directions` count left one
  warning per direction.
- **A game that opens paused shows its world** behind its menu: `pause()` in `create()` gave a black screen, or the floor
  alone, until `resume()`. Custom workers wait too: they ran one tick, with the messages sent to them, before the pause.
- **What is pressed during a pause is not seen on resume**: a key, a button or a gamepad button that went down while the
  game was paused counted as pressed in its first frame, so a click on the menu's button also fired.
- **The wheel over the page's own HTML scrolls it** (an inventory, a chat), and no longer zooms the game: the engine listens
  on the canvas alone.
- **Muted stays muted** until `SoundManager.setMuted(false)`: `setMasterVolume` and the next scene's own mix levels brought
  the sound back.
- **A bullet born inside a body hits it**: fired with the muzzle in the enemy, it went out the other side with no hit. The
  shooter's own body is left out, as before, and so is a trigger it is born in: a zone around the shooter lets its shots
  out. `Ray.cast` and the rest still do not see what they start inside of.
- **A dead shooter's bullets hit the entity that takes its slot**, and `onGotShot` gives `ownerId` -1 for them: the new
  entity could not be hurt, and was told as the one who shot. New column `BulletComponent.ownerLife`.
- **Tiled's layer groups load**: the tile layers inside a group were skipped. They come in the order Tiled draws them,
  hidden or faded with their groups.
- **`count: 0` is none**: `Decal.stamp` took it as one.
- **`Layer` uniforms take typed arrays**: a `Float32Array` was ignored without a word and the uniform stayed as it was.
- **An `.lpc` action the character lacks is told once**, with the list of the ones it has; a mistyped name did nothing.
- **`sway = true` after `sway = false` gives a decoration the sway it was spawned with**: one spawned with `swaySkew` came
  back turning.
- **`GrabSystem` grabs on the press**: with the button already down, it picked up whatever the pointer passed over.
- **`setWall` takes no options**: `shape` was in the types and nothing read it. A game that passes it still runs; in
  TypeScript it stops compiling.
- **An Adobe character stands on its 0,0 in every clip** (N-538): with no `anchorX` / `anchorY` given, the anchor worked out
  for its first clip was kept for the others, and a change of clip moved it, up to 16 px in the demos. A game that made up
  for it with positions by clip has to take them out. The guide has a section on Adobe characters.
- **In the types** `QuerySystem` and `TileMapLayer` are interfaces (the package exports no such classes, so importing them
  gave undefined), and an Adobe `setAsset` takes `layerMask`, not `layerId`, which it never read.
- **More of everything in the same time** (DX-SIMD). The worker that does each thing, in a scene full of it, in ms a frame on one PC
  (a Windows laptop, Chrome): sight rays 5.9 → 3.2 and linecasts 7.7 → 4.0; bullets in a crowd of props 2.5 → 1.8; water
  6.9 → 5.0, and 48 questions a tick to the water 10.9 → 3.3; 60 000 plain sprites 1.6 → 0.65; 200 000 sprites in a
  world ten times the view 3.2 → 2.0; shadow casters of many
  edges 2.2 → 1.8; a flock's physics 4.6 → 4.0; neighbour sums 6.5 → 5.1; entities in a scene without physics 4.0 → 3.7.
- **The sums of the neighbour aggregates are single precision** (E-613): a centroid can move by up to 0.00006 px and a flock takes
  a slightly different path over time. Who the neighbours are, how many and the nearest are the same.
- **World decorations are drawn by the GPU, their sway in its shader** (E-203). The particle and pre-render workers no
  longer walk them every frame: a million planted, 50 000 in view, 28.7 ms of CPU a frame went to 1.5; Misty Field 2.89 to
  1.43. Every decoration sways every frame, so `particle.swayFrequencyBuckets`, `decoration.swayDecimation` and
  `DecorationPool.swayFrequencyBuckets`, which thinned the sway out, are gone. Decorations on a custom layer or hanging from
  an entity are drawn as before.
- **A character's shadow can start under both boots** (N-492): `shadowCaster.footLength` (px of its frames, 0 to 15; also
  `ShadowCaster.setFootLength(i, n)`) lays the bottom rows of a character of layers on the floor where they are drawn
  before its card stands, so the far foot's shadow no longer starts off it. 0 at spawn: nothing changes unless a game
  sets it. A pose on the ground is not changed.
- **More than 65 535 entities light and shade each other right** (N-185): the light told entities apart by a 16-bit id, so
  two of them 65 535 apart skipped each other's shadow and counted each other's height in the self-shadow. Ids now go to
  about a million. A scene under 65 535 entities draws the same pixels.
- **A floor that repeats a picture with a transparent edge, and has maps, says so** (N-514): its layer is left out with
  an error asking for an opaque picture. The atlas trims a transparent edge, so the relief did not line up with the
  picture, without a word.
- **Also faster:** decals upload only the part of each tile their stamps changed (E-202; 200 characters blasting: the
  renderer -16 %); two or more spatial workers balance their rows by measured work (E-586; Boids' slowest spatial worker
  -14 %); the lamps' map draws a ceiling only for what reaches above a lamp (E-461; -19 % on a GTX 1650, -38 % on a Radeon
  iGPU, 48 lamps); a sprite whose only change is its tint or alpha sends 8 bytes, not 112 (N-521; the renderer -14 % with
  half of 300 000 changing); a scene's first frame comes sooner (SST-10, SST-14: -4 to -7 % warm, the layers' scenery
  built while `preload` and `create` run).
- **World decorations do not sway while the zoom hides them** (E-645): at `preRender.hideDecorationsAtZoom` and under, where
  none is drawn, the particle worker no longer works out the sway of those that hang from no entity. Zoom back in and a looping one is where it would have been; an
  `impulseSway` goes on from where it was.
- **Each sound is declared once, and `play` takes only where it sounds** (AU-2). `static audios` is an object of
  `name: url` or `name: { src, channel, volume, pitch, loop }`; `SoundManager.play(name, x, y, z)` replaces the
  nine-argument `play(nameOrId, volume, rateMin, rateMax, loop, mute, worldX, worldY, channel)`, which is gone (no alias).
  `src` may list several recordings: each play takes one, never the one before. `pitch` is a rate or `[lowest, highest]`.
  A key, a channel or a value that is not one throws when the scene loads, naming the sound. An array for `static audios`
  throws too. `stop(name)` and `unload(name)` take a sound's name and reach all its recordings; `getSoundId(name)` gives
  the sound's index, which `play` takes in place of the name. `importSoundIdMap`, `exportSoundIdMap` and the `id`, `url`,
  `path` keys of a manifest entry are gone. `z` is the height above the floor (AU-4, below).
- **An `isometricPrism` picture seen front-on gets no prism, and the sheet warns** (N-571). When a wall faces the camera
  (within 3° of it), the outline cannot tell the wall's height from the roof's depth: such a frame used to get no prism or a
  wrong one silently. Now it gets none (no footprint, no maps: it is lit as a picture), and its sheet warns once, naming the
  frames. Draw it turned 4° or more, or give its entity a volume by hand (`shadowCaster.setBox`, `addLevel`, `setHull`).
- **A sound with a place plays at most once in 45 ms, and starts somewhere inside the next frame** (AU-3). A sound's
  `minMsBetweenPlays` sets its own (0: none); within it, a play 1.5 times as loud as the last one still sounds. A game
  that fired one sound from many places in one frame now hears a few of them, spread, where it heard all of them start
  together. Sounds without a place (`play(name)`) are as before.
- **A sound with a place is heard from the camera, with the lights' curve** (AU-4). Its volume falls with the distance
  on the floor from the middle of the view (`floorScaleY` counts, and `z`, and the zoom raises the ear): half a fifth
  of the way to the sound's `radius` (new key, default 3000), 0 at it. Before, a sound was equally loud anywhere on
  screen and faded to 0 one screen width outside it; now one near the edge of the screen is about half as loud as one
  in the middle, and a near shot is heard over far ones. The pan is 0.7 at the screen's edge (was about 0.33).
- **A static flowfield by handle** (E-489): `NavGrid.getStaticFlowfieldHandle(name)` once (-1 if there is no such
  field), then `NavGrid.sampleStaticFlowfield(handle, x, y, out)` every frame, `out` a `Float64Array` (or
  `Float32Array`) of two: the numbers `requestVectorFromStaticFlowfield(name, x, y, outVec)` gives, without the lookup by
  name. The by-name call works as before. littleCity samples by handle.
- **Living voices** (AU-5). `play` returns a voice; `stopVoice` replaces `stopSlot` (gone, no alias), and
  `follow(voice, entity)`, `moveVoice`, `setVoiceVolume` and `setVoicePitch` are new. A voice with a place is heard from
  the camera every audio block, not only when it starts; a followed entity's place is read by the mixer from shared
  memory (no logic work). Every stop fades out in one block (2.7 ms) instead of cutting (a click). A loop out of earshot
  keeps its voice and sounds when the camera arrives; before, `play` returned -1 for it.
- **Pause and resume** (AU-6). `SoundManager.pauseAll({ except })`, `resumeAll()`, and `pause()`, `resume()`, `paused` on
  a channel. A paused voice fades out in about 10 ms and keeps its place in the recording; a play on a paused channel
  returns -1.
- **A channel muffles as the camera rises** (AU-7). `audio.channels.<name>.zoomedOutCutoffHz`: a low-pass on that channel,
  open at zoom 1 or closer, at that frequency at zoom 0.25 and below, in equal steps to the ear between. `channel(name)
  .cutoffHz` sets one at run time; the lower wins. One filter per channel, after its voices are added; open, it costs nothing.
- **Music that makes room** (AU-8, off unless a channel asks): `audio.channels.music.quieterUnder: { channel: 'sfx',
  volume: 0.6 }` lowers that channel to 60 % while `sfx` is loud, and brings it back over about a second.
- **A scene change keeps the workers** (SST-9, `new GameEngine({ keepWorkers })`, default `true`). The spatial, logic,
  particle, pre-render and renderer workers of the scene that ends are reset and configured by the next scene instead of
  new ones being started (the renderer makes a new Pixi application on the new canvas; physics is still new). The engine's own state is reset; module-level state of the
  game's own files (a top-level `let`, a static a game class writes) now stays in those workers across scene changes,
  as it always did on the main thread. A game that relied on a fresh module in a worker resets it in `create()`, or
  passes `keepWorkers: false`.
- **Four bundles: the debug build as a classic script again** (DX-ONEBUNDLE). `weed.bundle.min.js` (UMD, sets
  `window.WEED`) is back beside `weed.bundle.esm.min.js`, so both builds, production and debug, come as a module and as a
  `<script>`. `@weed.js/engine/debug` resolves `require` (and `default`) to it, as `@weed.js/engine` does to the
  production UMD.

- **Particles take the engine's units, and an emit says what it means** (DX-APIUNITS). `ParticleEmitter.emit`,
  `define` and `withVz` take speeds in px/s, gravity in px/s², angles in radians and spin in rad/s, as the physics and
  the bullets do. The engine turns them into the GPU's units once, when a preset is defined or once per literal emit,
  never per particle or per frame; the shaders did not change. A key `emit` does not know throws a `TypeError` naming
  the key you probably meant, as `define` always did. A `with*` starts a fresh chain that only its own `emit` or
  `emitPreset` reads, so a chain a branch skipped no longer leaks into the next emit. The particle capacity key says
  what it is: `maxParticlesPerThread`. `ParticleEmitter.stats(layer)` reads a layer's rings; `GpuParticles` is no
  longer part of `WEED`.

  | Before | Now |
  | --- | --- |
  | `speed`, `vx`, `vy`, `vz`, `withVz(vz)` in px a frame | px/s (the old value × 60) |
  | `gravity` in px/frame², default 0.15 | px/s² (× 3600), default 540 |
  | `angleXY`, `rotation` in degrees | radians (`spread` already was) |
  | `angularVelocity` in degrees per ms | rad/s (deg/ms × π/180 × 1000) |
  | `emit({ sped: 3 })` ignored the key | throws a `TypeError`: did you mean "speed"? |
  | a `with*` chain left unspent reached the next emit | each `with*` on `ParticleEmitter` starts a new chain; only its own emit reads it |
  | `particle.maxParticles`, a particle layer's `maxParticles` | `maxParticlesPerThread` (the old key is warned as unknown) |
  | `GpuParticles.stats(layer)[GpuParticles.writerSlot]` | `ParticleEmitter.stats(layer)` (`capacity`, `emitted`, `emits`, `overflows`, `threads`) |
- **Every angle is in radians** (DX-APIUNITS). The camera's pitch, the sun (`angle`, `elevation`, `maxElevation`,
  `shadowAngleOffset`), `Decal.stamp`'s rotation, a directional sheet's direction keys and `startAngle`, and
  `assets.shareNormalsWithinAngle` (it was `shareNormalsWithinDegrees`) take radians, as `rotation`, `facing`, the
  lights and the joints already did. Each is read once (at load, in a setter, or live through `Scene.config`), never
  per frame; `Decal.stamp` still takes `rotC` and `rotS`, which win. The debug panel's sliders still show degrees. The
  `.lpc` file format keeps its degrees (a file, read once at load).

  | Before | Now |
  |---|---|
  | `camera: { pitch: 45 }` | `camera: { pitch: Math.PI / 4 }` |
  | `sun: { angle: 135, elevation: 45 }` | `sun: { angle: (3 * Math.PI) / 4, elevation: Math.PI / 4 }` |
  | `Sun.shadowAngleOffset = 180` (default) | `Sun.shadowAngleOffset = Math.PI` (default) |
  | `Decal.stamp({ rotation: { min: 0, max: 360 } })` | `Decal.stamp({ rotation: { min: 0, max: 2 * Math.PI } })` |
  | `directions: { drive: { 45: 'drive_se' } }` | `directions: { drive: { [Math.PI / 4]: 'drive_se' } }` |
  | `{ count: 32, startAngle: 90, anims: 'car_{i}' }` | `{ count: 32, startAngle: Math.PI / 2, anims: 'car_{i}' }` |
  | `assets: { shareNormalsWithinDegrees: 15 }` | `assets: { shareNormalsWithinAngle: Math.PI / 12 }` |
- **A decoration changes only through `Decoration`'s setters** (DX-APIUNITS): the facade (`Decoration.get(id).alpha = a`)
  or the same setter by pool index (`Decoration.setAlpha(id, a)`, `Decoration.setLocalPosition(id, x, y)`, …), for a
  world decoration and an attached one alike. Writing a `DecorationComponent` column by hand drew the change for an
  attached decoration and silently not for a world one; `DecorationComponent` is no longer part of `WEED` or the types.
  Each setter marks what the renderer must draw again and allocates nothing; on an attached decoration it marks nothing
  (the renderer has nothing to redo for it), so the by-index setters in a loop are the cheap way to move many decorations
  every frame.

  | Before | Now |
  |---|---|
  | `DecorationComponent.alpha[id] = a` | `Decoration.setAlpha(id, a)` |
  | `DecorationComponent.localX[id] = x; …localY[id] = y` | `Decoration.setLocalPosition(id, x, y)` |
  | `DecorationComponent.tint[id] = c` (a world one: not drawn) | `Decoration.setTint(id, c)` or `Decoration.get(id).tint = c` |
  | reading `DecorationComponent.baseRotC/S[id]` | `Decoration.get(id).baseRotation` |
- **A mixer bus is a channel everywhere** (DX-APIUNITS). Errors, warnings, types and the guide say "channel", as the API
  does (`audio.channels`, `SoundManager.channel(name)`, a sound's `channel` key); the bible's "Audio buses" section is
  "Audio channels". `SoundManager.DEFAULT_BUS_COMPRESSOR` is `DEFAULT_CHANNEL_COMPRESSOR`. A sound declared with a
  channel that is not a name throws "has channel …: it takes the name of a channel in audio.channels."
- **Seven engine internals left `WEED`** (DX-APIUNITS): `DEBUG_SELECTED_ENTITY_OFFSET`, `ENTITY_GLOW_SORT_BIAS`,
  `FORCE_PROCESS_ON_LOGIC_WORKER_NONE`, `logicWorkerThatShouldTick`, `resolveForceProcessOnLogicWorker`,
  `decorationNoParent` and `setupWorkerCommunication` are off the `WEED` object, `WEED.enums`, the package's named
  exports, the types and the workers' globals. To undo a class's logic-worker pin for one spawn, pass
  `forceProcessOnLogicWorker: -1`.
- **A long sound keeps its place at any pitch** (N-659). A voice's place in its recording was a 32-bit float read back
  every audio block: past 87 s at 48 kHz it moved in half samples, past 5.8 minutes in whole even ones, so music or
  ambience at a pitch other than 1 jumped a little 375 times a second. It is a double now. `SoundManager.SLOT_SIZE` is
  10 (it was 8): each slot of the mixer's shared buffer is 40 bytes, with the place in its words 8 and 9.
- **A nearly full particle ring no longer draws parts of two emits** (N-658). When an emitting thread wrote over calls
  the renderer was reading in the same frame, the renderer could list more particles than its buffer holds and draw
  rows half old, half new. It now reads the ring's count again after reading the calls, as the decal stamps did, and
  leaves out for that frame the oldest calls the writer had reached (the next frame writes over them anyway).
- **`isItOnScreen` is gone from `Transform`, `SpriteRenderer`, `AdobeAnimComponent` and `LpcAnimComponent`** (N-664).
  No thread wrote those columns any more: a game that read one always saw 0. Ask `Camera.isOnScreen(x, y)`, or listen
  with `onScreenEnter` and `onScreenExit`. A decoration's `isItOnScreen` stays. A save made before skips the column.
- **Bullets and other unshaded particles hide behind what stands in front of them** (N-665). With lighting on, an
  unshaded particle (a tracer, a spark with `unshaded: true`) behind a tree or a wall glowed through it. It is hidden
  now, by day and by night, on WebGL and WebGPU. Since N-670 they are drawn once, on the canvas, right after the light
  (the composite is lit × light + unshaded × (1 − light), so one draw after it gives the same picture): about 1 ms of
  GPU a frame less than N-665's first fix while tracers fly (GTX 1650, Predator), and 8 MB less GPU memory at 1080p.
  Layers drawn between the entities and the lighting layer now sit under the unshaded particles.
- **A scene after a scene change starts as a fresh page would** (N-666). The workers kept between scenes carried state
  of the scene that ended: the old logic worker on every `GameObject`, a command ring's position, views on the old
  contact, hit and joint-break rings and chain points (a next scene without chains read the old ones), the old GPU
  device, the last scene's errors (a new scene's errors counted as repeats and were never logged) and warn-once flags in
  15 modules (the next scene stayed silent where a fresh one warns). Each module now resets its own state at the scene
  change, and a test fails when any value survives one.
- **A thread that waits on a busy list sleeps instead of spinning** (N-669). The decoration list and grid, mesh spans,
  joints and layer flags were guarded by locks a waiting thread spun on for as long as the holder held them. A waiter
  now spins about 70 µs, then sleeps until the holder lets go: a holder that is descheduled (more threads than cores, a
  phone) no longer burns a core for each waiter. Uncontended, the cost is the same (one compare-exchange each way).
- **The workers' page describes today's engine** (N-660): [WORKERS_ARCHITECTURE.md](../guide/WORKERS_ARCHITECTURE.md),
  rewritten from the code (what each worker does in a frame, what it reads and writes, the waits between them).

In v0.18.0 (since v0.17.0):

**In short.** New: height above the floor (`Transform.z` and `localZ`): sprites, meshes, particles, flashes and lights
are drawn, cast and lit at their height. Lathe casters (`shadowCaster.setLathe`), and `isometricPrism` sheets whose
footprint, height and maps come from the picture. Decal stamps that turn. `.lpc` characters that face as
DirectionalSprite does, are shaded by their normal maps, cast the side each light sees (`setSprite({ view })`) and load
only the actions a game keeps (`excludedActions`). Shadows stand on the anchor; a character's pieces are lit and sorted
on its feet. Faster: CPU particles, decals, `setAnimationSpeed` every tick, sprites with nothing off the floor. The
bundles carry the engine once: the production bundle is 1.56 MB instead of 2.4. Fixed: half-pixel sheets load, ySort
with sorted GPU particles keeps its sprites on WebGL, the bigAtlas packs the same on every load, tree crowns take their
owner's light again.

**Measured against v0.17.0** (measure:all on GitHub's machines, 2026-12-10; each worker's own ms a frame, nothing drawn;
Linux x64 / Linux ARM / Windows x64; - is better). The whole of it: `measures/2026-12-10-measure-v0-17-0-v0-18-0.json`.

| | v0.17.0 | v0.18.0 | |
|---|---|---|---|
| production bundle (ESM) | 2398 KB (gzip 1372) | 1591 KB (gzip 1194) | -33.7 % (gzip -13.0 %) |
| particles stress, renderer | 1.29 / 0.90 / 1.55 ms | 1.12 / 0.71 / 1.61 ms | -12 / -23 / 0 % |
| littleCity, logic | 2.51 / 1.15 / 2.75 ms | 2.43 / 1.09 / 2.58 ms | -3 / -4 / -5 % |
| bunnyMark, pre-render | 1.02 / 0.80 / 1.60 ms | 1.10 / 0.87 / 1.68 ms | +8 / +8 / +9 % |
| balls, pre-render | 0.39 / 0.24 / 0.49 ms | 0.46 / 0.26 / 0.54 ms | +11 / +13 / +5 % |
| Predator, logic | 0.39 / 0.26 / 0.58 ms | 0.42 / 0.28 / 0.58 ms | +11 / +10 / +3 % |

Pre-render pays for reading each sprite's height, also in a scene where nothing leaves the floor (N-536). Physics and
spatial: no change that two machines agree on.

- Sprite sheets whose frames lie on half pixels (a TexturePacker export at a scale: `x: 0.5, w: 62.5`) load again. In
  v0.17.0 the bigAtlas failed on them ("Failed to generate BigAtlas: offset is out of bounds") and the scene never
  started; such frames now keep their own rectangle, as in v0.16.0, instead of sharing one with an equal picture (N-520).
- On WebGL in Chrome, a scene with `renderer.ySort` and GPU particles sorted among its entities drew only the first
  chunk of its sprites while particles flew: characters and props vanished for seconds at a time (since v0.17.0's keyed
  frames by default). They stay on screen again (N-522). WebGPU was not affected.
- `.lpc` characters: the shadows read each frame's `tilt` (how far the pose has gone over away from the camera, 90 lying
  flat) in place of `groundY`. A lying body's shadow is short and hugs it, and a fall's shadow keeps its width. A file
  exported before `tilt` is refused (document version 4 below): export it again from the generator (N-515). A frame's `tilt` is 0 to 90 degrees with no sign (a fall towards
  the camera goes over away from it too, as LPC's hurt does); any other value now fails the load, naming the character and
  the frame, where it was silently upright.
- Decal stamps turn: `Decal.stamp({ rotation })` in degrees, clockwise on screen, a number or a `{ min, max }` range, or
  `{ rotC, rotS }` (a cosine and sine you already have, such as `transform.rotC` / `rotS`, with no trig). A
  `stayOnTheFloor` particle is stamped at the angle it was drawn at. A stamp without them is the same as before (N-529).
- **`.lpc` characters: an entry of `assets.LpcCharacters` is an object**, `{ url: '/chars/ana.lpc' }`, no longer the
  bare URL; a string (or an object without `url`) now fails that character's load, naming it. The object can leave
  actions out, `excludedActions: ['shoot', 'swim', …]`: every action loads by default, as a sprite sheet's animations
  do, and the bigAtlas packs only the pieces the kept actions and the blown parts draw (LPC Blast's 16 people, keeping
  7 of 93 actions: a bigAtlas of 1344 × 1344 instead of 2880 × 2880, 78 % fewer texels, packed in 0.5 s instead of
  8.1). A name the file lacks warns once; `play()` of an action left out warns once and keeps playing what it played.
  `types/weed.d.ts` has `SceneLpcCharacterAsset` (N-523).
- The bundles carry the engine's code once instead of twice (the page's and the workers' share it): the production
  bundle is 1.56 MB instead of 2.4 MB (-35 %, gzip -15 %). The file names and what they export are the same (DX-BUNDLE).
- **Height above the floor: `Transform.z`** (px, positive up, default 0) and `Transform.localZ` for a child, as x and
  localX work (a child's z is its parent's plus its localZ, written by the engine; writing a child's z warns). An entity
  at z is drawn z × the camera's heightScaleY higher and still sorted by its floor point; its sun and lamp shadows are
  cast from its height (detached from it, shifted away from the light), its pixels take light at their height plus z,
  and a LightEmitter on it shines from its `elevation` plus z (so one at elevation 0 off the floor casts shadows). A
  `MeshRenderer` mesh on it is drawn that much higher too, and a volume (`setBox`, `addLevel`, `setHull`) casts from its
  z; the sun's map reaches further past the screen for the highest caster on it. It is picked where it is drawn;
  `Camera.worldToScreen(x, y, z = 0, out)`: **`out` is the fourth argument now**, and a call written for v0.17.0,
  `worldToScreen(x, y, out)`, reads the object as z and returns NaN coordinates: put `0` before it. Box2D stays 2D: a flyer still collides in the plane, and its gravity is the
  game's code. z is saved as x and y are. At z = 0 every picture is as before (N-532).
- **`Flash`'s `z` is its height above the floor** (Transform.z), no longer a screen lift: its light shines from
  `elevation + z`, its glow is drawn z × heightScaleY higher, and its pool stays on the floor under x, y. A flash that
  used `z` to lift its pool on the screen now lights the floor under its point (N-532).
- **Particles' `z` and `vz` are positive up, in px of height, as `Transform.z`**: a heighted particle flies while z > 0,
  lands when it comes down to 0, and is drawn z × the camera's heightScaleY above its floor point (it still sorts by
  that point). `gravity` keeps its sign: positive pulls down, negative floats up. The same goes for `emitPreset`'s and
  `emitAlongLine`'s z, `withVz`, the GPU particles' `heighted` motion and the particle lights. A game moves its emits
  over by negating each z, vz and every z range, and dividing by its camera's heightScaleY when that is not 1:
  `z: -20` becomes `z: 20 / heightScaleY`, `vz: { min: -6, max: -3 }` becomes `{ min: 3, max: 6 }` (over the same
  factor), `gravity` the factor too. With heightScaleY 1 (a top-down or Predator-like camera) the picture is as before.
  A particle emitted at z 0 or below with a velocity starts on the floor; the debug checks warn (N-532).
- **`.lpc` files must be document version 4: export them again from the generator.** Version 3 and older are refused
  with "export it again". In version 4 every
  frame of every action rests on its action's anchor (`ground`), so a game can switch action at any frame and nothing
  jumps, and a turned pose names its turn. What a game sees in the 47 characters of the generator: runs lose their 2-3
  px bounce, `jump` and the blast's flight frames rest on the floor (the game draws the height with Transform.z),
  `climb` steps 2 and 5 come down 4 px, `sit` facing up step 2 comes down 10 px (DX-LPC4).
- **`.lpc` characters face as DirectionalSprite does**: `LpcAnimComponent` has `facing`, `facingFrom` ('manual',
  'velocity', 'rotation'), `turnMargin`, `lookAt(x, y)` and `onDirectionChanged`; `setDirection` is gone, and
  `play(action, loop)` and `setAsset(name, action, options)` take no direction. `setAsset` starts the character facing
  the camera; `direction` is a read-only name. A class listing both LpcAnimComponent and DirectionalSprite throws at
  definition. Saves holding LpcAnimComponent columns change (DX-LPCFACING).
- **`.lpc` characters are shaded by their normal maps**: with the lights on, a character's normal map (in every `.lpc`
  the generator exports) loads with its pieces, and each layer's pixels take the lamps' and the sun's light by their own
  normals, turned and mirrored with the layer, where before the whole figure was lit flat. The relief (the `.lpc`'s height
  map) stays out: it is how far a pixel bulges out of its card, not a height above the floor. A character loads a little
  slower and the atlas's twin page grows by its pieces' normals; with the lights off nothing changes (N-519).
- **Each light casts the side of an `.lpc` character that faces it**, as a DirectionalSprite's frames do: a sun or a lamp
  to a person's side casts their profile, one behind casts their back, with the same frame of the action. Before, every
  light cast the side the camera sees (DX-LPCFACING FC-3).
- **Lathe casters: `shadowCaster.setLathe({ alphaCut })`** casts the round volume a frame's picture implies (each row
  of its silhouette turned about the vertical axis) instead of its card, from the sun and the lamps, WebGL and WebGPU: a
  tree's crown casts its disc at noon, where a card cast little more than its base. `alphaCut: true` lets light through
  the picture's clear pixels as the camera sees them. Also on `sun.` and `lamps.`, `CAST_KIND.LATHE` (7), `type`
  `'lathe'`; a character of layers throws. The atlas measures every frame's profile when it builds (the frames json
  carries `lathe`), so atlases cached by an older version are built again once (DX-LATHE).
- **`isometricPrism: true` on a spritesheet entry** reads each frame as the prism it shows (a building, a crate drawn in
  the camera's projection): its footprint, height and maps are inferred when the atlas loads, and it casts its solid and
  takes light as a render with maps does. Eaves, cornices and awnings that jut out are drawn but not read as walls; a
  pitched roof is cut flat; `setBox` / `setHull` stay the exact tools (DX-PRISM).
- **Which side of an `.lpc` character a light casts is a knob**: `shadowCaster.setSprite({ view })`, also under `sun.`
  and `lamps.`: `'fromLight'` the side the light sees, `'fromCamera'` the side drawn, `'auto'` (the default) the first
  unless the frame says otherwise. An `.lpc` frame may carry `shadow: { view }`, as the generator's lying frames do, so
  a body on the floor casts the drawing it shows; any other value fails the load, naming the frame (N-537).
- **A sprite's shadow stands on its anchor**: at an `anchorY` other than 1 the sun's and the lamps' card rise from the
  point `setAnchor` puts at the entity's x, y, not from the picture's lowest opaque row (a lamp post anchored at
  `(0.5, 0.9)` casts from its foot). A loose texture gets a measured base as a sheet's frame does, so `baseRadius` works
  on it, and `shadowCaster.setSprite({ anchorX, anchorY })` without a frame moves the card's foot, as its doc said
  (N-530, N-531).
- **A character's pieces are lit and sorted on its feet**: an `.lpc` or Adobe character's layers take light and shadows
  at their height above the character's feet, not above each piece's lowest row (a head was lit as if it stood at its
  chin), and with pixel depth on they sort on the feet, not on each layer's pivot (N-533, N-534).
- A decoration attached to an entity (a tree's crown, a house's roof) takes its owner's light again, as before v0.17.0:
  a crown no longer copies the floor's shade at its trunk's foot, and a house's roof no longer takes its own volume's
  shadow (N-505).
- The bigAtlas packs `.lpc` and Adobe Animate sheets in the order the scene declares them, so a scene's atlas, its size
  and its sheets' ids are the same on every load; they followed the order the downloads finished (LPC Blast came out
  3328 × 3328 one load and 3008 × 4096 the next). `npm run bake:atlas` bakes a scene's `.lpc` characters too, and writes
  `bigAtlas.sources.json` beside the bake: every file it read, with its SHA-256, so a test can tell a bake older than its
  sources (N-524).
- The debug overlay draws the 3D world: `scene.debugFlags.enable({ world3d: true })` (or a layer's name, or a list;
  `DEBUG_FLAGS.SHOW_WORLD_3D`) and a "3D world" row in the Visual aids panel show the volumes, cards, solids, lights,
  lathes and heights, each frame as pre-render
  published it, with the camera of the frame Pixi draws.
- Height costs sprite-heavy scenes some time even with nothing off the floor: pre-render about 10 % in bunnyMark (the
  collect reads every entity's z). The renderer's share is mostly gone: while no sprite has a z it sends four pose
  blocks, not five (bunnyMark at 200 000: 3.69 ms instead of 4.00). Predator moves under 3 % (N-536).
- Faster, with the same pictures:
  - CPU particles that keep their scale, colour and texture between frames are no longer compared one by one on the
    drawing thread: with 458 752 particles the renderer takes 8.2 ms a frame instead of 9.2 (N-521).
  - Decals (stains, splats) go up to the GPU after the renderer has the frame's sprites instead of while the particle
    worker is still stamping them, as before v0.17.0: in a scene that stamps every frame the renderer is 16 % faster and
    the particle worker 4 % (N-518).
  - `setAnimationSpeed` called every tick with a changing speed (a walker's animation following its velocity) costs
    40 % less (N-526).

In v0.17.0 (since v0.16.0):

**In short.** New: one way to message anything (`send`, `sendFast`, `onMessage`); a game's own workers
(`WEED.CustomWorker`); `Scene.config`, the running scene's config with live keys; `transform.parent` trees of any depth
and kinematic bodies; floors in relief (height and normal maps on tilemaps and floor layers); neighbour aggregates from the
spatial grid; a game in one HTML file and `config.container`; `renderer.atlasMipmapFilter`; more than 255 sprite sheets
and atlases of up to 1 048 575 frames on several pages. Faster: sprite and Adobe Animate animations on a clock (DX-GPUANIM), the
light every N frames (`lighting.updateInterval`), WebGPU's opaque pass and fewer uploads, Box2D's tree rebuild and step,
far less garbage in the renderer and spatial. Pixi 8.23; three bundles instead of eight; WebGL the default backend; the
bundles are built, no longer in git.

- **Sprite animations follow a clock** (DX-GPUANIM phase 1). A sprite's frame comes from the sim time since its
  animation started (`SpriteRenderer.animationStart`) at its rate (`animationRate`, frames a ms).
  - `setAnimation` to another animation starts it at frame 0. It used to go on from the frame number the last one
    showed; the same animation again, or a loop flag alone, still keeps it.
  - A DirectionalSprite's turn keeps its cycle.
  - A sprite out of view is where the time says when it comes back, not where it stopped.
  - A sprite in two sprite layers no longer runs twice as fast; a slow frame no longer slows an animation.
  - `setAnimationSpeed` and `this.spriteRenderer.animationSpeed = x` keep the frame where it is and ignore changes under
    1/64. Writing the column (`SpriteRenderer.animationSpeed[i] = x`) no longer changes how fast the animation plays:
    call the setter, or write `animationRate` too.
  - Saves hold the two new columns. One made with an earlier version loads with the schema warning, and its animations
    play at the default rate from the load until their speed is set again.

- **`onAnimationEnd` comes on time, drawn or not** (DX-GPUANIM phase 2). A sprite's play-once animation ends when its
  clock passes its last frame, found by the logic workers, not by pre-render's emit.
  - An off-screen sprite's end comes when it ends, not when the sprite is next drawn.
  - It runs on the logic worker that ticks the entity, after that frame's ticks (it came the frame after, before the
    ticks, on the worker `entity % workers`).
  - Once a play: `SpriteRenderer.animationEndSeen` holds the start of the play it told (saved with the others). A speed
    change moves the end and never tells it twice.
  - A looping animation set to play once (`setAnimation` with the animation it plays and `false`, or
    `setAnimationLoop(false)`) finishes the cycle it is in, then ends. With phase 1's clock it would have jumped to its
    last frame and ended at once.

- **Adobe Animate clips follow the same clock** (DX-GPUANIM phase 3). A clip's frame is the time since it started at
  its frame rate times `playbackRate` (`AdobeAnimComponent.animationStart`, `animationRate`); pre-render no longer
  advances every clip each frame.
  - `AdobeAnimComponent.time` is gone. `currentFrame` reads the clock; `gotoAndStop`, `gotoAndPlay`, `pause` and
    `resume` set it.
  - `this.adobeAnimComponent.playbackRate = x` and the new `AdobeAnimComponent.setPlaybackRate(i, x)` keep the frame
    where it is and ignore changes under 1/64. Writing the column (`AdobeAnimComponent.playbackRate[i] = x`) no longer
    changes the speed.
  - A playback rate of 0 or less holds the frame: a negative rate no longer plays a clip backwards.
  - `playing` means "not paused": a clip played once that ended stays 1 (it went to 0).
  - `onAnimationEnd` for a clip comes like a sprite's: on time, on screen or off, on the logic worker that ticks the
    entity, after its ticks (`AdobeAnimComponent.animationEndSeen`). A paused clip's end waits for `resume`.
  - A type with only `onAnimationEnd` no longer creates the message inboxes; they exist for `onMessage`.
  - A character drawn larger than its clip (`scaleX`, `scaleY` over 1) or turned is culled by its scaled, turned
    bounds: it no longer disappears near the screen's edge while part of it shows.
  - Saves hold the new columns. One made before loads with the schema warning, and its clips hold their first frame
    until the game plays them again (`play`, `setAsset`, `gotoAndPlay`).
  - The pre-render panel's "Adobe" time is now the Adobe characters' cull and collect (inside "Collect").

- **Neighbour aggregates from the spatial grid** (E-199): a class sets `static neighborAggregates` (`separation`,
  `cohesion` with an optional average velocity, `nearest` up to 16, each filtered by `ofType`) and reads the results as
  columns on `NeighborAggregates` (separation, centroid, average velocity, the nearest neighbours and their distances),
  computed in the same pass that builds the neighbour lists, so they use the lists' positions (two logic frames old). Boids
  uses it; with those older positions its flock steers differently (at 100 000 boids, far fewer on screen at once), so its
  logic workers' drop (4.5 to 0.87 ms a frame) mixes the speed-up with a lighter scene. Guide: SPATIAL_HASHING.md,
  "Neighbour aggregates".
- **`RigidBody.speed` comes from Box2D** (E-353): the physics step writes it with the velocity (the length Box2D already
  computed), instead of the particle worker deriving it a frame later. It is read-only; when any type sets `deriveSpeed`
  every body gets a speed; it follows each physics step. The config key moved from `particle.deriveSpeed` to
  `physics.deriveSpeed` (set for you when a type asks). Speed is no longer saved (it is recomputed), so a save made
  with an earlier version does not load.
- **Look layers and screen passes use less video memory** (E-525): look layers of one size take turns on one render
  target, and a chain of screen passes draws into two targets instead of one each: a six-pass screen stack at 1080p
  holds 16 MB instead of 47. Pictures are the same.
- **Three bundles instead of eight, all compressed inside** (N-172, DX-BUNDLE): `weed.prod.bundle.esm.min.js` and
  `weed.prod.bundle.min.js` (production, ESM and UMD) and `weed.bundle.esm.min.js` (debug, ESM). Each carries its workers,
  shaders and WASM gzipped in one stream that starts inflating as the bundle loads: the production bundle is 2.3 MB
  instead of 4.0. A first visit starts as soon as before; a repeat visit 7 to 24 ms later (the inflate). The
  `.compressed` names and the debug UMD `weed.bundle.min.js` are gone (`@weed.js/engine/debug` is ESM only): a page that
  loads one of them loads `weed.prod.bundle.min.js` (or the debug ESM) instead.
- **A decoration stands where the painter puts it** (N-450): with pixel depth on, a decoration that was not a face (a
  sprite on a roof, a flag on a pole) took its depth from its own position, while the painter ordered it by its foot
  (`sortOffsetY`, or its parent's line when it is attached). A tank on a roof or a flag above a wall could vanish behind
  the roof it stood on. Its depth now comes from the same foot, on WebGL and WebGPU. Faces keep their planes' depth.
- **The default renderer is WebGL** (DX-BACKENDDEFAULT): a scene that does not set `renderer.backend` draws with WebGL,
  unless it needs WebGPU (a layer with a compute shader, or a look shader with only a WGSL version): then it draws with
  WebGPU and one console line says why. `'webgl'` and `'webgpu'` mean what they did; `'auto'` is gone, a load error
  (DX-ONEPATH). Measured on a GTX 1650 and
  an integrated Radeon: WebGL drew as many frames or more in every scene but Predator on the Radeon, and WebGPU lost a
  third of bunnyMark's frames on both. A scene that relied on the old default and wants WebGPU sets `'webgpu'`.
- **The sun has one shadow model** (N-468): a shadow is as long as the sun's elevation makes it (1/tan of the elevation, in
  heights of what casts it), up to `lighting.sun.shadowMaxLengthRatio` (now "the longest a shadow gets, in heights of what
  casts it"; 2 by default), and as dark long as short. Scenes drawn with `lighting.shadows` (the sun's shadow map, the
  key `shadowsEnabled` renamed below) look the same. What changes is for sunProjected layers (the `volumeShadows` layer
  and any layer projected by the sun, drawn without `shadows`): their shadows now have the map's length under any camera (under an oblique camera they
  were about 1.2 times too short, and off at most hours), and the map's darkness (they were lighter: at 16 h the floor in
  shadow kept 69 % of the sunlit floor's light, now 45 %, as the map). `shadowMinLengthRatio` and
  `shadowStretchAlphaFactor` are gone (the map never read them): a config that sets them gets a line saying so and what to
  do instead. A noon shadow comes from `maxElevation` under 90 (at 70 a shadow at noon is 0.36 of its caster's height).
  `Sun.shadowLengthRatio` now reads the length drawn, and `Sun.shadowOpacity` the layer's alpha that matches the map's
  darkness (lamps left out: near a lamp a layer's shadow is darker than the map's).
- **Normal maps alone take half the memory, and `assets.twinFormat` is gone** (E-519, DX-ONEPATH): the atlas's twin page
  (the sheets' height and normal maps) packs in 2 bytes a texel instead of 4 where every sheet with maps brings a normal
  map alone, with the same picture; everything else packs as `'A'` did. `'B'` (heights alone, whose lighting was off on
  WebGL) and `'C'` (both at half resolution) are gone with the key: a config that still sets it gets the unknown-key
  line at load.
- **Pixi 8.23** (DX-PIXI823): the engine's Pixi goes from 8.20.1 to 8.23.0. Pictures are the same on both backends; the
  renderer worker makes a third of the garbage on WebGPU; `pixi.min.js` is about 10 KB bigger gzipped.
- **Self-shadow can walk the face map cell by cell** (E-423, new, opt-in): `lighting.selfShadowMarch: 'everyCell'` reads every
  cell a ray to the light crosses, so thin edges no longer leave freckles of light and rims shade what touches them. It
  costs two to three times the self-shadow pass (a GTX 1650 at resolution 1: 1.96 to 5.71 ms). `'steps'`, the default,
  draws as before. Guide: "A surface's self-shadow" in `bible_of_weed_js.md`.
- **Fixed: entities drawn in chunks lost their floors and walls** (N-463): with pixel depth and faces, while a GPU particle
  group or a look layer sorted among the entities (the batch is then drawn in chunks), every face of a frame without
  heights went undrawn. They draw again, on WebGL and WebGPU.
- **WebGPU asks the GPU for its whole buffer limits** (N-464): the device took WebGPU's defaults (256 MB a buffer, 128 MB a
  storage binding), so a scene with bigger pools failed on WebGPU while WebGL drew it.
- **Fixed: a custom layer started again kept its old render targets** (N-465): video memory grew each time; now it lets go
  of each layer's own targets as well as the shared one.
- **Fixed: a layer's blend set while the game runs reaches every sprite** (N-467): with pixel depth on, the sprites without
  heights kept the old blend.
- **Lights and shadows on WebGPU send less** (E-562): the sun's and the lamps' casters go keyed on WebGPU as they did on
  WebGL. Predator with light3d on WebGPU: the renderer 7.0 to 4.4 ms a frame, pre-render 6.9 to 4.4.
- **Light edges in three draws instead of five** (E-575): where the GPU blends with two sources (most do), each light half
  draws its unshaded half with it. The barrio's light-edge composite: 0.72 to 0.59 ms a frame on an integrated Radeon, 0.66
  to 0.51 on a GTX 1650; Predator with light3d at night 1.01 to 0.78 on the Radeon. Pictures are the same.
- **Opaque sprites are drawn front to back on WebGPU too** (E-569): the opaque pass WebGL had (E-448), which lets the
  GPU skip what is hidden, now runs on WebGPU. bunnyMark at 250 000 on WebGPU: 60 frames a second instead of 38 on a GTX
  1650, 19.6 instead of 14.2 on an integrated Radeon (WebGL: 60 and 20.5). Pictures are the same.
- **GPU particles on WebGPU cost what they cost on WebGL** (E-570): they read their records from a storage buffer and
  their easing compiles to plain branches. GPU Galaxy on WebGPU: 28.5 frames a second instead of 22.6 on an integrated
  Radeon, 36 instead of 33 at 8 million particles on a GTX 1650. Pictures are the same.
- **Opaque sprites on WebGPU take half the GPU time** (E-576): on D3D, Chrome's WebGPU keeps depth as a float, and a draw
  that discards pixels then loses the GPU's early depth test. Each frame's largest solid rectangle is found when the atlas
  is built, and WebGPU's opaque pass draws that rectangle without a discard. bunnyMark at 250 000 on WebGPU: the GPU's
  time a frame 9.5 to 4.4 ms on a GTX 1650, 45.7 to 27.2 on an integrated Radeon (19 to 29 frames a second). Pictures are
  the same. An atlas baked before this release has no rectangles and draws as before until it is baked again.
- **Opaque sprites on WebGL skip the discard too** (E-577, N-472): WebGL's opaque pass draws each frame's solid rectangle
  without a discard, as WebGPU's does. bunnyMark at 250 000 on WebGL on an integrated Radeon: 33 frames a second instead
  of 20 (the GPU's time a frame 47-56 to 28 ms); a GTX 1650 draws as before. On AMD's integrated GPUs the pass now draws
  only where it pays (a crowd that covers the screen fewer than about 7 times draws faster without it). Pictures are the
  same.
- **WebGPU's canvas depth takes 16 bits where it can** (E-578): with the opaque pass drawing, no lighting and at most
  32 767 sprites in the batch, the canvas's depth is 16-bit instead of Chrome's 32-bit float on D3D, which NVIDIA reads
  and writes more slowly. A crowd that covers the screen many times (30 000 sprites at 10 screens) on a GTX 1650: the
  GPU's time a frame 10.5 to 5.85 ms. Integrated Radeon: about the same. Pictures are the same.
- **Fixed: in a flat view with walls, the light no longer spills round them** (N-299): with `lighting.walls`, the camera
  straight down or flat, and `lighting.resolution` under 1, a lit wall's light spread a texel or two onto the dark floor
  round its outline. The entities now mark the canvas in a draw of their own and the light's edges read it (about 0.2 ms
  of GPU a frame, in those scenes only). Elsewhere pictures are the same.
- **Fixed: a screen pass no longer doubles the light on WebGL** (N-473): with an oblique camera, walls,
  `lighting.resolution` under 1 and a `LAYER_KIND.SCREEN` layer, WebGL drew both halves of the light on every pixel, so
  the scene came out much darker than without the layer. The layer's scene target now has the depth and stencil the
  light's edges need (on WebGPU it already had them).
- **Spawning costs logic less** (E-487, SST-20): a spawn publishes its body's marks in one write instead of several
  (spawnStorm at 6 000 spawns: logic 6.10 to 5.90 ms a frame), and the scene's first spawns find their class and state
  machines faster (Predator's world ready 82 to 76 ms after the start). The world is the same.
- **The renderer and spatial make far less garbage** (N-158): Pixi's render passes (small marked patches), WebGPU's frame
  encoder and spatial's rebuilds stop allocating every frame. Predator at crowd 2.5 by night: the renderer 244 to 67 KB a
  second, spatial 69 to 23; the barrio's spatial 636 to 22. The renderer's garbage collections fall from about 20 to 6.5
  a minute. Pictures are the same.
- **Particle emits cost less** (E-589): an emit's per-spark sines and cosines are computed inline instead of through
  `Math.sin`/`Math.cos` (within 1-2 float32 ulps). A stress of shots: logic 20 % lower; Predator's opening fight 12 %.
- **Line-of-sight rays cost half** (E-583): `Ray.hasLineOfSight` stops at the first thing in the way instead of finding
  the nearest one; the answer is the same. In Predator's opening fight at crowd 2.75, logic 37.5 to 23.7 ms a frame.
- **A lost frame no longer stretches the next waits** (N-171): pre-render's and the renderer's wait budget counted a gap
  of several vsyncs as one long period, so after a dropped frame they waited longer than a frame allows. A gap now counts
  as that many periods.
- **Physics publishes poses faster after many deaths** (E-587): when despawns leave the body slots full of holes,
  publishing the poses walks the slots in order instead of a shuffled list (Predator's opening fight: 1.1-1.75 to
  0.55-0.7 ms a step). Poses are the same.
- **`physics.contactRingCapacity` defaults to `'auto'` (sized from the scene's body pools)** (N-478): instead of a
  fixed `65 536` for every physics scene (90 % full at Predator crowd 2.5, overflowing near 2.7), a scene with any
  `CollisionListener` sizes its contact and hit rings to `4×` its `RigidBody`/`Collider` pools (rounded up, `8 192`
  floor); a scene without `CollisionListener` publishes no contacts, so both rings get `256` (about 4 MB saved). An
  explicit number still overrides it.
- **No contact or trigger event is lost in a busy step** (N-474): past 10 000 contact begins (or ends, or sensor events)
  in one physics step, or past 128 hits, the rest were dropped (with a count and a warning, except hits). The buffers now
  grow to the step's events while Box2D's memory has room; what still does not fit is counted and warned as before.
- **No joint break is lost in a burst** (N-476): past 256 joint events in one physics step the rest were dropped with no
  count, and more than 1 024 joints breaking at once overran the break ring. Both now hold what a step produces; what
  Box2D's memory cannot hold is counted and warned once.
- **Fixed: Pixi's "textureSource destroyed" warnings** (N-475): the sun's shadow map, when it moved or the canvas was
  resized, and the floor caches on WebGPU, let go of a texture while a bind group still held it. Nothing drew wrong;
  the warning is gone.
- **Box2D rebuilds its tree of moving shapes faster** (E-580): the rebuild's bounds use SSE2, about a fifth less time
  for it at 38 000 moving bodies (a step 1.4 % shorter). The simulation is bit-identical.
- **Box2D's step finishes faster with many awake bodies** (E-323): a body that keeps its island awake no longer reads
  that island, and a shape's fields that the step reads come first. Predator's crowd with fresh battles (about 15 000
  awake bodies): physics 9.6 to 8.8 ms a step. The simulation is bit-identical.
- **GPU particles take less memory and time** (E-488, E-565): their rings go to the GPU straight from shared memory, with no
  copy of their own: GPU Galaxy's renderer 1.54 to 0.94 ms a frame and 448 MB less in its worker. On WebGL a ring too big
  for a texture (a million particles) draws at 60 fps instead of 35.
- **Meshes and shadow maps on WebGL stop re-sending what they hold** (E-477, E-565): Chrome copied their buffers whole at
  every draw. A still mesh fill on an integrated Radeon: 1.7 to 0.94 ms; the sun's and lamps' shadow columns 3 to 8 % less
  on a GTX 1650.
- **WebGPU sends the frame in a few pieces instead of one per render call** (E-464): every render call records into one
  command encoder, submitted every four passes and at the frame's end (Predator with light3d: 10 submits a frame to 3).
  On a GTX 1650 Chrome's GPU process does 30 % less work and the GPU's frame is 9-10 ms to 7.2 from its first pass to its
  last; an integrated Radeon draws as many frames as before and finishes each one earlier. Pictures are the same.
- **Animated sprites cost the renderer less** (E-361, N-469): where Pixi packs the sprites, an animation frame's change is
  compared against a compact copy of what the GPU holds (one word a sprite), so Predator with light3d packs 0.38 ms a frame
  faster on WebGL; keyed decorations and LiquidFun particles that changed once are no longer sent again every frame while
  the renderer runs a frame behind (a scene of moving decorations: 0.43-0.70 to 0.15-0.17 ms a frame).
- **Few large sprites light faster** (E-378): with pixel depth and the 3D light, a scene of few large sprites (about a
  thousand G-buffer texels a sprite and up) writes the lighting's face map with each flat sprite's depth from its corners,
  so the GPU can skip what is hidden: houseLight's pass 0.87 to 0.71 ms on an integrated Radeon, about 30 % less on a GTX
  1650. Crowds of small sprites draw as before. Pictures are the same.
- **Less renderer CPU with many sprites** (E-492, E-193, E-339): where Pixi packs the sprites
  (`preRender.packGpuSprites: 'pixi'`), it sends only the rows the GPU does not hold and reads the changed ones in order.
  Predator with light3d: the pack 3.2 to 1.6 ms a frame on WebGL, 3.6 to 2.2 on WebGPU.
- **Pre-render collects many decorations faster** (E-520): when the world owns at least a quarter of the decoration pool,
  a WASM kernel collects them: a town of 80 000 houses, pre-render 10.5 to 8.7 ms a frame.
- **Faces draw with less GPU** (E-500, E-378): with no frame with heights, faces draw in one program (a town of 80 000
  houses, 11.1 to 10.6 ms of draws on a GTX 1650), and the atlas's plain white and empty frames now count as solid or empty,
  so the passes that skip such frames skip them too (the barrio's edge pass 12 % less on an integrated Radeon).
- **Sprites are drawn one way: keyed frames** (DX-ONEPATH). The GPU keeps each sprite's statics (frame, size, tint,
  alpha) by entity, and a frame sends only the poses and what changed; a character made of pieces (Adobe Animate, .lpc)
  goes as one row that the GPU expands into its clip's layers. `preRender.packGpuSprites` and `preRender.sortSprites`
  default to `'pixi'` (they were `'preRender'`): the renderer worker packs and sorts the sprites, and the sorter follows
  the pack when a scene names only the pack. 150 000 sprites on a GTX 1650 and an integrated Radeon: pre-render 17 to
  28 % less in a typical scene, 47 % less with y-sort, 41 to 51 % less lit with sun shadows; 20 000 .lpc characters 54 %
  less. The pack and the painter move to the renderer worker (with y-sort it takes about 3.4 ms more there), and the
  frame's slowest worker drops or ties in every case. `'preRender'` still has pre-render pack them, with the same keyed
  kernel. Custom layers, render-target layers and the additive light halos draw keyed too, from the same table; a
  render-target layer under a turned camera can differ by a few pixels on sprite edges (the GPU computes in floats what
  the CPU did in doubles). Every other sprite format is gone, with their keys (below): a sprite holds 44 bytes less on
  the CPU and 88 less on the GPU (11 and 22 MB at 250 000 sprites), and engine.wasm is 14 KB smaller.
- **A caster's own shadow way no longer costs every shadow** (DX-ONEPATH). One `ShadowCaster` asking for anything (a sun or
  lamp kind, `orient: 'fixed'`, an opacity under 1, a base radius, a frame of its own with `setSprite`) used to send every
  caster's sun shadow the long way (three times the bytes, JS passes over them) and, with piece characters in the scene,
  expanded them on the CPU. Now each caster's values go to the GPU by entity, and only when they change; the pictures
  are the same. A scene whose casters ask for nothing pays nothing.
- **Rendering keys removed** (DX-ONEPATH). Each picked between ways to draw the same picture, or did nothing; the engine
  keeps the way it measured best. A config that still sets one gets the unknown-key line at load:
  `renderer.indexedSprites`, `renderer.keyedPosesByRow`, `lighting.keyedCasters`, `lighting.gbuffer` (always two targets
  in one pass), `lighting.footprintSolids` (a sheet's footprints decide), `lighting.wallCache`, `lighting.lampMapCache`,
  `lighting.lightCullingTileSize` (16 px), `assets.twinFormat`, `assets.heuristic`, `debug.collectGpuStats`, `camera.yaw`,
  `particle.expoLutSize`, `lighting.sun.dayCycle.speed` (`dayDurationMinutes` says it), `preRender.adobeTablesMB` (the
  piece tables are sized from the assets: 4 MB held about seven .lpc characters and the rest vanished without a word) and
  a layer's `maxItemsPerLayer` (`maxItems`). The five `wasm.*` switches went too (the float32 kernels and the wall-row
  kernel always run); a `wasm` key gets its own line. `lighting.maxShadowSprites` is no longer a setting: it is
  `maxShadowCastingLights × maxShadowsPerLight`, read as `scene.maxShadowSprites`.
- **Renamed keys** (DX-ONEPATH); the old names are reported at load as unknown keys:
  - `lighting.shadowsEnabled` → `lighting.shadows` (the `scene.shadowsEnabled` getter keeps its name);
  - a layer's `ySorting` → `ySort`, in the config and on `Layer` (`Layer.get('trees').ySort = false`);
  - `renderer.autoGenerateMipmaps` → `renderer.mipmaps` (the same values);
  - `lighting.particleLights: { enabled, max }` → `lighting.maxParticleLights` (0, the default, is off, like `maxFlashes`);
  - `preRender.backpressure` → `debug.preRenderBackpressure`.
- **Removed values are load errors** (DX-ONEPATH): `renderer.backend: 'auto'` (null, `'webgl'` or `'webgpu'`),
  `renderer.ySort: 'cpu'` (true or false), `preRender.interpolation: { mode }` (true or false),
  `lighting.selfShadowMarch` other than `'steps'` or `'everyCell'`, and a look's `shader.fragment` as a path string that
  names no asset (name an asset).
- **`Sun.shadowAngleOffset` is in degrees** (DX-ONEPATH), like the sun's other angles: `lighting.sun.shadowAngleOffset`
  and the static `Sun.shadowAngleOffset` default to 180 (they were radians, `Math.PI`). A game that set it multiplies its
  value by 180/π; 0 stays 0.
- **Sizes the scene works out itself** (DX-ONEPATH):
  - `lighting.maxLights` defaults to null: every light the scene holds (its LightEmitter pools, the Flash pool among
    them), up to the GPU's largest texture side. It was 10, under the 20 shadow-casting lights. A number caps it to save
    memory; past it a frame keeps the lights nearest the view's centre; a number wider than the GPU's texture is a load
    error.
  - `preRender.skipCull` defaults to null: the viewport test skips itself while the unturned camera's cull box holds the
    whole world. `true` and `false` force it as before (the default was `false`).
  - The queue's halo rows count only the entities of LightEmitter classes, not every entity when lit: Predator's queue
    143 346 → 103 245 rows.
- **New load errors instead of a wrong picture or a silent fallback** (DX-ONEPATH): more than 1 048 575 entities; a class
  with both a SpriteRenderer and a piece character; more than 32 768 piece clips, or a clip frame of more than 255
  layers; more than 16 layers, the config's and the engine's own (a layer past them was left out with a console line); an
  atlas of more than 1 048 575 frames (a character drew another's pieces); more sprites and queue rows than the GPU's statics
  table holds (2 795 520 on WebGPU and 4 194 304 on WebGL by the portable limits; past them the GPU is asked for its
  own), where frames used to fall back to another format without a word; a GPU that cannot make the G-buffer's
  two-target render target. None of the engine's 170 scenes fails.
- **An `.lpc` or Adobe Animate character takes one sprite-sheet id** (DX-ONEPATH). The atlas gives every 256 of its
  animations a sheet id of their own (`bigAtlas@1`, `bigAtlas@2`, …), so `setSprite` can store any static sprite in
  two bytes, and a character's pieces, about 1 700 animations an `.lpc`, took about 6.6 of them: past about 34
  different `.lpc` characters the 255 ids ran out, every worker logged "Too many spritesheets" and `setSprite` failed
  on the static sprites past the last id. Pieces are drawn by their character, never by `setSprite`, so those sheets no
  longer list them: 255 ids hold about 250 characters. `setSprite` with the name of a character's piece (past the
  atlas's first 256 animations) now logs an error and leaves the sprite as it was.
- **An atlas holds up to 1 048 575 frames** (DX-ONEPATH, frame ids past 16 bits). A frame's id in the atlas was 16 bits
  wherever it was kept: an atlas of 65 536 frames or more (about 39 different `.lpc` characters) would have drawn a
  character with another's pieces. It is 20 bits now, so the atlas's size is the wall: about 70 different `.lpc`
  characters fit an 8192 atlas.
  - `ShadowCaster.textureId` is a Uint32Array (it was a Uint16Array).
  - The particles', decorations', bullets' and meshes' texture columns stay 16 bits: the atlas puts every piece
    character's animations after the others, and an atlas whose other animations pass 65 534 does not load. A
    character's piece named as such a texture is none, with a warning.
- **A sheet may have up to 65 535 directions** (DX-ONEPATH). `DirectionalSprite.directionIndex` is a Uint16Array (it was a
  Uint8Array) and holds 65535 before the first direction (it was 255); a count form takes `count` up to 65 535. A
  directional caster's frame in the sun's and the lamps' shadows always comes from the WASM kernels now: a sheet past
  255 directions, or direction tables past a fixed pool of 65 536 words, fell back to JS passes on pre-render every
  frame. The pool is sized from the scene's tables (Predator's 256 KB -> 34 KB). New load errors: a direction that names
  one of the sheet's animations past its first 256 (a sprite holds its animation's index in a byte, so such a direction
  drew another animation), and a direction table with no direction facing the camera (angles that are not numbers).
- **Fixed: `ShadowCaster.setSprite({ frame })` cast another frame's shadow** when the frame's animation was not the
  atlas's first: it stored the animation's index where the shadow programs read a frame id. A name that is no
  animation of the atlas now warns.
- **A save holds its sprites' names** (SPRITE_NAMES): `SpriteRenderer.spritesheetId` and `animationState` are indices into
  the atlas, which a re-baked atlas or a changed asset list reorders, so an old save drew other sprites (Predator's houses
  as a target frame). A load now finds each name in the atlas it runs with; a sprite the atlas lacks keeps its ids, with
  a warning. The save format stays 9 (an older build skips the section). Saves made before still load their ids as they
  are: make them again after an atlas change.
- **Fixed: a mirrored sprite's sun shadow flipped every other frame** (R-2223), with keyed frames and a moving sun
  (Predator `?light3d=1`'s trees).
- **Fixed: a keyed sprite could draw with alpha 0 and scale 0**, or another sprite's statics, after a change made while
  nothing else changed, until it changed again.
- **Fixed: a light past entity 65 535 lit from another entity's place** (the visible lights' list was 16-bit).
- **Fixed: on WebGPU a 16 384 px atlas lost the device**: the device now asks the adapter for its largest texture side.
- **A pool's full warning names the key that sizes it** (Flash: `lighting.maxFlashes`).
- **A game in one HTML file** (DX-NOBUILD). A scene class written in an inline `<script>` of the page, with no file of its
  own, reaches every worker as text: `loadScene` finds the script that declares it and the workers run it with
  `GameEngine` stubbed. A classic script (no `import`, no `export`) runs as a function body whose top-level names are its
  exports, and a classic scene finds its entity files among the page's scripts. Code beside an inline scene that only the
  page can run (the DOM, buttons) runs in the workers too and fails there: keep it in another script. `tests/bundle_dist`
  has one example per way to load the bundle; `dist/index.html` is a standalone page, and the bundle smoke page moved to
  `dist/smoke.html`.
- **`config.container`** (DX-NOBUILD, new): an element, or a selector, that the canvas fills; with `autoResize` the canvas
  follows the element's size (a sidebar or a grid that resizes it), not the window's. A selector that matches nothing
  throws. With a container, `injectStyles` defaults to false: the host page's body keeps its own margin, scroll and
  background.
- **No light line round sprites at night** (N-480, N-482), with pixel depth (an oblique camera with maps, faces or walls):
  a sprite's pixels of alpha 0.5 and up are drawn solid, its own colour (the tint's alpha still applies; the softer rim is
  blended as before), where a texel covers up to 4 screen px: edges look a touch crisper, and by day no longer wash with
  the floor. A decoration or particle with no face and no maps is lit as the floor at the line it is sorted at (a tuft of
  grass by its root): it no longer takes the light of a person next to it, and one in front of a person no longer takes
  the shadow drawn behind them. A decoration whose sort line is above it (a floor sheet hung from the north edge) is lit
  as the floor under each pixel, as before. In a SCREEN pass, `uGbufFace` with no face (0 0) may now hold a height: the
  pixel's height over that line. GPU: about 0.05 ms a frame more on a GTX 1650 in Predator light3d.
- **Fixed: on WebGL a still lit scene's floor shade could flicker** (N-485): about one frame in a hundred on a GTX 1650,
  the sun's shade on the floor jumped by one shadow-map texel along a few rows and columns, and back the next frame. The
  light pass now reads the sun's shadow map texel by texel, as WebGPU's does, so where a floor point lands on the corner
  of four map texels it always takes the same one: on WebGL the edges of the sun's shade on the floor move by one map
  texel (2 px at the default `shadowResolution`) in places. WebGPU draws as before.
- **Lying and falling `.lpc` characters cast their shadows from the floor** (N-486, N-489): an `.lpc` file's frames may
  carry `groundY`, the row of the 64×64 cell where the floor is in that pose (the feet's row standing, the top of the body
  lying). A pose whose row is not its action's ground casts each point from where it is over the floor, along the sun's
  or the lamp's ray, by its height, on WebGL and WebGPU: at least a slab six cell rows thick, so a body on the floor casts
  a short shadow that hugs it, shifted away from the light. A pose turned as a whole (every layer by the same turn: the
  generator's falls, whose `groundY` stays the action's ground) is a card tipping over about its drawn feet: its shadow
  leaves from the feet and goes the light's way as the standing one does, shorter as the body tips, keeping the body's
  width while it is up, and its last frames lie where the body is drawn. A death, a fall or a hurt's last frames no
  longer cast a tall shadow from the feet. Frames without the field, and unturned frames whose row is the action's own
  ground (standing, walking), cast as before.
- **Shadows are never mirrored** (N-489): a standing card still turns to face the sun or a lamp, but the picture's right
  stays on the screen's right. Before, a light behind the character mirrored its silhouette.
- **More than 255 sprite sheets** (DX-ONEPATH decision 2). `SpriteRenderer.spritesheetId` and `animationState` are
  Uint16Array: a scene may register 65 535 sheets (it stopped at 255, with an error), a sheet's animations are shown
  up to its 65 535th, and `DirectionalSprite.animation` is a Uint16Array too. A direction table may name a sheet's
  animation past the 256th (it was a load problem). A game that writes the columns itself gets values past 255 kept,
  where a byte wrapped them.
- **A character's piece is a plain sprite** (DX-ONEPATH decision 2). `setSprite('rati', 'part_blown_down_head')`, or
  `setSprite` with the piece's atlas name, draws an `.lpc` or Adobe Animate character's piece (its head, say) on its
  own; past the atlas's 256th animation it was refused. bigAtlas's chunk sheets (`bigAtlas@1`, `bigAtlas@2`, …) are
  gone: a static sprite past the 256th animation is stored as `bigAtlas` and its own index, so the sheet name read
  back from `spritesheetId` is `bigAtlas` where it was `bigAtlas@k`. Past bigAtlas's 65 535th animation (only a
  crowd's pieces get there) the piece is stored as its character's sheet.
- **Which sprite an entity shows, by name** (DX-ONEPATH decision 2): `entity.hasSprite()`, `entity.getSpritesheetName()`
  and `entity.getAnimationName()`, and `SpriteRenderer.hasSprite(i)`, `getSpritesheetName(i)`, `getAnimationName(i)`
  by index, so a game no longer reads `spritesheetId` and `animationState`. The names are the ones `setSprite` and
  `setSpritesheet` take (`setSprite('props', 'barrel')` reads back 'props', 'barrel'; a texture reads 'bigAtlas' and
  its name; a playing animation its name, a DirectionalSprite's direction included); null (false) without a sprite.
  `setSprite(sheet, animation)` of a one-frame animation now stores that animation, not the one named after its frame:
  an `.lpc` part is drawn through its own animation (the same pixels), and a still whose frame has another name, refused
  before, shows.
- **Saves: format 10, earlier saves do not load** (DX-ONEPATH decision 2). The save holds the sprite ids as 16 bits; a
  save made by an earlier version is rejected at load with `SaveGame: this save is format 9; this build loads format 10
  only`.
- **The big atlas packs each picture once** (DX-ATLASDEDUP): frames that show the same pixels (an Adobe Animate piece under
  several names, an LPC sheet's repeated frames, the same part in several `.lpc` characters) share one rectangle, so the
  atlas is smaller (an Adobe character's by about two thirds, an LPC sheet set's by a tenth). Frame names, ids and saves
  are as they were; a game reading the atlas json finds those frames on the same rectangle. Where the atlas changes size,
  sprites sampled between texels can move by a few levels at their edges, as when a game adds or removes a picture.
- **The big atlas goes on pages past its largest side** (DX-ONEPATH step 5). An atlas whose pictures do not fit
  `assets.maxAtlasWidth` x `maxAtlasHeight` is no longer an error: it goes on several pages, the layers of one texture
  array, and still draws in one bind and one draw. A GPU whose textures are smaller than the pages gets the atlas packed
  again at its own largest side. An atlas that fits one page is packed and drawn as before.
  - A page is at most `assets.maxAtlasWidth` x `maxAtlasHeight`, 4096 by default as before: four pages of 4096 draw as
    fast as one of 8192 and pack several times faster, and a bake on them loads on GPUs whose textures stop at 4096.
  - Baked atlases have a new format: `bigAtlas.png` is the first page, the others `bigAtlas-1.png`, `bigAtlas-2.png`, ...
    beside it, listed in `meta.pages`. A bake made by an earlier version is refused at load: bake it again
    (`npm run bake:atlas`).
  - `SpriteSheetRegistry.createBigAtlas` returns `canvases`, a canvas a page, instead of `canvas`;
    `BigAtlasInspector.show` and `toggle` take that array. The atlas json lists `meta.pages`, and a frame on a page past
    the first has `page`.
  - `scene.extractDecalTextures(canvas, json)` is gone (N-502): the engine installs the decal textures itself, read from
    every page while the atlas is built or loaded; nothing called it.
  - Atlases kept in Cache Storage by an earlier version are packed again once (the cache's format changed).
- **The texture table keeps every frame's flags past 786 432 frames** (DX-ONEPATH step 5): a frame past them in a row
  was drawn as soft and never additive; now it is drawn as its pixels say.
- **`getAnimationFrame()` and `isAnimation(name)`**: which frame of its animation a sprite shows now (0-based; -1 with no
  sprite or no animation yet), and whether it plays the animation `name`, which compares indices, not strings. Both are
  on the entity and on `SpriteRenderer` by index (`SpriteRenderer.getAnimationFrame(i)`,
  `SpriteRenderer.isAnimation(i, name)`). The frame comes from the animation clock, the same way the renderer picks it:
  a play-once animation past its end reads its last frame, one at speed 0 the frame it stopped on, a texture 0, a
  DirectionalSprite the frame of the direction it draws.
- **`setSprite(sheet, animation, frameIndex)` shows the frame on any sheet** (N-490: before, a frame of an animation
  longer than one frame was refused on sheets packed as whole frames, such as Predator's civilians, and the sprite kept
  what it showed).
  - `setSprite('civil1', 'hurt', -1)` (the last frame; `0` the first) and `setSprite('civil1_hurt_5')` (a frame by its
    atlas name) show that frame.
  - The frame reads back as `getSpritesheetName()`, `getAnimationName()` and `getAnimationFrame()`.
  - It stays on its frame whatever the animation speed, until `setSpritesheet` or `setAnimation` play an animation
    again.
  - A frame the animation does not have is refused with an error, and the sprite stays as it was.
  - `SpriteRenderer.isAnimated` is 2 for such a still. It is 0 for a texture or a one-frame animation, and 1 for a
    playing animation.
- **`SpriteRenderer.animationFrame` is gone.** Nothing had written it since animations follow a clock: read
  `getAnimationFrame()`.
- **A tween's end is an entity hook** (DX-TWEENEND). `Tween.to`'s `onComplete` option is gone: an entity hears its
  tweens end through `onTweenEnd(slot)`, or `static onTweenEnd(i, slot)` with no instance, like `onAnimationEnd`.

  | Before | Now |
  |---|---|
  | `Tween.to(i, props, ms, ease, { onComplete: 'faded' })` + `static messages = ['faded']` + `onMessage(name, from, slot) { if (name === 'faded') ... }` | `Tween.to(i, props, ms, ease)` + `onTweenEnd(slot) { ... }` on the entity (or `static onTweenEnd(i, slot)`) |
  | `TweenOptions.onComplete` | gone (`delay`, `repeat`, `yoyo` remain): options that still hold it throw at the call |
  | `Tween.toZoom(..., options: Omit<TweenOptions, 'onComplete'>)` | `options: TweenOptions`; a zoom's end calls no hook |
  | `Messages.sendId(target, id, from, a)` | gone |
  | Saves: tween section layout 2 | layout 3; a save with layout 2 loads without its tweens (warning) |

  - `Tween.to` or `Tween.toZoom` given options with an `onComplete` key throws an error at the call, before anything is
    written, instead of ignoring it: a game would wait for an end that never comes. Move the code to `onTweenEnd`; a
    zoom's end calls no hook.
  - It runs once the last cycle is over (after delay, repeats and yoyo, in scaled time), on the entity's logic worker
    before its ticks, with the slot `Tween.to` returned, already free.
  - Not after `Tween.cancel` or a despawn; once for an xy + paint pair; never for `toZoom`.
  - A type that defines only `onTweenEnd` gets the message inboxes (`logic.messageInboxNumbers` counts these records
    too).
- **One way to message anything: `send`, `sendFast` and `onMessage`** (DX-MESSAGES). The receiver's class is the
  address: `Hero.send(data, i)` sends an entity anything (structured-cloned), `Hero.sendFast(numbers, i)` sends it
  numbers with nothing made, `MyScene.send(data)` sends the scene anything, and the receiver's `onMessage(data)` runs.
  Message names, `static messages` and the sender's index are gone: a game puts what it needs in the message.

  | Before | Now |
  |---|---|
  | `this.sendTo(other, 'hit', 10)`, `GameObject.sendTo(i, other, 'hit', 10)` | `Hero.sendFast([HIT, 10], other)` (numbers, up to 256; a `Float64Array` made once and reused makes nothing), or `Hero.send({ hit: 10 }, other)` (anything); `GameObject.sendFast` / `GameObject.send` when the class is not known |
  | `scene.sendToEntity(i, 'heal', 25)` | the same calls from the scene's code: `Hero.sendFast([HEAL, 25], i)`, `Hero.send(data, i)` |
  | `onMessage(name, from, a, b, c, d)`, `static onMessage(i, name, from, a, b, c, d)` | `onMessage(data)`, `static onMessage(i, data)`: the number sent, a `Float64Array` of the numbers (sendFast; the engine reuses it, valid during the call) or the receiver's own copy (send) |
  | `static messages = ['hit', 'heal']` on the scene | gone |
  | `this.emit('died', data)`, `GameObject.emit(i, 'died', data)` + `scene.on('died', fn)`, `scene.off` | `MyScene.send({ event: 'died', ... })` (or `Scene.send(data)`) + the scene's `onMessage(data)` |
  | `this.sendMessageToScene(data)`, `GameObject.sendMessageToScene(i, data)` + `onMessageFromGameObject(data, entityIndex, className, workerName, workerIndex)` | `MyScene.send(data)` + `onMessage(data)` (put the index in `data` when the scene needs it) |
  | `this.sceneBridge`, `WEED.SceneBridge` | gone |
  | `logic.maxMessages` (messages of four numbers, 4 096) | `logic.messageInboxNumbers` (numbers, 16 384: about 5 460 messages of four numbers, 10 900 of one) |

  - The index is required: `Hero.send(data)` with none throws. In debug mode an `i` that is not a `Hero` (nor a
    subclass) throws and names its class; `GameObject.send` and `GameObject.sendFast` take any entity. In debug mode
    `MyScene.send` while another scene runs throws, naming it.
  - `sendFast` takes a number, a numeric typed array or an array of numbers, up to 256 a message. A string, an object, a
    `BigInt64Array` or 257 numbers throw, pointing to `send`.
  - `send` returns `false` for an `i` that is neither a live entity nor one being spawned, and from a thread other than
    the page, the logic workers and the custom workers (a warning, once).
  - Both arrive next frame, before the target's tick, on the logic worker that runs it, and are dropped when the target
    despawns first, as before. A `send` and a `sendFast` keep no order between them.
  - A message to an entity spawned and not set up yet waits for it (N-507): `const c = Crate.spawn(cfg);
    Crate.send(data, c.index)` from the page (or a custom worker, or a logic worker whose spawn goes to the class's
    pinned worker) returns `true` and arrives on the first frame the crate is active, before what is sent to it later;
    if it despawns first, the message is dropped. A message waits at most 60 frames of the receiving worker, then it is
    dropped with one warning; the `sendFast` messages one worker holds this way share a room as large as its inbox (past
    it, one warning and drops).
  - The scene's `onMessage` runs on the main thread as the message arrives, with its own copy, also when the page sends
    it (in a microtask; `emit` from a page instance called the listeners at once with the sender's object). A throw in
    it is caught and reported with the scene's class (a throw in a `scene.on` listener escaped).
  - In the bundle's workers `Scene` is the class that holds `send` (the page's `Scene` extends it), so `MyScene.send`
    works the same in source and in the bundle.
  - While the game is paused, `send` messages wait in the receiving worker's queue, with no cap (debug mode warns past
    10 000).
- **A spark with no tween and no spin leaves its tween columns alone** (N-479). `ParticleEmitter` no longer writes
  `scaleXFrom` ... `easeId` for a particle whose `tweenMask` is 0 and that does not spin: those columns hold meaning only
  for a tweened or spinning particle, and a game reading them for another reads what the slot's last tweened particle
  left.
- **Rings keep working past 2^31 records** (N-484). The Box2D command ring, the spawn command ring, the entity message
  inboxes, the decal stamp ring and the contact, hit and joint-break rings counted in Int32 and broke when the count
  passed 2^31 - 1 (about three days of Box2D commands in a busy scene; six of contact events). Their capacities now
  round up to a power of two: `physics.commandRingCapacity` and `physics.contactRingCapacity` given as another number
  get the next power of two (the defaults already were), and an entity inbox's room (`logic.messageInboxNumbers`) is
  rounded up the same way.
- **Characters' shadows take their ShadowCaster** (N-487). An `.lpc` or Adobe Animate character's shadow, the card of
  its layers, now honours what shapes a card, for the sun and the lamps, WebGL and WebGPU: `sun.clear()` and
  `lamps.clear()` (one kind of light without its shadow; `clear()` already worked), `opacity` (a paler shadow in both
  shadow maps) and `baseRadius` (a round base about the feet: the card stands that many px towards each light; a layer
  lying on the floor takes it by as much as it stands). `setSprite({ heightScale })` works as before.
  - What a character cannot cast now throws at the call, naming the class, instead of leaving a card that looked like it
    worked: `setHeightMap()` (no layer carries heights), `setSprite({ frame })` (the layers are the silhouette),
    `setSprite({ orient: 'fixed' })` (the card faces each light) and `setSprite({ anchorX })` or `{ anchorY }` without
    a frame (the card stands on the feet, or on its frame's `groundY`; the anchors used to do nothing). Remove the
    call, or the anchors (`baseRadius` sets how far the card stands towards each light).
  - A scene that sets nothing on its characters' `ShadowCaster` draws the same, pixel for pixel.
- **No lit line beside a sprite on a nearest atlas** (N-481). With `renderer.atlasScaleMode: 'nearest'` and
  `lighting.resolution` under 1, the floor pixel along one side of a sprite no longer takes the sprite's light. Where
  none of the four light texels round a floor pixel is the floor's, it takes the floor's light from the texels just
  beyond them; so the floor seen through small gaps in a sprite (a tree's canopy, between a person's legs) takes the
  floor's light too, not the sprite's (about 5 300 pixels of light3dCompare's night street change, by 7 levels on
  average).
- **`lighting.shadowUpdateInterval` is now `lighting.updateInterval`, and covers the whole light** (DX-LIGHTTICK). The
  old key is gone (it now warns as an unknown key): rename it. `updateInterval: N` computes the light every N frames (1,
  the default, every frame as before): the shadow maps on one frame and the light pass on the next, so each frame carries
  about half of it; the frames between show the last light moved with the camera. Lights, shadows and the shading of
  moving sprites follow at that rate (headlights trail their car by up to N - 1 frames); a zoom, a turn or a jump of the
  camera, and a resize, compute it at once. The debug UI's Light tab and `Scene.config.lighting.updateInterval` (N-508) change it while the scene runs.
- **`Scene.config`: the running scene's config, with live keys** (N-508). `Scene.config` is the running scene's resolved
  config on every thread (the page, an entity, a custom worker), and a scene's `this.config` is the same once it runs.
  `Scene.config.lighting.updateInterval = 2` (an integer from 1 to 60, a RangeError otherwise) and every `lighting.sun`
  key but `startHour` and `colors` (`Scene.config.lighting.sun.skyLight = 0.5`, the same word as `Sun.skyLight`) take
  effect from the next frame on every worker, and read their value now; so do the day cycle's two keys. `Sun` is
  unchanged. **Breaking:** any other key written while the scene runs (from `preload()` on) throws a TypeError naming it:
  before, the write changed the page's copy and no worker. Set such keys in `static config`. A scene class's
  `static config` is still its declaration; `Scene` itself no longer has an empty one.
- **Predator and the Buenos Aires demo compute the light every second frame** (N-508): `lighting.updateInterval: 2`
  by default; `?lightInterval=1` gives the old picture (every frame).
- **A game's own workers: `WEED.CustomWorker` and `static customWorkers`** (DX-CUSTOMWORKER). A class that extends
  `CustomWorker`, listed on the scene (`static customWorkers = [[HeatWorker, { fixedFps: 10 }], [RouteWorker, { count:
  2 }]]`), runs each copy in a worker of its own, off the frame chain: `create()` (awaited before the scene starts),
  `update(dtRatio, deltaTime)` at its own pace (none: it wakes only for messages), `onMessage(data)`.
  `HeatWorker.send(data, workerIndex?)` from the page, an entity or another copy; with no index, the copy with the
  fewest unfinished messages. A scene without it runs as before. New: the performance panel's custom rows, and
  `scene.workers.customWorkers`. Guide: `docs/guide/CUSTOM_WORKERS.md`.
- **A floor in relief under the lamps** (DX-FLOORNORMALS, new; on only where a floor brings maps). A tilemap whose
  `assets.tilemaps` entry has a `heightMap` (16 bits, or `{ png, maxHeight }`) or a `normalMap` beside its `png`, or a
  `worldRect` shader floor with `shader.normalFragment`, is lit by the lamps and the sun as the surface its maps say.
  The relief shows where a light texel covers 2 world px or less (zoom · `lighting.resolution` of 0.5 or more) and fades
  out by 4. Guide: "A floor in relief" in `bible_of_weed_js.md`, and `TILEMAP.md`; demo: Floor Relief
  (`demos/floorReliefScene/`, a flashlight you move with the mouse over the three kinds of floor, R to compare flat).
  - A scene without floor maps draws as before, pixel for pixel, on WebGL and WebGPU.
  - With floor maps, the G-buffer pass is on, and what is lit as the floor but stands on it (a sprite lying on it, a
    decoration's foot) writes (0, 1/255) in the face map's normal bytes instead of (0, 0): a screen pass that reads the
    face map (`gbuf`) and tests for (0, 0) to find the floor should test `r == 0` instead.
  - `TILEMAP.md`'s example named the tileset `tileset:`; the key the engine reads is `png`.
  - A `LAYER_KIND.TILING` or `LAYER_KIND.STATIC` layer in `config.layers` takes the same `normalMap` or `heightMap`
    beside its `texture` (an `assets.textures` entry), as twins of that picture (N-511). A tiling picture's relief
    repeats with it and its heights are read round its edges, so it shows no seam; a static picture's stop at its edges.
    The maps are loaded at scene load for the configured picture: after `setTiling` or `setStatic` with another texture
    the layer is lit flat. A map of another size, or the keys on another kind of layer, is an error at load; a map that
    does not load leaves the layer out with a console error. The demo's F key shows a tiling sidewalk and a plaza that
    is one picture, its M key one tilemap's relief four ways (a `normalMap`, a `heightMap`, heights the page makes from
    the tileset as a `blob:` URL, none).
- **Fixed: a `worldRect` shader layer without `shader.textures` drew black** (N-512). A shader floor is now a world
  rectangle by its `worldRect` key alone, its pictures optional, on WebGL and WebGPU; without pictures it fell into the
  full-screen path, whose vertex shader did not link with a `#version 300 es` fragment.
- **Fixed: a WGSL number's exponent read as a name** (found by DX-FLOORNORMALS). The use-before-declare check that runs
  before a WGSL look shader or compute pass is compiled read `1e-4` as the name `e`, and threw "'e' used before
  declaration" when the function declared an `e` further down. Numbers are skipped now.
- **`transform.parent` makes trees of any depth, with body-less parents and kinematic children** (DX-PARENTTREE). A
  parent may have no body (a pivot, a group, a crane's hub moved by logic) and any number of children, which may be
  parents too; physics composes each tree once a frame, parents before children, and a despawn takes the whole subtree.
  Guide: "Entities that follow others: trees" in `bible_of_weed_js.md`; demo: Parent Trees (`demos/parentTreeScene/`).
  - `this.transform.parent = p` at run time now keeps the child where it is: its `localX`, `localY` and
    `localRotation` are worked out from the two poses (they used to stay as they were, and the child jumped to them).
    Set them after the link to seat it. The spawn key `parent` still places the child by its offsets.
  - A link that would close a loop (an entity following itself, directly or through its descendants) throws an `Error`
    naming the chain; before, only the parent's body and the child's lack of one were checked.
  - A child may have a kinematic body (`isKinematic`): the engine drives it by velocity to where its parent puts it, so
    it pushes what it meets. A dynamic or static child is still refused (warned once).
  - A parent spawned in the same frame from the page (or a custom worker) can be linked to at once: the link waits for
    its setup. It was refused as "not alive" when its setup came after the child's. For this the spawn generations
    (2 bytes an entity) now exist in every scene, not only those with `onMessage`.
- **Kinematic bodies** (DX-KINEMATIC, new). The spawn key `isKinematic`, `entity.isKinematic`, `rigidBody.kinematic`,
  the column `RigidBody.kinematic` and `RigidBody.setKinematic(i, on)` make a body kinematic: moved by its velocity alone,
  it pushes dynamic bodies and is not pushed. `entity.moveKinematicTo(x, y, rotation?)` (by index
  `RigidBody.moveKinematicTo`) sets the velocity that reaches that pose by the end of the frame's steps and stops it
  there: called every tick, it drives a platform, a door or a lift along a path. `isStatic` and `isKinematic` exclude
  each other (setting one clears the other). Guide: "Kinematic bodies" in `bible_of_weed_js.md`.
  - Saves hold the new column: one made before loads with the schema-drift warning, its bodies dynamic or static as
    they were.
  - The grab tool (`grabSystem`) leaves kinematic bodies alone, as it does static ones.
- **The whole atlas's mip filter, one key** (E-595, new; nothing changes by default). `renderer.atlasMipmapFilter:
  'nearest'` reads one mip level a sprite instead of two blended (`'linear'`, trilinear), for every reader of the atlas
  and the scenery's copies of its frames; unset (`null`) it follows `renderer.atlasScaleMode`, as before. It is live:
  `Scene.config.renderer.atlasMipmapFilter = 'nearest'` from any thread restyles the atlas at the renderer's next frame.
  Predator by night: -5 % (WebGL) and -7 % (WebGPU) of the GPU's frame on a Radeon iGPU, within noise on a GTX 1650;
  a third of the pixels change at zoom 0.3, a step in sharpness while zooming. A value other than 'linear', 'nearest' or
  null throws at load.
- **The bundles are no longer in git** (N-164). `dist/` is ignored and built by `npm run make_bundle`: by the release
  (npm ships the same files), by Vercel's deploy (`vercel.json`'s build command), by the GitHub Pages workflow
  (`.github/workflows/pages.yml`) and on a developer's machine. The npm
  package and the CDN links are unchanged. A fresh clone runs the demos from `src/` (`npm run dev`); the bundle's own
  pages (`dist/index.html`, `dist/smoke.html`) and `npm run test:bundle` need `npm run make_bundle` first.
- **`heightMap: { png, gray }` is now `{ png, maxHeight }`** (the px white stands for; breaking, no alias). On a sheet's
  `heightMap`, a tilemap's, and a `LAYER_KIND.TILING` or `STATIC` layer's. The object needs a `maxHeight` above 0: one
  without it (the old `gray` key included) throws at load, naming `maxHeight`. A plain URL is unchanged (WeedJS's 16
  bits). `npm run maps` takes `--max-height <px>` instead of `--gray <px>`.

In v0.16.0:

- **A lamp's halo no longer flickers off its own post** (N-462): with pixel depth on, a halo drawn just after its lamp
  could land behind it at some frames and leave the post dark; unshaded pixels (halos, fires) now always go in front of
  what stands at their own place.
- **The atlas has mip levels by default** (E-204): `renderer.autoGenerateMipmaps` is null, which is on with a linear atlas
  and off with a nearest one (pixel art stays as it was). Zoomed out, sprites read a small copy of the atlas: Predator's
  people at a crowd of 35 000 drew in 1.73 ms instead of 3.07 on an integrated Radeon. They are read one level sharper than
  the GPU's own choice (`renderer.mipmapBias`, default -1; 0 is softer, -2 sharper). The atlas takes a third more video
  memory. `autoGenerateMipmaps: false` gives the old look.
- **A tilemap is drawn once while the camera holds** (E-400): its pages are painted into a picture the canvas's size and
  shown from it. Predator's floor: 1.15 to 0.33 ms of GPU a frame on an integrated Radeon. A moving camera draws as before;
  `cache: false` in the tilemap layer's options keeps the old way.
- **`renderer.interpolation` is gone** (E-556). It blended the entity sprites between the last two queues pre-render
  published, and only meant something with `preRender.fixedFps` under the display's rate; at the display's rate it drew the
  frame before. A scene that still sets it gets a line at load saying that it does nothing. `preRender.interpolation` (the
  physics poses) is as it was.
- **A sprite's change is never lost** (N-459). A color, scale, alpha or anchor set just as pre-render walked the
  sprite, in a frame where nothing else changed, could stay undrawn until the sprite changed again (scenes whose sprites Pixi
  packs, `preRender.packGpuSprites: 'pixi'`).
- **A GPU lost while a scene loads is handled** (N-458): the canvas stayed black without a word, or the load waited for ever.
  The scene restarts when the browser gives the context back; after 10 s without it, the fatal error says so.
- **Scenes without Y-sort draw with less CPU** (E-448): the renderer built the opaque pass's rows every frame even where
  the pass did not draw. Boids' renderer takes 0.5 ms a frame instead of 1.2 (40 000 boids), 0.8 instead of 2.0 (65 000).
- **Big meshes on WebGL no longer hold Chrome back** (E-466): their buffers were copied whole at every draw. A town of 38 000
  volume houses draws at 60 fps instead of 40 on a GTX 1650 and on an integrated Radeon; Chrome's GPU process does a fifth of
  the work.
- **Sprites out of the view are cheaper** (N-140): the cull's test is SIMD and has no branches. A scene of 60 000 sprites
  with 5 000 in view: pre-render 1.36 to 1.19 ms a frame.
- **Torn reads on ARM are gone** (N-452): a worker could read half of a camera's or a clock's write on ARM processors
  (phones, ARM laptops). x86 never did.

Before it:

- **Mouse's alias names are gone** (N-303 CR-34): `Mouse.isDown`, `isLeftButtonDown`, `isMiddleButtonDown`,
  `isRightButtonDown`, `clicked`, `isLeftButtonPressed`/`Released`, `isMiddleButtonPressed`/`Released`,
  `isRightButtonPressed`/`Released` and `isInWorld`. Use `isButton0Down` (primary), `isButton1Down` (middle),
  `isButton2Down` (right), their `Pressed`/`Released` forms, and `isPresent`.
- **Other deprecated names are gone** (N-303 CR-34): `NavGrid.loadStaticFlowfieldsFromJSON` (use
  `loadStaticFlowfields`), `LiquidFun.getParticleViews` and `getParticleGroups` (use `getViews` and `getGroups`), and
  `DECORATION_NO_PARENT`, a fixed `0xffff` that was wrong with 32-bit entity ids (use `decorationNoParent()`),
  `BODY_TYPE` (use `Box2dBodyType`), and the config key `physics.maxFixtures` (use `physics.maxFixturePoolSize`; the
  old key is now reported as retired).
- **Pixel snap rounds an axis-aligned sprite's corners** (N-302, `renderer.atlasScaleMode: 'nearest'`). It rounded each
  sprite's origin alone and kept its fractional size, so at some fractional zooms (16 px pieces at 1.2 or 1.45) tiles laid
  edge to edge showed a column of background every few pieces. Now neighbours share their edges' pixels, and a sprite is a
  pixel wider or narrower from place to place (one that moves can change by a pixel as it goes); its texels shift by a
  pixel inside it. `renderer.pixelSnapCorners: false` keeps the old snap. Turned and sheared sprites are unchanged.
- **A layer drawn in one pass takes its `blendMode`** (N-79). A sprite layer without a look, a MESH layer without a
  look and a world-rect layer used to draw with `shader.containerBlend`, normal when the config had no shader, so
  `blendMode` did nothing on them. They now draw with `blendMode`, unless the config sets `shader.containerBlend`. A MESH
  layer's look now composes with `blendMode` too. A layer that asked for `BLEND_MODES.ADD` and was tuned while it drew
  normal now draws additive: look at its alpha and tint. A game that used `shader: { containerBlend }` with no fragment
  as the workaround keeps drawing the same.
- **Despawn removes the entity's joints** (N-130), after `onDespawned`. They used to stay in the joint pool, and the
  entity spawned next into that index was born jointed to the old partner. A game that calls
  `Joint.removeAllForEntity(this.index)` in `onDespawned` keeps working; the call is no longer needed.
- **New warnings** (DX-GUARDS, `docs/guide/COMMON_MISTAKES.md`): a game that was quiet may now see `WeedJS:` lines,
  each once, naming a mistake it already had. At load, in both builds: config keys the engine does not read, a
  `tickInterval` without `staggeredUpdates`, an empty `tick()`, a skipped entity class, `lighting` with the default
  ambient and no sun, no world size under a bigger canvas. While the game runs, in the debug build only, with
  `debug: { checks: false }` to turn them off: a field that hides an accessor, a field first written after
  `onSpawned`, a plain field the spawn sets on an unpinned class with two or more logic workers (N-471), body flags or a hand-set mass that do not reach the body, particles born on the floor, emit keys that
  are ignored, unknown key names, neighbour lists cut at `spatial.maxNeighbors`. In both builds, once each, what the
  engine drops (DX-CONFIGCHECK): a full physics command ring (`physics.commandRingCapacity`), a logic worker a whole
  contact ring behind (`physics.contactRingCapacity`), more than Box2D's 10 000 contacts of a kind in one step, and a
  frame that fills `bullet.maxImpactsPerFrame`.
- **Errors that say what happened** (DX-GUARDS): an asset that does not load names its URL and the HTTP status; a
  scene file a worker cannot import, or one that imports a second copy of the engine, says so.
- **The debug bundle's workers print their warnings and errors.** Their build dropped every console call, so a
  worker's `console.warn` and `console.error` never reached the console with `@weed.js/engine/debug`; now only
  `console.log` and `console.debug` are dropped there. The production bundle is as before.
- **Body flags and hand-set masses reach the body** (N-131, N-135, N-132). Changing `collider.isTrigger` or
  `collider.enableHitEvents` on a live entity makes its body again with the new flag (it used to do nothing); a mass set
  with `rigidBody.mass` in `onSpawned` holds (the spawn used to replace it with the collider's area). Predator's money
  becomes a trigger a second after it drops, the landing page's crates float, weldBreakScene's dropper is heavy.
- **The key map reads pageup, pagedown, home and end.**
- **Sprites near the screen's edges are drawn while any part of them shows** (N-140). The cull padded the view with half
  a sprite's larger side around its position, but a sprite is drawn from its anchor, by default its foot (0.5, 1), so
  houses, trees and anything tall went missing at the bottom edge with their tops still on screen (at the sides too for
  an anchor off centre). The pad is now the sprite's reach from its anchor to its farthest corner. A few more sprites
  near the edges are queued each frame; `setAnchor` on a static (`isStatic`) sprite now re-bins it.
- **LiquidFun particles keep their own tint, texture and scale after others die** (N-142). When particles died (a
  lifespan, `destroyParticle`, leaving the world) or groups were joined, split or extracted, the survivors moved to
  other indices and were drawn with the statics of the particle that had been there: two emits of different colours
  traded colours. Each particle's statics now follow it. Needs the Box2D build of this release.
- **Full-screen passes: `LAYER_KIND.SCREEN`** (DX-POST, new). A layer of this kind is a look over the whole finished
  frame: its fragment's `uTexture` is everything drawn under it, `uScene` the frame before the first pass, and several
  chain in zIndex order over every other layer (colour grading, a vignette, a blur). A scene without one draws as before.
  A SCREEN layer without a fragment, or a layer at or over a SCREEN layer's zIndex, is an error at load. Guide:
  "Full-screen passes" in `bible_of_weed_js.md`; Sun Street grades its frame by the hour.
- **A camera that follows an entity without a body follows it** (N-143). `Camera.followEntity` on a bodiless entity
  (a networked puppet, a sprite moved by hand) centred the view on the world origin, and froze while every body
  slept. It now follows the entity's Transform.
- **An asset whose download fails on the network is tried once more** (N-144), past the HTTP cache: two tabs loading
  one large tilemap at once could fail one with `net::ERR_CACHE_WRITE_FAILURE`. HTTP errors and bad JSON still fail
  at once, with the same messages.
- **A scene with no entity types loads** (N-145). A menu scene, or one with LiquidFun or decorations alone, failed
  at load with "Cannot read properties of null (reading 'buffer')". It now keeps one entity slot nothing uses.
- **Large decorations near the screen's edges are drawn while any part of them shows** (N-141). Decorations were
  culled at their position, so a tree or a wall piece drawn from its foot went missing at the bottom edge. The particle
  worker now pads the decorations' test with the largest reach any decoration of the pool has: a scene with a few huge
  decorations keeps a few more small ones near the edges in its queue.
- **An input reaches the screen about a frame and a half sooner** (E-198). Physics now waits for the logic workers'
  frame, pre-render for physics's pose and Pixi for pre-render's queue, each of the same vsync, instead of each reading
  what the one before it published a vsync earlier: in Boids and Predator about 51 → 24 ms from an input to the frame
  drawn with it. Each wait has a budget and turns itself off for two seconds when the chain does not fit the frame.
  `physics.waitForLogic`, `preRender.waitForPose` and `renderer.waitForQueue` (all true) turn them off.
- **And about a frame sooner again** (E-219): Chrome dispatches pointer events just before the main thread's animation
  frame, and the workers woke a fraction of a millisecond earlier, so logic read each input a frame late. Each logic
  worker now waits (under a millisecond) for the main thread's frame of the same vsync: Boids 23 → 7 ms, Predator
  25 → 9 ms from an input to the frame drawn with it. `logic.waitForInput` (true) turns it off. Gamepads still reach
  logic a frame later.
- **Keyed frames on WebGPU too** (E-187): where Pixi packs the sprites (`preRender.packGpuSprites: 'pixi'`), the default
  backend now keeps each sprite's statics on the GPU and sends only the changed ones, as WebGL did (a compute pass
  writes them). A LiquidFun scene of 70 000 particles on WebGPU: the renderer worker 3.7 → 1.7 ms a frame.
- **Fixed: sprites that never changed could stay invisible** (N-148): with keyed frames (Pixi packing the sprites,
  `preRender.packGpuSprites: 'pixi'`), a scene whose sprites never changed could draw them all at scale 0, at random on
  load (more often in a browser that had loaded a page before).
- **Keyed shadows on WebGPU too** (E-220): the sun's and the lights' shadow passes over keyed sprites, which WebGL had
  (E-191), now run on WebGPU as well. Predator on WebGPU: pre-render about -12 %, the renderer about -22 %.
