# Good Soil

A farm in the valley of the [ecosystem](../ecosystemScene/README.md). It plays like the farm games one knows, till, sow, water, pick, sell, sleep, but the soil and the plants under it are a simulation: every plot has its nitrogen, phosphorus, potassium, pH, organic matter and water, and every plant takes them, gives them back or changes them.

`/demos/farmScene/` is the game on a page of its own; `/demos/?scene=farm`, the same among the demos, with the engine's panel.

## What is different

- **The ground gets tired.** What a crop takes leaves with what is sold. Maize year after year on one bed, with its straw taken away, gives four, then two, then nothing. One rotates, rests a bed under clover, or feeds it.
- **Weeds are plants.** Their seeds blow in from the wild. Clover among them mends the soil.
- **Seeds have genes.** The seed pouch keeps those of a plant one likes, crossed with its neighbour's. Fruit that is sweeter or bigger is worth more, and takes longer.
- **The animals are part of it.** Ducks and sheep live on the weeds, and their dung feeds the plot where they are. Rabbits come out of the wild at dawn and at dusk for what is sown: one chases them off, or puts up a scarecrow.
- **What is left alone goes back to the wild.**

## The clock

There is one (`clock.js`). A year is forty days, four seasons of ten; a day from six to midnight is twelve minutes; asleep, the same clock runs faster and everything grows as it does. How long a plant takes, how many times it gives and how much are in its card, in days: `crops.js`. When in the year it can be grown nobody says: it comes out of the warmth it likes and the frost it stands.

## What is where

| File | |
|---|---|
| `farmScene.js` | the scene: what there is, how it starts, how it is kept |
| `clock.js`, `weather.js`, `sky.js` | the time, the rain of each day, and what a night does |
| `crops.js`, `herbarium.js`, `species.js`, `genes.js`, `flora.js` | the plants' cards and pace, and what a genome makes of a card |
| `plant.js` | how a plant lives, and the pass over every plot |
| `soil.js`, `nutrients.js`, `rules.js` | the plots, what is in them, and the numbers to tune |
| `land.js`, `rivers.js`, `settle.js`, `place.js` | the valley, who grows in it, and where the farm is |
| `farmer.js` | you: walking, and what each tool does |
| `beasts.js` | the ducks and the sheep, and the rabbits that come for the crops |
| `farm.js`, `items.js`, `strains.js` | the bag, prices, tools, and the seeds of one's own |
| `hud.js`, `look.js`, `goals.js`, `icons.js`, `style.js` | the panels, the magnifying glass, the journal and the notices |
| `saves.js` | the farm is kept every morning, in the browser |
| `index.html`, `play.js` | the page of its own |
| `art/` | the scripts that draw the farmstead and the animals, and dress the people, and make the sounds |

All that lives runs on one logic worker, so nothing there has to ask before it writes. The page reads, draws the panels, and asks for things through a short queue (`farm.js`).

`params.js` has what the address can change (`&fresh=1`, `&day=11`, `&coins=5000`, `&seed=3`, `&hour=5`), and any number of `rules.js` can go in it too (`&water.dries=0.2`).

Tests: `demos/tests/farmScene.test.js`, which run the soil and the plants with no browser. Art: `CREDITS.md`.
