# Cops & Crops

A survivors game on a farm in the pampas. The police come across the fields, more and more of them, up to 10 000 at once,
and they never stop. Your weapons fire by themselves; what the dead leave makes you stronger. There are no bosses.

`npm run dev`, then `/demos/?scene=SurvivorsScene`.

| | |
|---|---|
| Move | WASD or the arrows; by touch, drag anywhere |
| Aim the gun in hand, the laser and the flamethrower | the mouse; by touch they aim by themselves |
| The next gun in hand | Q |
| A special weapon | 1 to 6 choose it, a click fires it where the pointer is; by touch, tap it |
| Zoom | the wheel |
| Pick a card | click it, or 1, 2, 3; R rerolls them for money |
| Pause | Esc or P |

A run starts with one weapon and has room for six, and for six upgrades. Each has 8 levels (upgrades 5 or fewer), and a weapon
at its last level evolves once you have the upgrade it goes with: the pause screen says which. The day lasts six minutes: the
lamps come on at dusk, more cops come by night, and a mist lies on the fields before the sun is up. The nights are dark: you
carry a torch, some of them do too, and fires, blasts and lasers light what is round them.

The money the dead drop buys the special weapons: a click that finds one empty buys a load of it first, and each load of the
same one costs a little more.

The crops take what happens in them: feet leave a path, beams mow them, blasts flatten them and fire spreads through them.
What stands in front of you goes see-through; the cops in the corn stay hidden.

## The page's parameters

`?cops=10000` the most cops at once · `?minute=12` start there, with the levels a run has by then · `?hour=21` · `?day=6`
minutes a day · `?god=1` · `?bot=1` it plays by itself · `?speed=0.2` · `?grass=60000` · `?mist=26000` · `?zoom=2` ·
`?shadows=0` · `?backend=webgpu`. They are read in `params.js`.

## Where things are

| File | |
|---|---|
| `catalog.js` | the weapons and upgrades as data, and the rules of a level up |
| `waves.js` | how many cops, which and how tough, by the minute |
| `arsenal.js` | how each weapon attacks; `shots.js` what it leaves in the world (rockets, bolas, mines, fire) |
| `specials.js` | the weapons one buys: minigun, napalm, sentry gun, air strike, death ray, the big one |
| `torches.js` | the torches of the night |
| `effects.js` | the lasers (particles along a line, as Destructible Terrain's), blood, fire, blasts |
| `cops.js` | the police: one `tickAll` over the columns; `director.js` brings them, `ring.js` says from where |
| `hero.js`, `crew.js`, `bot.js` | you, your friends, and who plays when you do not |
| `crops.js`, `farm.js`, `treeKinds.js` | the fields, and everything else that stands there |
| `pickups.js`, `run.js` | what the dead leave; the run's numbers, in shared memory |
| `hud.js`, `survivorsScene.js` | the page's side: numbers, screens, the scene |

The rules in `catalog.js`, `waves.js` and `farm.js`'s layout touch no engine: `demos/tests/survivorsScene.test.js` runs them.

## Art and sound

The characters, the barn and its furniture, the loose objects, the trees, the mist and the gore are other demos' (see the
credits in `demos/img/objetos/credits` and in the `.lpc` files). `img/` holds what was drawn for this one (the corn, the
bale, the ploughed earth, the icons, the knife, the bolas, the mine, the sentry gun; the title's
picture was made with Gemini) and `sounds/` what was synthesized for it.
