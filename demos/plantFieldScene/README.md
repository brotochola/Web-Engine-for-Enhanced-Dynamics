# Plant Field

A hundred thousand of One Plant's eggplants (`demos/onePlantScene`), each with its genes, born, growing, giving fruits and dying all the
time. It is to see how the Ecosystem demo's plants will do. `/demos/?scene=plantfield`; `field.js` has what the URL can change.

- **A plant is a sprite** of a `static isStatic` type: it never moves, and births and deaths are looked at one by one.
- **A fruit is a decoration**, with the tint of its genes. Its green cap is on the plant's picture, one for each number of fruits. From
  far they are not drawn (`preRender.hideDecorationsAtZoom`).
- **It thinks once a second** (`tickInterval` 60). All the fruits of a plant grow as one, and nothing is animated.
- **A ripe fruit falls**: it is gone, its plot is fed, and each of its seeds may sprout on a bare plot nearby. A seed's genes are a
  cross with a neighbour, and mutations. A plant that dies gives its plot back more.
- **Warmth and water change along the field** (`field.js`), so not every line does well everywhere.

`img/draw.py` draws the pictures.
