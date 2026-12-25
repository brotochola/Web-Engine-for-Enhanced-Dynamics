# Plant Field

About a hundred thousand of One Plant's eggplants (`demos/onePlantScene`), and beans, each with its genes, born, growing, giving fruits and dying all the
time. It is to see how the Ecosystem demo's plants will do. `/demos/?scene=plantfield`; `field.js` has what the URL can change.

- **A plant is a sprite** of a `static isStatic` type: it never moves, and births and deaths are looked at one by one.
- **A fruit is a decoration**, with the tint of its genes. Its green cap is on the plant's picture, one for each number of fruits. From
  far they are not drawn (`preRender.hideDecorationsAtZoom`).
- **It thinks once a second** (`tickInterval` 60). All the fruits of a plant grow as one, and nothing is animated.
- **A ripe fruit falls**: it is gone, it rots into its plot, and each of its seeds may sprout on a bare plot nearby. A seed's genes
  are a cross with a neighbour of its species, and mutations.
- **Warmth and water change along the field** (`field.js`), so not every line does well everywhere.

## The soil

Each plot has nitrogen (N), phosphorus (P) and potassium (K), the same three in its organic matter, and a pH (`soil.js`).

- **N makes leaves**: short of it, a plant is slow and pale. **P makes flowers**: short of it, they are few. **K takes the sugar to the
  fruits**: short of it, they are slow and small.
- **It goes round.** What a plant took is in it, and goes back with its fruits and its body to the organic matter of its plot, that
  gives it little by little. Rain and rock move a little besides.
- **A bean takes nitrogen from the air**, by its genes, and pays for it in sugar. What it leaves, others use. It sours its soil.
- **Each plant has the pH it likes and how far from it it still does well.** A sour or a limy soil also holds its phosphorus.

The panel paints any of them over the field (the plants go faint), and a click on a plant says what holds it back.

`img/draw.py` draws the pictures.
