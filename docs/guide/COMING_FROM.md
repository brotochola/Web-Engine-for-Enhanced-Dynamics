# Coming from Unity, Godot or Phaser

WeedJS uses ideas you already know (entities, components, scenes, physics callbacks), but it runs your game on several threads at once. That one difference explains most of what looks unfamiliar. This page shows where your code runs, then maps the names you know to the WeedJS ones. To start a game, copy the files of [START.md](./START.md). For a first game, see [FIRST_GAME.md](./FIRST_GAME.md).

## Where your code runs

| Thread | What runs there | Your code |
| --- | --- | --- |
| Main thread (the page) | The `Scene` class, the DOM, input listeners | `preload`, `create`, `createNewGame`, `update`, the scene's `onMessage(data)`, the HTML HUD |
| Logic workers (1…N) | Every entity's `tick` and callbacks | your `GameObject` subclasses |
| Physics worker | Box2D (WebAssembly) | none; you push bodies with forces and impulses |
| Spatial, misc, pre-render, render workers | Neighbors, bullets, sprite queues, drawing | none |

What follows from that:

- **State lives in components, not in plain fields.** Each logic worker has its own copy of every `GameObject`, and so does the page. An entity's code does not always run on the same one: with two or more logic workers its `tick` moves between workers as entities come and go, and its collision callbacks and messages can run on another. So `this.hp = 3` written in `tick` can be missing in `onCollisionEnter` or in a later `tick`, and a save does not keep it. Declare the data on a component (`static ARRAY_SCHEMA = { hp: Float32Array }`) and use `this.health.hp`, or `Health.hp[index]` for another entity: that memory is shared by every thread, and saves keep it. Plain fields are per-thread scratch: caches and temp buffers that can be rebuilt.
- **On the page, entities are frozen.** Scene code gets real entities (`Enemy.spawn`, `GameObject.get(i)`), and writes through them work (`enemy.x = 5`, `enemy.health.hp = 2`, `enemy.setTint(…)`). A plain field (`enemy.hp = 2`) throws: no `tick` would ever read it.
- **Entities are referred to by index.** Collision callbacks and messages give you a number. Ask about it with `GameObject.is(other, Enemy)` and `GameObject.hasComponent(other, Shield)`, and read its data from component arrays (`Transform.x[other]`). An index is reused once its entity despawns, so do not keep one across frames as if it were the same entity.
- **Entities cannot touch the page.** Send it a message: `MyScene.send({ event: 'died' })` runs the scene's `onMessage(data)` on the page.
- **The workers load your scene file too.** It reads the engine from the global `WEED` (`const { Scene, GameObject } = WEED;`) instead of importing it. Put page-only code (the DOM, starting the engine) in the page or in scene methods, not at the top of the file.
- **Pools are fixed.** `static entities = [[Enemy, 500]]` reserves 500 enemies up front, and spawning takes one from the pool. Spawning into a full pool returns `null`, and warns once.

## The same things, by name

| You want | Unity | Godot | Phaser | WeedJS |
| --- | --- | --- | --- | --- |
| A game object | `GameObject` + `MonoBehaviour` | `Node2D` script | `Sprite` / custom class | `class Enemy extends GameObject` with `static components = […]` |
| A prefab | Prefab | `PackedScene` | a config object | the class itself, plus a spawn config |
| Create one | `Instantiate` | `instance()` + `add_child` | `this.add.sprite` | `const e = Enemy.spawn({ x, y })`, the same call in the scene and in entities |
| Destroy it | `Destroy` | `queue_free` | `destroy()` | `this.despawn()`; another one: `Enemy.despawn(e)` or `Enemy.despawn(index)` |
| Per-object data | fields, `[SerializeField]` | `@export var` | properties | component fields: `static ARRAY_SCHEMA = { hp: Float32Array }`, then `this.health.hp` |
| Get a component | `GetComponent<T>()` | `get_node` | — | `this.rigidBody`, `this.health` (camelCase class name) |
| Does it have one? | `TryGetComponent` | `has_node` | — | `this.hasComponent(Shield)`, `GameObject.hasComponent(other, Shield)` |
| What is that object? | `CompareTag`, `is` | `is_in_group`, `is` | `instanceof` | `this.is(Coin)`, `GameObject.is(other, Coin)` (subclasses count) |
| Setup | `Awake` / `Start` | `_ready` | `create` | `onSpawned(spawnConfig)`, on every spawn from the pool |
| Every frame | `Update` | `_process` | `update` | `tick(dtRatio, deltaTime)` |
| Physics step | `FixedUpdate` | `_physics_process` | — | Box2D steps on its own thread. A force applied in `tick` holds until the next `tick` |
| Collision | `OnCollisionEnter2D` | `body_entered` | collide callback | `onCollisionEnter(otherIndex)`; the class lists `CollisionListener` |
| Trigger / sensor | `OnTriggerEnter2D` | `Area2D.body_entered` | overlap | `Collider.isTrigger = 1`, then the same `onCollisionEnter` |
| Collision layers | layers + matrix | layers / masks | categories | `collisionLayer`, `collisionMask`, `collisionGroupIndex` |
| Push a body | `AddForce(…, ForceMode.X)` | `apply_central_force` / `apply_impulse` | `applyForce` | `addAcceleration`, `applyForce`, `addVelocity`, `applyImpulse` ([PHYSICS.md](./PHYSICS.md#moving-bodies)) |
| Set velocity | `rb.velocity =` | `linear_velocity =` | `setVelocity` | `this.setVelocity(vx, vy)` |
| Raycast | `Physics2D.Raycast` | `RayCast2D` / `intersect_ray` | — | `Box2d.castRayClosest` (bodies), `Ray.cast` / `Ray.castWithInfo` (spatial grid) |
| Area query | `OverlapCircle` | `intersect_shape` | `overlapCirc` | `Grid.overlapCircle`, `Grid.queryAABB` (no wait), `Box2d.overlapCircle`, `Box2d.queryAABB` |
| Neighbors | — | — | — | `this.neighborCount`, `this.getNeighbor(i)` (precomputed by the spatial workers) |
| Messages between objects | `SendMessage`, events | signals | events | `Enemy.send(data, other)` (anything, copied) or `Enemy.sendFast(numbers, other)` (numbers, nothing made) → `onMessage(data)` on the entity |
| Tell the UI | events | signals | events | `MyScene.send(data)` → the scene's `onMessage(data)`, on the page |
| Delays and timers | coroutines, `Invoke` | `Timer`, `await` | `time.delayedCall` | `Tween.to(…, { delay })` and the entity's `onTweenEnd(slot)`, or a counter in a component field |
| Tweens | DOTween | `Tween` | `this.tweens.add` | `Tween.to(index, props, ms, ease, { delay, repeat, yoyo })` → `onTweenEnd(slot)` on the entity |
| Sprite animation | Animator | `AnimationPlayer` | `anims.play` | `setSpritesheet('hero')`, `setAnimation('run', loop)`, `setAnimationSpeed(0.25)`, `onAnimationEnd(name)` |
| Flip | `flipX` | `flip_h` | `setFlipX` | `this.flipX = true`, `this.setFlip(x, y)` |
| Size | `transform.localScale` | `scale` | `setDisplaySize` | `this.setDisplaySize(w, h)`, `this.setScale(sx, sy)`; `this.collider.fitToSprite()` |
| Load a level | `SceneManager.LoadScene` | `change_scene_to` | `this.scene.start(key, data)` | `game.loadScene(url, { data })`; the scene gets `create(data)` |
| Keep data across levels | `DontDestroyOnLoad` | autoload | registry | `loadScene(url, { data })`, or plain JS module state on the main thread |
| Save the game | your serializer | `ConfigFile` | `localStorage` | `static serializable = true` + `scene.saveGame(slot)`; scene state in `onSaveGame()` ([SAVE_GAME.md](./SAVE_GAME.md)) |
| Slow motion / pause | `Time.timeScale` | `Engine.time_scale` | `timeScale` | `Time.scale = 0.25`; `game.pause()` freezes everything |
| Input | `Input.GetKey` | `Input.is_key_pressed` | `keyboard` | `Keyboard.isDown('w')`, `Keyboard.isPressed`, `Mouse`, `Gamepad` (work in every worker) |
| Camera | Cinemachine | `Camera2D` | `cameras.main` | `Camera.follow` / `followEntity`, `setDeadzone`, `shake`, `setZoom` |
| UI / text | Canvas, TMP | `Control`, `Label` | `add.text` | HTML elements over the canvas |
| Log | `Debug.Log` | `print` | `console.log` | `console.log`: it works in workers too |
| Errors | Console | Debugger | console | The worker keeps running. The error is printed once with the entity's class, index and the hook that threw. Debug builds list errors in a corner panel |

## Things that surprise people

- **Tag components gate callbacks.** `onCollisionEnter` runs only for classes that list `CollisionListener` (`onScreenEnter` needs `CameraInOutListener`, `onJointBreak` needs `JointBreakListener`). The scene warns at load when a hook has no tag.
- **An empty `tick() {}` still counts.** The logic worker visits every entity of the type each frame. Leave `tick` out of entities that do nothing per frame.
- **A spawn from the scene is live next frame.** `Enemy.spawn(…)` returns the Enemy at once, but a logic worker sets it up (`onSpawned`) on its next frame and overwrites what you wrote to it before. Pass the setup in the config, which `onSpawned(config)` receives: `Enemy.spawn({ x, y, hp: 3 })`. The same holds for a class pinned to another logic worker.
- **Animation speed is frames per 1/60 s.** A spawn plays at `0.2` (12 fps); `setAnimationSpeed(fps / 60)` changes it, and `0` holds the current frame.
- **Animations follow the clock, drawn or not.** A frame is the time since the animation started at its speed, so an off-screen one-shot still ends, and `onAnimationEnd` comes on time.
- **Forces hold until the next `tick`.** `addAcceleration` and `applyForce` are for pushes that last; a jump or a hit is `addVelocity` or `applyImpulse`, applied once.
- **Units are pixels and seconds.** Velocity is px/s, acceleration px/s². Mass comes from the collider area unless you set `this.rigidBody.mass`.
- **The page needs two headers** for `SharedArrayBuffer`. `npm run dev` sends them; for hosting see [DEPLOY.md](./DEPLOY.md).
