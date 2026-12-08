# LPC people for the demos

Twelve characters in WeedJS's own `.lpc` format: `male_01` to `male_06` and `female_01` to `female_06`, the same people
as `demos/img/people/*.png`, but with every piece cut apart. Each file holds the character's atlas, its normal and height
maps, every action by direction, the body parts a blast throws (`parts.blown`) and the credits of the LPC art it uses
(`credits`).

They come from the owner's generator, [characters.lpc](https://github.com/brotochola/characters.lpc), exported on
2026-12-08 at commit 36f683517c (document version 3, `meta.camera` `{ view: 'lpc' }`, frames that go over carry `tilt`).

Load one as a static asset:

```js
static assets = {
  LpcCharacters: { male_01: '/demos/lpc/male_01.lpc' },
};
```

To export a new one: open the generator, build the character, then Download → Character file. To bring an older file to
the current format, open it there (Download → Open .lpc) and download it again.
