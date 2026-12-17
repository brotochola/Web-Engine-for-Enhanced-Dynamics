# LPC characters for the demos and the tests

47 characters in WeedJS's own `.lpc` format, made with the owner's character generator,
[characters.lpc](https://github.com/brotochola/characters.lpc), on 2026-12-08 at commit 3575840c90, and exported again
at commit c599a8148b (every fall ends with the body lying over the anchor, so `get_up` starts where the fall ends) and on
2026-12-09 at commit a0c072acfe (document version 4: every frame of every action rests on its action's anchor; the
frames LPC and the generators drew off the floor, a run's stride, a jump, a climb, the blast's flight, came down onto it)
and at commit 874e7faa21 (a frame gone over or turned 45 degrees or more says `"shadow": { "view": "fromCamera" }`: it
casts as drawn, not as the light's side; nothing else changed, byte for byte), and on 2026-12-14 from the branch
`claude/lpc-apuntar-bazooka-lanzar` ([PR 1](https://github.com/brotochola/characters.lpc/pull/1), commit ac652f053): every gun raised to
the aim and lowered (`<gun>_raise`, event `ready`; `<gun>_lower`, event `lowered`), the bazooka (`bazooka_walk`, `_run`,
`_aim`, `_aim_walk`, `_aim_back`, `_shoot` with `fire` and the points `muzzle` and `backblast`, `_raise`,
`_lower`) and `throw` (LPC frames only; every frame gives the point `hand`, the throw fires `release`: the game spawns
the object there).
The same characters each time, opened from their files:

- `m01` to `m22` and `w01` to `w21`: random everyday men and women ("Random man", "Random woman").
- `police-man`, `police-woman`, `police-classic-man`, `police-classic-woman`: the Buenos Aires police presets.

`index.json` lists them, men and women in turn, then the police. Each file holds the character's atlas, its normal and
height maps, every action by direction (document version 4: each frame on its action's anchor, frames that go over carry `tilt`, a
pose turned in the screen's plane its `turn`, both past 45 degrees `shadow.view`; `get_up` from kneeling),
the body parts a blast throws (`parts.blown`) and the credits of the LPC art it uses (`credits`). The demos load them,
and the tests read `w01` (tests/helpers/lpcFixture.mjs).

Load one as a static asset (every action, unless `excludedActions` names some):

```js
static assets = {
  LpcCharacters: { m01: { url: '/demos/img/lpc/m01.lpc' } },
};
```

To export the same characters again with the generator's current code (after it gains actions), from a characters.lpc
checkout with `npm ci` done:

```bash
npm run lpc -- reexport --in <weedjs>/demos/img/lpc --out <weedjs>/demos/img/lpc --jobs 4
```

It keeps the characters, the file names and `index.json` (about 2 minutes for the 47). Then list the new actions in
`fileActions.js`. To make a new random set instead, `npm run lpc -- random --men 22 --women 21 --police --out <dir>`
in characters.lpc, or, with the generator's dev server running (`npm run dev` there):

```bash
node scripts/lpcRandomCharacters.mjs --url http://localhost:5173/
```

## The Buenos Aires game's characters (2026-12-17)

Made for `demos/buenosAiresGame` with the generator at master (af1f5d16ab) from hashes, not listed in `index.json`:

- `c01` to `c30`: everyday people, men and women in turn, the generator's random ones (seed 20261217) wearing no red,
  orange or pink (red is the player's side).
- `player-red`, `red01` to `red08`: the player and the allies, random ones in a red shirt (T-shirt, polo, long or short
  sleeves).
- `riot-man`, `riot-woman`: the riot police: the police presets' body and hair, black long sleeves, trousers and boots,
  iron plate armour and the Xeon helmet.

Each file's `character.json` holds its hash. The script that made them (a Vite dev server and headless Chromium calling the
app's `?lpc-cli` hooks, as `npm run lpc` does) is kept in the project's files, `personajes/make-buenos-aires-characters.ts`.
