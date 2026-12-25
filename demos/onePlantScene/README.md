# One Plant

One eggplant of the Ecosystem demo (`demos/ecosystemScene`), from seed to seed, to look at from close: how its species is written
down, and how much of it its genes may change. `/demos/?scene=oneplant`.

- **A species is a card** (`../ecosystemScene/species.js`): for each trait, the typical value and the least and the most its genes can make of it. With
  every gene in the middle it is the typical one. Mutations move it from there and never past the card, so it stays an eggplant.
- **Its sugar** (`plant.js`): leaves make it, as much as the warmth, the water and the soil of the place let them. Living and poison
  take their part. The rest goes to more leaves while it is young, and to fruits when it is adult. A sweeter fruit takes more sugar
  of the plant's, so there are fewer or they are slower; it takes no more from the soil.
- **Its fruits** are decorations over a plant drawn with none: grey pictures with the tint of its genes. Flower, green fruit, ripe
  fruit; then it falls, rots and leaves a seed. When the plant dies, a seed of a fruit that fell ripe is the next generation, with
  mutations. If none did, its line ends and the typical one starts again.

The panel shows where the sugar goes, the traits against the typical ones (the mark), the fruit of each generation, and the place's
controls. A click on a fruit eats it.

It thinks on every frame, because it is one. In the Ecosystem each one thinks once a second, and a ripe fruit
is just gone.

## Art

`img/draw.py` draws all of it, in the palette of the LPC bushes. The bushes and small flowers on the ground are from
`demos/img/objetos/lpc_revised_recortado` (credits in `demos/img/objetos/credits`).
