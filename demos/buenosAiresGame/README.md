# Buenos Aires: el juego

The first step of a game on the Buenos Aires demo's barrio (Parque Chas): the barrio as the demo shows it, its houses,
trees, traffic, people and light, and a player in it. Everything here is the demo's own code on WeedJS's public API; the
engine does not change.

Open it from the demo menu (Buenos Aires: el juego), or `demos/index.html?scene=buenosairesgame`.

## Controls

| Key | |
| --- | --- |
| WASD | walk; in a car (or the arrows), throttle, reverse and steer, as in Car Scene |
| Shift | run (2.2 times the walk) |
| Left button | shoot where the pointer is (aim at the body: the shot goes to the floor under it) |
| E | get in the nearest car (any: driving, parked, a police car); E again gets out by the driver's door |
| Space | the hand brake |
| Wheel | zoom |
| J, N, H | the demo's: jump the hour, the night's light, its panel |

URL parameters: the demo's (`hour`, `people`, `resolution`, `backend=webgpu`, `focus=x,y`: where the player starts), and
`zoom` (2.5) and `decalResolution` (0.5).

## What it does

- A person shot once dies at once: its body (the last frame of LPC's `hurt`) and its blood are stamped into the floor's
  decals and the entity goes back to the pool. No sprite or collider is left (as in Predators).
- E takes a car: a car of the barrio (`AutoIA`, `AutoEstacionado`) is despawned, with its lights and beacon, and an
  `AutoJugador` of the same model spawned at its pose and speed. A car the player left stays where it stopped, and E
  takes it again. No animation between walking and driving yet.
- The car drives as Car Scene's (its forces and controls, its px numbers over 1.5 for the barrio's smaller cars) and its
  camera zooms out with speed to half the zoom on foot, as Car Scene's does. A person it hits at 120 px/s (about
  32 km/h) or faster dies as a shot one does, its blood thrown the way the car goes; slower, it is pushed.
- What a shot hits throws its own bits back toward the shooter: a house plaster, now and then brick, and dust; a car
  sparks, glass and a flash; a tree wood chips and leaves; a traffic light sparks; the rest grey bits. A death throws
  blood drops of every size, left as stains on the floor.
- Shift+S reaches the scene although the engine's debug panel takes Shift+S for itself (the scene listens to the window).
- The barrio's cars brake for the player as for anyone in their lane (it carries `PersonaState`).

## Files

- `buenosAiresGameScene.js`: the scene, a `BuenosAiresScene` with its pools, the player, bullets, particles and decals.
- `jugador.js`: the player on foot (`Jugador`) and at the wheel (`AutoJugador`), getting in and out (`nearestCar`, `takeCar`).
- `civil.js`: the barrio's people (`Persona`), killed by a bullet or a car (`killCivil`).
- `targets.js`: the barrio's houses, trees, props, traffic lights, fountains and cars, each with the `onGotShot` that
  throws its bits. The base demo spawns its barrio through `BuenosAiresScene.townClasses`, which this scene swaps.
- `effects.js`: the shot, its flash, the blood, the bits each thing throws.

Known limit of this step: the decals cover the whole barrio from the start (about 160 MB at `decalResolution` 0.5).

Test: `demos/tests/buenosAiresGame.test.js` (`npm run test:demos`).
