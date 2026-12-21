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
| Left button | shoot or throw where the pointer is (aim at the body: the shot goes to the floor under it) |
| 1 to 8 | the weapon: pistol, AK-47, M16, shotgun, bazooka, grenade, molotov, flamethrower (those bought this life; with no bullets, the fists) |
| 0 | the fists (a jab and a cross: three punches kill) |
| Z / X | the allies: close by and attacking nobody / free |
| E | get in the nearest car (any: driving, parked, a police car); E again gets out by the driver's door |
| Space | the hand brake |
| Wheel | zoom |
| J, N, H | the demo's: jump the hour, the night's light, its panel |

URL parameters: `gente` and `autos` (the crowd round the camera), the demo's (`hour`, `people`, `resolution`, `backend=webgpu`, `focus=x,y`: where the player starts), and
`zoom` (2; the wheel goes from 0.5 to 2) and `decalResolution` (0.5).

## What it does

- The barrio's people are .lpc characters (`?lpcPeople=12` of demos/img/lpc's 43), walking as the demo's
  (the demo's errands, rewritten by index). One shot kills: it plays a death (shot in the gut, knocked back, spun; a car or a blast makes it
  fall), and on the death's last frame its body, lying, is stamped into the floor's decals (laid out from the
  character's own loose parts, `parts.blown`) and the entity goes back to the pool. No sprite or collider is left
  (as in Predators). A death throws 100 to 500 drops of blood, 0.2 to 2 px each.
- The player's poses are a small state machine (`animacion.js`): with a gun it stands, walks, runs, aims and shoots
  with that gun's actions; with empty hands it throws.
- E takes a car: a car of the barrio (`AutoIA`, `AutoEstacionado`) is despawned, with its lights and beacon, and an
  `AutoJugador` of the same model spawned at its pose and speed. A car the player left stays where it stopped, and E
  takes it again. No animation between walking and driving yet.
- The car drives as Car Scene's (its forces and controls, its px numbers over 1.5 for the barrio's smaller cars) and its
  camera zooms out with speed to half the zoom on foot, as Car Scene's does. A person it hits at 120 px/s (about
  32 km/h) or faster dies as a shot one does, its blood thrown the way the car goes; slower, it is pushed.
- What a shot hits throws its own bits back toward the shooter: a house plaster, now and then brick, and dust; a car
  sparks, glass and a flash; a tree wood chips and leaves; a traffic light sparks; the rest grey bits. A death throws
  blood drops of every size, left as stains on the floor.
- The player is an .lpc character (demos/img/lpc, `?personaje=m01` by default) that walks, runs, aims and shoots with
  each gun's own actions. Before aiming it raises the gun (`{gun}_raise`, no shot until it ends) and after it lowers
  it (`{gun}_lower`); the bazooka has its own actions. A grenade or molotov plays `throw` and leaves the hand at that
  action's `release` event (with a 600 ms fallback).
- The bazooka's rocket (`Cohete`) flies straight and blows up on the first thing it touches. A grenade bounces, rolls
  and blows up after 2.2 s; the flamethrower (key 8, held as the shotgun) sends a jet of fire 120 px that sets whoever it
  reaches alight, hurts cars and now and then leaves a fire on the floor; a molotov breaks on the floor into a fire (`Fuego`) that burns 7 s and sets whoever
  stands in it alight. Both are `Arrojable`s: the same flight on `Transform.z`, a different `onFloor`. A blast is Big Blast's
  (1 000 particles), a flash and `Box2d.explode`, and the people near it die. The nearest (within 1.3 fireball radii)
  are torn apart as in LPC Blast (`lpcBlastScene/gore.js`'s `burstIntoGibs`, at the person's size): their parts, guts
  and blood fly away from the blast and stay on the floor as stains.
- Cars get hurt (`danos.js`, `vidaAuto.js`): 90 bullets (every hurt divided by `CAR_TOUGHNESS` 1.5), crashes past 150 px/s by how fast, blasts by how near. Under half their
  health they smoke, under a quarter they catch fire and burn down on their own (3.5 % a second) and at 0 they blow up
  and a burnt wreck (`AutoQuemado`, the pack's `quemado_*`) takes their place: a body a blast can push and turn.
  Moving, a car leaves dust and exhaust behind it. Every blast hurts by distance and pushes (`Box2d.explode`), so
  cars set each other off.
- A car that crashes into anything but a person throws sparks where it touched (`effects.js`'s `crashSparks`): from
  40 px/s, a spark more every 5 px/s (120 at most), thrown faster the harder the crash, and a flash from 160 px/s.
- The people behave (`civil.js`'s `CivilFSM`, run from `Civil`'s static `tickAll`, no instance tick, every 30 frames:
  each tick sets the velocity to keep and the push that holds it against the damping until the next). Each is born
  with its courage (most are not brave), top speed (60 to 120 px/s), strength, stamina (3 to 12 s of running) and
  whether it glances back as it runs; and it feels fear, rage and health. Violence scares the people round it
  (`scare()`: a shot 380 px, a police shot 300, a death 220, a blast 900), less the braver; the brave get angry at the
  player instead. States: PASEAR (the errands), MIRAR (stops and looks toward what happened), HUIR (runs away, fanning
  out, as fast as its breath lets it, then jogs; some glance back at the threat, `run_look_*`), PELEAR (runs at the
  player on foot and punches, by its strength). Fear and rage fade with time. Running away, a person follows the
  sidewalks' flowfields (`WALK_FIELDS`: the one that leads most away from the threat), round the houses. Each is also
  born with what it does when terrified (`STYLE`, by its courage and speed): it runs; or, near the threat, gives up
  (RENDIRSE: `hands_up`, or `kneel_hands_up` the most timid); or crouches and covers its head (AGACHARSE, `cower`); or
  runs behind a stopped car, on its far side from the threat, and crouches there (REFUGIARSE). Once the fear eases
  they get up and run.
- A blast throws the people past the torn apart through the air (`vuelos.js`, LPC Blast's flight): the body slides
  along the push while it flies on its `Transform.z` (gravity 960 px/s², up at 0.94 × the kick), plays `blast_launch`
  and `blast_fly`, bleeds a streak, and lands dead (`blast_land`, a splash), stamped on its last frame. A `Vuelo` (one
  entity a flight) flies it every frame: the people tick only every 30. A dying body on the floor slides to a stop on its
  damping alone, with no push of its own (held for 30 frames, a push sent it back and forth).
- The dead leave money (`plata.js`, Predator's bill): a civilian now and then ($5 to $60), an officer always ($40 to
  $120). Walking or driving over it picks it up; it fades after a minute. The HUD shows the money. Dying loses everything
  else (the weapons, the bullets, the allies), and the shop opens (below).
- People catch fire (`quemados.js`): in a molotov's fire, or out past a blast's dead (to 3.3 fireball radii, one in
  two). A fire (`Llamas`, one entity each, every frame) rides on the person: flames, smoke, a light and black soot that
  falls and stays on the floor. It runs about in a panic (`panic_run`), turning now and then and from walls, darker the
  longer it burns, scaring those round it, and after 3 to 6.5 s falls dead (no blood) and is stamped dark.
- The officers run the police's own machine (`PoliciaFSM`: PERSEGUIR, DISPARAR, IRSE) from `Policia`'s `tickAll`,
  every frame. They shoot only along a clear line to the player (`Ray.hasLineOfSight`: no car, house, tree or other
  officer in between); without one they go round the side to find one, changing sides every 1.6 s.
- The police (`policia.js`, `busqueda.js`). The stars (0 to 6, facu's rules, `STAR_RULES`): 1 for the first crime (a
  civilian killed, a car blown up), 2 after 3 more, and there they stay until an officer dies: 3; 10 officers 4, 40 5,
  90 6 (a patrol car blown up counts as an officer). Shots alone raise nothing. The police come in groups from out of
  view: the first 5 s after the player is wanted, each of officers on foot (2, 4, 6, 8, 10, 12 by stars) and patrol
  cars (0, 1, 1, 2, 3, 4, two officers each); once a group is all down or gone, the next comes 12 s later at 1 star,
  down to 6 s at 6. The barrio's own police cars are town cars in the game: the only ones are the chase's, and their
  light bar (`BalizaJuego`) does not turn: red to the left, blue to the right, blinking in turn while the player is
  wanted, dark otherwise. An officer (`Policia`, an .lpc police character and a
  `Civil`: it dies, bleeds and bursts as anyone) runs to the player round the houses (the navigation grid, the houses
  blocking its cells), stops 190 px away and shoots its pistol. A patrol car (`Patrullero`) drives at the player with the
  player's handling, backs up when stuck, and near the player stops and lets out two officers; then it is a parked
  police car (E takes it). No officer seeing the player (near, with a clear line) for 9 s costs a star. At 0 stars they walk away and go home out
  of view. They never kill a civilian or an officer: they hold fire while one stands in the line of the shot (its scatter
  and a miss's flight past the target included), their bullets pass the town by, and their rockets' blasts spare it.
- The player has health: a police bullet takes 6 % of it, a blast by how near. At 0 it dies, and 3.5 s later its body
  stays on the floor and it starts over where it started, healthy and wanted by nobody. In a car the car takes the
  bullets (and the player jumps out before it blows up).
- The game's state (heat, stars, health, kills, which entity the player is) is in `PartidaState`, on one entity (the
  police station, `Comisaria`) that every thread finds once. The HUD (`hud.js`, up on the left) reads it there: the
  stars, the health, the car's health at the wheel, the weapon and the kills; "Te mataron" while the player lies dead.
- Only what the player does counts: a car the player shot or rammed blows up as the player's doing, one the police
  shot or that ran into the player on foot does not (`DanoState.byPlayer`), and so do its blast's dead.
- The crowd follows the camera (`poblacion.js`, one entity, every 30 frames). People: 200 in view at zoom 1 or closer
  (`?gente=`), as dense farther out (four times as many zoomed out to half), and as dense in a ring 320 px round the
  view, where new ones come in on a sidewalk; those 900 px out of view are gone. Until the crowd is full the first time
  they come into the view too. Driving cars and wrecks farther than 2 000 px from the view's middle are gone, and new
  cars (on a lane, facing its way) come in between the view's edge and 2 000 px, as many as the first look found
  (about 20 in Parque Chas; `?autos=`). The rest of the barrio's 2 000 people never tick.
- Places and missions (`misiones.js`, one entity, `Central`). The garage (an orange light on a street some blocks from
  home): stop a car in it and for $150 it is mended and repainted, and if no officer sees the player then, the stars go
  to 0. Home is the hospital: the player comes back there after dying. One mission is on offer at a time, a yellow light
  on a sidewalk near the player; reaching it starts it: LLEVAR (take the package to the other light, $300), ROBAR (get
  in the marked parked car and drive it to the garage, not too broken, $500), ESCAPAR (three stars at once: lose them,
  $400), AJUSTE (kill the marked man, with three bodyguards that fight, $600). Each has a time; the HUD shows it up in
  the middle, with the way and the distance, and a notice when it is won or lost.
- The minimap (`minimapa.js`, down on the left): the barrio round the player, drawn once from the navigation grid (a
  pixel a 32 px cell: houses dark, streets light), the police near (flashing), home (H), the garage (T) and the
  mission (M, its goal, its target), held at the edge when far.
- Roadblocks: from 4 stars, with the player driving faster than 150 px/s, a patrol car parked across a street 700 to
  1 100 px ahead (out of view), its two officers out, every 6 s.
- Shift+S reaches the scene although the engine's debug panel takes Shift+S for itself (the scene listens to the window).
- The barrio's cars brake for the player as for anyone in their lane (it carries `PersonaState`).

## Files

- `buenosAiresGameScene.js`: the scene, a `BuenosAiresScene` with its pools, the player, bullets, particles and decals.
- `jugador.js`: the player on foot (`Jugador`) and at the wheel (`AutoJugador`), getting in and out (`nearestCar`, `takeCar`).
- `civil.js`: the barrio's people as .lpc characters (`Civil`), their deaths (`killCivil`) and lying bodies.
- `animacion.js`: the poses with each weapon (`AnimFsm`).
- `targets.js`: the barrio's houses, trees, props, traffic lights, fountains and cars, each with the `onGotShot` that
  throws its bits. The base demo spawns its barrio through `BuenosAiresScene.townClasses`, which this scene swaps.
- `effects.js`: the shot, its flash, the blood, the bits each thing throws.
- `armas.js`: the weapons (`WEAPONS`), `fire`, and the bazooka's rocket (`Cohete`).
- `arrojables.js`: what is thrown (`Arrojable`, `Granada`, `Molotov`) and the molotov's fire (`Fuego`).
- `danos.js` and `vidaAuto.js`: the cars' health, smoke, fire, blast and wreck.
- `explosion.js`: a blast (Big Blast's particles, a flash, Box2D's push, the dead).
- `busqueda.js`: the game's state (`PartidaState`): heat and stars, the player's health, who the player is.
- `hud.js`: the HUD.
- `poblacion.js`: the crowd round the camera (`Poblacion`).
- `quemados.js`: people on fire (`ignite`, `Llamas`).
- `vuelos.js`: people thrown through the air by a blast (`throwCivil`, `Vuelo`).
- `plata.js`: the money the dead leave (`Plata`, `dropMoney`).
- `misiones.js`: the garage and the missions (`Central`, `Marcador`).
- `minimapa.js`: the minimap (main thread).
- `policia.js`: the station that runs the police (`Comisaria`), the officers (`Policia`) and the patrol cars (`Patrullero`).

Known limit of this step: the decals cover the whole barrio from the start (about 160 MB at `decalResolution` 0.5).

Test: `demos/tests/buenosAiresGame.test.js` (`npm run test:demos`).

## Who is who, enemies and friends (marcas.js)

A dot over each head, a WeedJS decoration (the lamps' halo frame, added after the light: no shade or night darkens it):
red for the enemies (every officer, and a civilian while it fights the player), green for the allies. No civilian is
armed (`ARMED_SHARE` 0). The police carry pistols, rifles and shotguns by stars (no bazooka, flamethrower nor molotov)
and from 4 stars throw grenades now and then (their blasts spare the town). When allies stand between an officer and
the player, the officer shoots the ally in its way.

An ally that sees a civilian fighting the player runs at it (three at most to each) and hits it up close: the butt of
an AK-47, M16 or shotgun, else its fists (`DEFENDER`), in either mode. Dying, the player comes back with no stars.

## The shop and the allies (tienda.js, aliados.js)

A roguelite: each life starts bare-handed, and dying keeps only the money. After the death the shop opens (HTML over
the game): a weapon comes with one pack of bullets, bullets are sold a pack at a time, a grenade or a bottle is one.
Allies are hired by weapon (pistol, AK-47, M16, shotgun, bazooka, or bare-handed), up to 999, and their bullets bought a
pack per ally (an armed ally costs $60 and half its gun's and pack's prices). "Volver a la calle" lets the player out at
home with the squad round them. Allies still standing when the player dies stay in the squad for the next life
(`keepSquad`; the shop says how many). M gives a million pesos (a debug key, to try the shop).

The HUD shows the weapon in hand down on the right: its picture (the LPC characters' own gun pieces, `demos/img/armas`),
its bullets left, and the allies up with their mode.

An ally (Aliado, a person with its own AliadoFSM) gives the player their space: nearer than 2 m it steps away,
from 2 to 20 m it stays put, past 20 m it comes back (along the flowfield to the player that the police use) to its own
room, 4 to 10 m. It runs at 150 px/s (the player at 242). Free (X), it goes off for money
on the floor first (the player's at once), then an officer, then a civilian, shooting from its weapon's reach along a
clear line with neither the player nor a fellow in the line of the shot (round the side when blocked) or punching when out of bullets. The farther from the player, the likelier it
goes back; past 560 px it surely does. Close (Z), it follows and attacks nobody. Its kills and blasts are the player's
(the stars); the player's and the squad's bullets and blasts do not hurt it, four of anyone else's bullets kill it, and its own
bullets and rockets spare the player.
