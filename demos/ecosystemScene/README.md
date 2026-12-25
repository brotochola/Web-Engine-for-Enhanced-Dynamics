# Ecosystem

A land made with Perlin noise, and the plants and animals that live on it. It is to look at: some of each are let loose, and the
panel shows what becomes of them. It starts from the idea of `ecosystem_simulator` (2022), on WeedJS.

`npm run dev`, then `/demos/?scene=ecosystem`. Drag, WASD or the arrows move the view; the wheel or a pinch zooms; a click tells how a
plant or a plot is. `demos/onePlantScene` shows one of its plants from close.

## The rules

- **A species is a card** (`species.js`): for each trait, the typical value and the least and the most that its genes can make of it.
  Nothing in the code asks what species one is.
- **Genes** (`genes.js`): a genome is a sequence of numbers, and no gene means anything by itself. A fixed table mixes them: every
  trait is a sum of some genes and of some pairs multiplied. With every gene in the middle it is the typical one of its species;
  mutations move it from there and never past its card. Two lines whose genomes are too far apart no longer breed.
- **Sugar** is what all of it runs on, and only leaves make it, out of the air and the light: as much as the warmth, the rain, the
  light, the soil and its genes let a plant. Living and poison take their part. The rest goes to more leaves while it is young,
  and to fruits when it is adult; a sweeter fruit takes more.
- **The soil** (`nutrients.js`, `soil.js`): the land is cut in plots of 48 px, one plant to each. A plot has nitrogen, for leaves;
  phosphorus, for flowers; potassium, to take the sugar to the fruits; the same three in what rots there; and a pH. What a plant
  lacks most of holds it back. Sour and limy soils keep their phosphorus.
- **It goes round.** What a plant took goes back with what falls from it and with its body. Beans and clover bring nitrogen from
  the air, pay for it in sugar, and sour their soil; pines sour it too. Trees shade the plots round them.
- **Fruits** have a colour, a shape, a size and a sweetness of their own. Ripe, they fall and rot, and their seeds lie on the plots
  nearby, or far if the wind takes them. A seed sleeps until nothing stands there and the weather is right for it, for some
  years.
- **The year** (`clock.js`) lasts what its control says. Warmth goes round with it: in the cold plants sleep, and in more cold than
  they stand they die. Everything that lives counts its time in years.
- **The ground** is painted from the soil (`groundView.js`, `shaders/land.frag`): turf where it is good, earth where it is spent, red
  where it is sour and pale where it is limy. The panel paints any one thing over all of it.

**To tune it**, the numbers of these rules are in `rules.js`, and each can go in the page's URL by its name: `?plant.spreads=5`. What is
each species' own is in its card. How many there are at the start, the land's size and the seed are in `params.js`.

## How it runs

- **The land and the soil** are `SharedResource`s: every worker reads and writes the same memory, and the ground's shader draws it.
- **A plant is a sprite** of a `static isStatic` type: it never moves, and births and deaths are looked at one by one. It thinks once
  a second (`tickInterval` 60, `static tickAll`), and nothing is animated.
- **A fruit is a decoration**, with the tint of its genes. Its green cap is on the plant's picture, one for each number of fruits.
  From far they are not drawn.
- **`Rain`** goes over every plot as often as a plant would: on the bare ones it lets what lies there rot, and a seed that can
  sprout does. One is pinned to each logic worker, with a share of the plots.
- **The counts** (`census.js`) are mailboxes any worker adds to.

## Art

`art/flora.py` draws the plants and `art/sheet.py` packs them. The palette and the dark outline are those of the LPC bushes in
`demos/img/objetos`.
