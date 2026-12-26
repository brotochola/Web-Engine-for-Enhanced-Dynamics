# Ecosystem

A land made with Perlin noise, and the plants and animals that live on it. It is to look at: some of each are let loose, and the
panel shows what becomes of them. It starts from the idea of `ecosystem_simulator` (2022), on WeedJS.

`npm run dev`, then `/demos/?scene=ecosystem`. Drag, WASD or the arrows move the view; the wheel or a pinch zooms; a click tells how an
animal, a plant or a plot is. `demos/onePlantScene` shows one of its plants from close.

It opens on a menu, over the land it is about: how many there are of each species, the sea, the climate, the soil, the genes and the
year. What changes the land is seen on it, and a click says where life begins. The choices stay in the page's URL, which is the
address of that world: opened again, the menu has them (`&menu=0` goes straight in). `options.js` has them all with their limits,
and the worlds ready to start from: `One tree` is spent ground with a tree and some weeds.

The land goes from 512 to 8 192 cells a side (24 px each). Up to 3 072 it can be as full as the usual one; from there on it is
emptier, for the engine holds 1 048 575 entities a scene.

The panel tells the news: who is gone, who is back, what has come to be different in a species. A click on a species there shows where
it lives, how it has changed since the start, what it eats and what it dies of.

`Save` keeps the world in this browser: the land, the soil and its seeds, every plant with its fruits, every animal with its genes, the
year and what the panel knows. The page's address opens it then where it was left, and so does the menu, which has all that were
saved. `Download` there makes a file of one, for another browser or another address of the page.

## The rules

- **A species is a card** (`herbarium.js` for the plants, `fauna.js` for the animals): for each trait, the typical value and the least
  and the most that its genes can make of it. Nothing in the code asks what species one is.
- **Genes** (`genes.js`): a genome is a sequence of numbers, and no gene means anything by itself. A fixed table mixes them: every
  trait is a sum of some genes and of some pairs multiplied. With every gene in the middle it is the typical one of its species;
  mutations move it from there and never past its card. Two lines whose genomes are too far apart no longer breed.
- **Sugar** is what all of it runs on, and only leaves make it, out of the air and the light: as much as the warmth, the rain, the
  light, the soil and its genes let a plant. Living and poison take their part. The rest goes to more leaves while it is young,
  and to fruits when it is adult; a sweeter fruit takes more.
- **The soil** (`nutrients.js`, `soil.js`): the land is cut in plots of 48 px, one plant to each. A plot has nitrogen, for leaves;
  phosphorus, for flowers; potassium, to take the sugar to the fruits; the same three in what rots there; and a pH. What a plant
  lacks most of holds it back. Sour and limy soils keep their phosphorus.
- **Fresh water** (`rivers.js`): the rain runs down the land, from every place to the lowest of those round it. Where enough comes
  together there is a stream, and farther down a river; what fills a hollow before it goes on is a lake. The land by it is
  greener. Animals wade through what is shallow, and slowly; a wide river stops them but at its fords, and in the cold, when it
  is ice. So one side of it can go its own way.
- **It goes round.** What a plant took goes back with what falls from it and with its body. Beans and clover bring nitrogen from
  the air, pay for it in sugar, and sour their soil; pines sour it too. Trees shade the plots round them.
- **The soil gets tired** of who was there: most seeds that sprout among many of their own, or where one of theirs has just died, are
  lost. So nobody covers the land, and there is always some room for the rare ones. Without it, grass had nearly all of it in
  fifteen years.
- **Fruits** have a colour, a shape, a size and a sweetness of their own. Ripe, they fall and rot, and their seeds lie on the plots
  nearby, or far if the wind takes them. A seed sleeps until nothing stands there and the weather is right for it, for some
  years.
- **Animals** (`animal.js`) spend energy on being alive, by their weight to the 3/4 power, as real ones do; on the cold; on walking, and
  far more on running; on growing and on having young. Eating is the only way to get it back. What makes one better than the
  typical one of its species (legs, eyes, gut, fur) costs it more to keep.
- **Thirst**: they dry up, sooner in the heat, and go to the nearest water before it is late. There is water in what they eat too, more
  where it rains. In a land with no fresh water at all, nobody is thirsty.
- **Rabbits** eat leaves and ripe fruit, and pick by taste: what feeds most for the way there, sweet rather than bland, and not
  bitter, if they are of those who mind. Poison feeds them less either way. They leave part of the plant, so that it grows again;
  starving, they leave less, and may kill it. They keep with their own and near where they were born, and run from foxes for as
  long as their wind lasts.
- **Sheep** have a gut for grass and stay in a flock. **Deer** get to the lowest leaves of the trees. **Boars** eat anything, dig
  up plants whole and strike back. **Thrushes** fly over water and rock with the seeds of what they ate. With nothing else in
  sight, thrushes, boars and bears look for worms and grubs where something is rotting in the ground.
- **Goats** climb the bare rock, where no wolf follows, run to it when one comes, and live off what is tough: stonecrop and junipers grow there and nowhere else.
  **Ducks** swim on any fresh water, among the water lilies, out of reach of all but the hawks. **Mice** live fast, on seeds. **Fish** never
  leave the water; pondweed feeds them, and they feed the bears, that catch them where it is shallow, and the hawks.
- **Foxes** eat rabbits, alive or dead, and fruit if there is nothing better. **Wolves** go for what one of them runs after, and
  together they bring down what none could alone. **Hawks** hunt what is small from the air, and being a hawk is dear. **Bears** eat fruit, leaves and whoever is slow, and sleep the winter through.
  Those who hunt leave each other alone.
- **Fear**: they run from who is after somebody as soon as they see it, and from one that only goes by when it is near.
- **What keeps a species from being hunted to the last**: flocks close ranks round their young, so that it takes a bigger hunter,
  or more of them; one that is left alone lies low, and is hard to see; and who hunts goes for what it knows how to hunt, which
  is what there is more of.
- **A coat hides, or does not** (`cover.js`): who looks like the ground it stands on is seen from nearer, by who hunts it or by who it
  hunts, unless it runs. The ground changes from place to place and with the year, so no colour is good for all. How white one
  turns for the winter is in its genes too: good where there is snow, and bad where there is not.
- **Two kinds** (`kinds.js`): those who live apart for long change each their own way. When a sample of a species falls in two groups
  that hardly breed with each other, the panel tells.
- **Far off** (`calls.js`), one that looks for a mate hears the nearest that does too, and one that hunts smells its prey. The few
  that there are of a species in a wide land would never meet otherwise.
- **To each its own**: those who eat leaves are each better at some plants: sheep at grass, rabbits at herbs, deer at trees, goats at what
  grows on the rock. When all of them ate the same, the best at it was soon alone.
- **What is tough** (grass, needles, thorns, wax) feeds only the guts that are made for it: that is what keeps so many who eat
  leaves from living off the same plants.
- **Mushrooms** make their sugar out of what is dead on their plot and the eight round it, not out of light. It rots sooner for
  them, and whoever grows there finds it. Their caps are their fruit, with all of their poison.
- **Where there is too little, they leave.** Nobody goes for a plant others have eaten to the ground. One that is weaned goes off to
  find a place of its own, up to 2 400 px away, where there is most to eat; and so does a grown one that goes hungry in a crowd.
  Without it, they starve side by side in a land that is full. Of those who like company, the hungry go along.
- **The lost return** (`newcomers.js`): a species that is gone comes again after some years, a few of them, from over the sea or as
  seeds. The menu says how long it takes, or never.
- **Who lives long breeds seldom**: the rest between two litters goes with how long one lives. A bear that bred as often as a rabbit would
  be the only one left.
- **Young** are born small and live off their mother's milk, by her side, until they are weaned.
- **Dung** gives back to the soil, wherever the animal is by then, what the plants took from it, and some of the seeds it ate. A
  dead one lies until it is eaten or rots, and what was in it goes to the soil too.
- **The year** (`clock.js`) lasts what its control says. Warmth goes round with it: in the cold plants sleep, and in more cold
  than they stand they die. Apple trees, oaks and berry bushes turn yellow and red as the winter comes, and stand bare in it,
  where it is cold; in the warm lands they are always green. Everything that lives counts its time in years. In a short year the
  animals walk and bite faster, so that they get as much done in it.
- **The ground** is painted from the soil (`groundView.js`, `shaders/land.frag`): turf where it is good, earth where it is spent, red
  where it is sour and pale where it is limy. The panel paints any one thing over all of it.

**To add a species**, write its card at the end of `FLORA` or `FAUNA` and draw its pictures (below).

**To tune it**, the numbers of these rules are in `rules.js`, and each can go in the page's URL by its name: `?plant.spreads=5`. What is
each species' own is in its card. How many there are at the start, the land's size and the seed are in `params.js`.

## How it runs

- **The land and the soil** are `SharedResource`s: every worker reads and writes the same memory, and the ground's shader draws it.
- **A plant is a sprite** of a `static isStatic` type: it never moves, and births and deaths are looked at one by one. It thinks once
  a second (`tickInterval` 60, `static tickAll`), and nothing is animated.
- **An animal** decides ten frames apart (`tickInterval` 10), from the list of neighbours the engine keeps for it, and one `Walk` a
  logic worker moves them all every frame. There is no physics engine: those that stand too close push each other apart.
- **A fruit is a decoration**, with the tint of its genes. Its green cap is on the plant's picture, one for each number of fruits.
  From far they are not drawn.
- **`Rain`** goes over every plot as often as a plant would: on the bare ones it lets what lies there rot, and a seed that can
  sprout does. One is pinned to each logic worker, with a share of the plots.
- **A save** (`saves.js`) is the engine's: `Plant` and `Animal` are `static serializable`, and the shared memory goes whole. It gives
  everybody another place in their pool, so what goes by that place (the genomes, who stands on a plot, one's mother) is put right
  before the first frame (`comeBack.js`), and each plant hangs its fruits again. A world of the usual size takes some 20 MB, and
  the world stands still for about a second. It fits only a land of its own size, and a page with the same species. The widest land cannot be saved: a copy of it does not
  fit in the page's memory.
- **The counts** (`census.js`) are mailboxes any worker adds to.

## Art

`art/flora.py` draws the plants, `art/fauna.py` the animals, in greys that their coat tints, and `art/sheet.py`
packs them. The palette and the dark outline are those of the LPC bushes in `demos/img/objetos`.
