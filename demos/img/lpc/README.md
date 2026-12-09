# LPC characters for the demos and the tests

47 characters in WeedJS's own `.lpc` format, made with the owner's character generator,
[characters.lpc](https://github.com/brotochola/characters.lpc), on 2026-12-08 at commit 3575840c90, and exported again
the same day at commit c599a8148b (the same characters, opened from their files: every fall now ends with the body lying
over the anchor, so `get_up` starts where the fall ends):

- `m01` to `m22` and `w01` to `w21`: random everyday men and women ("Random man", "Random woman").
- `police-man`, `police-woman`, `police-classic-man`, `police-classic-woman`: the Buenos Aires police presets.

`index.json` lists them, men and women in turn, then the police. Each file holds the character's atlas, its normal and
height maps, every action by direction (document version 3, frames that go over carry `tilt`, `get_up` from kneeling),
the body parts a blast throws (`parts.blown`) and the credits of the LPC art it uses (`credits`). The demos load them,
and the tests read `w01` (tests/helpers/lpcFixture.mjs).

Load one as a static asset (every action, unless `excludedActions` names some):

```js
static assets = {
  LpcCharacters: { m01: { url: '/demos/img/lpc/m01.lpc' } },
};
```

To make them again (a new set, the generator's current code), run the generator's dev server (`npm run dev` in
characters.lpc) and:

```bash
node scripts/lpcRandomCharacters.mjs --url http://localhost:5173/
```
