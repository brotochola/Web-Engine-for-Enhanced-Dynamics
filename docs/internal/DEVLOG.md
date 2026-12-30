# WeedJS Dev Log

Newest first. This is not a changelog. This is the journey of trying to make the browser behave like a console — like a PlayStation.

Every entry here is something I wanted: more speed, an easier API, a feature that still holds 60 FPS, or something I had to learn about how engines, or the machine itself, actually work. A lot of it came from benchmarking, breaking things, and figuring out why. Titles are the want, not the API. The systems and the APIs live in the body of the entry.

Demos are how the engine gets tested. They are not the product. The engine is the product.

## Wednesday 30 December 2026 (later) — One Menu, One Engine

**The want.** Two demos for several players had asked for two pages, two set-ups and two copies of the same address, because a multiplayer game was
an engine made another way: with the list of what it plays over the network, and with how many play. The menu could not hold them. I wanted
another multiplayer game to be one more line in the menu's list, like any other.

**So the game has one list of scenes, and the room looks at the scene.** `scenes` is an option of the engine, the games for one and the games for
several together; it took the place of the list the debug bar had for itself. A scene that has something in `networkSync` is for the whole room, and
the engine sees that by itself; Boids has nothing in it, so whoever hosts plays it alone. How many play is said when the room is made, which is when it
is known. The menu has one engine and one address, a demo for several opens its form right there, and an invitation is the same link whichever
the demo is. The two pages and their set-ups are gone.

**The first idea was worse.** The scene was going to say all of it, and then the page of whoever joins had to load the scene to know how to join it, and
load it again with the host's parameters. Work done twice. Now the one who comes makes its scene once, and a test page counts it.

**And the link did not work.** On the published site six first visits of eight stayed waiting forever. The page reloads once, the first time, to get
its headers; Firebase, cut in the middle of connecting, decides that WebSockets do not work in that browser and goes over for good to its old way, which
those same headers block. On my machine the page never reloads, so it never happened. One line, asking for WebSockets alone, and none of eight.

**What I learned.** To try what is published, as somebody who never came before: a browser with nothing in it.

## Wednesday 30 December 2026 — Send Somebody A Link

**The want.** To play from two houses, not from two tabs. The games for two lived together behind one form, which asked for the address of a
database that nobody has at hand, and without it they only worked in one browser. Red Harvest too.

**So each demo has its own page and writes its own address.** Balls multiplayer and Destructible terrain multiplayer are on the menu, each with a
`play.js` that is its whole set-up: the engine, its scene, and the Firebase database where the players' pages find each other. It is written in the
three of them on purpose, Red Harvest the third, and not in a file they share: whoever opens one to learn sees all it takes in one place. The two demos
of soldiers are gone, as Red Harvest does the same and better.

**It is the first time it goes through the real database.** Two pages with nothing in common but the code of a room found each other there in some
four seconds, in the three games. The second player gathered the balls, 54 round the hand on both pages, and dug a tunnel of the same 1 442 cells
on both. When the host leaves, nothing of the room is left in the database, and nobody can list the rooms.

**What I learned.** My first check said that the second player's hand did nothing. It had pressed while the game was still loading on that page, and a press
on a game that is not there yet is nobody's.

**What is left.** Two computers in two houses. And the networks that block a direct connection need a server in between, which we do not have.

## Tuesday 29 December 2026 (night) — The War, Against Somebody

**The want.** Red Harvest against a person and not against the machine: thousands of soldiers, one of us the blue and the other the red.

**So one makes a room and the other opens its link.** The war runs on the page of whoever made it. The other page is told where each soldier,
tank and wreck is, its health, its order and at whom it aims, and out of that it makes its own shots, blasts, blood and smoke, with the same
functions. Only the host's hurt anybody: all the damage of the game goes through one function, and there it asks whose page this is. An order
of the other player is a message, and the host gives it only to units that are theirs. 2 000 soldiers and 48 tanks a side, on a
line made slow and lossy on purpose, were 1 to 7 pixels apart between the two pages, for some 50 KB a second. If the other one leaves, the machine
takes the red, and they can come back in the middle of the war.

**What had to be thought again** was dying. A soldier who died gave its place back at once, and the other page would have heard of somebody
missing and not of somebody falling. Now it keeps the place for nine tenths of a second, out of sight. And the turret that flies off a tank kills
where it lands, so it cannot fall in one place here and in another there: its chances come out of the tank's own number, the same on both pages.

**What I learned.** That two samples say anything. The first measure had the physics of the game for one 29 % slower, with two pairs. With eight it
was 15.5 ms before and 15.2 after: nothing. The engine was not touched for any of this.

**What is left.** The war with bases is still for one, and nobody has played this between two computers yet: only between two pages of mine.

## Tuesday 29 December 2026 (night) — The Blasts And The Flamethrower Too

**The want.** I liked the drawn fire, and next to it the blasts and the flamethrower looked like another game: soft puffs of light, which at night
also turned light blue, as the night tints whatever does not say that it glows.

**So a blast is made of balls of fire** (`demos/warScene/flames.js`). A ball is a particle with a life of eight pictures as well: small and round, a
lumpy cloud with some curls, hollow from the inside, and in the end a few curls. A blast is five or six of them over one another, orange behind,
yellow before it and white for a moment, with tongues thrown out all round; the great bomb has eighteen and takes longer. The flamethrower throws the
tongues of the other fires, turned so that their tips go ahead, and they grow as they fly. None of it takes the night's color.

**One option, not a copy.** The blast is another demo's (`demos/bigBlastScene/bigBlast.js`), and three more use it. It has a new option, `fire`: a scene
that has a fire of its own throws that, and keeps the smoke, the dirt and the burnt floor. Whoever does not give it sees what it saw.

**What I learned.** The first balls looked like suns, with long curls all round and the same distance apart. Lumps make a cloud; curls only here and
there make it fire.

## Tuesday 29 December 2026 (evening) — A Fire That Looks Drawn

**The want.** The fire of the burnt tanks did not convince me: soft orange balls, one on another. I have a drawn one I like, fifteen pictures with
curls at the tips, but it is always the same fire. I wanted something between the two.

**So a flame is a particle that plays its own life** (`demos/warScene/flames.js`). A drop, that stretches, curls at the tip, leaves the ground,
breaks and is a curl in the air: eight pictures. There are five of those tongues, drawn by a script, either way round, each of its own size and pace.
The orange ones stand behind and the yellow ones before them, and as they are solid, where some overlap they are one flame with one edge. A
soft glow round them is what is left of the old one. Tanks, turrets, pieces, buildings and napalm all burn with it, and the engine needed nothing: a
particle could already run through a list of pictures as it gets older.

**What I learned.** Solid and drawn from the first try was too much of a cartoon, and round feet looked like drops hanging. What brought it to the
middle was little: an edge one pixel softer, a narrow foot, and each tongue redder towards its tip.

## Tuesday 29 December 2026 (afternoon) — A Tank Should Not Just Disappear

**The want.** In Red Harvest a tank that died was a puff of smoke and a dark picture on the grass. I wanted it to blow up: the turret flying
off into the air and coming down on somebody, pieces of steel on fire, sparks, and a burnt hull that stays there in everybody's way.

**So a tank is now three things when it ends** (`demos/warScene/wreck.js`). The hull stays where it was, burnt black: a
body that the floor holds hard, on fire for nine seconds and smoking for forty more. Soldiers go round it, bullets stop at it. Forty men
walked past one and moved it two pixels; a tank shoved another eighty to one side and went through. The turret is an entity of its own, with a
height and a fall and no body, and where it lands there is a second blast that does not ask whose side you are on. It burns there for two seconds,
turns black, and is a stain. The hull never is: it lies there for good, a thing in the way. And the bullets throw sparks
off steel and off concrete, which they should have done from the first day.

**What I learned** came from looking at it, one frame at a time. First the hull turned into one of the burnt cars
I had from Buenos Aires, and anybody could see that it was another vehicle. A dark tint did not do either: blue made dark is dark blue. So a
script burns the paint off the tank's own pictures. The fire was inside the hull, and the hull knows how high each of its pixels is, so it hid its
own fire: the flames stand in front now, and higher by as much. By night the fire was blue, because the night's light was on it too. And the
turret fell on people and only bruised them. It also came down at any angle, like a cut-out somebody dropped: now it turns over exactly once
in the time it flies, and lands on its base. And the burnt picture went behind the dust that the painted one was before, because it had no heights
of its own. All the tests were green for every one of those.

## Tuesday 29 December 2026 (afternoon) — For Two

**The want.** To play my own games with somebody else. Thousands of units, two computers, and no server to rent.

**So one of the players is the server.** Their page runs the whole game, and the others are connected to it straight, browser to browser. The
others run no physics and no logic: they are told what is there, and they draw it.

**What makes it fit** is what is not sent. Each page carries every unit on along its last step, and the host does the same sum and speaks only
when the sum is wrong by a pixel. A soldier who walks straight costs nothing. 600 who fight take a tenth of a megabit a second, and a hundred
thousand fit in three. Shots, smoke and blood do not travel at all: each page makes its own, from who is firing at whom.

**In the game's code** it is three things to say: which classes the others see, which player drives each thing, and what a player may ask for.
Everything else is written as for one. A game that does not ask for the network does not load it.

**What I learned.** That two things which are each right can be wrong together. The network was done on the 27th, with all its tests green. That same
week the engine changed how it counts lives: a birth moves the count too, now. Put together, every suite was green, and in the
browser the second player did not see the soldiers who were born after they came, until somebody died. No suite saw it. Two pages
side by side did.

## Tuesday 29 December 2026 — The Shadow Comes In With the Camera

**The want.** I was watching the film of Red Harvest, the war at sunset, and at 1:19 the shadow of a tree appears on the left of the screen.
All of it, at once. The camera was moving slowly, so it should have come in slowly too.

**Why.** The engine draws only what is near the screen, and it decided that by the picture of the tree. But at sunset a tree has a shadow
several times its own size: the tree was still outside, left out, and its shadow already belonged in the middle of the grass. When the tree
came near enough it was let in, and the shadow with it. I had fixed this once, for things that fly, and never thought of a tree standing still.

**Now** the engine asks one more question of what it is about to leave out: does your shadow reach the screen? From where the foot lands to
where the top does, for the sun and for the lamps outside. The answer costs 0.15 ms a frame in a city of thirteen thousand
lamps, and nothing where there are no shadows.

**What I learned.** That no test was going to tell me. Every number was fine, every suite was green, and it took a minute and nineteen
seconds of film and somebody looking.

## Monday 28 December 2026 (late night) — v0.25.0: Somebody Looked at Everything

**The want.** I asked for a review of the whole engine and I asked for it brutal: tell me what is bad, I can take it. v0.25.0 is that review,
and the three days of putting it right.

**What was fine** was what I had worried about: garbage, the size of the bundle, repeated code, the kernels. **What was not** was in places
nobody had looked at with more than one logic worker, or with everything happening at once. An entity had no thread of its own, so some got
two ticks and some none. Bullets past the sixty-fourth of a frame hit and told nobody. Two workers that swept the same tuft of grass broke
the pool for the rest of the scene. None of that shows in a demo with one worker and thirty bullets, and all of it would have shown in a game.

**So it is a release about being right**, and the speed came along: animated sprites, decorations, crowds and bullets all cost less than they did
in v0.24.0. The entries below tell each piece.

**What is new to write with:** `hits` and `pierce` for bullets, `list: false` for a type that reads no neighbours. What is gone: two calls
for asking who is alive, because the one that is left does it all.

**And what I learned.** That the tools which measure have bugs like everything else, forty-six of them. And that "it runs well" and "it is
correct" are two different questions, and I had been asking only the first.

## Monday 28 December 2026 (night) — Don't Ask Twice

**The want.** Pre-render decides what goes on the screen, every frame. After three days of work on the engine the big crowds had gained
almost nothing there, and I had a suspicion: isn't it working out things the graphics card already knows?

**It was.** For each `.lpc` and Adobe character it worked out which frame of the animation was due: a clock, two divisions, a table. Then it
looked at whether the answer was below zero, and threw it away. The card had been doing that sum by itself for weeks. Gone.

**The rest is about not asking twice.** A crowd that walks changes its positions and little else, and pre-render was asking each of them
everything: how tall, how turned, what color, which shadow. Now it goes by blocks of 256, and a block where nothing else changed is not
asked. In the ecosystem it was also going down a list every frame looking for the dead. Eight tenths of a millisecond, to find nobody.

| Pre-render, ms a frame | before | after |
|---|---|---|
| bunnyMark, 500 000 | 6.43 | 4.90 |
| LPC Crowd, 20 000 people | 2.69 | 2.23 |
| ecosystem | 2.84 | 2.41 |
| Predator, 37 900 in view | 4.25 | 3.83 |
| Red Harvest | 4.19 | 3.88 |

The API is the same, and so is the picture, compared pixel by pixel. Nobody will see one more frame a second: these scenes already ran at 60, or wait for
somebody else. It is room.

**What I learned.** That the sums are not what costs. A soldier of Red Harvest takes 180 nanoseconds and a person of LPC Crowd 74, through the
same code: forty thousand soldiers do not fit in the processor's cache, and most of the time goes in waiting for memory. No clever arithmetic
fixes that. Fewer bytes do, and that is another job.

## Monday 28 December 2026 (evening) — How Many Lamps

**The want.** To know where the lights give up. Not "it is fast": a number, and the scene that reaches it.

**So I built the scene that breaks them.** Lamps, people who cast shadows, walls, lamps that swing, one knob up at a time until the
lighting worker's step passes 16 ms. As the engine comes, with fifteen shadows a lamp, twenty lamps never get there: 400 000 people in view,
11 ms. You have to take the cap off, and then it takes 350 lamps over a crowd of 20 000 (300 000 shadows a frame), or 165 000 people under
twenty lamps. Walls are dearer than people: 870 lamps that move among a thousand walls. If the lamps stand still, what they light is kept,
and I ran out of lamps at 12 800.

**And the card?** It waits for the worker, not the other way round: 3 to 9 ms at those same loads. It gives up later, at 8 000 lamps.

**What I learned from being wrong.** My first numbers were too kind and too harsh. The average lied, because a renderer that is late makes
the lighting worker skip its work, and a skipped step is a very fast step. And the timers I had left on cost more than what they timed. The
median, and the timers off.

## Monday 28 December 2026 (late afternoon) — What the Browser Throws Away

**The want.** The browser watches our code run, writes a fast version of it for what it saw, and throws that away when something else comes.
Once is fine. Again and again is a leak nobody sees: no error, no garbage, a function that never gets to be fast. After a week of changes to
the engine's insides I wanted to know if we had made one of those.

**So every scene was read**, 135 of them, before and after. In play nothing repeats, but for one burst in a hundred and forty runs, while the
browser was still writing the fast version of a long loop. But four loops of the renderer did it in the first seconds after a load, and all for the same reason: there was something to do after
the loop, in the same function. The fast version had been written while the loop was running, by somebody who had never seen what comes next.
Each is now alone in its function, or it is the last thing there.

**And one box.** I had made a function a little longer, two days ago, to count how far a leaning tree reaches. It grew past the size the
browser is willing to copy into the caller, and from then on each answer came back in a small box of its own: one kilobyte a frame, in the
trees that sway. Now it answers in whole pixels, which need no box.

These are microseconds, not frames. The point is that nothing is thrown away over and over, and that somebody looked.

## Monday 28 December 2026 (afternoon) — Who Stands in Front

**The want.** Two people on the same line of the floor. One covers the other. It should always be the same one.

**What was wrong.** For a single frame, now and then, they swapped. To draw who is behind first, the engine sorts everybody by where their
feet are, and to save work it did not sort again: it took yesterday's queue and moved only those who had stepped. A good idea, until the
camera moves. Then the places in the queue belong to other people, and if there are as many as before, nobody notices. The ones who "had
not moved" went in front of the ones who "had", and neither had done anything.

**The shortcut was the long way.** I went to mend the shortcut and timed it first. With 13 000 people, from about ten who move, putting
them back in their place costs more than sorting everybody from zero. With 100 000 and the camera moving, three and a half times more. It had
been chosen months ago by a sentence that sounded right, "sorting everything costs more", and nobody had put a clock on it.

**So now there are two answers.** Is this frame the same as the last one? Then nothing is touched. Is anything different? Then sort it all.
Four pieces of clever code went away, and with them the only place where the bug could live.

## Monday 28 December 2026 — Every Entity Has One Thread

**The want.** Two logic workers, twice the game code. The price, until today, was in the small print: with more than one, an entity had
no thread of its own. Its tick ran on one worker, picked by its place in a list that logic0 was editing meanwhile; a bullet that hit it,
on another; its contacts, on a third. A soldier could be hurt on two threads at once, and one of the two wounds was lost.

**First, count it.** I made a scene that does nothing else: 100 000 entities, 2 000 born and 2 000 dead a frame, bullets, letters, touches,
and every one of them keeps the books of what happened to it and where. With one worker the books of the ticks balanced. With four,
62 316 entities had the wrong number of ticks after 451 frames.

**The rule now.** Each entity has an owner, one byte, written before the entity exists and never changed while it lives. Shots, contacts,
hits, broken joints and letters go to the owner. The two sides of a touch run each on its own thread. And the ticks: no worker asks a shared
list for its share any more, each keeps a list of its own and makes it again when somebody was born or died. The books balance with four.

**What that opens.** The other one of the touch may be gone when you hear of it: it was told first, on its thread, and it ended itself, as
a coin does. You are told all the same, because you did touch it. And if two players touch one coin, `if (Coin.despawn(coin)) score++`
counts it once: despawn had been telling every worker that it was the one, and 60 000 coins had been scored 74 252 times.

**The kernel that did not look like a game.** Which worker owns which entity? I dealt them out in turns of 64 and a kernel said it cost
nothing: every entity, every frame, two columns. Then Predator got slower with cheaper lists. Its people think once in four frames and read
a dozen columns, so a turn of 64 had 16 of them to visit, and the processor, which fetches ahead of you, kept bringing the other worker's.
Now each worker has one stretch of every pool, and you are born where the fewest live.

**The one nobody was looking for.** The scene counted another thing, with one worker too: touches told to strangers. An entity dies, its slot
goes to a new one, and physics, a step behind, tells the new one that it touched somebody at the other end of the world. 35 times a frame
when 200 die at once and leave their slot. It had always been there. Now physics checks that both slots still have the body that touched.

**And then the lists went.** Every type had a shared list of who is alive, and one worker, logic0, kept it in order for all the others:
births merged in, deaths taken out, rings of news between the workers so that it knew. In a scene with 2 000 births and 2 000 deaths a frame
that was 3 milliseconds of every frame. But the truth was already somewhere else: a byte an entity, alive or not. So nobody keeps a list for
anybody now. A thread that wants one looks at the bytes, 16 at a time, and has its own: 100 000 places in 18 millionths of a second. More
than 3 000 lines went with the shared ones.

**What it costs, and where it is hidden.** I measured Predator first from a save where the battle was nearly over, and it looked 12 % cheaper.
In full battle, with 20 000 bodies moving, it is not: the same, and physics a quarter of a millisecond dearer with two logic workers. I
tried two explanations and both were wrong, so the number stays and the reason does not. A save is a scene too: look at what is in it.

## Sunday 27 December 2026 (evening) — Two People Writing on the Same Page

**The want.** I tell a soldier "take a step back" and he takes one. Not two. Not none.

**What was wrong.** The game's logic and the physics run at the same time, each on its own core, and to go fast they shared one page: where
each body is and how fast it goes. Logic writes "faster by 24" on it and also sends a note to physics, "faster by 24". Physics read the
note, looked at the page to know how fast the body was going, and found the 24 already there. So it added them again: the kick counted
double. Unless physics happened to write on the page in between, and then it counted once. The same game, the same kick, two strengths, and
which one you got depended on which core was faster in that thousandth of a second.

It was worse where somebody dies. His place goes at once to the next one who is born, and physics may still be finishing the dead one's
step: it wrote where he had fallen over the place where the new one was standing.

**Now physics writes on the page and never reads it.** It has its own memory of where everything is, which nobody else touches, and
everything that is asked of a body arrives as a note, in order. One rule, and seven bugs went away with it, none of which anybody had
reported: a car that took a third of a second to start, a turret that trembled on its tank, a platform that could be thrown off the map.

**What it taught me.** I found the first one in a test that counts, not in a game: 100 000 entities that are born and die, and nine
collisions told to somebody who was a thousand pixels away. Nine, in a minute. Nobody would ever have seen them. But a number that should be
zero and is nine is a thread to pull, and the other six bugs were on it.

**And two of my own.** The last of the seven looked like one line: give every life its own number, so that what a dead soldier still asks
for is not done to the one who takes his place. Before writing it I asked who else reads that number. A child looks at its father's while he is
still on his way: mine would have made orphans. And the drawing keeps a copy, so every newborn would have blinked when somebody else died.
A test would have caught the first. For the second there was none, and now there is.

**The price of asking.** Then I measured, and every birth had become dearer. For two cores to agree on a number there is a special way
to read it, and in a browser each of those costs some twenty-five plain ones: a call to a little function, every time. I had put seven more of them
in every birth. One is enough to line everybody up, and the rest can just look. And when a hundred die and a hundred are born in the same
frame, physics is waited for once, not a hundred times.

**A ruler with nothing on it.** I had also timed what each note costs physics, and the numbers were good. Too good: the balls in my test had
no shape, so physics had never made them, and I had been timing letters sent to nobody. With real balls every note had become dearer. Looking
for why, I found that physics used that special way of reading four times for each note it opened, and had for weeks. Once is enough. So now a
note costs it half of what it did before I began. A test has to check first that the thing it measures is there.

**The one who kept looking.** That same change had one more lesson. At the top of the pile of notes physics says "I have read up to here", and
I had made it say so every time it looked, also with nothing new. On my computer nobody noticed. On the other kind of processor, ARM,
to take your turn you read a number and write the next one, and if anybody touched that line in the meantime you start over.
So the one who kept writing "still here" never let the others take their turn: from three million notes a second to half a million. The test
said "no errors", and it was right. What was odd was how few notes there were. If you only came to look, do not write.

## Sunday 27 December 2026 (noon) — One Big Cloud, and the Grass Nobody Sees

**The want.** A meadow with 300 000 tufts of grass, and somewhere in it one enormous thing: a cloud's shadow, a felled tree, a mural on the floor. The big
one should cost what it costs, and the grass should not even know.

**What was wrong.** Of a decoration the engine knows one point, where it stands, and it draws from there: a tree goes up from its foot, a shadow all round. So
to know what shows it is not enough to ask who stands in the picture; one has to look a bit further out. How much further? As far as the biggest of all of
them reaches. The *biggest of all*, wherever it is: with one of 2 000 px in the corner of the world, every frame picked up 40 000 tufts to show 6 000. And it
was not only the test. In Cops & Crops the branches of the trees had been doing it all along, 5 200 picked up for 1 400 that show, and for nothing: a branch
hangs from its tree, and whether a tree shows is asked somewhere else.

**Now** each decoration has its reach written beside it, and the world is already cut in squares of 512 px: each square knows how far its own go. The camera
asks square by square. The big one is found by who comes near it and by nobody else. 40 000 became 6 500, and Cops & Crops went from 5 200 to 1 700.

**What it taught me.** Twice the first version was right and slow. The renderer worked out each reach by itself when a tuft moved in the wind, and that alone
cost more than what it saved: whoever changes the size knows it, so he writes it down. And with the count correct, panning over plain grass took *longer*,
with the same work to the last tuft. It was one word: a number that came in as an argument was unpacked again on each of 14 000 turns. One line, "this is
mine and it is a whole number", and the grass costs what it did.

**The processor guesses.** To put two sorted rows into one you ask at every step: yours or mine? When there is no pattern the processor guesses the answer
before it has it, is wrong half of the time, and pays for each mistake more than the work itself. So I took the question away: yes is 1, no is 0, and the
answer is added to the place I read from. Nothing to guess: 25 ns a decoration became 14.

**On the way, a bug.** A tree that leans was cut at the edge of the screen while its top was still in the picture, because the engine measured it standing
straight. Nobody had seen it. Now a test asks where the GPU's own arithmetic puts the four corners, and holds the reach against that.

## Sunday 27 December 2026 (noon) — A Thousand Flags Waving, and Nothing Else Moves

**The want.** A field of torches, flags and flowers, each playing its own little loop, and nobody walking. The GPU has known for weeks how to play those by
itself: it holds the clip and the moment it started, and picks the picture. So a frame like that should cost the workers almost nothing.

**What was wrong.** It cost 3 ms for 100 000. The worker that prepares the frame still winds every clock, and when one of them passed to the next picture
it said "something changed" and went over the whole list, sprite by sprite, to see what to send to the GPU. The answer was always the same: nothing, the GPU
had already done it. Twelve pictures a second and a hundred thousand clocks: there is always one that has just passed.

**Now** the worker asks a better question: did something change *that the GPU does not know*? A sprite that repeats its picture like a floor tile, or one
whose picture I changed by hand, yes. A flag that waves, no. 2.9 ms became 1.8, and with one flag for every hundred still sprites, 1.0 became 0.2.

**What it taught me.** Splitting the count was the plan, and alone it gave nothing: there are two lists that take turns, and what moved in one has to be
brought up to date in the other a frame later, which raised the same flag. One has to follow the thing until nobody else says it. **And the honest part:**
none of my games gains from it today. In all of them somebody walks in or out of the picture on every frame, and then the whole list is made again anyway.

## Sunday 27 December 2026 (noon) — The List Somebody Has to Remember

**The want.** Somebody opens the farm for the first time in his life. The bar fills up, the game says it is ready, and the farm is there.

**What was wrong.** It said it was ready and stood still for a second and a half. Only the first time, and never for me: the browser keeps what it
compiled, so whoever makes the game never sees it. A graphics card runs little programs, the driver compiles each the first time it is
used, and one takes from a few hundredths of a second to almost a whole one. The engine has known that since November: it makes them all while the scene
loads. All that are on a list, and the list is written by hand. The shadows of round things, the shadows of rendered characters and a
faster light for crowds were never put on it.

**Now** they are on it: 1.5 seconds became half a one. The better half is the tool: it opens each demo as somebody who was never there and
says which programs came late, by name. A list that a person has to remember needs somebody who asks.

**Still there.** The load itself. Of the seven seconds a first visit to the farm takes, three go by compiling. Thirty-eight programs, nine of them the
particles', and not one of those nine is drawn in the first ten seconds. I know who they are now.

## Sunday 27 December 2026 (noon) — Every Shot Counts

**The want.** Thousands of bullets that land in the same frame, and each of them hurts somebody. And two things every shooter has and this
engine did not: bullets that fly past my own soldiers, and bullets that go through one enemy and into the next.

**What was wrong.** The bullets live in one worker and the soldiers in others, and between them there was room for 64 hits a frame. The 65th
bullet hit, disappeared, and nobody was hurt. The console said so once, if you were looking. In a volley of 16 384 that was half of the hits.

**Now a bullet with no room waits.** It stays where it is and lands a frame later. How many fit in a frame follows the size of the pool by
itself. A full pool, 65 536 bullets all landing together, over and over: 589 824 hits fired, 589 824 heard.

**`hits: [ENEMY, WALL]`.** Whom the bullet hits, said once in its preset. My soldiers' shots go past my soldiers. Cops & Crops and the Buenos
Aires game had a line of code to ignore friendly fire, and that line stopped the bullet all the same.

**`pierce: 2`.** Through two of them, and the third stops it. Each is told once. That was the hard part: when a bullet goes through somebody,
its next step begins inside him. So it remembers whom it went through: the last seven by name, and a mark for whoever still has it inside.
And a wall is a wall, whatever is left.

**What the volleys found.** I wrote a scene that fires them and counts every hit, and it found what the tests had not: a target that dies in
the instant between the hit and the note of it, and the one born in its place heard the shot. Between three and six in every eighteen
thousand. Now none.

**What it costs.** To a bullet that uses none of this, nothing: 52 billionths of a second a frame, before and after. The new work did cost at
first. Looking for where it hid I found divisions nobody needed, and they paid for it. The frame in which 16 384 bullets land all at once
went from 1.9 ms to 1.2. And a bullet carries 38 bytes more, to remember whom it went through.

## Sunday 27 December 2026 — The Rulers Were Bent

**The want.** I have some thirty tools that say what the engine does: which function eats the time, who makes garbage, what V8 throws
away, what the GPU is asked for. Every decision about speed rests on them. Did anybody ever check that they tell the truth?

**The experiment (N-737).** A scene whose answers are known before anybody looks. A function that takes 2 ms a frame, no more and no
less. One that makes 2 000 objects of 28 bytes. One that V8 has to throw away every 60 frames. A worker that only waits. A leak put
there on purpose. Then each tool is asked what it saw.

**What they said.** The worst ones did not fail: they agreed. The audit that finds kernels timed in slow code looked for the word
TURBOFAN in V8's log. Since Node 24 V8 writes TURBOFAN_JS. It found nothing, so it said "ok" to all 154, for weeks. The reader of
TurboFan's traces threw away each function that indexes an array, which are the ones that matter, because Chrome 159 puts a character
in the file that JSON does not allow. A worker that only sleeps read "1 893 ms busy". Ask for a scene with its name misspelt, and the
tool ran nothing and said that all was well.

**The one that flattered me.** Chrome's trace holds line numbers, no text. To tell waiting from work, my reader opened the source at that
line, always today's. When I compared an older engine with the new one, the older one's lines had moved, so its waiting read as work: the
new engine had "saved" 0.14 ms a frame, on twelve machines out of twelve. It had saved nothing. Now each trace is read in the source it
was made with, and a source that does not match says so.

**The deaf ones.** Six checks open a scene and fail if there is an error in the console. The engine draws from a worker. When the GPU
refuses something to a worker, Chrome writes it in that worker's own log, which the library that drives the browser does not show. So a
frame that was never drawn passed. Now they listen there too, and I ran the 54 demos again, a little afraid. With WebGL 52 of them
draw without a complaint, and the other two ask for WebGPU and say so. With WebGPU 47 draw and the GPU refuses them nothing; the
other seven have shaders for WebGL alone, and they say that too. All that came out was a warning, in fourteen demos: the shadows'
programs are handed a table that they never read. It costs nothing. Nobody had seen it.

**The one I tripped over.** I wrote `--help` to remember an option. The tool did not know that word, said nothing, opened a browser and
measured for real, next to another measurement. So a `--pairs` misspelt had always measured something else than I asked. Now `--help`
helps, and a tool says at the end which of my words it never read.

**What I learnt.** A tool that breaks and says so is a small problem. A tool that breaks and goes on answering is the one that costs
months, because its silence looks just like good news. The check stays: four minutes, after each new Chrome, and it asks each tool about
work whose cost I already know. If the ruler says 9 of something I know to be 10, I want to hear it from the ruler.

## Sunday 27 December 2026 — Small Bugs That Only Show When Everything Moves at Once

**The want.** I asked for a brutal review of the whole engine. Drawing, memory, garbage and the bundle came out well. What came out
badly was small, and always the same story: two threads, or two moments, that touch one thing. These are the first ones, one
commit each.

**A decoration that died twice (N-730).** Two blasts reach the same tuft of grass, each on its own logic thread. Both read "it is
alive", both kill it, and the pool gets its place back twice. From then on it gives that place to two tufts, for the rest of the
scene. Entities never had it, because an entity is claimed in one atomic step: whoever turns the 1 into a 0 owns the death, and
the other is told no. Decorations are claimed that way now. The test sets two real threads loose on 4 096 of them: before, every
round broke the pool.

**A shadow in front of its lamp (N-731).** The light was drawn where the lamp was in this frame, and its shadows were cast from
where the lamp already was in the next one. Standing lamps never told anybody. I filmed one that runs past a row of posts: every
shadow lay beside its post, 40 px off, with floor between the two. Now each starts at the foot of its post.

**One event made of two (N-732).** Physics writes contacts, hits and broken joints on a ring, and never waits for anybody: when it
comes round, it writes over what logic did not read in time. If logic was reading that very record, it got half of one event and
half of another. It happened 2 times in 55 million, which is the worst kind of number: nobody will ever reproduce it, and it is not
zero. The first fix announced each event before writing it, and it was right, and it cost: 22 ns an event became 30. So the
announcement went from the event to the step: "I am going to write up to 3 000 from here", the 3 000 with plain writes, "done".
And the reader copies 64 at a time and asks once whether physics came near. 3 ns to write one, where the broken version took 22.

**The machine that tells the truth.** The race test has a control case with no protection at all, there only to show that the
test can see a break. On my PC it never breaks: x86 keeps the writes in order by itself, so a wrong protocol looks perfect. On one
of GitHub's ARM machines it broke 271 million times in three seconds, and the three rings none in 54 million. Every phone is an ARM.
The races run there every night now, and so does a scene drawn with WebGPU.

**What I learnt.** The price was never in moving five numbers. It was in the atomic operation, which V8 still makes as a call, once
for each event. A protocol that says less often what it is doing is not only cheaper: it turned out shorter too, three copies of the
same ring became one file.

**The loop that never saw its own end (N-735).** The traces had one more. The first step of a big scene moves 8 000 bodies. V8 sees
a loop that goes round 8 000 times and compiles it right there, with the function still in its first call. What comes after the loop
has never run, so the compiled code has a hole at the end: it falls in, goes back to the slow version, and V8 keeps the code with the
hole for the next step. 107 times in 8 seconds in one run and none in the next: it depends on when the compiler finishes. That one had
been there for months, and the ring I had written that same morning had the same shape. The cure is almost silly: the loop goes alone
in its function.

**The rest.** The liquid in two demos poured blocks every frame because they compared seconds with milliseconds. A sound with its
name misspelt was silent in every sense: now it says what it thinks you meant. The memory report charged the bullets for somebody
else's memory. And the guide says at last how to step the physics at 30 and see 60, which the engine could already do and nobody
could find.

## Saturday 26 December 2026 (night) — In a Crowd, the Enemy You Could Not See

**The want.** A soldier among thousands asks for one thing: who is the nearest enemy. The engine has had an answer since
v0.17.0, `nearest` in `neighborAggregates`. The war demo (Red Harvest) did not trust it for a crowd and put an invisible
scout every 80 px instead. The first fix was a new option, `reach`, a second distance beside `visualRange`. Reading its
example, I could not tell which was which. If I cannot, nobody will.

**What was really wrong.** `nearest` looks in the neighbour list, and the list holds 128. In a crowd those 128 are friends.
So the engine said "nobody", with the enemy in plain sight: to 71 of every 100 soldiers who had one in range. No warning
about it, and the way out was a list of 1 024, at four times the cost.

**Now it is just right (E-724, the nearest of a cut list).** When the list was cut, the spatial worker looks for the enemy
apart: only among that type, square by square outwards, and never past the `visualRange`. The same line of code as before,
no `reach`, one distance. A scene whose lists fit does not run any of it: Predator and Boids cost the same.

**What Red Harvest said.** Even its scouts, with lists of 900, were cut 94 % of the time, and 6 soldiers in 100 were told
nobody was there. Now none. It costs 0.6 ms more a spatial worker, 5.6 → 6.2; and as the list no longer has to be long, with
128 instead of 900 it goes to 5.4, less than before.

**And the scouts went home, at a price.** They were a way round the engine, and the engine no longer needed one: each soldier
says whom it looks for and how far it sees. A hundred lines less. But with 100 000 soldiers the spatial workers went from 17 ms
to 29. So the trick in the game was still better than the engine, and that is no way to send anybody's scouts home.

**What the scouts knew.** That almost nobody in an army needs a list of neighbours. Every soldier got one as far as it sees, some
hundreds of friends, to read none of them: its code only wants the push of those who touch it, and the enemy. The engine could
not know. Now the type says it, one line: `list: false`. The worker gathers only who pushes, 15 px round, and looks for the enemy
apart.

**Then the looking had to be cheap.** The first version sorted all 100 000 every frame in each worker, and looked in JavaScript:
29 → 26, a disappointment. Now each worker marks the cells of the grid where the enemy is. No marked cell in reach, and the look
is over: three out of four end there. For the rest, WebAssembly walks the marked cells outwards. And one more thing the
counting showed: at the front a look went through 1 600 names to find 110 enemies, and the soldier beside it went through the
same 1 600. So the first to come to a cell copies the enemies out of it, and the others read the copy. 26 → 17.

**Where it stands.** With 20 000 soldiers, 5.6 ms with scouts and 4.3 without. With 100 000, 16.5 and 17.0: the scouts still win by
a hair, and everybody else who writes a crowd gets this with one line instead of two hundred.

**Two finds on the way.** A soldier born in a dead one's slot was seen for some frames where the dead one lay: the first
version of the search fell for it, and there is a test for it now. And the ordinary list misses a neighbour now and then, on
the diagonal, near the edge of its range: that is N-728 (the diagonal neighbours a list misses), open.

## Saturday 26 December 2026 — A Shadow Belongs to Whoever Casts It

**What was wrong.** On a machine whose GPU could not keep up, people walked away and their shadows stayed on the floor.
It showed in the war demo, drawn in software: the shadow maps were drawn in the first frames and then never again. Fast
machines never showed it, and the engine is written on one.

**Why.** The lighting worker prepares the shadows one frame ahead, and there is a good rule: never draw shadows newer
than the sprites on the screen. A slow renderer always found a pack one frame too new, refused it, and said "next frame".
The next frame found the same. The pack it needed, the one before, was sitting in the other slot all along; the lighting
worker's plan had said to look there, and the code had kept only half of the sentence.

**Now it looks in the other slot (N-726, the light slot before the newest).** One bit tells the renderer whether that
slot is being written over. The rule itself did not move.

**What the measuring found.** The first account said it only happened with the light computed every frame. Not so: at
`updateInterval: 2`, which Predator and the barrio use, a camera jump could start it too, and it lasted as long as the
renderer was behind. That has its own test now. On the owner's PC, Predator filled with shadows on the Radeon skipped the
maps on about half of its frames. Now it draws them all, and pays for it: 38 → 35 frames a second. On the GTX 1650,
which holds 60, nothing changed.

**What to remember.** Some of the old speed on slow GPUs was shadows nobody drew. A comparison with v0.24.0 on one of
them will read slower, and that is not a regression.

## Friday 25 December 2026 (night) — Everybody Alive, Sitting Together

**The want.** To know where pre-render's 6 ms went in the ecosystem demo. Most of that loop is already WebAssembly SIMD,
so the code was not the slow part. The memory was. The engine handed out an entity's id 8 places after the one before
it, since 2025, so that two workers creating things at once would not step on each other. The processor reads memory 16
values at a time, so with a half-empty pool it read 16 to use 2.

**Now they come one after another (E-722, consecutive ids).** The interleaving is gone, and with it a parameter nobody
needed. On the owner's PC the ecosystem demo's pre-render goes 6.3 → 4.4 ms, spatial 4.2 → 2.7 and logic 5.5 → 4.2.
Balls: pre-render −32 %, logic −21 %. On GitHub's machines boids' logic drops 34 to 42 %. BunnyMark and a crowded
Predator stay as they were: their pools are full, so there were no gaps to close. A new game gets it without a line of
code, because almost every game asks for a bigger pool than it fills.

**The surprise was in the ticks.** A type with `tickInterval = 10` should think a tenth at a time, on every frame. With ids
8 apart it used 5 of the 10 turns: one frame thought double and the next did almost nothing. Now the turns are even, as
the option always promised, and that costs. In a small ecosystem on GitHub logic goes up 9 to 11 % on average, on 16
machines of 16. A run with ids 9 apart, even turns with the gaps left in, went up 22 to 32 %, so the turns are what costs,
and the closed gaps give more than half of it back. It stays: that is 0.2 ms more of logic against 0.8 ms less of
pre-render, and on the owner's PC the heavy frames got lighter.

**What is left.** If thinking in groups is cheaper, the engine could group on purpose. That is E-723 (ticks bunched on
fewer frames), an idea and nothing more for now.

## Friday 25 December 2026 (evening) — One Plant Dies, and Only Its Neighbours in the List Get Looked At

**What was left from the morning.** The meadow's 200 000 plants could not say they stand still. The spatial grid was
glad of it, but pre-render put all of them in their cells again each time one was born or eaten, 8 to 16 ms a frame. That
was E-721 (pre-render's grid of static scenery), and it is done.

**The grid remembers now.** It keeps which cell each plant is in, and the marks the spatial workers already used, a
count for every 64 entities, tell it where something changed. A death looks at 64 plants and not at 200 000. A cell that
runs out of room keeps a short list, and the whole grid is built again only when the population has doubled, fallen to a
quarter, or mostly ended up on lists.

**The trap was in time, not in space.** Pre-render draws the logic frame before the newest one. Had it read today's
marks while it drew yesterday's plants, it would have ticked off a birth that its frame did not have yet, and that plant
would have stayed invisible until something else changed next to it. So each captured frame carries its own copy of the
marks.

**The numbers, on the owner's PC.** In the scene made for it, 200 000 still sprites with 300 born and 300 dying a second,
pre-render goes from 8.8 to 0.6 ms. In the ecosystem demo with its plants marked as static, from 15.9 to 5.3. And the
flag pays there at last: against the demo as it was, spatial goes from 21.6 to 3.6 ms, pre-render from 7.9 to 5.1, and
the browser spends 36 ms of CPU a frame where it spent 69. A world where nothing changes costs what it did, and its
picture is the same to the pixel.

## Friday 25 December 2026 — A Meadow of 200 000 Plants, and Nobody Looking at the Ones That Do Nothing

**The want.** An ecosystem: 20 000 animals walking among 200 000 plants that are born, eaten and born again. Almost
nothing in that field changes from one frame to the next, and the engine still went over all of it: logic on every
birth and every death, the spatial grid on every frame. Two changes, measured on a Linux container first and then on
the owner's PC (the GTX 1650, `--src`, paired runs from worktrees).

**A list built only on the frame that reads it (E-717, tick buckets; PR 69).** A type on a `tickInterval` of 200 is
split in 200 buckets, one a frame. Each time a plant was born or died, every logic worker built all 200 to read one.
Now the change leaves them stale, and each is built on the frame that ticks it. In the scene made for it, the first
logic worker goes 6.19 → 3.88 ms (−37 %) and the second 3.23 → 0.27 ms (−92 %). In the ecosystem demo, with both
changes in, logic goes 12.2 → 9.6 ms.

**Memory asked for and never used (N-725, the buckets' length).** Each of those buckets was as long as the whole pool.
The pages were never written, so no RAM was lost, and on Linux it looked like nothing. Windows counts memory when it
is reserved: the page's process goes from 828 to 475 MB committed at 200 000 plants, and from 2 214 to 1 157 MB at
700 000.

**What stands still stays in its cell (E-720, still sprites in the spatial grid; PR 71).** The owner's idea: something
that does not move should be put in the grid once. The sprites of a type with `static isStatic` stay in their cells
now, and a worker looks at one again only when it is born, dies, moves or is hidden. With 20 000 walkers among 200 000
still sprites, 300 of them born and 300 dying a second, spatial goes 10.0 → 6.9 ms with one worker and 9.8 → 4.3 with
two.

**What lost on the way.** Two attempts at the walkers instead of the plants. Counting only the ones that change cell
made the grid step 30 % cheaper, but the neighbour search that follows gave part of it back, and two workers came out
31 % slower (E-718, only the entities that change cell). Writing just the pose of the ones that stay in their cells
won 4.8 % for about 180 lines, and the owner said no (E-719, the pose alone).

**What is left.** The demo's plants cannot take the flag yet. With it spatial falls from 19.3 to 4.4 ms, but pre-render
climbs from 9.4 to 17.6, more than a frame at 60 FPS: it places every still sprite again each time one is born or dies.
Placing only the ones that changed is E-721 (pre-render's static scenery), and it is open.

## Monday 21 December 2026 (late night) — A Video Worth Putting at the Top of the README

**One engine frame at a time.** The README opens with the Buenos Aires demo now: an animated AVIF at 60 FPS, filmed by
`tests/bench/recordVideo.mjs`, which steps the engine one frame at a time (`manualStep`) and screenshots each, so no
frame is ever dropped, whatever the light costs. Its `--root` serves another folder, so a worktree of an older revision
films the same view, frame for frame, before and after a change.

**Branches that stopped fighting.** Watching the first cut, the trees shimmered: their branches swapped places from one
frame to the next. Each tree's six branches stand on the same foot, so pixel depth's last bits (the instance's place in
the batch, which wraps every 128) were all that ordered them, and a tree whose branches crossed a multiple of 128 drew
the later ones behind. The .lpc characters' layers had the same trouble and the same cure: each attached decoration
now knows its place in its parent's list and the list's length, and takes its step from there.

**People on the roofs.** With twice the crowd, people stood on top of the houses they were behind. Past 65 534
entities, an entity's id carries a high part in the same word as its zIndex band, and the depth read that word whole:
every entity past that index went to the front band. The depth now reads the band alone, and the video has 60 000
people where the first cut had 30 000.

**The barrio's own police.** The crowd had one riot police officer in eight. Now it is everyday people, and one in 150
is an officer of the city's police on foot, an .lpc character walking the same errands.

## Monday 21 December 2026 (evening) — v0.24.0: Logic Looks Only at What Changed

v0.24.0 gathers the days since v0.23.0. The frame logic hands pre-render copies only what moved: a SIMD copy, a
position apart from its rotation, still children, still bodies and a still world left out (the entries of 20
December). Box2D's threads fit a two-core laptop and the free camera zooms in one place (the night of the 20th). A
cached floor scrolls instead of being painted again (the 21st). The traces at the stress scenes' edges found the
agents that read the clock (the morning of the 21st). And the JS → WebAssembly + SIMD plan (the next entry): seven
loops that looked at every entity every frame now ask a kernel for the few that need work. And the guide and the
types were read against the code (the next entry).

## Monday 21 December 2026 (night) — The Guide Says What the Code Does

An agent read every page a game developer reads (the README, docs/guide/, types/weed.d.ts) against the code, and
touched nothing. It found examples that imported the engine by a repo path where a game has `WEED`, layers used and
never declared, a messages example whose entities had no collider, fields set in `onSpawned` that another logic
worker never sees, the types missing Transform's instance pose and declaring 16-bit id arrays the engine fills with
32-bit ones, and history ("as before", "used to", tables of old names) a first-time reader has no use for. Three
agents, one per group of files, fixed the pages; the code took one spelling per key: `physics.numberOfPhysicsWorkers`
only, the `LAYER_*` ints only, the ray's shapes from `Collider.shapeType`. Fields in the examples are class fields,
which the guide's type check reads (`checkGuideExamples`: 262 fragments, none failing).

## Monday 21 December 2026 (afternoon) — Loops That Hand the Boring Part to WebAssembly

**One loop at a time (JS_TO_WASM_SIMD_PLAN.md).** Ten JavaScript loops that still walk every entity every frame were
the next candidates for WebAssembly with SIMD. Each one has to pass three gates: it must cost something on record, the
kernel must beat the JavaScript in Chrome with the same output to the bit, and a scene must get faster. Each one runs
in its own lane, and GitHub's machines run the suites on Linux, ARM and Windows while this PC measures.

**Characters that stand still are almost free to face (WS-1).** Every frame the logic worker asks each directional
character which way it faces. One that faces its velocity and stands keeps the direction it had, but the loop still
read all of its columns to find that out, and in a crowd 97 % stand. Now a kernel goes through the list four ids at a
time and hands back only the ones that may change; the JavaScript loop runs only on those. With 200 000 characters with
bodies, logic went from 11.4 to 9.0 ms a frame (−21 %). When everybody walks the kernel would keep almost everything,
so the pass backs off for 1, 2, 4 … 32 chunks before it tries again, and that case is no slower.

**Four rows that are rarely alike (WS-2).** The pre-render worker writes one row per sprite. Four rows can be written in
one go only when the four sprites have consecutive ids, one texture and no animation. With a moving camera only 12 % of
the rows in the bunny scene were like that, and none in Predator: its people are animated and its props take turns
between four textures. The kernel was never written.

**Bullets crossing empty floor skip the ray (WS-3).** Each bullet casts a ray along its step to see what it hits. In
the bullet storm two thirds of the steps stay inside one grid cell with nothing in it, and the ray still did its six
divisions. Now a test with the ray's own first and last cells goes first: one cell, nobody in it, no ray. The plan
asked for four bullets at a time, but a plain test that stops at the first cell the step leaves was faster than four
lanes that each still branch. Misc went from 10.8 to 8.4 ms a frame (−22 %) at 150 000 bullets, with the same bytes out.

**Water that is all on screen (WS-8).** LiquidFun's particles off the screen could be culled four at a time, but in the
water scene the camera sees the whole tank: none is off screen. The kernel was never written.

**Baking the atlas's normal maps in C (WS-9).** When a scene loads, the atlas bakes each sprite's maps: it fixes the
outline of the height map, then derives the normals from the heights pixel by pixel. Both loops now run in a
WebAssembly kernel, four pixels of a row at a time, and write the same bytes as before. A cold bake of the heights set
went from 330 to 230 ms (−30 %): the outline fix from 44 to 14 ms, the normals from 111 to 45 ms. Copying the normals
out of the kernel cost as much as computing them, so the page reads them where the kernel left them.

**A neighbour test that was not worth its own export (WS-10).** The spatial worker's gather could test four ids' ranges
at a time. It was 11 % faster in the dense case but a little slower with Boids in every run, and the whole spatial
frame did not move. It was not kept. Then the combination: the range test in float32, four ids at a time in crowded
cells and one at a time in small ones. On a replayed frame it was 24 to 43 % faster in Chrome, here and on the ASUS,
and faster on every GitHub machine. In the scenes it moved nothing that counts: Boids tied, Predator 2.6 to 4.1 %
below its floor. The frames it was timed on hold the Predator mix, not the real flock, and in the flock's profile
the float32 gather was no faster. It was wired, then taken out again.

**Knowing who left the screen without asking everyone (WS-5).** onScreenEnter and onScreenExit used to ask the camera
about every listener every frame, though almost nobody crosses the edge in a given frame. Now a kernel tests four ids
at a time, in doubles with the camera's own arithmetic, and stops at the first one that crossed. JavaScript tells
that one, the same hook in the same order, and asks the kernel to go on. The bytes that remember who was on screen
moved into the engine's shared memory, so the kernel reads them where they are. With 350 000 listeners logic went
from 8.3 to 2.4 ms a frame (−71 %).

**Children placed the way logic composes them (WS-7).** A child is an entity riding on another: a gun in a hand, a
turret on a tank. Every frame pre-render worked out where each child goes, in doubles, while logic had already
composed the same pose in floats. The two disagreed in the last bit, so a scene at rest with turned children never
looked still to pre-render and was drawn again every frame. Both passes now run in one kernel, four children of a
parent at a time, with logic's arithmetic in the same order: the rows agree with logic's to the bit, the still frame
holds again, and the passes cost 74 to 84 % less. Pre-render in the children stress scene went from 2.08 to 1.59 ms a
frame (−23 %). The children's data moved into the engine's shared memory: about 110 bytes an entity.

**Animations that cannot end this frame are not asked (WS-4).** A type that listens for onAnimationEnd made logic
look at every animated entity every frame, though almost all of them loop. Now a kernel reads the loop byte of sixteen
entities at a time and only those that play once get the clock test; the rest of today's code runs on the few left.
In a crowd of 100 000 .lpc characters that listen for ends, logic went from 7.5 to 6.4 ms a frame (−14 %).

**Footsteps that know when the next one comes (WS-6).** onAnimationEvent stays exactly as it was. Underneath, each
.lpc character now remembers when its next step with an event comes (a column of its own, reset by play, loop, turn,
asset and restore), and a kernel skips everyone whose next event has not come yet. In a crowd of 100 000 shooting in a
loop, logic went from 10.0 to 4.0 ms a frame (−60 %). On the way the lane found that a kernel's two small local arrays
had become a fixed address in the first 64 KB of memory, which Box2D or the render queue own: with a big crowd it
overwrote Transform.active. The lanes now stay in registers, and a test checks that the kernel writes nothing but the
columns it is given.

**No kernel keeps a stack frame.** That bug could not be seen in the built module: the optimizer turns a stack pointer
nobody writes into a constant, so the frame becomes a fixed address and the module looks clean. The compiler sees it,
so the build now asks it to refuse any kernel function with a stack frame and to name it. A test builds two kernels
broken on purpose, one with a local array and one with a static, and both are refused.


## Monday 21 December 2026 (morning) — What the Traces Found at the Edges

**The map is done (E-679).** Every stress scene was pushed until a frame missed 60 FPS, on the GTX 1650 and on the
Radeon iGPU, with WebGL and with WebGPU (docs/internal/reports/EDGE_MAP_2026-12.md). Then the whole trace kit ran at
each GTX edge on current code: a CPU profile of the worker that broke, its garbage, its deopts, its tiers and the GPU's
draws. Most edges are WebAssembly kernels, Box2D or the scene's own code. Two were plain engine JavaScript.

**Agents waiting for a path (E-704).** In the navigation scene, 58 % of logic's frame went to one check: is this
agent's path request still fresh? Each waiting agent asked the clock (`performance.now()`, a few hundred nanoseconds)
every frame. Now it reads the frame's own wall time, which the worker already keeps. Logic went from 10.0 to 3.2 ms a
frame, and the scene holds 101 888 agents instead of 25 856.

**A queue that did not help (E-705).** At the particle scene's edge, 63 % of the renderer went to the list of GPU
particles to draw: one word per particle, written and sent again from the first call that changed. I made the list a
queue on its ring, so that calls ending oldest first would only move its head. All the films looked the same, and the
renderer did not get faster. In that scene each shot is two muzzle flashes that live 50 ms and sparks that live up to
100 ms, mixed together. A flash ends while older sparks still live, so the first change is near the start of the list
on almost every frame. A queue helps only effects that end in the order they were emitted, and those scenes are limited
by the GPU, not the renderer. The change was not kept.

**A scorch in the wrong place (N-723).** On WebGPU, LPC Blast's explosion marks also showed up at the top left of the
world. A shared picture's changed rectangle was uploaded with its corner in the size argument, where WebGPU ignores
it, so every rectangle landed at the texture's origin. The corner now goes in the destination's `origin`.

## Monday 21 December 2026 — A Floor That Scrolls Instead of Being Painted

**The barrio's last look (DX-BARRIOS).** Parque Chas at its edges: 40 000 people by day on the GTX 1650, a whole
neighbourhood in view on the Radeon iGPU. With that many people, physics and spatial set the pace, not the drawing.
On the GPU the floor stood out. It is one procedural shader (asphalt, kerbs, cobbles, the sidewalks' wear) drawn under
everything, and it took half of the GTX's frame and a third of the Radeon's.

**A camera that moves paints only what came into view (E-703).** The floor was already cached (E-504): painted into a
texture once and copied while the camera held. But a camera that follows a player never holds. After two moving frames
the cache gave up, and the floor's shader ran on every pixel of every frame again. Now, when the camera only moves
(no zoom, no roll), the texture is shifted by whole screen pixels and only the thin strip that came in at the edge is
painted. Sprites already snap to whole pixels, so the floor does the same and nothing shows the seam. With the barrio
under a drifting camera, the GPU time of a frame went from 15.1 to 10.9 ms on the Radeon with WebGL and from 14.8 to
10.0 ms with WebGPU. On the GTX the floor's 2.1–2.6 ms draw became a 0.04 ms copy. Pixi has no scissor, so the strips are
two quads; where a pixel's centre lands exactly on a tile's edge they can round one step differently from one big quad,
a difference of 1 in 255 on about 250 pixels of a frame.

## Sunday 20 December 2026 (night) — Two Physics Threads on a Two-Core Laptop

**The ASUS again.** The old test laptop (i7-7500U: two cores, four threads, 15 W; Intel HD 620; one stick of DDR4)
was formatted, stripped of Windows' background work, and given WeedJS. Its edges at 60 FPS, WebGL: Predator 11 200
civilians and soldiers, lpcCrowd 84 000 characters. The GTX 1650 machine holds about four times Predator's crowd and
twice lpcCrowd's characters. What broke first was not the GPU. In Predator it was physics' tail: at 11 200 its
step took 2.4 ms on average and 6 ms at the 99th percentile; at 12 000 one frame in a hundred took 69 ms. In lpcCrowd
it was logic's tail, with no garbage collection inside its long frames: the same code as in a normal frame, running
slower.

**Four threads for four CPUs was too many (E-663).** Since the workers stopped waiting for each other (E-661), they all
start their frame on the vsync. Predator asks for about a dozen threads, and Box2D's four were taking cores the others
needed. With two Box2D threads Predator held 12 000 instead of 11 200. With one, physics could not solve the step in a
frame anymore. The physics-only scenes held the same with two threads as with four: ballsHeavy 7 500 balls, freeBodies
32 000 bodies. On the 16-thread Ryzen, fewer than four had lowered Predator's capacity. So a game that does not choose
now gets half the machine's logical CPUs, from 1 to 4: two on the laptop, four from 8 logical CPUs up.

**The kernels that slowed in v0.23.0 (E-693).** measure:all had flagged five kernels slower than v0.22.0 on two machines
or more. textureUnion and pictureUpload (−15 to −27 %) pay F13's wake-up notify on the texture's change record twice
an operation, about 25 to 50 ns each: a texture is marked a few times a frame at most. hasLineOfSight (−3 to −5 %) is
N-679, the rays made to agree with Box2D's: the walk now holds each cell to the grid, so bodies outside the world are
met. It shows on the laptop too, once each run is compared with runs of its own speed: the laptop runs that kernel at
one of two speeds, about 18 % apart, decided per process. spawnPath's 10 to 30 ns a spawn could not be pinned to a
commit: the laptop reads it ±20 % from one run to the next.

## Sunday 20 December 2026 (evening) — The Free Camera Zooms in One Place

**The wheel's zoom (N-717).** The free camera, the one a scene turns on with `Camera.setFree(true)` to pan with WASD
and zoom with the wheel, eased its own zoom. Every frame it set the zoom and the position so that the point under the
pointer stayed put. That was a second ease beside the drawn camera's, about 60 lines of it, and it was drawn a capture
late, since a set goes through logic before pre-render sees it. Now two camera words hold a zoom anchor: the pointer's
offset from the canvas centre. The drawn camera eases the zoom about it, keeping the world point under the anchor on
its pixel. The free camera only follows its point. The aim depends only on the words and the zoom now, so a frame drawn
from an older capture aims the same. In littleCity, clips of the pointer's spot taken through each ease show the same
feature under the pointer from start to end, as before, with one ease instead of two.

**A position set that did not hold (N-716).** Writing the free camera's docs showed a bug. With the free camera on,
`setPosition(x, y)` and `Camera.x = …` were undone at the next frame: the free camera's follow of its old point counted
as a new follow after the set. Only `centerOn` moved the point. Now every position set moves it, after the world's
clamp.

**Pre-render's draw word (N-722).** E-687 and E-688 had the sprite pass write each sprite's height and turn into two
vector registers. In the run of four, V8 kept the third one on the stack, a store and a load each run. One register
holds both now. In the kernel, 700 000 sprites: 3.20 → 3.03 ms; the scenes, bound by other work, are unchanged.

**Columns a line apart (E-691).** Each column now starts a cache line past the line after the one
before, so two columns never share an address modulo 4 KB. Before, with an entity count that was a multiple of 1 024,
a store to one column and a load from another could look alike to the processor, and the load waited (4K aliasing).
In the kernels: preRenderEmit at 16 384 sprites −16.5 %, collect −1 to −3.5 %. In the scenes it is neutral. A first
keyedPack run of 4 pairs read +4 % and 8 pairs read +1 to +2 %, worse in half the pairs: noise.

**A turret one tick ahead, then none jumping (N-714).** The turret that orbits its hull in parentFollowScene, the hull
with a body, was drawn one tick ahead of its hull in 351 frames of 481 and two in 130, up to 2.4 px. The hull is drawn
from physics' pose; pre-render placed the turret on it with the local pose logic had written last, which could be a
frame past the one held. Now logic copies the local pose of each child under a body into the frame it captures, for
three captures after a local write, and pre-render uses that copy. The probe reads one tick in all 481 frames, 1.2 px at
worst: that tick is the hull's, whose teleport physics takes a step later; with no body it reads 0. A child whose
locals stand still copies nothing. parentStress with 54 000 entities: pre-render +1.0 %, inside the noise.

**Children that did not move were copied anyway (E-698).** Since E-692 logic copies only the entities marked as
moved into the frame pre-render draws. But ChildLinks marked every body-less child, every frame, after the walk that
places them: under a still parent all of them were copied again. Now the walk (childCompose.c) loads each child's pose
before it stores the new one, compares them bit for bit four lanes at a time, and marks only what changed: moved for
x and y, turned for the rotation and z. In the capture, 24 000 still children: 54 → 3.6 µs. In parentStress with
40 000 still parents and 8 children each, logic went from 5.5 to 3.9 ms, in all four pairs.

**Bodies copied whole (E-695).** The copy of each logic frame took every class with a body whole, every frame,
because physics moves bodies and nothing marked them. The row planned to move every reader of a body's pose in that
copy to physics' ring. A smaller route: physics already lists the bodies each step moved (the spatial grid reads
that list), so after each publish it sets their marks, and the copy takes bodies by their marks like everything
else. In predatorCrowd's profile the whole copy (23 ms a second) went and the copy by marks costs 16: logic 2.22 →
2.01 ms a frame. ballsHeavy, bound by physics, did not notice the marks.

**A summary for each 4 096 entities (E-701).** E-699 split the copy's marks in two, so a world standing still
read three bytes an entity a frame instead of two. Now one byte per block of 4 096 entities says whether any slot of
the ring still lacks one of them. A block with nothing pending runs a loop that reads only its marks, with no fence and
no copy pass. In Node, the gain at 400 000 still entities depended on how V8 laid out the one function: four shapes
of the same loops read −11, −27, −44 and −2 %. Chrome, which decides, read −36 %, back to where E-697 left it.

**The row index written where the rows are (E-702).** Since N-678 a halo, a light or an attached decoration is drawn
at the pose its entity's sprite was collected at, which pre-render found through an index of every row built in
JavaScript each frame (`_indexRows`, 8.5 ms a second in predatorCrowd). The collect kernel now writes the index as it
writes the rows: a run of four sprites is one SIMD store. Written in every frame, though, it cost BunnyMark's collect
10 to 12 % with nobody reading it, so the kernel writes it only in a frame after one that asked; the first frame that
asks still builds it in JavaScript. With the index on, its cost fell to about a fifth where rows are dense, and to a
tie where 25 000 rows lie strewn over 250 000 entities: there the scattered stores miss the cache as the walk did.

## Sunday 20 December 2026 — A Bunny That Only Moved Copies Only Where It Went

**Marks by column group (E-699).** After E-697 the copy for pre-render was as fast as the memory: about 15 ns a cache
line, and an entity that moved touched ten of them, its x, y, rotC, rotS and z read and written into the slot. But
`setPosition` changes only x and y. The pose now carries two marks, a byte each: `Transform._poseMoved` for x and y,
a new `_poseTurned` for the rotation and the height. The setters mark their group, a spawn and the child walk both, and
the kernel copies each group where its own pending bit is set: four cache lines instead of ten for an entity that only
moved. A bit per group in one byte was the first idea and the wrong one: the capture clears a mark with a plain store,
so a turn marked between its read and its clear would vanish with the move it took. A byte a group keeps E-697's
argument whole, each byte stored 1 by every writer and cleared only where it was read set.

In Chrome, at 400 000 entities, µs a capture: everything moving 1 779 → 1 335, 10 % moving at random 1 265 → 954, 10 %
turning 1 265 → 1 048. What it costs: a world standing still scans a third byte an entity (52 → 83 µs), and entities
that move and turn in the same frame copy everything and scan more (+4 to +8 %). bunnyMark with 400 000 bunnies: logic
5.5 → 4.8 ms (−13 %, better in 4 pairs of 4).

## Sunday 20 December 2026 — A World That Moves Pays No More for Its Picture

**The copy of what moved, in WebAssembly (E-697).** E-692 made logic's picture for pre-render copy only the entities
that moved, in JavaScript, four marks a word. Where every entity moves (bunnyMark) that cost logic 15 % at 400 000:
the method, the mark, and a copy that scans and writes the marks. The owner asked whether it ran in WebAssembly with
SIMD. It did not, and by our own rule it should have from the start: neither the plan nor its review asked the
question. The kernel (`wasm/captureMarks.c`, in `engine.wasm`) reads sixteen marks in one vector and copies four
poses of a column at once, whole when all four moved and merged with the slot's (bitselect) when some did. In
Chrome, at 400 000 entities, µs a capture from E-692's JavaScript to the kernel: nothing moving 216 → 82, 10 %
moving scattered 1 968 → 1 025, everything moving 1 888 → 1 438 (the whole copy 1 430).

The review found a hole E-692's JavaScript had too: on x86 a read may pass an earlier write to another address, so the
capture could read a pose before its cleared mark was seen, and a mark another thread set again in that window was
wiped: the slot kept an old pose until the entity moved again. The kernel now takes a chunk's marks, fences once if it
cleared any, then copies; a chunk with nothing pending for the slot skips its copy. The fence itself costs about 1 %,
the second pass over a chunk up to 8 % where the movers are scattered, and a still world copies in half the time (111
→ 57 µs). In the scenes, against E-692: bunnyMark 400 000 logic 7.3 → 6.0 ms (−18 %, better in 4 pairs of 4, and
better than before E-692's 6.6); 600 000 bunnies with 90 % still 2.1 → 1.6 ms.

## Sunday 20 December 2026 — v0.23.0: A Turret That Stays on Its Hull

v0.23.0 gathers the backlog's last days (the entries of 17, 18 and 19 December below: physics queries answered the
next frame, Ray and the grid answering as Box2D does, bunnyMark's renderer a third lighter, things attached to a
sprite drawn where it is), the night of the 20th (the next entry: Pixi copying only what moved, a character in a
quarter of the memory) and the work on the APC demo and on the picture logic hands pre-render (E-692), this entry.

**A turret that stays on its hull, with physics or without (N-700, N-701, N-711, N-712).** The owner's APC demo
shook: the hull, moved by `this.x` in its tick, and its turret, a body-less child, trembled under a following camera,
and the turret seemed to vanish now and then. Three causes, each fixed where it lives:

- *Two workers, one picture.* Logic, physics and pre-render all wake on the vsync and none waits (E-661), so whether
  pre-render read logic's frame of this vsync or the one before was a coin toss each frame, and the camera and the
  entity it follows could come from different frames. The last logic worker to end a frame now copies every pose and
  the camera into a ring of three slots, and pre-render draws the frame of the vsync before, whole: a picture that never
  mixes two frames. It costs no lag we can measure (input to screen 35.6 ms before, 35.3 after, in Predator). The copy
  takes only each class's live span, the life column only when someone died, and pre-render looks for despawned
  entities only then. It is not free: about 7 µs of logic's frame for every 1 000 live entities (0.44 ms with 60 000
  bunnies), the memory's speed rather than the copy's (the same bytes move ten times faster when they sit in cache).
- *Children placed by the wrong worker.* The physics worker composed every body-less child after its own step, so a
  turret stood a tick off a hull logic had moved, and a scene without physics had nobody to place its children. Logic
  composes the trees now, right after its ticks, so parent and child always come from the same frame, Box2D or not.
  The walk is WebAssembly only, four children at a time in SIMD with its own sine and cosine: 4 000 children cost
  19 µs instead of the JavaScript's 70 (25 instead of 126 when they turn).
- *Two writers on one column.* With a RigidBody, logic's pose setters wrote the columns Box2D publishes a body's pose
  from, and physics wrote back the pose of the step before: the hull jumped 0, 4 or 8 px. Physics keeps its own copy
  of every pose now (16 bytes a body), logic's teleports never touch the columns, a body at rest keeps its pose's exact
  bits, and a body that falls asleep is not written again.

The probe that counts frames where the hull stalls went from 22 or 23 in 600 to 0, with a body, without one, and with
physics off; the turret's offset from its hull is 0 in every frame. Filmed beside v0.22.0 with the demo's own art, no
frame drops the turret: the "vanish" was the shake. The APC scene is a demo now. The debug overlay draws the same
held frame (N-718): the owner saw the selected APC's box still shaking around the steady sprite, because the box came
from logic's newest frame.

**The picture copies only what moved (E-692).** The whole copy cost 7 µs a frame for every 1 000 live entities,
moving or not: 3.5 ms at 500 000. Swapping buffers instead would have needed two names for every pose (one to read,
one to write) or a logic that waits for pre-render, and the owner wanted neither. So the pose is read as always
(`Transform.x[i]`) and written only through Transform's methods (`setPosition`, `setX`, `setRotation`, the new
`moveBy`) or the entity's setters, and each write marks the entity in a byte beside `life`. The capture turns the marks
into one pending bit per slot and copies only those entities: an entity that moved once is copied three times, then
never again until it moves. A column written by index (`Transform.x[i] = v`) is read by logic but not drawn,
so the types declare the pose columns read-only, a lint rule names the write, and the debug build names the
class once. Bodies are still copied whole, since physics writes their pose without marks (E-695 takes them out).

What it buys and what it costs, measured: 600 000 bunnies with 90 % standing still, logic's frame 5.5 → 2.1 ms (−62 %),
the renderer and pre-render a few per cent lighter too, the browser's CPU a frame −12 %. bunnyMark, where every bunny
moves every frame without a body, pays for the method and the mark: logic +15 % at 400 000 (6.6 → 7.5 ms). Chrome's
profile showed why the first try cost +20 %: two small helpers that read "is physics there? any static scenery?"
stayed calls in Chrome although Node inlined them; two shared words read inline made `setPosition` itself inlined
into the bunnies' loop. What is left is that loop reloading Transform's columns for every bunny. Predator, whose
crowd has bodies and is still copied whole, did not move (logic 0.83 → 0.86 ms, every worker within noise). The probes
stayed where N-701 left them: no frame missed, the turret's offset from its hull 0 in all 601. A review before
the merge found a slot that could keep an old pose one frame in three after a pause; it was fixed with a test that
fails without the fix.

**The camera follows what is drawn.** `Camera.followEntity(index, smoothing, lookAheadSec)` and `Camera.follow(x, y,
smoothing)` are one call each: the follow is a mode, eased once a drawn frame in pre-render toward where the entity
is drawn, the same with a body, without one or without physics, and the same share of the way a second at 60 or
144 Hz. A new follow starts on its target and eases from there. The getters and the screen helpers read the drawn
camera, so what a script asks is what the player sees. The demos and the guide's first game moved to the one call.

**Something about processors, learned on the way (E-691).** Transform's columns sit one after another, so with 1 024,
2 048 or 4 096 entities every column starts at the same address modulo 4 KB. The CPU then mixes up a store to one
column with a load from another (it checks only the low 12 bits) and makes the load wait, and more than eight columns
fight over the same cache sets. Measured on this Ryzen: the child walk 3x slower, the sprite collect 10 to 26 %, the
emit 7 to 12 %, bunnyMark's pre-render 9.5 % at 65 536 bunnies; physics, bullets, spatial and the capture not at all.
The fix (a cache line between columns) comes next, on its own branch.

## Sunday 20 December 2026 (night) — Pixi Copies Only What Moved, and a Character Is One Row

**Pixi copies only what moved (E-686, E-687, E-688, E-689, E-690).** At 595 000 bunnies the limit was still Pixi's
own CPU work. A moving pose block went from the queue into a held block, and from there into Pixi's copy; and every
frame Pixi scanned every row for a turn and for a z that changed, in a scene where nothing turns. Now a moved block
goes from the queue straight into the copy, and pre-render's keyed header carries a word every pose writer or-s into:
no z changed, nothing turned. Pixi reads it and skips both scans. Its step went 6.4 → 4.0 ms (-38 %), -39 % at
700 000. It is not free: pre-render pays 0.35 ms at 700 000 (+5 %), likely the or inside each writer's loop (N-722).
Two smaller ones beside it: the pack leaves unwritten a block whose rows already hold the frame's (-3.9 %, -8.6 % at
700 000), and the opaque pass, which worked out what covers what in one go once every 16 frames, does a sixteenth of
it a frame: Pixi's slowest frames (p99) 14.8 → 12.4 ms. Since v0.22.0 bunnyMark's renderer went from about 12.6 ms to
4.

**A character is one row (E-678, N-704, N-713, N-719).** lpcCrowdScene's edge was memory, not a worker: 10.7 KB a
character, and the 2 GB Box2D and the engine's block share ran out at about 180 000 characters. The render queue
counted every layer of every character as a row (16 a character), so every region sized by rows was as big as the
sprite instances. A piece character is one row now, and only the instances count its layers. Then, one region at a
time, everything a frame fills a row at a time took rows: the poses and their records, the keyed updates, statics
and key bases, the glow rows, the light slots, the GPU queue's sprite region (2 words an instance, not 17) and its
update lists. Pixi's shared rows went from 960 to 320 bytes a character: the opaque pass's frame tables are sized by
the atlas, not by the instances, and a piece root's G-buffer words are written once, not once a layer. 2.7 KB a
character now, 463 MB of block at 179 000 characters. On the way, a bug: with lighting off, the halos added were
dropped where pre-render packs the sprites.

**Two Pixi patches go (F3).** We measured each family of our Pixi patches against a Pixi built without it. The
frame's one WebGPU command encoder made the heavy Predator's renderer 10 to 15 % slower on the Radeon; dual-source
blending for the light edges measured even. Both are gone from the build and from the engine, 762 lines. The
families that cut garbage stay: they help or cost nothing.

## Saturday 19 December 2026 — Odd Numbers, Black Demos, and a Barrio That Can Grow

**Odd numbers past 2^23 read one high (N-698).** The shaders carry some whole numbers in float32 (entity words, face
height codes, normal codes, depth foot codes) and read them back with `u32(x + 0.5)`. From 2^23 on, x + 0.5 is a tie
that float32 rounds to even, so every odd value read one high: an entity with its own shadow off named the next
entity in the ids map, east-facing normals with an odd code turned, and feet sat 1/256 px off. 44 reads in 9 files now
convert directly (one add less each). A new test runs the WGSL on the CPU at 2^23 + 1 and up; a guard keeps `+ 0.5`
away from any carrier that reaches 2^23 (13 mutations, 13 caught). The face and sorted-faces scenes draw the same to
the pixel; the self-shadow scene with shadows off now draws exactly the odd ids it had wrong.

**The WebGPU demos were black on CI (E-671).** measure:all's health job runs every demo on GitHub's Linux machines,
which have no GPU. Six WebGPU demos "drew" there but their screenshots were black. The reading of last week (the loss
moves from scene to scene) was wrong: headless Chromium with SwiftShader loses the WebGPU device at the very first
present, every time, and no switch fixes it. Headed Chromium on a virtual display (Xvfb) with Vulkan and ANGLE on
SwiftShader keeps it. measure:all now runs the six WebGPU demos in their own job that way, on their own backend, and
every screenshot is a real picture. The engine said nothing when the device went: its `device.lost` handler skips the
reason 'destroyed', which it took for its own teardown (N-706, to fix).

**The barrio can grow (stage 7's preparation).** buenosAiresScene's `?people=` was capped at about 19 700 by the old
65 535-entity limit; it now goes to 100 000 (200 000 runs Box2D and the engine's block past the 2 GB they share). A new
`?view=` sets how much of the barrio is on screen. Four capacity entries (people and view, by day and by night) let
the capacity search find where the scene stops holding 60 fps. Nothing changed in the barrio editor.

**Bench windows stay behind the game.** A headed benchmark's Chrome took the foreground every time it opened a
page, and a game in full screen lost it: Playwright makes each page with CDP's `Target.createTarget`, which brings the
window to the front unless it is told `focus: false`, and the runner called `bringToFront()` on top of that. Every
script now launches Chrome through `tests/bench/benchChromium.mjs`, which opens its pages that way. The window sits
behind whatever is in front and still draws at 60 fps there (the launch flags keep a covered page visible); a lint rule
keeps Playwright's own `chromium` out of the scripts.

**The ABAB runner judged Pixi as nobody.** The runner's own example says `--owner pixi`, but its table calls Pixi's
row `renderer`, so the owner matched nothing: a 15 % gain on Pixi read NEUTRAL and a Pixi loss could pass as noise.
`--owner pixi` now names the renderer row. Of the sittings still on disk only one would change, and its record had
already been decided by reading its numbers.

## Friday 18 December 2026 — Shaders Run in Node, and Fewer Copies of Everything

**Shader tests run the shaders (N-691).** About 1 300 asserts matched lines of shader text, so a harmless rewording
broke them and a real bug written in other words passed. The WGSL now runs on the CPU in Node through `wgsl_reflect`
(a dev dependency), with the GLSL twins checked against the same declarations. Four test files went from 287 line pins
to 47 real runs, and 66 planted mutations were caught. 702 asserts in 72 files are left (N-699).

**The particle shaders' numbers written once (N-696).** 84 layout numbers that the GPU particle shaders wrote by hand
(flags, flight and floor fields, frame and life units, word indexes) now come from the same constants the CPU side
uses. WebGL and WebGPU draw the same, 0 of 921 600 pixels apart.

**The mixer says "channel" inside too (F10).** The audio API has said `channel` since 12-14, but the mixer's
internals (the sound manager, the worklet, their tests) still said "bus". One mechanical sweep, about 500 lines, no
behaviour changed.

**Tests that read the source (F12, first pass).** The tests that cut code out of `src/` by text became behavioural
tests or lint rules on the syntax tree; 23 physics tests that slice the Box2D glue by marker comments are next (N-697).

**Each Pixi patch can be switched off (F3).** `buildPixi.mjs --skip <family>` builds Pixi without one family of our
patches, so each can be measured off at the stress edges: one that moves no edge and adds no garbage goes. Two
families are fixes and cannot be skipped. The first round of those sittings runs tonight.

## Thursday 17 December 2026 (night) — A Copy That Never Fit, and Tables Written Once

**The bunnies' opaque rows went up for nothing.** This afternoon's opaque pass change (E-676) sends the opaque rows only
when they change, by comparing them in a small private memory the batch copies into. At bunnyMark 595 000 the GPU
still got 6.8 MB of unchanged rows every 16 frames. Counters in the batch showed that the compare never ran: the
size Pixi's worker gave that memory forgot the tint updates added in N-521, so the rows' copy, taken last, did not
fit and fell back to a plain array that is never compared. Now the size is worked out next to the copies it counts
(E-685). On the GTX 1650 (WebGL) Pixi went from 8.32 to 7.98 ms (-4.1 %, 4 of 4 pairs) and the rechecks send nothing.
The pictures are byte for byte the same on both GPUs.

**One copy of every kernel table (F4, N-695).** Each WebAssembly kernel reads a table of column offsets that its
client fills. Until now the table was written twice, as a JS list and as a C enum, kept in step by hand. Now
`src/wasm/kernelTables.js` holds it once and the build writes the C enums from it. The particle shaders take their
recipe constants from the same layout file. The new `engine.wasm` is byte-identical to the old one.

**Bench scenes that drew less than they said (N-693).** liquidFunStress, spotLightStress and stationarySpatialWide
had a fixed render-queue cap that their own load knob went past, so part of the load was never drawn. Their caps now
grow with the knob. The capacity map's cells for those three scenes need to be taken again.

## Thursday 17 December 2026 (evening) — One Copy of Every Physics File

The physics worker was the last classic script in the engine. Box2D's emscripten glue could only be loaded with
`importScripts`, so every file it needed was written twice: an ES module for the engine, and a classic `*Impl.js` twin
for the physics worker. The physics host also copied the component layouts (Transform, RigidBody, Collider, joints,
chains) by hand. Moving a column in a component meant moving it in the host too, and if one copy was missed nothing
said so (CR-39, the last item of N-303, the "less code" campaign).

**The glue became an ES module.** The Box2D fork now builds the glue with `-sEXPORT_ES6 -sMODULARIZE`. A small post-js
starts each pthread as a module worker from the glue's own URL, so this also works when the bundle loads the glue
from a blob. The physics worker is now a module worker with a real entry (`physicsWorker.js`) that imports the glue
and the host. The host imports the layouts from small modules with no engine imports of their own
(`src/components/*Layout.js`, `src/core/*Layout.js`), so the worker never loads the component graph.

**What went.** Sixteen `*Impl.js` twins (4 133 lines), the old worker entry, and two tests of the classic path.
`src/` went from 506 to 498 files and from 122 349 to 121 639 code lines.

**What it cost.** Nothing that shows in physics. On the GTX 1650, physics stayed within about 1 % of main in all four
scenes: Predator, ballsHeavy, liquidFunStress at `?water=1.5` and liquidFunBodyCouple. Loading from source, Box2D is
ready about 80 ms later on a cold visit, because the page loads more module files before it sends the init. Physics is
not what the boot waits for (the renderer is, at about 3 s), so the first frame moved by +34 ms in the median, inside
the noise.

**Found on the way.** The bundle smoke page silently loaded the debug ESM bundle in place of either debug UMD bundle.
Neither was on its list, so the debug UMD had not really been tested since it came back. Both are on the list now, and
an unknown name stops the page. All eight bundles pass, including a classic-script page that starts the module physics
worker from files.

## Thursday 17 December 2026 — Closing the Backlog, Day Two: Everything Where It Was Drawn, and Bunnies a Third Lighter

Several agents worked the plan in parallel today, each on its own branch, and measured one at a time.

**Things drawn where their sprite is.** Last night's films found four things a frame off their sprite. All four are now
in place:
- The decoration is never a frame off now. It was off in 19 frames before (N-678).
- The trail's newest dot is in place in 293 of 360 frames on the GTX, against 124 before, and never ahead (N-684).
- A recycled slot is no longer drawn for one frame where its last owner stood (N-677).
- The "halo" that last night's entry called a frame behind was the light's pool, and it was a frame *ahead*. Pixi centred
  it on the light's live Transform, which logic had already moved to the next tick. Pre-render now hands over the pose it
  drew the light at. The pool sat 17 px ahead on average; now it sits 0.2 px off, on both GPUs (N-687).

**Asking physics without waiting for it.**
- `Box2d.queryAABBNextFrame` and its siblings answer through an `onPhysicsQuery(requestId, count, hits)` hook a frame
  later. Logic used to wait 6.5-7 ms a frame for a sync query, and now waits 0.1 ms (DX-QUERYHOOK).
- For questions about a zone, `Grid.queryAABB` and `Grid.overlapCircle` answer from the spatial grid in about 5 µs,
  against about 50 µs for a sync Box2D query (DX-GRIDQUERY).
- Ray and Grid now filter the way Box2D does: a category and mask of 0 see nothing, and a target whose mask leaves out the
  query's category is passed over. 340 of 1 500 rays disagreed with Box2D before, and none do now (N-688, N-689).
- A re-shaped body keeps its friction and restitution, and compound triggers stay triggers (N-681, N-682). A world past
  2 GB says so at boot, instead of failing silently on a 32-bit overflow (N-685).

**bunnyMark, a third lighter.** At 595 000 bunnies on the GTX 1650 the limit was the Pixi worker's own CPU work, about
12.7 ms a frame. Three changes went in, each measured alone:
- The keyed pack takes plain rows four at a time with SIMD. The kernel is 75 % shorter and Pixi 13.5 % shorter, and
  DirectionalSprite's Pixi is 19.5 % shorter (E-683).
- Only the pose blocks that changed go up. On WebGPU, Pixi went from 15.5 to 12.1 ms and bunnyMark from 49 to 60 fps
  (E-684).
- The opaque rows are built, copied and sent only when they change. With a still camera, Pixi goes from 11.2 to 7.4 ms
  (E-676).

The bytes sent a frame went from about 15 MB to 5.3 MB, and every picture is identical to the pixel on both GPUs. One
open end: with a roaming, Y-sorted camera, the last change read Pixi 5 % worse in 3 pairs of 4. The A/A runs of that scene
read just as far apart, so the ruler itself is under suspicion (N-694).

**Smaller things that closed:**
- Cold load no longer waits for the atlas pages' PNGs: the hand-over takes 220 → 32 ms in LightBench and 205 → 10 ms in
  Buenos Aires (E-677).
- The decal stamp ring went from 8 192 to 65 536. The renderer holds 60 fps up to 34 000 stamps a tick (N-686).
- Threads waiting on a held word spin a little and then sleep, instead of spinning with no bound (F13, N-669).
- Tests that read the source text became behavioural tests or lint rules (N-690).

**Answered, not changed.** Predator with many more shadows still holds 60 fps on the GPU; physics breaks first. Box2D's
glue runs as an ES module worker with its threads, so CR-39 can delete the `*Impl.js` twins. That work waits on a branch.

**The map of edges** finished its first column: 37 scenes on the GTX with WebGL. lpcCrowd's edge is memory: past
179 000 characters, Box2D and the engine block pass 2 GB. The owner spotted holes in LiquidFun's water at `?water=4`. The
scene draws 20 000 particles of 60 000, because its cap does not grow with its knob (N-693).

**What went wrong.** An internet outage killed four agents mid-work. An installer took every core twice, and everything
measured under it was thrown away and measured again. One agent started a benchmark while another was running. Since
then every heavy step holds the shared lock, and a small watchdog logs any moment with two benchmarks alive.

## Wednesday 16 December 2026 (night) — Closing the Backlog, Stage 0: Does Everything Stay With Its Sprite?

BACKLOG_END_PLAN.md started tonight. Its first stage asks whether v0.22.0, which is published, draws right, before any
speed work.

Since E-661 the simulation of the next frame runs while this one is drawn, and E-675 keeps up to three frames in flight.
So does a mesh, a decoration, a particle trail or a light's halo still sit where it belongs on a sprite that moves? A new
scene, inputsTogetherScene, moves two red squares at 1 200 px/s, so a frame late is 20 px. Each square carries a yellow
mesh, a cyan decoration, a magenta trail and a white halo. A small tool finds each colour in every filmed frame. The mesh
was always in place. The decoration was a frame off in 2-10 % of frames, and N-678's branch brings that to none. The halo is
a frame behind almost always, and it already was in v0.20.0: the lighting worker is late on purpose (E-563). The trail is
the real find. Its newest dot is a frame late in 58-82 % of frames, against 11 % in v0.20.0 (N-684). That one gets fixed
before any speed work.

The rest of the night closed what was small:

- A sync physics query asked while the same thread's own `...Async` call of it is unanswered used to wait forever. It
  now throws and says which forms share a slot (N-676).
- The one-in-seven Predator warning about an animation a sheet lacks was a recycled slot read mid-write. It is fixed with
  a test, then 20 runs and an hour's soak saw it no more (N-671).
- The atlas bake's pixel loops run one loop a pass. LightBench's bake is 16-20 % shorter on both GPUs (E-672).
- A body re-shaped while the game ran lost its Box2D layer and mask. Now it keeps them (N-680). Ray's four casts now
  agree with each other outside the world, and with Box2D at the ray's end (N-679, N-683).
- WebGPU lost about twenty frames the first time something landed, on both GPUs; WebGL lost none. Five pipelines were
  made at first use, and Pixi copied the particles' 18 MB recipe buffer whole at its first bind. The pipelines are now
  built ahead and the buffer sends only what was written, so the first burst loses no frame (E-660).

The map of edges also started. It has 37 stress scenes, each run on both GPUs and both backends, and records what breaks
first in each. Several scenes got their load as a knob for it, and two are new: bunnyMark's bunnies over a world the
camera roams, and the inputs scene above.

## Wednesday 16 December 2026 (evening) — v0.22.0: Three Frames in Flight, and the Night's Fixes

A small release on top of v0.21.0, cut the same day. Its main change is the entry below: the renderer keeps three
frames in flight on a GPU that keeps up, and two on WebGL when the GPU is full. On the GTX 1650 bunnyMark holds
570 000-595 000 bunnies instead of 520 000-545 000. It also carries three fixes found when v0.21.0 was measured that
night:

- A bullet's end no longer throws the misc worker's bullet loop out of its optimized code.
- The animation clock no longer makes 13 KB of garbage a frame in littleCity.
- The decal pages no longer make garbage on Node 22.

Physics' query wake also counts only its own work now. Nothing in the API changed.

## Wednesday 16 December 2026 (afternoon) — More Bunnies: A Third Frame on a GPU That Keeps Up

bunnyMark stopped at about 570 000 bunnies on the GTX 1650, and nothing was full. The GPU drew a frame in 7.6 ms and
was busy 55-64 % of the time at full clocks. Chrome's GPU thread was busy 36 % and Pixi took 12 ms. The lost frames
were ticks the frame pacer (E-97) held back. A tick waits while the frame from two ticks before is still on the GPU,
and a frame's trip, from Pixi through Chrome to the end of its draws, takes about 33 ms. One of Pixi's long frames
(14 ms) on top of the GPU side's 19-20 ms runs over, and the next tick waits. These came in bursts, and garbage
collection had nothing to do with them.

A third frame in flight gives each frame about 50 ms, and the held ticks were gone (E-675). It was not free
everywhere. On the Radeon, which is integrated and already full, WebGL drew 3-8 % fewer frames with three, and every
worker got slower: Pixi took 23-43 % longer. The first guess was Pixi's two alternating sprite buffers, with a frame
writing one that the GPU was still reading. Three buffers changed nothing (7.06 ms both ways), so they were taken out
again. What is left is Chrome's GPU process falling behind, or an integrated GPU taking memory and power from the CPU.
On the same Radeon, WebGPU drew 11-21 % more frames with three.

So the pacer now decides for itself. WebGPU always keeps three. WebGL counts its held ticks over two seconds. If more
than a third are held with three, the GPU itself is short, and it goes back to two. If fewer than a quarter are held
with two, it goes back to three. Here is how it lands:

| Scene | GPU | Frames in flight |
|---|---|---|
| bunnyMark, the sun shadows, the heavy Predator | GTX | three |
| LPC Blast at its heaviest | GTX | two |
| bunnyMark and Predator | Radeon | two |

No scene switched back and forth. What changed:

- **bunnyMark on the GTX:** holds 570 000-595 000 bunnies instead of 520 000-545 000. Now it breaks on Pixi's own
  frame, not on held ticks.
- **The sun-shadow stress scene on the GTX:** draws 3.3 % more frames.
- **The full Radeon:** draws what it drew before on WebGL.
- **Input lag:** no worse anywhere.

The Predator gate read 7-11 % worse twice. Neither pacer held a single tick there in 30 s, so they made the same
choice on every frame, and an A/A run right after swung as far. It was the session's noise.

Fourteen scenes were measured, not only Predator: Misty Field, a Predator at full light and shadow resolution with
96 shadowed lights, LPC Blast with 500 people and 24 lamps (new `?lamps=` and `?shadowsPerLight=` knobs), and the
stress scenes.

## Wednesday 16 December 2026 (noon) — Three Small Leads After the Waits, Checked

Three leftovers from the night's measures, each read before any code was written.

**The spatial publish skips enough already.** The idea was to give each neighbour row its own pose stamp, so a row
whose entity and neighbours stood still would not be published again. A counter in a scratch copy of the spatial
worker said no. In littleCity, about 3 000 reused rows a worker are published again each frame, and in 2 932 to 3 121
of them the row's own person had moved: the people walk inside their skin. Only 0 to 5 rows had nothing moved. In
movedBodiesMixedScene, 16 % of the rows had nothing moved, but checking every candidate made spatial 10.9 % slower.
Nothing was built.

**An exported constant made garbage.** littleCity's walkers set their animation speed every frame, and each call made
a heap number: 13 KB a frame. The speed was not to blame. The rate's cap was `r < CLOCK_RATE_MAX ? r : CLOCK_RATE_MAX`,
and `CLOCK_RATE_MAX` is exported. V8's optimizing compiler reads an exported constant from its export cell, as an
untyped value, and does not fold it in, so the ternary's result was untyped too, and every rate it kept was boxed. A
constant of the module's own fixed it. The garbage is gone, and the logic worker is not slower (-1.35 %, 4 pairs).
That is a rule now. The rest of the night's garbage list was warm-up: after a minute of play, sunStreet's lights and
the physics setter's doubles make nothing.

**The decals' cost in Predator is Pixi's price per render.** Predator's renderer pays 0.16 ms a frame for the GPU
decals: 1.6 renders into decal pages a frame at about 0.06 ms each, plus the landing lists' upkeep. Nothing there is
worth a change. The trace of LPC Blast at its heaviest found the real cost: there the landing lists' upkeep takes about
1.5 ms of the renderer's frame. Every call that ends makes the whole list be written and sent to the GPU again, and
each live call is read from shared memory every frame. That is filed as the next lead (E-674).

## Wednesday 16 December 2026 (morning) — What Nobody Waiting Costs, Measured Whole

The night after v0.21.0 went to measuring it every way the tools allow: the scoreboard, measure:all on 64 of GitHub's
machines twice, CPU, deopt, heap and code sweeps of 97 scenes on both versions, the GPU on both cards, d8's machine
code, a soak, the capacity runner, and Windows' own counters (WPR) for the processor's caches and the scheduler.

**Every worker got slower, and none of them does more.** With no waits, Pixi's and pre-render's work a frame grew 20 %
on GitHub's machines, and every function in them read 1.5 to 4 times the milliseconds in the CPU sweeps, Pixi's own
`bind` and `draw` too. WPR settled why. Each function runs the same instructions as in v0.20.0, within a few percent,
and runs 10 to 50 % fewer of them a microsecond. No thread waits for a free core (the 99th percentile from ready to
running is 31 µs). What changed is where they run: all at once, on cores whose other thread is busy, and moving
between the processor's two halves 78 % more often. Pixi's sprite pack reads rows other workers wrote moments before:
it takes four times the cache lines from another core's cache, at about 180 ns each, and that is all of its growth.
Chrome's GPU process pays the same way. The lever is fewer threads at once (E-663).

**What it bought, measured last.** At 60 fps, bunnyMark holds 570 000 bunnies against 510 000 (+11.8 %) and keyedPack
420 000 to 440 000 sprites against 370 000; Predator, Predator at night and boids hold exactly as many as before. GC
and memory did not move, and the GPU draws the same.

**Three fixes on the way.**

- **A wait read as work.** Physics' `QUERY_WAKE_MS` counted the time a burst of queries spun waiting for the caller's
  next one: box2dRayJs showed physics at 3.75 ms a frame where it worked about 0.35. Yesterday's entry blamed the
  queries for physics' growth there; most of it was the meter.
- **A deopt at every frame.** The bullets were ended right after the loop that found them. V8 runs that loop's
  on-stack-replacement code until the whole function is optimized, and when the code after the loop meets something it
  has never seen, V8 deopts but keeps the loop's code, so the next call deopts again: 322 times in 14 s of
  bulletStressScene. Now the loops only count, and a function with no loop ends the bullets. It is a rule for the
  engine now: nothing rare after a hot loop in the same function.
- **A test that only Node 22 failed.** The decal pages divided the frame count once a frame; on Node 22 that code was
  still unoptimized when the test counted allocations, and each division, like each read of the buckets' numbers from
  a Float64Array, made a heap number. The pages count their bucket instead, and keep the numbers as int32.

## Wednesday 16 December 2026 — Nobody Waits

**Every worker gets the whole frame** (E-661, R-2869). Since November (E-198) the frame was a relay: physics waited for
the logic workers to finish, pre-render for physics's pose, the renderer for pre-render's queue, all inside the same
refresh, so an input reached the screen a frame sooner. The owner's rule now: no two workers hand off inside one
frame; one to three frames between them is fine. The three waits are gone, and each worker works on the newest thing
the one before it published.

**What it bought.** Where two stages together did not fit a frame, they now do: keyedPack, all pre-render and renderer,
went from 345 000-370 000 sprites at 60 to 415 000-430 000 (+18 %; +11 % in a second sitting). Everywhere else the frames were already 60 and stay
60, and Predator holds as many people (2.75 with or without the waits).

**What it cost.**

- **A frame of input lag**: 33 to 39 ms from a key to the screen.
- **More CPU**: without the relay every worker starts on the same refresh and they share the cores. In Predator with
  38 000 entities each one's own work grew (physics 3.3 to 4.3 ms, the CPU a frame +13 to +18 %). The owner guessed why:
  the engine asks for about 13 threads on a machine with 8 cores. With two physics threads instead of four and one
  spatial worker instead of two, the CPU a frame fell 26 % and physics got faster with half its threads.
- **Box2D's synchronous queries**: physics used to answer them while it waited for logic. Now a query asked while
  physics steps waits for the step. The guide says so and points at WeedJS's own `Ray` and neighbour lists.

**The bug it found.** `this.x = a; this.y = b` sent two commands, each with the whole pose read back from the columns.
Those columns are where Box2D writes its pose after each step. With physics stepping during logic's frame, a step could
land between the two lines, and the second command carried physics's x: the teleport was lost. Each setter now sends
only what it changed, and physics fills in the rest from the body.

**Two more holes, found by reading.** I asked Fable 5.2 to read the branch and every number before the merge. It said
not to merge yet and not to bring any wait back: the waits had also been the engine's meeting points, and two things
they kept safe were now open.

- **The velocity setters had the teleport's bug.** `this.vx = v` sent vy read back from its column, which physics
  writes as it steps: setting vx every frame ate the step's gravity, and a ball fell at a sixth of its speed. Each
  axis now goes alone, and `addVelocity` and `scaleVelocity` send a change physics applies when it takes the command.
- **The pictures tore.** Physics published its pose into two slots, and the relay made sure nobody read a slot while
  physics wrote it. Without the relay, physics wrote over the slot pre-render kept as its previous pose, and over the
  one the renderer was drawing mesh bodies from. Nothing measured motion, so I made a scene of 24 stars bouncing fast
  and filmed it: with the waits, 118 frames with a jump, most in one hitch; without them, 323, in every second, some
  3 000 px wide.

**A ring of six poses.** Physics now keeps the last six poses it published. Pre-render and the renderer each mark the
two they draw from, and physics skips a publish rather than write over one of them. Four slots fixed the film and were
enough for Predator, but the platformer skipped a third of its publishes. Its physics step is short, so physics
publishes before the renderer has taken its next frame, and at that moment the renderer is drawing a pose two frames
old. Six slots let it fall three frames behind, the owner's limit. Filmed again, the stars jump as often as on main (121
frames against 118 to 152), and only in hitches, the frame repeated whole and then everything moved on; the platformer
skips 4 % of its publishes against main's 2 %. The price is memory: 96 bytes for each entity the scene can hold, against
32.

**Spinning threads.** Box2D's pool threads used to spin through a step on a machine with a CPU for each of them. That
paid when physics waited for logic: the step started at a known moment and the threads were ready for it. Now every
worker runs at the same time, and a spinning thread takes a core another worker needs. Without the spin Predator spends
11 % less CPU a frame at the same load and holds as many people, so `physics.stepSpin` is off by default.

**And the rest of the catalogue.** bunnyMark, all renderer, holds 15 % more bunnies (475 000-495 000 to
550 000-570 000). The scoreboard's 53 rows against main found nothing worse. Physics answers Box2D's synchronous queries
inside its step now, so its own time grows in the scenes that ask many (box2dRayJs 1.5 to 3.9 ms) while logic's falls
10 %.

**A name.** The particle worker has not touched a particle since the decals and the decorations moved to the GPU: it
runs the bullets and the navigation. It is the misc worker now, the name the owner chose for it (R-2854), and it ships
so in v0.21.0 with the rest of this day.

## Tuesday 15 December 2026 — The Light Leaves Pre-Render

**The light's CPU work has a worker of its own** (E-563, `LIGHTING_WORKER_PLAN.md`). Until today pre-render did it every
frame, between culling and publishing the queue:

- the shadow casters' rows for the sun;
- each lamp's nearest casters;
- the walls' sweep.

Everything after pre-render waited for it. Now pre-render publishes and a lighting worker reads that published queue
in the vsync nobody writes it. The renderer draws the light that worker finished the frame before. Nobody waits for it.
The price is a shadow cast from where its caster was two frames ago: about 20 px behind a runner at 600 px/s. The owner
chose margin to run in parallel over freshness.

**What it bought.** In Predator with about 50 000 entities in view and 48 lamps that cast, pre-render's own step went:

- from 8.74 to 5.27 ms at interval 2;
- from 7.64 to 4.98 ms at interval 1;
- from 11.15 to 8.26 ms on the Radeon, which drew 4 % more frames.

The lighting worker takes 1.4 to 3.5 ms beside it. The renderer prepares its light before it waits for the queue, so its
part after pre-render's publish got shorter too.

**What it cost, and what it taught.**

- **Stale rows.** The first build stepped on the display's frame and sometimes saw two publishes between two steps. At
  interval 2 the one it missed was the one to pack, and 46 of 1852 map frames drew rows three frames old. It now steps
  on each publish, and the renderer takes early rows from the frame after the last one it drew.
- **Four cores.** On a machine held to four cores, the new thread takes time that physics and spatial needed, about 10 to
  15 %. On the full machine nobody notices.
- **The owner's idea of half the lamps a frame.** It was measured before any code and parked: the light's
  every-other-frame work loses no frame on either GPU, and the renderer already splits its maps and its light pass over
  two frames.

**And a bigger question.** The owner asked why the workers wait for each other at all. The frame chain (each stage
waits for this vsync's output of the one before) was measured against a pipe where nobody waits:

| | the chain | the pipe |
| --- | --- | --- |
| Input lag | 5 ms | 36 ms |
| CPU | about 6 ms a frame less | |
| People at the edge | | about 15 % more |

The next plan keeps the chain's lag and takes the pipe's capacity: the simulation of frame N+1 runs while frame N is
drawn (E-661).

## Tuesday 15 December 2026 — The Walls Swept Only When the Light Reads Them

**The first step toward the lighting worker** (E-658, `LIGHTING_WORKER_PLAN.md` LW-4). With `lighting.updateInterval`
at 2 or more, the renderer has drawn the light only every Nth frame since DX-LIGHTTICK, but pre-render still swept every
lamp's walls on every frame: at 2, half of those sweeps were never read. Now pre-render sweeps on the light frames only,
into the buffer that does not hold the newest rows, and numbers each sweep; the renderer and the debug canvas read the
buffer with the larger number. A light frame drawn in between (a camera jump, a resize) uses the last sweep, at most
N − 1 frames old, as the shadow maps already are.

**What it bought.** In visPolyStressScene (800 lamps circling among 700 walls) at interval 2, pre-render went from 6.00
to 3.10 ms a frame, −48 %; its median frame fell under 1 ms, the frames between sweeps doing nothing. At interval 1
nothing changes. Filmed side by side, the light jumps no more than before.

## Tuesday 15 December 2026 — v0.20.0: The Floor and the Decorations on the GPU

**A day after v0.19.0.** That release took the particles off the CPU. This one takes the last two things the particle
worker still drew for: the floor's stains and the decorations hung from entities. Each is one path on the GPU now, with
no fallback. In LPC Blast with 500 characters the particle worker went from 5.4 ms a frame to nothing and the renderer
from 4.7 to 3.5 ms; in Buenos Aires the particle worker's decorations went from 0.96 to 0.02 ms a frame.

**What comes next.** The light's CPU work moves to a worker of its own, one or two frames behind the sprites
(`LIGHTING_WORKER_PLAN.md`).

## Tuesday 15 December 2026 — Blood That Lands Is Stamped by the GPU, the Frame It Lands

**The floor's stains live on the GPU now** (DX-GPUDECALS). Until today a stain was made on the CPU and copied to the
GPU: the particle worker worked out from each call's recipe where its GPU particles would land, stamped the tiles in
wasm, and Pixi premultiplied and uploaded the part of each tile that changed, up to 32 tiles a frame. Now the renderer
draws each `Decal.stamp` straight into pages of tiles on the GPU, made as stamps reach new ground, and a GPU particle
that stays on the floor is stamped by its own shader on the frame it lands. The CPU holds no tile and stamps nothing.

**What the CPU got back.** In LPC Blast with 500 characters and a blast every 400 ms, the particle worker went from
5.37 ms a frame to nothing (0.005), and the renderer from 4.66 to 3.52 ms. In the stamp flood (768 stamps a tick), the
particle worker went from 6.05 ms to 0.006 and the renderer from 2.57 to 0.60. The GPU process's main thread, which
received the uploads, works 0.64 ms a frame less in LPC Blast; the uploads went from 4.8 MB a frame to the particle
records alone (1.0 MB).

**What the GPU pays.** The stamps are draws now: in LPC Blast the frame's GPU time went from 9.96 to 10.14 ms on the
GTX 1650 and from 15.96 to 16.04 on the Radeon (WebGL). The landing stamps cost about 0.9 ms of it on the GTX and 2.0
on the Radeon, and the colour pass costs less, because a landed drop is no longer drawn for 16 frames after it lands.
In the stress scenes, which do nothing but stamp, the GPU pays more: +1.35 ms in the stamp flood, +0.4 to +0.8 ms in
the landing flood (both backends). Predator's renderer pays about 0.16 ms a frame for drawing into its pages, one
render a page; that is written down with its suspects (E-659) and not chased yet.

**No blink, no hold.** A drop that landed used to be held still for 16 frames, so its stain had time to arrive from
the CPU; at 400 000 drops a third of them still blinked out before it did. Now the stamp pass and the colour pass read
the same landing table and the same window of time, so a drop is drawn over its stain for exactly one frame and then
only the stain is left. The films show no spot that comes and goes, on both GPUs and both backends, with the particle
worker at 60 or 7.5 Hz; a test checks every landing frame by frame at 60 and 20 Hz.

**A cap for big worlds.** `particle.decalsMaxMegabytes` (128 MB by default) bounds the pages. Past it, a new tile takes
the slot of the tile farthest from the camera that is out of view and not under a drop still in the air.

**What went.** `Decal.getColor` (nothing but tests read it), the CPU tiles and their 52 MB in Predator, the texture
copies the atlas build made for the stamp, `renderer.maxDecalTileUploadsPerFrame`. A save reads the floor back from the
GPU (format 12); a lost GPU context loses the decals.

**Bugs on the way.** With a nearest atlas, LPC Blast threw at its first landing: the pixel snap had rewritten the line
the stamp program is built from. On the Radeon every other frame was dropped: Pixi's shader sync put a float sampler
on the unit an integer texture had taken, which WebGL2 refuses. The landings made 2.2 MB a second of garbage, a heap
number for each double passed between functions, until the numbers were read where they lie. And Predator's renderer
waited for the landings' programs to link the first time blood stayed on the floor; they link with the others at load
now, on WebGL (WebGPU's first landing is still to be measured, E-660).

## Monday 14 December 2026 (after v0.19.0) — Decorations That Hang From Something, Drawn by the GPU Too

**Every decoration now takes one path** (DX-GPUDECO). v0.19.0 put world decorations on the GPU; the ones hung from an
entity (a branch's leaves, a car's glows) still went through the particle worker, which posed each one on the CPU every
frame. Now pre-render lists the frame's parents with their poses, Pixi keeps their order, and the shader poses every
decoration from the same copy the world ones use. The particle worker's share of that went from 0.96 to 0.02 ms a frame
in Buenos Aires, and pre-render's from 0.98 to 0.65. The renderer pays a little where parents move every frame: +0.06
ms for the procedural tree, +0.03 for the car. A parent's scale and its flip now reach its decorations.

**An order that grew with the square of a crowd.** Decorations sort with their parent, each one at its innerZ. When many
parents stand on one pixel row, their decorations interleave, and the insertion pass that put them in place cost the
group's size squared. A stress scene with the parents in a formation showed it: 88.7 ms of the renderer a frame. Past a
budget of moves the list is now radix-sorted whole, to the same order, and the budget is spent as the pass goes, so a
list just past it does not pay twice. The same formation now costs 5.0 ms.

**One submit fewer on WebGPU.** The decorations' statics and the entities' went through the same staging buffers, so the
frame's second copy overwrote what the first one's pass reads, and the frame was submitted to the GPU early. Each copy
of a frame now has its own set. Buenos Aires went from 3 submits a frame to 2, and the frame's time on the GPU from 4.0
to 3.3 ms on the GTX 1650 and from 5.3 to 4.9 ms on the Radeon.

**A fade costs a word.** In Buenos Aires the renderer was 0.22 ms slower than main where the police cars drive: their
beacons fade and get placed every frame, and each change sent the decoration's whole row. A change of alpha or tint now
sends only the color word, 8 bytes, and a setter given the value the decoration already holds sends nothing. The
decorations sent a frame went from 618 to 310, and the renderer is level with main again.

**Bugs on the way.** Parque Chas's mirrored trees were mirrored twice, once by the scene file and once by the loader:
they came out unmirrored. Fixed in the scene file and in the barrio editor's export. A decoration hung from an entity
that a slot's next entity reused came back attached to the new one: it now goes with the old one.

## Monday 14 December 2026 (late night) — v0.19.0: Every Particle on the GPU, and One Set of Units

**Four days after v0.18.0.** That release gave the world a height. This one takes the particles off the CPU. One
`ParticleEmitter.emit` writes a row, and the GPU draws every particle from it, every frame, sorted pixel by pixel with
the entities. Bullets became GPU tracers, a streak that grows out of the muzzle and drains into the hit. World
decorations are drawn from a copy on the GPU, their sway in the shader. The particle worker of the Predator crowd went
from 1.00 to 0.07 ms a frame on GitHub's Linux machines; the crowd's logic from 4.72 to 1.35 ms; its renderer from 4.73
to 2.25.

**Sound was redesigned.** A sound is declared once by name and played with where it sounds. Voices follow their entity,
pause and resume with the game, muffle as the camera rises, and music makes room. It started from a measurement of why
Predator's opening fight sounded like an engine.

**An outside reader went through it before it shipped.** Fable 5.2 reviewed the architecture. Its bugs were fixed in an
afternoon, and the owner chose the API fixes: every unit across the API is px, ms, px/s, px/s² or radians, converted
once, never per frame. A scene after a scene change now starts as a fresh page would. Locks sleep instead of spinning. CI
opens a browser.

**What comes next was decided the same night.** Decals and every decoration go fully to the GPU, one path each, no
fallback (`GPU_DECALS_PLAN.md`, `GPU_DECORATIONS_PLAN.md`). The particle worker stays, with the bullets, navigation and
logic0's entity lists.

## Monday 14 December 2026 (night) — A Scene Change That Forgets, Locks That Sleep, and the Tracers' Millisecond Back

**The second scene starts clean** (N-666). Since the workers stay alive between scenes, every module's leftover state
went into the next scene too: the old logic worker on every `GameObject`, the old contact rings, chain points a scene
without chains still read, the last scene's errors (so the new scene's first errors counted as repeats and never showed),
warn-once flags that kept a second scene silent. A central list tried to reset it all and was always a module behind.
Now each module registers its own reset next to its state (`onSceneReset`), and a test walks every static, export and
module variable through V8's inspector, marks them, runs the reset, and fails on anything that kept its mark without a
written reason. Thirteen resets removed one at a time: the test caught all thirteen.

**Waiting threads sleep** (N-669). The decoration list, its grid, the mesh spans and the joints' list were spin locks: a
thread that found one taken spun until it was free. On a PC that's nanoseconds. On a phone with more threads than cores,
a holder can be descheduled for milliseconds while every waiter burns a core. The lock is a futex now, three states in
one word: spin 2 048 turns (about 70 µs), then sleep on the word; the holder wakes one sleeper only when someone is
asleep. A holder asleep 200 ms used to cost each waiter 56–70 % of that in CPU; now 1–3 %. Uncontended: the same 40 ns.

**The tracers' millisecond came back** (N-670). N-665's fix for bullets glowing through trees cost about 1 ms of GPU a
frame in Predator: the sprites' depth drawn a second time into the lighting's unshaded target. Then the arithmetic:
the composite is lit × light + unshaded × (1 − light), so an unshaded particle drawn once on the canvas after the
composite gives the same pixel as drawing it into both targets before. It is drawn there now, against the canvas's own
depth. Same pictures (within 1/255 at the particles' antialiased rims), on both GPUs and both backends, the unshaded
target down from 1.2–1.4 ms to 0.35 ms on the GTX 1650, and its 8 MB depth buffer gone.

**CI opens a browser** (N-668). GitHub's checks used to run only the Node suites. Now they also build the bundles, run
them, cycle through the scenes, play a game a few seconds and take a capture that fails when it's black. The field rule
(every field declared in the constructor, over all the workers and the Pixi renderer) and the `Math.hypot` ban are lint
rules now, checked with the rest of the code instead of by a test that read two files.

## Monday 14 December 2026 (evening) — One Set of Units, and Bullets Behind the Trees Again

**The API speaks one language now: px, ms, px/s, px/s² and radians.** The outside review counted the units a developer
had to keep in mind: particles in pixels a frame and degrees, the camera's pitch and the sun in degrees, sprites,
lights and joints in radians. The owner's rule: the API is written for the person, the inside for the machine,
and a unit is converted once (when a preset is defined, when an asset loads, in a setter), never per particle or per
frame. Anyone who thinks in degrees converts on their side; the engine doesn't keep two spellings of every key.
Four agents did it at once, each on its own files.

- **Particles take px/s, px/s², radians and rad/s** (DX-APIUNITS). A preset is turned into the GPU's per-frame units
  when it is defined, a literal emit once per call; the shaders did not change. An emit with a key it does not know
  throws and names the key you meant (`sped`: did you mean "speed"?), as `define` always did. A `with*` chain a
  branch skipped no longer leaks into the next emit. `maxParticles` is `maxParticlesPerThread`, which is what it was.
- **Every angle in the config is radians**: the camera's pitch, the sun, `Decal.stamp`'s rotation, a directional
  sheet's keys, the normal-sharing angle. `Decal.stamp` keeps `rotC`/`rotS` for the hot calls.
- **A decoration changes only through its setters.** Writing a column by hand drew the change on an attached decoration
  and silently not on a world one; the columns are the engine's now, and a test runs every setter.
- **Smaller surface**: seven engine internals left `WEED`; the sound code says "channel" everywhere, as its API does.

**Bullets hide behind trees again** (N-665). The owner caught it in Predator: tracers glowing over the canopy. With
lighting on, an unshaded particle is drawn a second time into the lighting's unshaded target, and that target had no
depth, so nothing hid it. The fix draws the sprites' place mark into that target first (a depth-only draw, only while
an unshaded particle lives) and gives the target a depth buffer once. Captures on both GPUs and both backends: the
particles behind the blocks gone, nothing else changed, the unlit picture byte-identical. Its GPU cost is still to
measure.

**Four columns nobody read are gone** (N-664): `isItOnScreen` on transforms, sprites and both animation components.
`Camera.isOnScreen(x, y)` and the screen enter and exit events answer the question; a save made before skips the
column.

## Monday 14 December 2026 (afternoon) — What the Outside Reader Found, Fixed in an Afternoon

**The outside review of the morning filed four bugs and pointed at a fifth; all five are fixed and on main.** The
first, the bundle's module rewriter, had its own entry. The other four went to four agents at once, each on its own
files and its own branch, and came back together through one run of the suites (4 858 node tests, 225 demo tests) and
a game of Predator in Chrome.

- **A long sound kept its place to the half sample** (N-659). A voice's position in its recording was a 32-bit float,
  read back at the start of every audio block. Past 87 seconds it could only hold half samples, so any pitch but 1
  started every block from a rounded place: a tiny jump 375 times a second in long music. It is a double now, which
  needed two more words per slot, and the mix loops did not change. A test plays a voice at pitch 1.1 past that point
  and compares every sample with a position counted in doubles: the old mixer was a whole sample out by then.
- **The renderer's particle list checks that nobody wrote over what it read** (N-658). The decal stamps already did.
  The agent did not do quite what the review suggested, and was right not to: a writer that comes round reaches the
  oldest calls first, so those are the ones left out for that frame. Dropping the newest would have blanked a full ring.
- **A sprite shader the repeat rewrite cannot read now fails loudly** (N-663). The second program that draws repeated
  textures without a line at each repeat is made by a text pattern over the first. A pattern that found nothing gave
  the same answer as a shader with nothing to rewrite, so a shader reformatted one day would have brought the line back
  with no error. Now it throws, naming the pass, and a test builds all 638 shader texts the sprite batches can make and
  checks that each gets its twin.
- **The workers' architecture page was rewritten from the code** (N-660). Besides what the review saw, it described
  messages and a buffer that do not exist and a renderer that never waits. The internal index's priorities were a list
  of finished work; it now says what is open and who it waits for.

The review's other findings are about how the engine is built, not about bugs: they go to the owner as proposals
before anyone touches them.

## Monday 14 December 2026 (afternoon) — The Phone's GPU, Seen From the Inside

**The Adreno in the owner's phone has a counter for everything, and adb can read them.** Android keeps the GPU's trace
events and its sysfs files from anyone without root, and the owner does not want a rooted phone. But the GPU's device
node is open to adb's shell, and Qualcomm's Snapdragon Profiler reads the hardware counters through it: busy share, clock,
bytes read and written, shader and texture stalls, 20 times a second. Seven runs beside it settled three questions the
frame timings could not.

- **Predator on WebGL does not need more GPU.** The GPU is busy under half the time, and Android keeps its clock low
  because it can. The CPU sets the frame, as the system trace said.
- **WebGPU costs Predator 2.5 times the GPU's cycles a frame of WebGL** on this Adreno, for fewer frames. WebGL is
  already the engine's default; the phone says it should stay so.
- **The opaque pass that we keep off on tiled GPUs** cuts bunnyMark's GPU work 5.8 times and costs Predator nothing on
  the GPU. The rule that turns it off was written from vendor guidance, not from a tiler of ours. Now there is one.

The profiler only runs from a window, and its data is a SQLite file Node reads, so the owner picks the metrics and the
numbers come out as a table (R-2806). Nothing in the engine changed: the phone plan comes first.

## Monday 14 December 2026 (afternoon) — The Browser Loads the Game's Files, Not Us

**A game's files load the same way from source and from the bundle now.** Until today a bundle's workers could not
`import()` (or so we thought), so they fetched the scene's files as text and rewrote their imports and exports with
text patterns into a function body. The outside review of the morning found what that broke, and only in the bundle:
`export const A = 1, B = 2` lost B, `export * from` and `export { x } from` did not compile, `import * as H` was deleted,
and every export of every file went onto one global namespace.

**The first thing to check was whether the premise was true. It was not.** A bundle's worker is a classic worker made
from a blob, and Chrome lets it `import()` a same-origin URL, and a blob URL too. So the rewriter, the crawler that
followed imports and the retry loop that found the load order by throwing all went, 575 lines, with nothing in their
place: the page and every worker import each file as the module it is, and the browser resolves its imports.

**One rule makes that work: a game file never imports the engine.** It reads the global `WEED`, which the page and every
worker define before they load it (`const { Scene, GameObject } = WEED;`). 355 files of demos, benches and helpers lost
their engine import in one change. A scene written in an inline `<script>` still works: the workers import its text as
a module from a blob URL. What went: game files as classic scripts by URL, which only the bundle's rewriter read.
Nobody makes games with WeedJS yet, so there was no one to keep them for.

**It did not cost startup.** Predator from the production bundle draws its first frame in 999 ms cold and 909 ms warm
after `loadScene`, against 1 040 and 954 before (three runs each): the workers start earlier, since there is no
prefetch to wait for, and their imports end about where the old rewriting did. The bundle is 4 KB smaller. A new bundle
test loads a scene that uses every form the rewriter broke: it failed on yesterday's bundle and passes on today's.

## Monday 14 December 2026 (early hours) — Four Days Since v0.18.0, Measured Before They Ship

**The next release is ready, and it was measured before it goes out.** Four days since v0.18.0 and a thousand
commits: the CPU particles gone, one way to draw a sprite, sound, a quality governor, the first runs on a phone.
measure:all ran both versions on GitHub's four machines, and then on the laptop, drawing for real on both of its GPUs.

**Where the work is, it went down a lot.** In Predator's crowd on Linux the logic worker takes 72 % less, the renderer
about half and the particle worker almost nothing. On the laptop, with the scene drawn in a window, the crowd's logic
went from 5.3 to 1.8 ms a frame and its renderer from 5.3 to 3.6 ms. The particles stress scene went down 75 to 98 % in
every worker.

**Some things got slower, and they are written down.** The crowd's spatial worker is 9 to 11 % slower on the laptop; two
days ago it was 27 %, before each spatial worker got one block with fewer edges to cross (E-586). bunnyMark's logic and
renderer are 12 to 16 % slower. The production bundle grew 5 % (1591 to 1671 KB): what came in outweighs the particles
that left. And one that has no explanation yet: the balls scene on the integrated Radeon is slower in every worker, 18 to
56 %, two days running, while on the GTX it barely moves. Every worker at once, and only on the GPU that shares the
CPU's chip, looks like power and clocks more than code. It waits in the register.

**The measuring nearly broke the clone.** On the first try a script handed git a path that Git Bash does not translate.
Both revisions came out empty, and the kernel sweep, asked to fetch nothing, fetched origin's tip shallowly into the
main clone: git then believed main was nine commits deep. Nothing was lost. The sweep now takes only full commit ids,
and fetches shallowly only into a clone that is already shallow.

## Monday 14 December 2026 (early hours) — What a Phone Does With Every Frame

**Before deciding anything about phones, the owner wanted the phone understood:** every thread, every core, the GPU, the
screen, the battery. So the night went into tools that see all of it on the Moto g84, and into reading what they showed.
Nothing in the engine changed. The plan comes next, made together.

**The screen is the first limit, and the page has no say in it.** Android runs the panel at 90 Hz and lets Chrome draw at
45, sometimes at 60, and after a while untouched at 30 and then 24. The same Predator draws 28.6 frames a second when the
screen is at 60 and 40.2 when it is at 45, more than any quality setting moves it.

**Then the CPU.** Free-running, Predator keeps three and a half of the phone's eight cores busy and both clusters at their
top clock. There are eleven busy threads for eight cores, and only two of the cores are fast, so Android moves the
busiest workers onto the slow ones about half the time. A page cannot ask for the fast cores. Box2D's three helper threads
run almost a core between them and buy nothing here: with one thread or six, Predator's big crowd draws the same, and
at its normal crowd one thread or four draw the same frames at the same watts. One logic worker instead of two
changes nothing either: the frame is the slowest stage's, not the number of threads.

**Holding the whole scene at 30 is the best lever measured.** Every worker holds 29-30 frames, the CPU work halves and
moves onto the fast cores, the slow cores' clock drops from 1.7 to 1.1 GHz, the battery draws 17 % less, and a touch
reaches the screen no later. What it lacks is evenness. Android's own record of the frames shown says only 3 in 10 come
33 ms after the last. The others come 11, 22, 45 or 56 ms after, because each worker runs on its own timer rather than on
the screen's refresh, and a 33.3 ms timer drifts against an 11.1 ms refresh. A steady 30 has to count refreshes: every
3rd at 90 Hz, every 2nd at 60. At 45 Hz there is no steady 30 at all.

**Zooming out is free, and the light's levers buy little.** From zoom 1 to 0.25 Predator draws the same frames at the
same watts: the work is the world's, not the screen's. What limits the zoom is the eye: at 0.25 a person is 8 pixels tall
on a 432-pixel screen. Drawing the light every 3rd or 4th frame, or at half its resolution, barely moves Predator either,
because its frame is the CPU's and the screen's.

**Inside each worker, nothing is broken.** A profile of every worker, taken through the browser's debugging connection
with no Chrome flag, shows no function V8 refuses to optimize and almost no garbage collection. Box2D's code has no names
in the shipped build, so its hottest functions were matched by shape to a build that keeps them: the collision tests and
the solver are the real work, and about a fifth of Box2D's main thread waits on its own helper threads.

**Reading Android's own trace without its tools.** Android records each thread's core and clock, and the frames the
screen showed. Its reader needs Python, so a small reader in the repo walks the file's packets instead. The GPU's own
clock stays hidden: Android refuses the Adreno's events without root.

All of it, with the starting points for the plan, is in docs/internal/reports/ANDROID_MEASURE_ALL_2026-12.md.

## Monday 14 December 2026 (early hours) — No Line in the Light, and No Stop When a Pattern Shows Up

**A repeated texture lost its lines in the colour pass days ago, but the light still drew them.** In a lit oblique
scene with walls the light reads each sprite's picture once more, for its G-buffer, and that pass still used the
programs that pick the mip level from neighbouring pixels: at a repeat the neighbours jump across the tile, so the GPU
took a tiny mip level there and drew a dark line. The colour pass already had second programs, twins, that read a
repeated picture with the right level. The light's passes now switch to them too.

The catch was the stop. On WebGL, Chrome's translation layer (ANGLE) compiles a program that writes two targets at
once again the first time it draws, and that takes 0.2 to 0.3 s on the GPU's thread. With twins made on demand, the
game froze for that long the first time a pattern came into view, in the middle of play. So the light's twins are now
made at load, with every other program, and on the very first frame each one draws the pass once before the real
program draws over it. The compile then lands at the scene's start, where the plain programs pay theirs anyway. In a
test scene where a pattern comes into view 5 s in, the renderer's longest frame there went from 128 ms or more to 3 ms,
and the scene's start grew by about 0.27 s on a GTX 1650. WebGPU never had the stop: it builds the twins without
waiting.

## Sunday 13 December 2026 (night) — A Character's Hair Stays on Its Head

**In Predators LPC a blond man's long hair went behind his torso and back, walking up and lying dead.** An `.lpc`
character is drawn as a stack of layers, one instance each, all standing on the character's feet so they sort with
the world as one body. With pixel depth on, two things at the same depth are ordered by the painter step: the low 7
bits of the instance's number, a later instance in front. A character whose layers began at instance 125 had its hair
at 129, which is step 1, so the hair went behind the body. And the batch's order shifts every time someone is born
or dies, so it flickered.

Now each layer takes its character's step, held low enough that the last layer still fits under 128, plus its own
place in the stack. Anything that is not a layer keeps its own step. A test scene puts small squares ahead of the
character in the batch to push its layers across 128: before, up to 5 791 pixels of the body changed; now none, on
WebGL and WebGPU.

The same evening the crowd stopped shaking. The people set their velocity outright every tick, throwing away what the
collisions had pushed, and faced wherever the push sent them. Now they ask for half the way to the speed they want,
face where they mean to go, keep a little room, and step aside when a wall holds them. Direction changes fell from 15
to 0.2 a second per person.

## Sunday 13 December 2026 (night) — Every Scene on the Phone, and a Phone That Draws at 45 Hz

**All 97 scenes boot and draw on the Moto g84,** on WebGL and on WebGPU: 182 runs drew, 12 were a scene written for one
backend run on the other, none failed, and not one printed an error. That was the first question, and it is answered.

**The phone's Chrome often draws at 45 frames a second, whatever the engine does.** Late in the evening Android holds the
90 Hz panel there and caps what apps draw at 60, so Chrome gets half of 90. Earlier the same scenes drew 60; unplugged,
the screen went to 120. Most light scenes read 43-45 for the whole night for that reason. Every phone run now writes down
the screen's rate before and after.

That broke the quality governor before it ever shipped on phones: it lowers the quality while the frames come slower than
55 a second, and at 45 they always do. The governor now checks that a descent bought something. If the last level draws
no faster than where it began, it goes back to full quality and takes that frame rate as the scene's ceiling. On the PC it
fixes an old case too, a frame that physics or the renderer's own CPU sets: before, the governor halved the resolution for
nothing; now it tries, sees no gain, and stays sharp (painterMoveStress on the phone: 22 frames a second either way, at
full resolution now).

**Where the phone's GPU goes.** With WebGPU's timestamps, the scene of self-shadowed furniture and 16 lamps takes 153 ms
of GPU a frame: about 92 of them are the light, computed per pixel over the lamps; the shadow maps are about 50. The
evening's guess ("not the pixels") was wrong: it is mostly the light's per-pixel loop.

**Sharp frames on phones (on a branch, waiting for the owner's look).** A phone has 2.5 device pixels along each CSS pixel,
and the engine drew one, so the browser stretched a small picture. `renderScale: 'auto'`, the proposed default, draws at the
screen's pixel ratio within a budget for the GPU. On the phone's GPU a frame's time grows 1-9 ms from 1x to 1.5x and jumps
past it, so a phone's budget is 0.75 megapixels, 1.5x there. An integrated GPU never draws more than a full-HD frame.
The governor comes on by default on phones' GPUs, off elsewhere.

One lesson on measuring: on the phone, Predator's frame rate varies from 24 to 44 between identical six-second runs. A
phone comparison needs the GPU's own times, or many long runs.

## Sunday 13 December 2026 (evening) — The First Time on a Phone

**WeedJS had never run on a phone.** Tonight it ran on a Moto g84: a Snapdragon 695 with an Adreno 619, a tile-based
GPU, in Chrome on Android. The PC reaches it over Wi-Fi with adb. The phone opens this PC's dev server as its own
`localhost`, and the PC drives Chrome through the debugging protocol, one tab, the same benchmark page as on the desktop.

It boots, every worker runs, and it draws the right picture. And it is slow where the PC is not. The scene of
self-shadowed furniture and 16 lamps that the Radeon draws at 38 frames a second draws 3 on the phone at 980 x 1719,
and 9 at the size a demo gets there. With the new quality governor on, it climbs to 14 and 23, at the last step. That
last step draws a quarter of the pixels and still does not reach 30. So on this GPU the cost is not the pixels; it is
something that stays the same size, the shadow maps or the passes themselves. Logic, which needs 1 or 2 ms a frame,
falls to 19 frames a second while the GPU is busy.

Two more things showed up on the way. The engine draws one pixel per CSS pixel, so a demo on a phone with a 2.5 pixel
ratio is drawn small and stretched. The phone also has WebGPU with GPU timestamps, so there we can see what every pass
costs.

The plan for the rest is `ANDROID_MEASURE_ALL_PLAN.md`: every scene on both backends, measure:all's scenes and kernels
on the phone, and each thing the phone teaches us filed as a row.

## Sunday 13 December 2026 — A Game That Lowers Its Own Quality When the GPU Can't Keep Up

**On a laptop's integrated graphics the pixels are what a frame waits for.** Last month, on the old Intel laptop, drawing
44 % of the pixels gave Predator by night 64 % more frames, and the engine had no way to draw fewer pixels than the canvas
has. Now it has two.

- `renderer.renderScale`: the frame drawn at a share of the canvas, 0.25 to 1, stretched back by the browser. The game's
  coordinates, the camera and the mouse do not notice: it is Pixi's resolution, under the same canvas.
- `renderer.autoQuality`: off unless the game asks. When the frames come slower than `autoQualityMinFps` for a second,
  the renderer lowers the quality one step, the cheapest loss first: the light at half its resolution, then the light
  and shadows every other frame, then the frame at 3/4 and at 1/2 of the canvas. With the frame rate back for five
  seconds it tries a step up; if that step has to come down again within three seconds, the next try waits twice as
  long. A load that sits between two levels settles instead of swinging. `AutoQuality.level` says where it is.

All of it is live through `Scene.config`, and every level reuses a path the engine already had: the light's targets made
again as a resize makes them, the interval the light already had, the canvas's resize. Nothing is drawn differently with
it off: the same pictures, byte for byte.

On the Radeon of this PC, a stress scene of self-shadowed furniture and 16 lamps at 1920 x 1080 drew 38 frames a second.
With `autoQuality` on it drew 58, at the first step: the light at half resolution was enough. With 64 lamps, 18 frames a
second became 58, at the last step.

## Sunday 13 December 2026 — Two Knobs Nobody Needs Any More

**The grass sways on the graphics card now, so the knobs that made the old sway cheaper go.** Since the world's decorations
are swayed by the GPU from its own copy, the particle worker sways only the ones it still draws itself: those hung from an
entity and those on a custom layer. For them it had two speed knobs, and both are gone:

- `particle.swayFrequencyBuckets`: the frequency grid. Every decoration's frequency was snapped onto a grid of 32 or 100
  steps so the worker could take one sine per step instead of one per decoration, with a cache of which step each
  decoration was on. Now each decoration keeps the frequency it was given, and its sine is taken in the kernel, four at a
  time. The grid's two kernels and its tables left the engine's wasm, which went from 408 336 to 398 190 bytes.
- `decoration.swayDecimation`: swaying only every N frames. The sway runs every frame, with the frame's time.

One way to sway, and nothing to tune. A scene that still sets either key is told at load that it is not a config key and does
nothing.

## Saturday 12 December 2026 — The Lamp Shines Over the Blood, and Nobody Looks at Who Stands Still

**Yesterday I wrote down the one thing that got worse: a street lamp's glow no longer shone over a drop of blood flying behind it.** Today it
does. The halos are drawn once more after the particles, and they look at the depth the sprites left behind, so what stands
in front of a lamp still hides it. In the scene seen from above, the bulb glows over the blood again, with WebGL and with WebGPU.

**And then I found the catch.** I put a lamp behind a tree, threw some particles far to the left, and the lamp's glow came
straight through the tree's crown. The depth the halos test was only written near the particles, to save work, and a
lamp anywhere else had nothing in front of it. Now, while a lamp with a halo is on screen, that depth holds every sprite in
view. By day, with no halo in view, nobody pays anything. At night the graphics card pays some 0.1 to 0.3 ms a frame for it.
Fine: it was the card's spare time, and the picture is right.

**Then the crowd.** In Predator's big crowd 97 % of the people are standing at any moment, and the worker that runs the game logic still
looked at every one of them, every frame, to decide which way they face. Twelve numbers read per person to learn that
nothing changed. Now it reads five, sees that they stand, and moves on. The same directions, the same animations, checked
frame by frame against the old way. With the data out of cache, 40 000 people went from 0.95 ms to 0.26. In the game, the logic
went from 1.48 to 1.02 ms a frame.

**Smaller things.** On WebGL a thread that never throws a particle no longer keeps almost ten megabytes of video memory just in case;
it takes them at its first throw, which costs that frame about a millisecond, once. And the debug UI's pools no longer list
particles, which have not lived on the CPU since yesterday.

**In the evening, a foot.** A standing LPC person's shadow left from one boot and floated off the other: the card a character
casts turns to face the sun, so its base runs across the light while the drawn feet sit side by side. The fix that came from
looking at it is small: `shadowCaster.footLength = 3`, and the bottom three rows of the boots lie on the floor where they are
drawn before the card stands up. The shadow now starts under both feet in the sun and under the lamps, on WebGL and WebGPU; a
body on the floor is not touched. LPC Blast, Misty Field and the Light Lab use it. Next, the `.lpc` itself should say it.

**And measures.** Starting the engine from source got faster (each worker loads 55 fewer files): Predator by night shows its
first frame in 1.73 s instead of 1.86, the barrio in 3.08 instead of 3.21. Giving the now idle particle worker a share of the
neighbour search would buy almost nothing: a third neighbour worker in Boids takes the frame only from 6.0 to 5.6 ms. And the
scaling curves say where Predator gives up first as the crowd grows: physics, from about 16 000 people.

**At night, a sound is said once.** A game called `play` with nine numbers each time: volume, two pitches, loop, mute, x, y,
the bus. Now the scene declares each sound once (`static audios`: its bus, its volume, its pitch range, whether it loops, and
one or several recordings) and `play('shot', x, y)` says only where. A sound with four recordings plays a different one each
time, never the same twice, and draws from its own dice, not the game's. A typo in a key or a bus stops the scene at load and
names the sound, instead of a silence nobody notices.

**And the Predator I had promised.** Predator's people are whole drawings, and a body lying down casts a standing shadow. So
there is now "Predators LPC": Predator's map with LPC people, civilians running from police who shoot them. Whoever falls stays
on the floor as a thing of the world, with the short shadow of a body lying down, under the sun and under each lamp. Four
hundred people and sixteen police cost the renderer about 2 ms a frame.

## Friday 11 December 2026 (afternoon) — One Way to Throw a Spark

**I had two particle engines and I only wanted one.** The old one moved every spark by hand: a pool, a worker that stepped them, a list to
sort them, a place in the queue for each. The new one writes a line, "from here, this many, this fast, this colour", and the graphics card works
out the rest. The only thing the old one still did better was standing in the right place among the people, and since this morning the
new one does that too. So why keep two?

**Because the old one knew seven tricks the new one did not**, and a game uses them. Sparks that point where they fly. A picture picked from a few.
A world seen straight from above, where what is high is bigger. A stain that multiplies the floor. A line of particles
from here to there. And light: a spark that lights the ground under it. One by one, each with a test that the two kinds of
shader and the plain JavaScript give the same number.

**The lights were the nice surprise.** The old way read every spark back, packed it, and sent it to the card, so there was a limit: 256
lights, and please choose which. Now the same line that draws the spark draws its light. No limit, and nobody on the CPU knows
about it. With sixteen thousand sparks lit, the card spends 3.8 ms on their light where it spent 4.5, and the three
workers that used to feed it take half the time.

**Then I deleted.** Two thousand lines of the engine's JavaScript, two and a half thousand of C, seven and a half thousand
of tests, and 28 KB of the bundle. The best feeling there is. What is left has one name, `emit`, and one page in the guide.

**What I checked before letting it go:** every demo filmed before and after, both graphics cards, both ways to draw. They look the
same. In Predator's biggest fight the worker that prepares each frame went from 10.8 to 6.4 ms, the one that draws it from 8.6 to 5.6, and the game's own logic from 11.3 to 8.5.
The card pays for a part of it, some 0.8 ms more a frame, and I take that trade any day: the workers were the limit, not the
card. Even a single spark a frame is cheaper than it was.

**One thing got worse, and I write it here so I do not forget it.** The glow of a street lamp no longer shines over a drop of blood that
flies behind it. It is on the list.

## Friday 11 December 2026 (midday) — The Fast Tool That Made a Slow Game

**Packing the engine into one file took a minute, and there is a tool that does it in a quarter of a second.** I tried it two weeks ago and
Predator got a third slower, and nobody knew why. Today I wanted to know, and to use it without paying that.

**Now we know.** That tool splits the code into files that borrow things from each other, and Chrome goes to look for a borrowed thing
again every time it is used, even inside a loop that runs a hundred thousand times. Keep a copy of your own and it stops. With
that, Predator went from 36 % slower to 10 %. Better, and still no: a game that runs slower so that I wait less is a bad deal. As
the step that only squeezes the code it was fast too, and what a player downloads grew by eight percent or more. No again.

**The minute was ours all along.** Ten seconds were a script of mine that takes the comments out of the shaders and compared every
piece of text with every other, many times over: three now. Nine were a translator for old browsers that had nothing left to translate:
out, with ninety-seven packages behind it. And the two versions of the engine were packed one after the other, so now they go at
the same time. 59 seconds became 23, and what comes out is the same code, statement by statement.

## Friday 11 December 2026 (morning) — Hundreds of Bodies, and Smoke With an Inside

**I wanted to blow up hundreds of people at once, and to have explosions everywhere with fire, smoke and dust that stand where they
should.** The smoke lived on the GPU already, but it sorted by the cloud: two explosions that touched on screen were one
thing, at the place of the one behind. Put five a second and all the smoke of the scene stood on one line. And a body that
bursts throws a thousand pieces, which were CPU particles: sixty-five people and the pool was empty.

**Nothing is sorted, and that is the trick.** Every sprite leaves its place on the floor in the depth buffer, and every pixel of a
particle asks whether something stands in front of it. A person in the middle of the smoke is hidden by the smoke in front and hides the
smoke behind, with one explosion or with fifty. Two hundred lines of cutting the crowd into pieces and slipping clouds in between went
away.

**A burst is a recipe now, not a thousand records.** The thread that blows somebody up writes one row: from here, this many, between
this fast and that fast, these colours. The GPU draws the numbers of each drop from a seed. 240 000 particles took 45 ms
to write and take 11. Then the drops needed a floor: they fall, bounce and stay, the same as the CPU's, and the worker that stamps the
stains walks the same flights by itself, so nothing has to be read back from the GPU.

**There was a hitch left, and I did not like it.** Three hundred people bursting in one tick stopped the thread that moves them for
66 milliseconds: four frames gone, right at the moment worth looking at. A game can spread the bursts over a few frames, but
that is the game's trick, and the engine has to be its best self first. The blood of every body was the same eight mixtures,
read again from scratch fifteen thousand times. Now a mixture is written down once and each body only says where and which way. 66
became 16, and the first one is the worst.

**I kept seeing particles go out, and I was right every time.** Blood that vanished the moment it landed, smoke that blinked when too much
was going on, drops that went dark for two frames before their stain came up. Three different bugs, and one of them was old:
with five explosions a second the old renderer had no room for all their calls and left the rest undrawn. That is why
it looked faster.

**The last check was the one that went wrong.** A field with mist before sunrise, four hundred people and sixty thousand tufts of grass: the new
engine made the graphics card work more than the old one. Every puff was painted twice, once for its solid pixels and once for the
rest, and mist has no solid pixels. The card was told so, and three of the four ways to draw it came back to where
they were. The thread that draws went from 5.9 ms to 1.2 in that field: the old engine cut it into 950 pieces a frame, and now it is 11.

## Friday 11 December 2026 (morning) — Four at a Time

**I wanted more of everything: more water, more bullets, more rays, more sprites.** Not for Predator. I do not know what people
will build with this, so every part has to be as fast as it can be. A processor can do the same sum on four numbers
for the price of one, and only some of the engine asked it to.

**The trick is not doing the work four times faster. It is saying no four at a time.** A ray that crosses a crowd meets hundreds of
bodies and touches one. A rough test looks at four and drops the ones that are clearly off; whoever is left gets the
exact test, so every ray hits what it hit before. Looking for somebody in a crowd costs half of what it did.

**The big ones were about order.** Water was a pile of lists: to find a drop's neighbours the engine hopped around
memory. Now the drops are sorted by where they are, and the neighbours are next to each other. The physics of a full basin
went from 6.9 ms a frame to 5.0, with the same contacts in the same order. Sprites were already in order and nobody had noticed:
sixty thousand bunnies went from 1.6 ms to 0.65. And what the camera does not see is now dropped four at a time: a world of
two hundred thousand sprites costs a third less.

**Asking the water a question was the silly one.** A game that asks "who is in this box" forty-eight times a frame
sorted every drop forty-eight times. Now it looks first whether any of them moved. That scene's physics went from
10.9 ms a frame to 3.3.

**A scene per thing.** Each of these was measured in a little scene that does nothing else. In a big game they hide behind
one another. And one idea thrown out weeks ago, because plain C promised little, came back with four at a time and won: a full flock's
physics went from 4.6 ms to 4.0.

## Friday 11 December 2026 (night) — A Test That Plays the Game

**I wanted to click on the ground and see the squad go there.** It had stopped working, and the bullets flew through the
civilians, and four thousand tests said everything was fine. Each one looked at a piece. Nobody played. Now one does: it opens
Predator in a browser, clicks, and checks that the soldiers walk to the flag and who the bullets hit.

**Then I asked why the bullets had two paths, and how much else did.** The answer was that the engine carried its own tests inside.
Old JavaScript kept to compare with the C, and kernels in double precision that no game could call. All that lives with the
tests now. The WebAssembly every game downloads went from 441 KB to 383, the engine runs exactly as fast, and there are 800 lines less
to read the next time something breaks.

**One path for the bullets.** The C took circles, boxes and simple polygons, and gave back to JavaScript every bullet near
a wall made of pieces or a chain. Now it takes them all and the JavaScript is gone. With forty thousand bullets against walls like
those, the worker that moves them went from 12.4 ms a frame to 6.3. Against plain walls it runs as it did.

**And a trigger is not a wall.** It tells you who walked in, nothing more. A body went through one and a bullet did not: it died at
the edge of a zone nobody can see. Now bullets go through too, and loot lying on the ground stops shielding people.

## Friday 11 December 2026 (past midnight) — A Bake for Anybody

**I wanted whoever installs the engine to bake their game without installing anything else.** The bake was a script of this
repository that drives a browser through Playwright. It is not in the npm package, so nobody else could run it, and that same
evening the old bakes had stopped loading, with a message that named the script. It is a button now: the debug bar, the
Scene tab, Bake, pick a folder. The script is the same code from the command line, and the three demos come out of both
byte for byte the same.

**Half the weight, with no library.** Chrome writes a lossless WebP in a hurry and has no knob for it. The same encoder
told to take its time holds the LPC Crowd in 4.5 MB where it took 8.1, the same pixels, and the browser even opens it faster.
They offered me a package for that and I said no. The picture is an ordinary file: whoever wants it smaller uses
whatever they have, and the engine does not need to know.

## Thursday 10 December 2026 (evening) — Two Files Instead of Forty-Nine

**I wanted anybody to open the LPC Crowd and see people walking, not a loading screen.** It had a baked atlas, and it
still downloaded the forty-seven characters it was baked from: 96 MB to draw a picture that was already made. I had never
noticed. A scene loads its bake or its files now, never both.

**The bake's description weighed more than its picture.** 27 MB of JSON that named each of 65 000 frames, parsed on the page
and then copied whole to every worker. It is a binary file now, columns of numbers that are read where they land, in
memory every thread shares. A name is looked up the first time somebody asks for it. The picture is a WebP, half of the PNG, and
every pixel that shows is the same.

**Forty-seven characters were forty-seven copies of one skeleton.** 656 422 layers, and 1 023 different places to put
one. Every character brought its own tables and every worker its own clone: 37 MB a thread. They are in memory once, 7 MB
for everybody, whether the scene is baked or not. The `.lpc` itself stays whole, so anyone can take one and use it alone.

**96 MB to 11, and 8.1 seconds to 2.1.** Without the bake it was 87 seconds that same morning: the packer compared every
free rectangle with every other one. It looks them up by size and by place now, in C, and places 56 000 pictures in a fifth of
a second. The second visit does not pack at all. Walking costs no more than it did, and preparing each frame of the crowd a fifth
less.

**Two people with the same body do not need two normal maps.** If their reliefs under the same sleeve differ by a few
degrees, one is enough, and where it falls short the sleeve fills in its own. 63 MB of video memory became 7. What it
costs is that a head may be lit with somebody else's hair, which is why it is a number in the config.

## Thursday 10 December 2026 (afternoon) — Thirty-Four Questions

**I had thirty-four questions waiting and understood almost none.** They were written for someone with the whole backlog in
their head. I asked for each one again, plainly, with what they would do, and answered in ten minutes. Most were the
same story: the engine did something nobody had decided.

**A game should open on its menu with the world behind it.** Pausing in `create()` gave a black screen. The three
workers that make the picture each drew one frame at the same instant, before any of them had what the next one
needed. Now they take one more step, in order, with no time passed. And what you press during the pause stays in the pause: the click
on "Play" no longer fires the gun.

**A bullet fired with the muzzle inside the enemy went out the other side.** At arm's length nobody could be shot. It
hits now, and the bullet's own test costs the same: 2.80 ms a frame before, 2.78 after, for forty thousand. A bullet
whose shooter died no longer passes through whoever was born in that slot, nor blames them.

**The 0,0 of Animate is where an Adobe character stands.** I asked whether it was, they said yes, and while writing it in the
guide they found it was only true for the first animation. The engine kept the first one's anchor as a fraction of its box and used
it for the next, which has another box: sixteen pixels of jump between two clips of the blue character. Now it is
true for all of them (N-538).

**The line at every repeat is gone from the sprites too.** Curing it for everyone cost up to two thirds of the colour pass on one
setup. So the frames that hold a repeated texture draw with programs of their own, and every other frame with the ones it
had, byte for byte. They compile on the driver's threads the first time a pattern comes into view; done at once, they
froze the game for a second and a half. One line is left, the light's, in a corner few scenes have (N-563).

**A checkpoint can be loaded twice.** A save kept in memory lost its water the second time, drops with a lifespan came back
immortal, and a save of a dry world got the rain of `create()`. The save format was still mine to change until the next
release, so all of it went in at once.

**A save should outlive the next update of the game.** It held a character as "the third one", a layer as "bit six", a
state as "number two": put a new character ahead of the others in the list and every old save loaded somebody else, on
another layer, doing something else. Sprites had been fixed for this already; the rest was waiting for the day it would
bite. Saves hold names now, for everything a game lists, and what the update dropped is simply not there, instead of
being replaced by whoever took its number. Saving costs what it cost: some 6.5 ms for twenty thousand entities.

**Starting a game is a page, not a package.** This morning's fix was for a template nobody could install, because it was never
published. I did not want a package. START.md has three files to copy and one command, and the engine comes
from the CDN. The same script that walked the template walks the page: it takes the code out of the document, plays
it in a browser, saves it while it runs and puts it online on a host with no headers.

## Thursday 10 December 2026 (before dawn) — The Day After a Release: Reading What I Shipped

**I wanted to trust v0.18.0.** A release that gives the world a third axis touches every pass, and the tests only ask
what someone thought to ask. So the night went into reading: the whole render diff, every GLSL shader beside its WGSL
twin, the types beside the engine, and eight demos left running, resized sixty times and loaded again and again.

**Height had four holes, all at the edges.** A flyer past the side of the screen lost its shadow although the shadow
landed in the middle of the view, because casters come from the rows that are drawn. With the camera straight down or
from the side, the lift on screen is zero, so a drone was lit as the floor under it and a mesh floated over its own
sprite. A hat taken off one person and put on another in the same tick kept the first one's light. N-541 to N-544.

**WebGL and WebGPU did not draw the same.** The shadow maps let WebGL pick a blurred level of the atlas, so a small
caster's feet and head cast nothing and its shadow started off the ground (N-547). Sparks that fade past zero glowed
again. And sixteen tables of floats were declared without a precision, which GLSL reads as the lowest there is: no
desktop cares, a phone may (N-550). The capture tool now compares what a frame is put together from, target by target,
not only the picture at the end: over nine lit scenes the two backends differ in isolated texels, at most a few hundred a
frame (M14).

**A lamp as large as the world casts like a lamp.** Its shadow tile spread its texels over its whole reach, so a moon
drew shadows in blocks fifty pixels wide. The tile covers the floor in view now, at +1 % of the light pass (E-593).

**A worker that could not start froze the game without a word.** One file missing on the server, and `loadScene` never
answered: no error, no notice, and the engine refused every other scene because it was still "loading". Only physics
said something. Now any worker that fails before it is ready puts its name and its reason on the page, and `loadScene`
rejects. I found it by accident, when a soak run hung for an hour (N-554).

**The floor beside a person was lit by the person.** Light is drawn at a quarter of the canvas and stretched over it. In
a plain 2D view that left a bright rim, two to four pixels wide, on the shaded floor round everyone. Now each texel of
light knows how much of it the sprite covers, so the floor keeps its own light up to the outline and what is uncertain
falls inside the sprite, a little dark. It costs 0.2 ms of GPU in Predator (N-510).

**Logic had become slower, and it was a question of 170 bytes.** v0.18.0 moved the code that picks a character's facing
into one function that everyone shares. At 629 bytes it passed the size V8 inlines, so every walking entity paid a call
and its boxed numbers. Split so that the common frame fits in 349 bytes, a kept direction costs 7 % less and the pass
weighs less in the crowd's traces (N-548). My first kernel said 25 %; measured clean, pair by pair, it was 7 or 8. What I
keep from it is the tool: twelve seconds to list every function that passed V8's limit since any version. It caught one
of tonight's own fixes the same hour, a ray against a circle that had made the crowd's lines of sight a fifth slower.

**Three hunts where no review had been.** Navigation, rays, spatial, audio and clocks on one side, spawns, despawns, loads
and bodies on another, and the camera, sprites, characters and liquids on the third. The rule was one: no bug without a script that shows it on the real code. Agents walked through
walls when their path was longer than 128 cells. A ray that started on a cell's edge and went left missed what stood in
front of it. An entity born while physics was stepping appeared where the last owner of its slot had died, moving as it
moved. `despawnAll` could hand the same slot to two spawns. Most of the second list is one story: an index is not an
identity, and anything sent by index must say which life it was for. The third found a save that shook the camera at every
load because it was taken after an explosion, and two workers pouring water at once that swapped each other's colours
(N-555, N-556, N-559).

**Explosions jumped, and it was the exporter's scissors.** TexturePacker cuts the empty border off each frame and writes
where the piece had been. The engine read where the piece was in the sheet and not where it had been in the picture, so
every frame was centred on what was left of it: an explosion moved up to 73 pixels between two of its own frames. Nobody
had said a word, because fire and smoke move anyway. Frames are drawn in their place now, and Predator's prebaked atlas
was baked again (N-559).

**A last hunt, where a player's hands are.** A window resized while the game is paused went black. A bullet that missed
kept its slot for good, so after as many misses as bullets nobody could shoot. On a canvas shown at half its size the mouse
pointed elsewhere. A key held across a scene change was pressed again in the next one. A map with its tileset in a file of
its own, which is how Tiled saves it, had no tiles. Thirty-odd fixes, each with its test (N-559).

**Then I profiled the twenty-seven demos, and two were paying for nothing.** Characters made of pieces were the last of
pre-render's crowds walked in JavaScript: in C, twenty thousand of them take a fifth off the worker's frame (E-598). And
in Buenos Aires, at dawn, each street light that went off changed a picture for another of the same size, and for that the
engine sorted every still thing of the city again (N-560).

**A game born yesterday did not start.** I took the road of someone new, for once: `create-weed-game`, `npm run dev`, and
the page stayed at "Loading… 92 %". The template still sent its messages the old way, the one I removed two releases ago,
and no test had ever run it: they checked that its files were there. Now a script walks that road in a browser on every
build of the bundles, with two dashes, a save with the game running, a production build and two dashes more (N-562).

**Box2D was blind to angles.** The module is built with `-ffast-math`, and Box2D rounds an angle to whole turns by
adding a huge constant and taking it away again. The compiler saw that the two cancel, so every angle that went in came
out as zero. It had been so for months without a trace: the engine sent a body's turn again by another road right after making
it. Then a speed change in November took that second trip away for new bodies, because the body was "already made from
those columns", and since v0.15.0 a crate spawned at an angle stood up straight. I came to it from the side, through a
slider that went along x whatever its axis. The test that asks for the angle of a newborn body is three lines (N-557).

**At that same border, joints leaked.** A weld that broke was taken off one list and left on two others, with a comment
that said so: its slot never came back, and its two boxes still counted as joined. And every `Joint.update` destroyed the
joint to make it again, so a car that set its motor each frame had new wheels each frame. Physics now only says which
joint broke and the game's own `remove` does the rest, and a new speed is written on the joint that is there (N-558).

**The guide is run through the compiler.** Reading the types beside the engine turned up members that existed and were
not declared, and guide examples that did not run as written. Every example in the guide and the README is now
type-checked against `weed.d.ts` by `check:types`, and its names are checked in the node suite (N-553).

**I opened every demo and looked.** Forty-four scenes, two pictures each, and not one error in the console. One was black:
the ants have no sun, and since November their lamps wait for the night. Another opened on an empty corner of its world,
because a free camera started from something to follow when there was nothing to follow yet (N-565, N-564). Nobody had
noticed, me neither: a demo that draws nothing passes every test.

**A line at every repeat.** In the second of those, the ground had a grid on it. Where a texture repeats, its coordinate
jumps back to the start, and the GPU takes the jump for a picture seen from very far away and reads its smallest copy, a
blur. On colliders it is gone (N-563). On sprites the same cure costs two thirds of the colour pass on one of the four
setups, so the lines are still there and the question is open.

**And that bill was worth more than the fix.** If a few operations a pixel cost that much, the ones already there had to
cost too: every pixel of every sprite asked whether its texture repeats, and nearly none does. Now the corners answer it
once. In the bench the colour pass drops between 15 and 27 %; in Predator, with its forty thousand small sprites, hardly
anything, because there the corners are the work and not the pixels (E-600). On the way I found that the bench itself had
read a black atlas on WebGL since Sunday, without a word, so I measured again what I had believed (N-547).

**What a long session keeps: nothing.** A new tool plays a scene, resizes it sixty times and loads it again and again,
counting each thread's heap, buffers and GPU objects. Predator on both backends, the barrio, LPC Blast, the liquid,
Blastforge, the galaxy, the landing page and the light bench: nothing of the engine grows (M16).

## Wednesday 9 December 2026 (late) — v0.18.0: The World Gets a Height

**Two days after v0.17.0, the second release of the week.** v0.17.0 put sprite animations on a clock. This one gives
the flat world a third axis. `Transform.z` lifts anything off the floor: sprites, meshes, particles, flashes and lights
are drawn, cast and lit at their height, and the sort still goes by the point on the floor. Shadows learned shapes. A
lathe caster turns a tree's silhouette into the round crown it implies. An `isometricPrism` picture is read as the
building it shows. A sprite's shadow now stands where its anchor says.

**The generator's characters became first-class.** An `.lpc` character faces the way a DirectionalSprite does. It is
lit by its normal maps, casts the side each light sees, and loads only the actions a game keeps. Its pieces are lit and
sorted on its feet, not each on its own. The crowd demo shows 47 of them at once.

**The release's own checks caught one thing.** The debug bundle's guard test still looked for the particle warning as
it was worded before z pointed up. Only the bundle tests read that text, so the everyday suite never saw it.

**What the third axis costs, measured the next morning.** measure:all ran both versions on GitHub's machines. The
production bundle is a third smaller (2398 to 1591 KB). The renderer takes 12 to 23 % less in the particle stress
scene on Linux. Pre-render takes 5 to 13 % more in bunnyMark and balls, under 0.1 ms, because it now reads a height
for each sprite. Physics and spatial show no change that two machines agree on. Two kernels came out 90 % slower, and
that was the ruler: the new benches do not speak to the old engine, whose particles fell the other way and were dead
on arrival.

## Wednesday 9 December 2026 (night) — A Hundred Thousand People, and an Atlas That Packs the Same Twice

**I wanted every character on screen at once.** The LPC Crowd demo loads all 47 characters of `demos/img/lpc` and
lets a slider choose how many people walk around, from none to 100 000. Each person picks an action at random: walking,
running or backing off in a direction of its own, standing and talking or aiming, a shot or a punch, or a fall, a
moment on the ground and a get-up. Nobody has a body, so physics is off, and three logic workers share the ticks. At
100 000 people, all in view in headless Chrome, pre-render takes 13.9 ms, the renderer 8.2 ms and each logic worker
about 5 ms.

**The first load took 77 seconds.** 47 characters are 65 304 small pieces, and the atlas worker spent 73 s placing
them. The atlas cache does not help, because it leaves out any sheet that arrives already decoded, and every `.lpc` and
Adobe sheet does. So the demo ships its atlas baked: `npm run bake:atlas` now takes a scene's `.lpc` characters too.
The page is 4864 × 4864, and the demo now loads in 8.5 s. The bake also writes the SHA-256 of every file it read. The
demo's test fails when an `.lpc` changes after the bake and says to bake again. Until then, `?baked=0` packs on the spot.
Making the pack itself fast, or letting the cache keep these atlases, is N-539.

**Baking only works if the pack is the same every time.** It was not. LPC Blast's atlas came out 3328 × 3328 in one
load and 3008 × 4096 in the next. The `.lpc` and Adobe sheets entered the pack in the order their downloads finished,
and the packer orders sheets by the order it is given them. Now the scene fills both maps in declaration order once
everything is in (N-524). LPC Blast packed the same in four runs out of four, and two bakes of the crowd gave the same
bytes.

**Height costs nothing when nobody is off the floor.** world3d gave every sprite a fifth pose word: its lift, z times
the camera's height scale. The renderer diffed and uploaded it even when every lift was zero, and it cost bunnyMark
about 13 %. Now a SIMD pass over the queue's z bits says whether any row has a z. When none does and none had one when
the GPU last got lifts, Pixi sends four blocks, not five (N-536). A row that rises sends all five, sends them once more
as it lands, and then the batch goes back to four. bunnyMark at 200 000: the renderer went from 4.00 to 3.69 ms. The
same trick in the pre-render collect would save at most 5 to 9 % of that kernel, before the scan of every entity's z it
needs, so I did not build it.

## Wednesday 9 December 2026 (evening) — Isometric Art From the Internet, Eaves and All

**The first real pictures broke it.** `isometricPrism` had only seen boxes drawn by its own tests. Then came two
isometric buildings found on the web, a corner house and a brick block, and the light bench's barn turned 45 degrees.
The engine read them as 1, 13 and 3 px tall. It took the outermost columns of a picture as its walls' edges, and on
real art those columns are a cornice, an eave or an awning: a few px of roof hanging in the air.

**Now it walks the floor.** From the lowest column, the front corner, it follows the line where the walls meet the
ground, out each side, until a column's bottom jumps up onto a short run of pixels: that is something jutting out,
not wall. The walls' height is read at the two corners it reached. The back of the plan is the front turned half a turn
about its centre, which is exact for a box, a cylinder or anything symmetric, so a ridge or a chimney no longer stretches
the plan north. The three buildings now stand 338, 356 and 122 px high, and the barn's inferred plan lands within a
few px of the one its 3D render made. Its render's walls are 121 px. The price: an L-shaped plan keeps only the wing its
front edge draws.

**The Isometric Prisms demo** puts the three next to the barn with its rendered maps, under a sun you turn. Each
picture says the camera it was drawn for (true isometric, 2:1, the bench's), and the scene's camera is any of them. One
thing the demo changes on purpose: by default the sun only darkens what faces well away from it, to keep painted
light. Here every wall takes the sun by the normal the engine inferred, so you can see the inference working.

## Wednesday 9 December 2026 (afternoon) — A Dead Body Casts Its Own Drawing

**A body on the floor in LPC Blast cast somebody else's shadow.** Since FC-3, each light casts the direction of a
character's action that faces it: a lamp at a person's side casts their profile. That is right for anyone standing.
But LPC draws a fall four times, and the four lying bodies are four different drawings: the head points another way in
each. So a body lying left, lit from above, cast the body lying up.

**The engine stays generic.** The fix is not "an LPC lying frame casts as drawn" somewhere in a shader. It is a knob
any caster has, and data the character file carries. `shadowCaster.setSprite({ view })` says which side a light casts:
`'fromLight'` the side it sees, `'fromCamera'` the side drawn, `'auto'` the first unless the frame says otherwise. It is
two bits a light kind, so the sun and the lamps can differ. A DirectionalSprite reads it in the two wasm kernels that
pick its frame for each light; a character of layers carries it in its caster record, and the shader keeps the clip
drawn. The `.lpc` says per frame `"shadow": { "view": "fromCamera" }`, one bit in a step word that had a spare one.
The generator writes it on frames gone over or turned 45 degrees or more: falls, deaths, the blast's flight, the
first frame of getting up, the end of a hurt. 42 distinct frames out of each character's 2 034.

**What it costs**: one byte read per DirectionalSprite caster in the frame kernels, and for an `.lpc` layer's shadow
vertex one more step lookup, only where the clip has rows by direction. Nothing for anything else.

## Wednesday 9 December 2026 (dawn) — The 3D World Costs Nothing You Can Measure

**The night added a height to everything.** Every entity got a z, carried through the collect, the emit, the pack, the
casters' rows and the shaders. Lathes, per-direction shadows for LPC people and their normal maps came on top. The
question was what all of it costs. Predator, main against the world3d branch, eight pairs a side: pre-render went
from 1.614 to 1.603 ms of work a frame, and from 3.475 to 3.467 ms with two and a half times the crowd. Every other
worker stayed inside its noise. A lane of zeros added to a loop that already reads x and y is free.

**Then every trace tool, on six scenes**: CPU profiles, deopt logs and allocation sampling, over Predator by night,
the barrio, LPC Blast, a crowd of LPC people, DirectionalSprites and a town of volumes. Four things were fixed:

- **The animation clock made garbage.** A walker that sets its animation speed every tick ended in a function that
  returned a double, and TurboFan had stopped inlining the chain before it, so every answer was a new heap number.
  The rate now goes through a one-slot typed array. Predator's logic workers allocate 378 to 433 KB/s instead of 746
  to 774.
- **A frame that skips the shadow pack** (lighting.updateInterval above 1) copied the last pack's rows in JS, one
  float at a time: 2.5 % of pre-render by night. Both buffers live in one shared memory, so it is one `copyWithin`
  now. Pre-render is 1.5 % faster, in 6 pairs of 8.
- **Pre-render's lists of visible lights were plain arrays**, and in the barrio V8 threw away the code that copies
  them 124 times in ten seconds ("wrong map"). They are `Uint32Array`s now and grow to the number of lights, so a
  scene with more lights in view than `maxLights` still keeps the ones nearest the centre.
- **The debug UI's 3D world drew a flying sprite's shadow card on the floor.** It now stands at the sprite's height,
  where the maps cast it.

The rest was too small for any measurement to see, or not the night's code. One lead was written down for later: in
the barrio, while its lights switch on by the hour, the spatial worker rebuilds its grid in code V8 has not optimized
(N-535).

**And the lathes were filmed in motion**: the barrio at noon and at five, cards against lathes, people and cars
crossing the shadows. At noon the cards cast next to nothing and the lathes put a dappled disc under every crown.
Nothing jumps. The first film ran the clock and came out with its two halves hours apart: the sides are filmed one
after the other, and the barrio takes its own time to load each time. A side-by-side film has to stop the clock.

## Wednesday 9 December 2026 (early morning) — Round Things Cast Round Shadows, and LPC People Take the Light From Every Side

**A tree cast almost nothing at noon.** A sprite's shadow is a card: the picture stood up and turned to face each
light. That works for people and anything thin. For a tree's crown, a lamp's head or a round table, the shadow shrinks
as the light climbs. At noon a card casts little more than its base, so the ground under a tree stays lit.

**Now a caster can be a lathe**: `shadowCaster.setLathe()`. It turns the half-width of every row of the picture about
the vertical axis, the round volume the picture implies. The idea comes from the owner's three.js prototype
("Sombras de volumen").

- At atlas build each frame gets a profile: 16 rings from its foot to its top.
- The GPU draws one unit lathe, instanced, in the sun's map and in each lamp's tile. Nothing is computed on the CPU
  per frame.
- `setLathe({ alphaCut: true })` cuts it by the art's alpha as the camera sees it, so light comes through a crown's
  holes. From straight overhead few holes show: the crown's front and back cover each other.
- The sprite still draws and takes light as before. The lathe only casts.

In buenosairesscene the trees cast the cut lathe and the lamp posts the full one. At noon a dark disc lies under every
crown, and at night each crown shades the light round its lamp. The town's 21 lathes cost under 0.1 ms of GPU a frame
on the GTX 1650 and on the Radeon, WebGL and WebGPU, about what the cards cost. The debug UI's 3D world draws each
lathe's rings and axis.

**Under a lamp, an LPC character cast the camera's view of itself.** A lamp to a person's side cast the front view's
silhouette, a wide shape where a thin profile belonged. Now each light casts the side of an `.lpc` character that faces
it: the clip table names each action's four directions, and the shadow shaders pick one from the light's ray. Nothing
is chosen on the CPU. A side sun casts the profile, standing, walking or lying.

**Particles go up now.** A particle's `z` and `vz` were screen px, negative up. They are now px of height, positive
up, like `Transform.z`, and drawn z × the camera's height ratio above their point. Every demo that throws debris,
blood or sparks was flipped in the same commit, so one convention holds everywhere.

**Isometric art can cast its solid.** A spritesheet drawn in the camera's projection, a building or a crate, takes
`isometricPrism: true` in its assets entry. At atlas build the engine reads each frame's outline: its bottom edge, the
height of its walls, a flat roof. From those it makes a footprint, a height map and a normal map, and the frame casts
and takes light as the solid it shows. No new shader: those are the inputs a 3D render with height maps already gives
the engine. A pitched roof is cut flat at the eaves, and an L-shaped plan fills its notch. There is no isometric art in
the repo yet to show it with.

**Meshes and volumes fly too.** The night's first entry left them on the floor: a `setBox` house, a car's body or a
mesh layer drew and cast where it stood even with a `Transform.z`. Each mesh layer reads its entities' poses from one
texture, and that texture now carries each entity's height after its poses, four to a texel. A plain mesh layer draws
the mesh that much higher; a volume adds it to every vertex's height, so its shadow lands off its footprint and the
footprint is lit again. No new binding or uniform: the shaders find the heights from the texture's own size. At z = 0
the pictures came out bit-identical on WebGL and WebGPU, the GTX 1650 and the Radeon.

**LPC people were lit flat.** Every `.lpc` file carries a normal map for its pieces, and the engine decoded it and
threw it away. Now, with the lights on, it goes into the atlas beside the colours, and each layer's pixels take the
light by their own normals, turned and mirrored with the layer as it moves. No shader changed: the layers already
turned a normal map's normals, they only lacked one. A person with a lamp behind them goes dark in front and keeps a
rim on the side nearer the light; with the sun in front both halves brighten, with the sun to the west the left half
brightens and the right one dims. The relief map stays out of it: it says how far a pixel bulges out of its card, not
how high it is above the floor.

## Wednesday 9 December 2026 (small hours) — Things Can Fly, and Their Shadows Stay on the Floor

**In LPC Blast a thrown person's shadow stuck to the figure.** The demo kept its own height, in a component of its
own, and lifted the figure, a child entity, by `localY`. The engine only saw feet higher up the screen. So the shadow,
the sort and the light all started from the raised point, as if the person were standing further back. A game's own
z could not reach the light engine. Height had to be a coordinate every pass reads, like x and y.

**Now every entity has a `Transform.z`**: its height above the floor in px, positive up, 0 by default. A child
has a `localZ` over its parent, and the engine writes its `z` in the same pass that writes its x and y, so every
renderer reads one column and never walks up the parents. The decisions behind it (positive up, px of height,
gravity left to the game's code, Box2D left 2D) are the owner's, from the world3d plan of the same night. It went in
step by step, and each step's pictures at z = 0 came out bit-identical to the step before, on WebGL and WebGPU, on the
GTX 1650 and the Radeon:

- **Drawn**: z × the camera's height ratio higher on screen, still sorted by the floor point. The cull grows
  upward. A click picks the entity where it is drawn.
- **Cast**: the caster rows the sun's and the lamps' maps read carry z. The cards, the height-map columns and a
  character's layers cast from their heights plus z, so a flyer's shadow comes off the figure and slides away from the
  light.
- **Lit**: the G-buffer's heights rise by z while the foot stays on the floor, so a lamp lights a flyer from below
  and from the side.
- **Lights**: a `LightEmitter` on an entity at height z lights from its elevation plus z. Its halo rises with it.
  A `Flash`'s `z` is now px of height too, not a lift on the screen.
- **LPC Blast**: the thrown person flies on its own `Transform.z`, with its gravity in demo code, and the figure is not
  lifted any more. The demo's height component is gone.

**Seeing the 3D world the engine builds.** Each of these steps builds geometry nobody sees directly, and a wrong height
shows only as an odd shadow. The debug UI now draws that world over the game, with the game's camera, as wireframes:

- volumes;
- the cards turned to the sun, or to the lamp selected in the light panel;
- solids;
- each light's stem and reach;
- a stem and a floor cross for anything with a z.

Each is a toggle in a new "3D world" row (flag key `world3d`, a layer mask in a byte that was padding). A developer
can see why a tree casts what it casts.

**`.lpc` document version 4: every frame stands on its anchor.** The art carries no motion any more: x, y and z come
from code, so a game can switch action at any frame and nothing jumps. The generator moved 5 833 steps of the 47
characters down onto the anchor. Every move is a translation of the whole drawing; no art was invented.

- The runs lose their bounce.
- The airborne frames of `jump` and the blast come down to the floor. Their height is the game's `z` now.
- `sit` facing up comes down 10 px.

A turned pose (a side fall) now says its `turn` in the file. Before, the engine guessed it, and the guess missed 33
steps and put 5 137 on a pivot row instead of the ground. The guessing code is gone. Version 3 files are refused:
export them again.

**LPC people face as DirectionalSprite does.** One facing core serves both components. `LpcAnimComponent` takes
`facing`, `facingFrom` ('manual', 'velocity', 'rotation'), `turnMargin`, `lookAt` and `onDirectionChanged`, and plays
an action with no direction. Next, each light casts the direction that faces it, so a lamp at a person's side
casts the profile.

**And a tree's crown takes its own light again** (N-505). The keyed pack gives a decoration its owner's G-buffer id, as
it did before the one-path work. A crown no longer copies the floor's sun shade from the foot of its trunk, and a
house's roof no longer shades itself.

## Tuesday 8 December 2026 (late night) — Under a Lamp, the Person Behind Keeps a Lit Head, and a Post's Shadow Leaves From Its Foot

**In LPC Blast someone standing behind another person went dark from head to feet.** The lamp is 110 px up, people
about 66, so the one in front should only shade the legs and the chest of the one behind. The cause was not the
shadow but the light each pixel takes. An `.lpc` or Adobe character is drawn as pieces (head, torso, legs, hair), and
the G-buffer stood each piece on its own lowest row: a head stood at its chin, 26 px up at most instead of 53, and
the floor point the light worked out for it fell behind the person, inside the shadow of whoever stood in front. Now
the pieces keep where the character's feet are, and every pixel is as high above them as the casters already said:
the head at 53, a person lying down at 0 (N-533). Pixel depth had the same mistake: each piece sorted on its own
pivot, not on the feet the painter sorts by. Now it sorts on the feet too (N-534).

**A lamp post's shadow left from the front edge of its octagonal foot.** The card a sprite casts stood on the
picture's lowest opaque row, whatever its anchor said. The owner's rule: at the default anchor (`anchorY` 1) nothing
changes, at any other the base's centre is the anchor, the point the entity's x, y names, as for its collider and its
light (N-530). Pictures given as plain images get the measured base a sheet's frame gets, so `baseRadius` works on
them. On the way, `shadowCaster.setSprite({ anchorX, anchorY })` without a frame now does what its doc says: it moves
the card's foot (N-531); before, the x slid the card the wrong way and the y did nothing.

**The first try cut the card at the anchor, and the owner saw the post's shadow too thin.** The rows drawn below the
anchor seemed to lie on the floor, so the card left them out. But on a lamp post those rows are the near side of its
pedestal, its widest part, 27 px, and the shadow came out 7 to 21 px wide. Uncut, the heights still count from the
lowest row, and the shadow is as wide as the base again, only now leaving from the base's middle. The same captures
on WebGL and WebGPU, the GTX 1650 and the Radeon, give the same shadow; sunStreet's street lamps (anchor 0.9) change
the same way.

## Tuesday 8 December 2026 (night) — People Bleed When They Fly and Crash, and a Burst Shows Where the Blast Came From

**In LPC Blast only a burst drew blood, and too much of it.** A thrown person flew and landed clean, and a person
slammed into a lamp post did not mark it. A burst threw about 1 060 drops, up to three times that for a big kick,
and a third of them went every way: a mist all round and fat splats all round. On film it was one round blob of red
150 px wide, the parts buried under it; the torso and the legs could not be seen at all. The parts also flew at a
third of the body's kick, up to 700 px/s, and landed 300 to 500 px away, mostly out of the view.

**Now people bleed three more ways, all demo code on public APIs.** A thrown person sheds about 70 drops a second
from its chest, each keeping only part of the body's speed, so they fall behind and land as a streak along the flight.
Where it lands, a splash along its slide and a small pool, more for a harder landing. And a hit: each person has
`CollisionListener` and `Collider.enableHitEvents`, the scene asks Box2D for every contact-hit past 60 px/s, and
`onCollisionHit` sprays blood at the contact, toward what was hit, when the approach speed passes the panel's new
"Bleed on a hit past" (220 px/s by default). A hit between two people reaches both, so both bleed. A "Blood" slider
scales all of it, zero to twice.

**A burst now reads as a burst.** About 300 particles at the threshold instead of 1 060, every group of them sent along
the push: from the blast, through the body and out the other side, so the stain points back at where the blast went
off. The owner wanted light-pink particles in it, and tones from pink to dark red; the pink is guts, so it belongs to a
burst alone (he said so halfway through, when the first version made pink blood on hits too). A burst throws some
thirty spinning pink and dark-red squares of guts, and its drops run from pink to almost black; every other bleeding
is red only. The parts fly at 110 to 280 px/s, so even a weak burst spreads them 20 to 90 px apart and the strongest
keeps them in view. They are thrown higher than any drop, so they always land after the blood, and since a stain
stamped later covers the one before, each part lies on top: the worst case is the lowest part on frame 42 against the
last drop on frame 39, and a test holds it there.

## Tuesday 8 December 2026 (evening) — A Character Brings Only the Moves Its Scene Plays

**A `.lpc` character brought all of its 93 actions, whatever the scene played.** LPC Blast plays seven: standing,
walking, a fall, the three steps of being thrown and getting up. Yet its 16 people packed every frame of every action
into the bigAtlas, 2880 × 2880 pixels, and building it took eight seconds before the first frame.

**Now an entry of `assets.LpcCharacters` is an object, and it can leave actions out:** `{ url, excludedActions: [...] }`.
Everything loads by default, as a sprite sheet's animations do; the list says what to drop. The compiler already put
in the atlas only the pieces some frame used, so dropping actions there drops the pieces only they drew, and the parts
a blast throws stay. LPC Blast's atlas went to 1344 × 1344 (78 % fewer texels), packed in half a second. A name the
file lacks warns once, and so does `play()` of an action left out, which keeps playing what it played instead of
failing in silence.

**The characters came again from the generator, which got better today.** Its frames now say how far the pose has gone
over (`tilt`), its sheets are tighter, and `get_up` starts kneeling instead of with a frame of the body face down. 47
of them (22 men, 21 women, the four police) now live in one folder, `demos/img/lpc`, for the demos and the tests
alike; the old copies in the tests' fixtures and in `demos/lpc` are gone.

**In LPC Blast a kick now has three outcomes, and you can tune them.** A small kick knocks a person down, a bigger one
throws them, and only a very hard one bursts them into parts; each threshold is a slider, and a spread of toughness
keeps a crowd from all doing the same thing. Whoever falls or lands lies there a moment and gets up. A thrown person
flies in height too, like a particle: a height and a vertical speed with negative up, gravity pulling them back, and the
figure drawn that high above the body that slides along the grass. All of it is the demo's own component, not the
engine's. And the night has street lamps now: the 3D light mode with LPC's camera, each lamp lighting the people as the
standing figures they are and laying their shadows on the grass, and every blast a flash.

## Tuesday 8 December 2026 (later) — A Stain Lies at the Angle It Landed

**A floor stamp could not turn.** `Decal.stamp` took a place, a size, a tint and an alpha, and nothing else: an image
meant to lie at 23 degrees was stamped straight. A particle that lands and stays (`stayOnTheFloor`) was stamped straight
too, whatever angle it was drawn at, so a spinning body part snapped upright as it touched the floor. The LPC Blast demo
hid it by timing every part's spin to land on a whole number of turns.

**Now `Decal.stamp({ rotation })` turns the stamp**, in degrees, clockwise on screen like a sprite's or a particle's,
and `{ min, max }` turns each stamp of a `count` its own way. A landing particle is stamped at the angle it is drawn
at. The demo's parts now spin freely and lie where the spin left them.

**A turn already at hand costs no trig.** An entity keeps its facing as a cosine and a sine (`forwardX`, `forwardY`),
and emit takes those as `rotC` and `rotS`. `Decal.stamp` takes them too, with the same rule (both given, they win over
`rotation`), and hands them to the stamp as they are. Nor does the options object cost anything: `stamp` is a small
front that V8 inlines into its caller (409 bytes of bytecode, under the 460 limit), and once inlined the literal is
never built. 768 stamps a tick from a small function: 0 bytes allocated a call, with `rotation`, with `rotC` / `rotS`,
or with neither. With inlining turned off, the worst case, a literal costs 80 to 160 bytes a call and one object
reused 32.

**The straight stamp did not pay for it.** The WebAssembly stamp only takes the new loop when a stamp is turned; a
straight one runs exactly the code it ran before (768 blood stamps a frame: 1 351 frames a second before, 1 374 after,
the same). A turned stamp walks the box around the turned image, keeps on each row only the pixels that can fall
inside it, and samples four pixels at a time: 307 frames a second for the same 768 stamps, all turned. The first
version, one pixel at a time, made 135, and plain JavaScript makes 166.

## Tuesday 8 December 2026 — Two Slowdowns of v0.17.0, Found by Walking the History With the Screen On

**Two rows of the v0.16.0 against v0.17.0 comparison were still unexplained (N-518).** The decals stress scene's
renderer was 22 % slower, and littleCity's logic 10 % slower, with the same load on both sides. A bisect without drawing
had blamed a commit that only touched a measuring tool: at one run per step, the noise was as big as the step.

**So the bisect ran again with the screen on.** Drawing made both differences larger and clearer. Two runs per step,
seven steps each, 109 commits that could change a scene out of 379. Each named one commit, with every bad step clearly bad
and every good one clearly good.

**Decals: uploading the stains early was a race with the worker that paints them.** E-339 had moved the decal upload
before the renderer waits for its frame, so the copy would overlap the wait. But the particle worker is still stamping
those tiles at that moment, and both threads paid for sharing them. Putting the upload back after the wait made the
renderer 16 % faster and the particle worker 4 %. The flush E-339 added cost nothing; the timing was the problem.

**littleCity: a walker's animation speed went through a slow round trip.** Since the animation clock (DX-GPUANIM), a
speed change of more than 1/64 re-anchors the clock so the frame does not jump. The city's people set their speed from
their velocity every tick, so most ticks re-anchor. Rounding the rate to a half float went through `2 **` and two
conversions. Now it rounds the float's bits directly: exactly the same numbers, 41 % less time for 4 096 walkers changing
speed every frame (N-526). littleCity itself is too small and too noisy to show it, but every game that makes walkers
animate at their speed pays this per entity.

## Tuesday 8 December 2026 — Half a Million Particles, and the Drawing Thread Skips the Ones That Stood Still

**Since keyed frames became the only sprite path, the drawing thread checks every CPU particle, every frame (N-521).**
Pre-render marks each particle row as changed, because a particle's look can change at any time. Pixi then compared
eleven columns for each one before deciding there was nothing to send. In the particles stress scene that compare was
most of the pack.

**The first fix put the check on pre-render, and it lost.** Pre-render remembered what each particle had sent and
marked only the ones that changed. Pixi got 32 % faster, but pre-render got 11 % slower, and pre-render is the worker
that sets the frame rate in most scenes. That fix went back.

**Now Pixi keeps four short words for each particle** (scale, tint, texture) and one bit that says they still hold. A
small function runs once before the send loop. It compares four marked particles at once and takes the ones that
stood still out of the marks. It reads only the columns a particle can change: a particle's anchors are always 0.5 and
it has no tiles. When most particles change in a frame, it stops comparing for 31 frames, so a storm of changes does
not pay for the check. The send loop itself did not change. In an earlier try, code added inside that loop made every
row slower, particle or not.

**With 458 752 particles on the GTX 1650, the renderer went from 9.18 to 8.17 ms per frame (−11.9 %), faster in all 4
pairs, with pre-render level.** Predator, with almost no particles, came out neutral. Measuring it found a bug in the
bench: since the lights started updating every second frame, the shadow counters read 0 on the frames in between, so
Predator's check that both sides carry the same load sampled either number and failed sittings (N-525). Those frames
now report the counts of the frame that drew the maps.

## Tuesday 8 December 2026 — People Who Stay on Screen While Fire Flies Over Them

**In the LPC Blast demo, every person vanished for a moment (N-522).** It happened whenever an explosion was in the
air, about a third to two thirds of the frames. Nothing was hidden: logic had them all active, the render queue had
room, and the chunks were built right. With `renderer.ySort` on and a GPU particle layer that sorts with the entities
(Blastforge's explosions do), the entities batch is drawn in pieces around the particle groups. Each piece is a range
of instances, and the first piece starts at instance 0.

**WebGL's way of starting a draw at instance N did not know whole numbers.** Chrome's WebGL has no base instance
without flags, so a range is drawn by pointing each instance attribute N instances further. That code knew only float
attributes and skipped the draw when it met anything else. Since 1 December the keyed frames are on by default, and
their geometry carries each sprite's row as a `uint32`. From then on, every piece past the first was skipped. WebGPU
never had it: its draw takes the first instance itself.

**Now integer attributes are pointed too**, with `vertexAttribIPointer`, as Pixi binds them. A format the code still
cannot point says so once in the console instead of emptying the screen in silence. In the demo, on the GTX 1650:
frames without a single person went from 275–625 of about 960 to 0 of 959.

## Tuesday 8 December 2026 — A Falling Body's Shadow Never Thins to a Stick, and a Lying One Hugs It

**The owner watched the film of the fall and found three things.** A forward fall's shadow went thin as a stick on
one frame; the fall away from the camera was a drawing we do not have; and lying on the floor, the body's shadow sat
too far from it.

**The drawing went back.** LPC has no art of a body tipping away from the camera: the generator had made one by
squashing the arms of `spellcast` seen from behind, and it read as invented ("ese dibujo no lo tenemos"). The
generator (characters.lpc 36f683517c) draws that fall as it did before: the pose seen from behind, turned in the
screen's plane, lying on its side, no tilt. Since then only LPC's `hurt` (45 and 90 degrees; the falls facing the
camera end on it) and the blast's landing facing the camera carry a tilt. The rule is the generator's from now on:
LPC's pieces as they are, turned or mirrored, never a borrowed pose standing in for missing art. `rati.lpc` is that
export; its 2 337 steps without a tilt pack exactly as main packs the groundY export of 2026-12-06.

**The stick.** A turned pose's shadow is a card turning from facing the light to facing away (N-489's facing flip).
About 62 degrees into a fall the share of its drawn depth across the light cancels its width's, and the shadow's
edge came down to a tenth of a pixel. Now a turned layer keeps at least three quarters of its width across the light
while it stands, and that floor fades out as it lies (by 1 − lean⁸). It is added only where the span is shorter, with
the span's own sense, so nothing jumps: over five suns, both mirrors, both ways of falling, 5 to 90 degrees in
quarter-degree steps, the thinnest shadow before 72 degrees keeps more than 55 % of the body's 21 px, and no corner
moves half a pixel between two steps. Tilted layers (`hurt`) do not get it: they lie by their cosine.

**The gap.** A body on the floor counted six cell rows thick (the slab N-489 gave it so it would cast something), so
its shadow began six rows off along the ray. Two rows are enough: it hugs the body now.

**Main against the branch** (installed Chrome, GTX 1650, the same rat): standing, by sun and by lamp, 0 pixels
differ; by lamp, the side fall at 55 degrees and the fall away at 25 and 55, 0. What changed is what the owner asked for: the falls by sun keep
their width (the fall away at 55 degrees, 11 442 px), every lying pose's shadow hugs it (hurt's last frame,
9 493 px by sun, the same on WebGPU), and `hurt` on all fours leans back by its 45 degrees. The films of the falls
are side by side, main on the left. The shader terms run on the GPU, so pre-render does not see them: the 0.42 ms of
last night's 2 000 characters stand.

## Monday 7 December 2026 (night, last) — A Bundle That Carries the Engine Once

**Most of the engine was in the bundle twice (DX-BUNDLE).** The single-file bundle came out of two webpack passes, one
for the page's code and one for the workers', and it carried both. They share most of the engine: 202 of the page's 237
modules were in the workers' code too, 1.3 MB of source before minifying. The page's copy went in as plain JavaScript,
right beside the workers' gzipped one.

**Now one pass builds both, and each module is in it once.** The page is one more entry of the workers' build. What two
or more scene workers use goes in `worker_common`, as before, and the page takes its modules from there instead of
having its own. The bundle gzips `worker_common` and the page's own chunk into a stream of their own and inflates it
while the bundle is evaluated, with a 200-line gunzip written into the bundle: the browser's DecompressionStream is
asynchronous, and the page's exports have to exist the moment the import returns. The workers, the WASM, the shaders and
the CSS stay in the stream the bundle already had. ESM and UMD are still two files.

**Bytes (bytes/1024):** the production ESM bundle went from 2 398 to 1 559 KB (−35 %); gzipped 1 372 → 1 170 KB
(−15 %), brotli 1 312 → 1 163 KB (−11 %). The UMD and the debug bundle fell the same way.

**What it costs:** inflating the page takes 10 to 18 ms. A first visit draws its first frame 7 to 20 ms later counted
from the page's prepare (from navigation it is mixed, −19 to +8 ms); a repeat visit is as soon or sooner (Predator
−24 ms). The workers measured flat in Predator. One detail changed: production's `worker_common` keeps `console.warn`
and `console.error`, since the page runs it now and Layer's warnings are part of its API.

## Monday 7 December 2026 (night, last) — A Body That Goes Over Casts the Shadow of How Far It Has Gone

**The character generator now says how far each pose has fallen, and the shadows read it (N-515).** Until today a lying
LPC body got its shadow from `groundY`, a row of the frame's cell that said where the floor was: below it the body lay on
the floor, above it the body stood. It was a guess the generator could only make for a few frames (the last two of
`hurt`, `blast_land`), and a body halfway down had no honest row at all. Now every frame carries `tilt`: how far the
pose has gone over away from the camera, 0 standing and 90 lying flat. In LPC's three-quarter camera that is all a
pixel needs: drawn `up` pixels above the feet, it is `up · cos(tilt)` above the floor, on the floor point under it. The
engine takes the cosine once when the file loads, packs it into each step's ground code (16 bits, beside the turned
side falls' floor row), and the shadow programs, sun and lamps, WebGL and WebGPU, scale the heights by it and lay the
body's card down. Lying flat still casts the short shadow that hugs the body (N-489's slab), not nothing.

**One number was enough.** I asked whether a tilt needed a direction as well; the owner agreed it does not: the falls
go over away from the camera, and a fall toward it stays unsigned until one needs it. The relief of a body on all fours
is something else, the height map's job, and it is on the backlog (N-519).

**One format.** `groundY` is not read and has no alias: a file exported before `tilt` loads with one warning that names
`tilt` and asks for a new export. The test character, `rati.lpc`, is the new export. Frames without a tilt draw exactly as
before: their steps hash to the same value as main's engine reading the old export (2 323 steps), and the shader terms
reduce to N-489's when the cosine is 1. In the pictures against main reading the old export (installed Chrome, GTX
1650), standing, the side falls and `hurt`'s last frame on the floor come out byte-identical by sun, and the same on
WebGPU; what changed is what goes over: `fall_forward` up lies down now (on main it stood as a card, a long stick on the
grass), and `hurt`'s frame on all fours leans back by its 45 degrees. Pre-render did not notice: 2 000 characters,
0.421 against 0.423 ms.

## Monday 7 December 2026 (night, later) — A Clone Half the Size, and a Height Map Key That Says What It Means

**The history let go of what we never wrote (N-165).** Stopping the bundle commits kept the repository from growing;
the old ones were still in every clone. BFG took out of all 6 834 commits the `dist/` folders, a `node_modules/` and a
`js_docs/` committed long ago, a trace file and an old screen-capture GIF. A fresh clone went from about 724 MB to
321 MB. Main's files are the same to the byte (its tree's id did not change); only the commit ids did, so the docs and
the register were rewritten with the old-to-new map (13 731 objects), and the five release tags were moved to their new
commits. GitHub kept six branches: main, the visual editor, the two CI measure branches and the two networking branches
(the local networking held five commits from May that had never been pushed; they are on GitHub now). Everything that
was there before lives in two git bundles on D:, and any old clone has to clone again.

**`heightMap: { png, gray }` became `{ png, maxHeight }`.** The 8-bit height map takes a grey PNG and needs to know how
many pixels of height white stands for; the key said "gray", which read like a colour, not a height. Asked what it was,
the owner chose the name that answers the question: `maxHeight: 4` means white is 4 px up, black the floor. No alias:
an object without `maxHeight` (the old key included) fails at load and names the new one, and `npm run maps` takes
`--max-height`. The 16-bit format, a plain URL, is unchanged.

**And the release is ready to cut.** v0.17.0's notes open with a summary. Thirty-two items written after v0.16.0 had been
appended under its heading; they are under v0.17.0 now.

## Monday 7 December 2026 (night) — A Repository That Holds Only What We Write

**The bundles left git (N-164).** Every merge to main used to commit `dist/`, the three minified bundles: about twenty
megabytes each time, more than half of what a fresh clone downloaded. They are built now where they are needed: the
release builds and checks them before `npm publish` (the package carries the same files as before), Vercel and the GitHub Pages workflow build them on
each deploy, and a developer builds them with `npm run make_bundle`. The demos never needed them: under `/demos/` they run
from `src/`. A merge to main is now its code, its tests and its notes, nothing generated.

## Monday 7 December 2026 (night) — One Switch for How the Far-Off Atlas Is Read

**The owner looked at the pictures full screen and chose: Predator stays trilinear, but WeedJS gets one knob for the
whole atlas, in the scene's config (E-595).** The day had tried it the fine way first: a mip filter chosen per sprite
sheet, so a game could put its crowd on one level and keep the trees and the halos smooth. It worked, and it bought
nothing: Predator's people are ten-pixel sprites whose cost is vertices and coverage, not texels (R-2303). The texels
the cheaper filter saves are in the big sprites, the trees, the houses, the halos, and there one switch for the whole
atlas does it with no shader rewritten at all.

**`renderer.atlasMipmapFilter: 'nearest'` reads one mip level a sprite instead of two blended.** It is the atlas's own
sampler style, which every reader of the atlas already binds (the sprites, pixel depth, the G-buffer, the unshaded pass,
particles, fills) and the scenery's copies of its frames take too, so WebGL gets LINEAR_MIPMAP_NEAREST and WebGPU a sampler
with a nearest mip filter. Unset it follows `atlasScaleMode`, which is what Pixi did all along: its scale mode sets the
mip filter too, so a pixel-art atlas with forced mip levels was already reading them point-sampled, and a plain
'linear' default would have changed it. That same quirk had one more trap in it: the loose textures put their scale
mode back after they were made, which quietly reset the filter; a test caught it.

**It changes while the game runs.** N-508 had just made `Scene.config` the run-time path, and this key costs one word:
a small renderer control buffer every scene makes, written from any thread, compared by the Pixi worker at the start of
each frame, the atlas restyled once when it changes. In a real browser the live write gives exactly the pixels of the
style set by hand in the worker, and going back to 'linear' gives the first picture to the pixel. A graphics menu can
offer it.

**What it buys, Predator by night at zoom 0.216:** on the Radeon iGPU the GPU's frame drops 14.18 -> 13.61 ms with
WebGL (-5 %, 7 of 8 pairs) and 13.35 -> 12.22 with WebGPU (-7 %, 4 of 4), the entities' draws -8 and -12 %. On the
GTX 1650 the entities' draws drop 1 to 2 % and the frame stays within its noise; that GPU even clocked itself down on the
nearest side in every pair. What it costs: a third of the pixels change at zoom 0.3 and the sharpness steps while the
camera zooms. The default draws exactly as before (0 px on both GPUs and both backends), and Predator keeps it.

## Monday 7 December 2026 (evening) — A Crane, a Lift and a Chandelier

**`transform.parent` now builds trees: any depth, parents with a body or none, and children that may have a collider of
their own (DX-PARENTTREE).** The first version followed one level: a body's headlight, a car's beacon. The parent had to
be a body and the child could not be one. Now a cart carries a turret that carries a cannon; a crane's hub with no body at
all turns a boom that holds a magnet; a pivot with no components spins orbs that spin their moons. Physics composes every
tree once a frame, parents before children (one sort by depth when a link changes, then a straight walk), and a despawn
takes the whole subtree in one walk. A link that would close a loop throws, naming the chain.

The children with a collider are the interesting part. A child that physics just placed would tunnel through whatever it
met, so a child with a body has to be **kinematic (DX-KINEMATIC, the other half of this)**: before each step the engine
gives it the velocity that takes it to where its parent will be after the step, so the crane's magnet sweeps through the
crates and knocks them over, and nothing pushes it off its boom. Box2D needed nothing new: its wrapper already made
kinematic bodies, and since a kinematic body's centre of mass is its origin, the JS velocity is exactly what
`b2Body_SetTargetTransform` would set. The same glue gives games `moveKinematicTo(x, y, rotation)`: called every tick, a
lift follows its path and carries what stands on it, by friction alone.

Two things changed for games that used the first version: `transform.parent = p` at run time keeps the child where it is
(its offsets are worked out from the two poses) instead of snapping it to its old offsets, and lifetime moved from the
parent's body generation to a life counter every despawn moves. The second closed a race: a despawn on one worker and a
link on another could each miss the other.

**The demo, Parent Trees, found a bug before anyone else could.** Rebuilding the chandelier from the scene's `update()`
spawns the pivot and then its orbs in one frame, from the page; the pivot travels by the spawn ring and the orbs, whose
config names a parent, by message, so an orb could be set up first and was refused: its parent "was not alive". It was
alive, only not set up yet. The fix uses what the messages already knew: a slot's generation says when it is taken from
its pool but not set up (reserved), and a link to such a parent now waits for it. Those generations, 2 bytes an entity,
now exist in every scene.

What it costs: physics composes 36 000 children in trees three deep (3000 parents, each with four chains of three) in about
1.1 ms more than the same parents alone (0.90 to 2.04 ms, about 32 ns a child), and pre-render 2.8 ms more, most of it
drawing 26 600 more sprites. Where the first version ran, one level, nothing changed: physics and pre-render read the
same as before the branch at 12 000 and at 40 000 children, and Predator was neutral (4 pairs each, the GTX 1650, both
sides from worktrees).

## Monday 7 December 2026 (evening) — Every Floor In Relief

**The floor's relief now comes with the two kinds of floor that are only a picture: one that repeats, and one big one
(N-511).** A `LAYER_KIND.TILING` or `LAYER_KIND.STATIC` layer takes `normalMap` or `heightMap` beside its `texture`,
with a tilemap entry's very keys and forms, and is lit in relief by the lamps and the sun. The tilemap worker makes the
picture's normal page at load, as it does a tileset's; the renderer gives the floor normal pass a quad over the colour
sprite that copies its transform, so the relief follows the parallax and the zoom. The one thing a tiling picture needed
of its own: its heights are read round its edges as it repeats, so a joint that crosses the edge is one joint and not a
seam (a test tiles the picture three by three and compares the middle). It costs a texture read per pixel: 0.05 to
0.12 ms of normals pass while the view moves, and the light pass's usual 0.02 to 0.12 ms, on the GTX 1650 and the Radeon
iGPU, WebGL and WebGPU. Scenes without floor maps draw as before.

**The owner asked for one scene that shows every way, so Floor Relief now holds them all.** Its terrace is one tilemap
whose relief M switches four ways: a normal map drawn with the tileset (the artist's), a height map the engine derives
the normals from (the engine's: a test checks that the two agree to a mean cosine over 0.97), heights the page makes from
the tileset's own pixels while the scene loads (the browser's), and none. The browser's way needed nothing new: a
height map is a URL, and `URL.createObjectURL` of a PNG the page drew is one. The catch was where to wait for it. The
scene copies its assets when it is made, so the URL must exist first, and a top-level `await` in the scene's module
would have done it on the page, but a bundled worker evaluates a scene module as a function and reads its names without
waiting. The wait lives in a little module of its own, which off the page takes the shipped height map's URL and never
awaits. F puts a sidewalk of Buenos Aires nine-pane slabs (a 96 px picture that repeats) or a plaza of granite round a
mosaic compass rose (one 1152 by 672 picture) over the whole world.

**Fixed on the way: a shader floor without pictures drew black (N-512).** A `worldRect` layer was taken for a world
rectangle only if it had `shader.textures`; without them it fell into the full-screen path, whose vertex shader does
not link with a `#version 300 es` fragment. It is decided by `worldRect` alone now, on both backends; the demo's street
keeps its grain picture, which its cobbles read for their speckle.

## Monday 7 December 2026 (afternoon, later) — Talk to What You Just Spawned, and Change the Scene While It Runs

**A message sent to an entity the moment it is spawned now waits for it instead of getting lost (N-507), and the
running scene's config is one object on every thread, `Scene.config`, where the light's rate and the sun change from the
next frame and every other key says it applies at load (N-508).**

`const crate = Crate.spawn({ x, y }); Crate.send({ hello: 1 }, crate.index);` on the page used to return false: a
spawn from the page takes the entity's slot at once, but a logic worker sets it up on its next frame, and until then
the slot is not active. `sendFast` was worse, because it said nothing: it arrived only if the setup happened to win
the race with the receiving worker's drain. Now both wait. The spawn generation, the number that tells one life of a
slot from the next, also says the slot's state by its value mod 4: free, reserved (taken, not set up yet) or live.
A sender that sees a reserved target stamps its message with a bit no generation has, so the receiving worker's test
for a live target, the one every message passes, did not change; only those stamped messages take a new road. The
logic worker holds them and hands them over on the first frame the entity is active, before anything sent to it
later; if the entity despawns first, or a new entity takes its slot, they are dropped. A count per target keeps the
order when the entity is set up on another worker in the middle of a delivery: a later message cannot pass an earlier
one that is still held.

Two bounds keep a mistake from growing: a held message waits 60 of the receiving worker's frames and is then dropped
with one warning (an entity that never becomes active), and the `sendFast` hold is as large as the inbox, with one
warning when it fills. When nothing is held, a frame pays two integer tests. In the message storm (128 000 `sendFast`
messages a frame on two logic workers), where every sender now does three more integer operations, logic read 13.15
against 12.78 ms a frame over four pairs: a tie (the three steady pairs within 4.5 % either way), every message
delivered on both sides.

The light at a lower rate (`lighting.updateInterval: 2`, DX-LIGHTTICK) wanted a switch a quality menu could flip. The
first try was a `Lighting.updateInterval` static, in the style of `Sun.skyLight`, and the owner turned it down: one
class per section (`Lighting`, `Physics`, …) is not where config lives. It lives in the scene. So `Scene.config` is now
the running scene's config, resolved over the defaults, on every thread the way `Scene.send` is, and the scene's own
`this.config` is the same object once its workers have started. `Scene.config.lighting.updateInterval = 2` stores the
word pre-render and the renderer read each frame; `Scene.config.lighting.sun.skyLight = 0.5` writes the word
`Sun.skyLight` writes, so the two ways read the same value, and `Sun` stays where the hour and the night are read. The
day cycle's switch and its length moved into the same small buffer, so a worker can turn the day on too.

Everything else applies at load, and until now a write to it after the start changed the page's copy and nothing on
the workers: a silent no-op. Now it throws, naming the key and saying where to set it. Two scenes in the repository
did that: a constraints demo kept its gravity toggle in the config, and a ray stress scene set a gravity in `create`
that never reached Box2D (every sitting on record ran without it; the line is gone, so the scene stays what was
measured). The view is a proxy over the config for game code only: the engine's own code keeps the plain objects, and
an entity's `this.config` stays the plain one too, because hot loops read it.

Predator and the Buenos Aires demo now run at 2 by default (`?lightInterval=1` brings back the light every frame), so
Predator's renderer and pre-render numbers from today on are not comparable with the ones before; the CI's scene A/B
pins Predator at 1, since the last release has no such knob.

## Monday 7 December 2026 (afternoon) — A Flashlight Over Cobbles

**A floor can now be lit in relief: each cobble catches the light on the side that faces it, a paver's bevel darkens
where it turns away, the garden's stones and grass get their grain (DX-FLOORNORMALS).** Until now the floor wrote nothing
into the light's G-buffer, so a lamp's pool was a smooth circle over cobbles, pavers and grass alike, the one flat thing in
a lit 3D street. A floor layer now brings its normals the way a sprite does: a tilemap takes a `heightMap` or a
`normalMap` beside its tileset on its `assets.tilemaps` entry (the tilemap worker turns it into the tileset's normals at
load, and the tiles' flips turn them), and a shader floor takes a second fragment, `shader.normalFragment`, run over the
same quad with the same uniforms and pictures. There is no switch: the relief is on when a floor brings maps.

The renderer draws those normals into a target of their own, the face map's size and place, right after it and only when
the view changes; the light pass then tilts each lamp's and the sun's light on the floor by them, where the face map says
the floor is what shows. What is lit as the floor but stands on it (a sprite lying down, a decoration's foot) writes a
cover code instead of nothing, so the relief does not show through a person's legs. The relief fades out as a light texel
covers 2 to 4 world px, since a slope smaller than a texel only shimmers; faded out, the target is not drawn at all. A
scene without floor maps runs the very shaders it ran before: four scenes drew byte for byte as main, canvas and G-buffer,
on WebGL and WebGPU.

**It has a demo of its own, Floor Relief.** The barrio and Predator stay as they were; the feature got its own stage. By
night a watchman walks after the mouse with a flashlight, a cone light that opens in 3D from his hand, and points it where
the mouse is. He stops a few steps short, so the beam meets the floor low and the mouse sits in the bright middle of the
pool. Three floors lie side by side, one per way to bring the relief: a street of granite cobbles painted per pixel, whose
`normalFragment` finds the same stones and writes each one's worn dome; a terrace of clay pavers in a herringbone, a
tileset drawn by a tool with its normal map; and a garden on Predator's tileset with a greyscale height map. R swaps in
the same floors without their maps, N brings a low sun that lights every floor's relief at once.

Two things the demo taught. A `worldRect` layer with no picture is not drawn as a world rectangle at all: the engine takes
it for a full-screen layer, whose old GLSL vertex does not link with a `#version 300 es` fragment, so the street was black
until it got a picture of its own (a granite grain both fragments read, which it needed anyway). And a height map read off
a tileset must not ramp down to the edge of a fill square: the square repeats, so every second row of tiles got a groove.

What it costs, at 1920 by 1080 with the light at half (960 by 540): the light pass about 0.1 ms more, from about 0.25 ms,
on a GTX 1650 and on a Radeon iGPU, WebGL and WebGPU alike; the normals' pass 0.2 to 0.4 ms, only on frames where the view
moved (0.19 ms WebGPU and 0.33 ms WebGL on the GTX 1650, 0.40 and 0.33 ms on the Radeon). A still view pays the light
pass's tenth of a millisecond and nothing else.

## Monday 7 December 2026 (morning) — The Game's Own Threads

**A game can now run workers of its own beside the engine's: a class that extends `WEED.CustomWorker`, listed in the
scene's `static customWorkers`, each copy in a worker of its own and off the frame chain (DX-CUSTOMWORKER, on its
branch until the owner OKs the API).** A logic worker is in the chain: physics waits for every one of them on every
frame, so a 200 ms job in an entity's `tick` is a 200 ms frame. In a custom worker the same job leaves the game at
60 fps, because no frame waits for it.

The class is a façade. A game writes `create`, `update(dtRatio, deltaTime)` and `onMessage(data)` and nothing else; the
worker that runs it is one of the engine's, a host built on `AbstractWorker` like the others, so it gets the same
common buffers, components, `SharedResource`s, Box2D's command ring and messaging. Each row of the declaration is a
class and its options: `count` copies, `fixedFps` steps a second (`0.5` is one every two seconds) or `noLimitFPS`.

`HeatWorker.send(data)` works the same on the page, in an entity and in another custom worker. With no copy named, the
engine picks the one with the fewest unfinished messages, ties in turn; the counts live in a SharedArrayBuffer, a
counter per copy that the sender raises and the copy lowers when its `onMessage` returns, so a copy stuck on a long
request is passed over without anyone asking it. The way back is DX-MESSAGES' own: `Dot.sendFast(numbers, i)` into an
entity's ring, `Dot.send(data, i)` through a port to the logic worker, `Scene.send(data)` to the page.

The demo has a `HeatWorker` that moves a warm spot ten times a second through a `SharedResource` the dots read for
their tint, and two `SlowMathWorker` copies that take 100 ms a request and flash the dot that asked in the colour of
the copy that answered. Press 2 a few times and every answer comes from copy 1, the one that was idle.

Building it found a race in the start. The page forwards Box2D's ready message to every worker the moment physics
sends it, so it can reach a worker whose start is still loading the game's scripts; the custom worker then never ran
its `create`, and its component views, bound after the message, hid the pose Box2D had just bound. It now keeps an
early message and binds it again at the end of its start.

What does a busy one cost the engine? On the 8-core, 16-thread laptop, with 10 000 Box2D dots, a `HeatWorker` that
burned two thirds of a core (10 ms of work a step, 67 steps a second) against one that stepped ten times a second for
0.03 ms: physics 4.20 against 4.35 ms a frame, logic 0.79 against 0.73, pre-render 0.51 on both, 60 fps on both.
Inside the noise, because the machine had cores to spare; the guide says that a machine with fewer cores than threads
pays for each busy copy. A scene without custom workers runs no new code a frame, and Predator read the same with
and without the branch.

## Monday 7 December 2026 (small hours, later) — One Way to Send a Message

**A game now has one way to message anything: the receiver's class and `send`. `Hero.send(data, i)` sends an entity
anything, `Hero.sendFast(numbers, i)` sends it numbers with nothing made, `MyScene.send(data)` sends the scene anything,
and the receiver's `onMessage(data)` runs (DX-MESSAGES, on its branch until the owner OKs the API).** There used to be
six ways, each with its rules: `sendTo` with a name the scene had to declare and four numbers, `scene.sendToEntity`,
`emit` and `scene.on`, `sendMessageToScene` and `onMessageFromGameObject`, and a `SceneBridge` under two of them. They
are gone, with `static messages`.

The fast road kept what made the old one fast and lost its box. The inbox was a ring of 48-byte slots, a name and four
numbers each; now it is a ring of records of any length up to 256 numbers, counted in 8-byte units, claimed with one
compare-exchange and published with one store, as before. A record never wraps: one that would cross the end leaves a
skip record and starts again at the beginning, so the reader hands the receiver one `Float64Array` per length, made
once. In the kernel, messages of one number go 21 to 29 % faster than through the old slots, of sixteen numbers twice
as fast, a mix of lengths 67 to 73 % faster; four numbers, the old slot's exact size, is a tie. In a storm of 128 000
messages a frame on two logic workers, each worker's step fell from 16.2 to 14.8 ms (−9.3 %, every pair), and a heap
sample of the receivers found nothing made on the message path.

The other road is a `MessagePort` from the page to each logic worker and between the logic workers, carrying a
structured clone; a target on the sender's own worker gets a `structuredClone` queued there, so a message is a copy
wherever it lands. That costs what a clone costs: the same storm at 32 000 messages a frame took each worker 31 to
47 ms and 2 MB of garbage a frame by `send`, against 4 ms and nothing by `sendFast`. The guide says so beside three
recipes for data that changes every frame, which belongs in a `SharedResource` and in no message at all.

The scene's road is a `postMessage` to the page, or a microtask when the page sends it to itself. The bundle's workers
used to hand scene scripts an empty `Scene`; now they hand them `SceneCore`, the small base the page's `Scene` extends,
which holds `send`, so `PredatorsScene.send` is the same call in source and in the bundle.

## Monday 7 December 2026 (small hours) — The Light at Thirty Frames

**A game can now compute its light every N frames while everything else draws every frame: `lighting.updateInterval`
(DX-LIGHTTICK).** The old knob, `shadowUpdateInterval`, covered only the sprites' cast shadows; the new one covers the
shadow maps, the G-buffer and the light pass, and the old key is gone. At N = 2 the work is split in two halves on two
frames instead of skipped on one: the maps on one frame, the light on the next, so neither frame carries all of it. The
frames between show the last light moved with the camera, a texel-exact copy, so a pan does not drag the light behind
it. A turn, a jump or a resize computes everything at once. By night, on the integrated Radeon, the light's GPU passes
went from 7.8 to 4.8 ms a frame in Predator and from 3.4 to 2.2 in the barrio, and Predator's renderer step lost a third
(the barrio's 8 to 11 %); on the GTX 1650 the renderer step lost 5 to 22 %. At the default, 1, the pictures are main's byte for byte and the cost is
nil. Lights that move (headlights) can trail by a frame at N = 2: the price of the knob, and why it stays a developer's
choice.

## Sunday 6 December 2026 (late) — Sixteen Bits for the Lamps

**The lamps' shadow map now keeps its depth in 16 bits, and it costs the Radeon iGPU 8 to 13 % less (E-585).** The map
took the depth Pixi gives every render target, depth24plus-stencil8, which Dawn turns into a 32-bit float with its
stencil on D3D: eight bytes a texel tested and written for each caster pixel, and on the integrated Radeon that test and
write were two fifths of the map's time. Its programs never touch the stencil, so the map got a depth16unorm target of
its own, as the canvas did in E-578. The map now differs from the exact one in a few hundred of 1.8 million texels
(ties within a 16-bit step, and characters' bases flush with the floor that shade nothing), and the lit picture by at
most 29 pixels by one level. The other idea the owner approved, geometry hugging each sprite's visible pixels, was
measured before it was built: the LPC frames are 63 % opaque and a ten-vertex outline would cover 80 %, worth 0.05 ms.
The same night an agent sent to give Predator's people atlas mipmaps found they had had them since E-204: their 6 ms by
night is pixel-depth fill, not texture reads (E-400 answered).

## Sunday 6 December 2026 (night, later) — Box2D Reads Ahead

**Box2D's narrow phase now asks for its memory before it needs it, and physics, the longest worker of Predator's opening
fight, is 0.7 to 0.9 ms cheaper a step (E-591).** The collide task walks the contacts in runs of 64, and each contact
reads two fat AABBs and two body sims scattered through memory: one cache miss after another, each waited for alone.
Now, before each run, it touches one byte of every line the run will read, so the misses overlap instead of queueing.
It reads only, so poses and exports stay bit-identical, and the module without SIMD builds and matches too. In the crowd
harness the collide task fell 19 %; in the opening fight at crowd 2.75 physics went from 19.1 to 18.4 ms in two sittings
(-3.4 % and -4.8 %, 15 of 16 pairs), Predator at crowd 2.5 did not regress, and LiquidFun read the same. The change
waited a week parked with its harness numbers; tonight an agent rebuilt it on today's main, checked that the old base
rebuilt to main's module byte for byte, and ran the sittings.

## Sunday 6 December 2026 (late night) — The Small Rows After One Path

**With DX-ONEPATH on main, the evening went to the small rows it left behind: dead code out, a tween's end as a hook,
characters' shadows that take their ShadowCaster, and rings that survive their counters wrapping.**

Two pieces of pre-render went because one path made them dead. Every scene with sprites keys its frames since
DX-ONEPATH, so the unkeyed branch that wrote the G-buffer's keys by hand (`_writeGbufKeys`) never ran (N-187). And the
pose stash, a copy of the collected poses that the emit kernel read back, is gone (N-501): the emit writes each row at
or before the one it reads, so the collect can write straight into the queue's own columns, piece roots or not. Both
leave every capture byte for byte as it was.

The particle emitter stopped writing a spark's tween columns when the spark has no tween and no spin (N-479): fourteen
stores a particle that the integrator never reads. The kernel got 7 to 10 % faster; a scene would not see it, so no
sitting was spent on one.

`Tween.to`'s `onComplete` was a name from the scene's message list that came back through `onMessage`: an end dressed as
a message (DX-TWEENEND). Now an entity hears its tweens end the way it hears its animations end, `onTweenEnd(slot)`, or
`static onTweenEnd(i, slot)` with no instance. The logic worker that finds the end is often not the entity's, so it
leaves a record on the entity's inbox under the one name id no scene can use, and a byte per entity type keeps a type
without the hook from sending anything.

Characters made of layers, `.lpc` and Adobe Animate, cast the card of their layers, and that card ignored most of what a
ShadowCaster says (N-487). Their layers now read the same way record a sprite reads: `sun.clear()`, `lamps.clear()`,
`opacity` and `baseRadius` reach both shadow maps on both backends. What a card of layers cannot do, a height map, a
frame of its own, a card fixed along the object, now throws at the call, because a silent card looks like it worked.

The light's edges had one more leak (N-481): with a nearest atlas and the light at a share of the screen, a sprite's
G-buffer covers one pixel more on one side, so the floor pixel beside it found only the sprite's texels among its four
and took the sprite's light, a one-pixel lit line at night. Reading the light target back showed the floor's texels were
always one ring further out, so the floor's fallback now reads that ring, by a tent twice as wide: 212 bright pixels
down to 40. The sun street demo learned `?still=1` (N-504), because two captures of it never matched: its clouds, walkers
and flag move even when the clock is paused.

And the rings (N-484). A small probe read their write counters twice from a running page: Predator pushes 9 000 Box2D
commands a second and 4 200 contact events. The counters are Int32; past 2^31 the slot came out negative and the drain
stopped for good: about three days of play for the commands, six for the contacts. Seven rings now take power-of-two
capacities, index with a mask and compare their counts through `| 0`, the way the newer rings already did; a test starts
each one a few records short of 2^31 and runs laps across it.

## Sunday 6 December 2026 (night) — A Falling Body's Shadow Follows the Light

**A falling body's shadow now leaves from its feet and goes with the light, and no standing shadow is mirrored.** The
owner watched the evening's films and settled three things. A standing shadow keeps turning to face the light, but it is
never mirrored: with the sun behind the character the old convention flipped the silhouette left to right, which is why
the second frame of a fall looked flipped. A falling body's shadow goes the way the light goes, like the standing one,
only shorter as the body tips: the generated falls are the character's side view turned in the screen, not a body turning
in 3D, so their shadow must not swing round with the drawing. And the floor row of those generated frames stays the
action's ground, as the file says; only LPC's own drawn `hurt` keeps rows of its own.

So a falling frame is now a card tipping over: the standing shadow's card, tilted by the frame's own turn about the point
where it meets the floor. Each point stands as high as it still is up the card. The card's width faces the light (all of
the body's width while it is up, the width as drawn once it is down). The spot of floor under each point moves towards
the drawn body only near the end: 3 % of the way at 25 degrees, 45 % at 55, 94 % at 80, so the last frames lie where the
body is drawn. The generator turns the side view about the feet and lifts it (14 pixels at 55 degrees, and in the
backward falls the feet sit 9 to 23 pixels right of the character's point), so the feet are not on the action's ground.
The engine finds them itself, at the turned pose's pivot, and the shadow leaves from them.

The model was chosen on the real character's frames, with a small renderer in JS, before it went into the shaders. With
the floor at the action's ground the shadow started 14 pixels from the feet; with the slide towards the body going later
(sin⁸) the 70-degree backward fall cast a line; with the width shrinking with the turn the 55-degree shadow was a sliver; and a
body falling with its back to the light lost its width at 70 degrees until the width turned to follow the drawing as
it lies down.

The owner watched the new films side by side with the old ones (the backward fall facing down and the forward fall facing
right, under the scene's sun) and called the shadows perfect. Measured against the old pictures, the lying frames are
the same pixels and the standing ones change only by the mirror; every change is in the frames in between. Two other
scenes check that it touches nothing else: a crowd of Adobe characters draws the same
on WebGPU (on WebGL 20 pixels move by 3 of 255, the shaders compiled a little differently), and of 60 `.lpc` characters
only the one held in the middle of its hurt moves.

He spotted one more thing, older than all this: standing, the shadow starts a little off one foot, about 8 pixels on
his screen. The standing card turns about the point between the feet to face the light, so its bottom edge runs across
the light while the feet are drawn side by side. That is filed (N-492) with a proposal for him: keep the card's bottom on
the drawn feet and turn it towards the light only as it rises.

The generator's falls need one thing from the character editor: the floor row of their frames written as the action's
ground, as the owner decided. The engine already finds the feet itself.

## Sunday 6 December 2026 (evening) — One Way to Draw a Sprite, Finished

**The cleanup the owner asked for a week ago is done and on main.** On 30 November he asked for one path per job: the
engine had grown several ways to send a sprite to the GPU, each kept as a knob or a fallback after a measurement in one
scene, and every new feature had to support all of them. Now there is one. Every sprite, every custom layer, every glow and
every piece of an `.lpc` or Adobe character goes as a keyed frame: the GPU keeps each entity's picture data and a frame
sends only what moved or changed. The old formats, the CPU's expansion of characters into their pieces, the full shadow
caster rows and the JS that patched what the kernels left are gone, and their tests with them: the engine's wasm went from
466 KB to 407 KB.

It was not only deleting. Before anything went, keyed had to stop losing anywhere (a still scene, half the sprites
changing every frame, y-sort), and it had to stop falling back quietly when a scene was big. The slowest worker of the
frame dropped or tied in every case on both GPUs: a crowd of 20 000 `.lpc` characters cost pre-render 54 % less, a lit
scene 41 % less, render-target layers 43 % less on Pixi's side.

Then the limits went. A week ago about 38 different `.lpc` characters in one scene was the wall (16-bit frame ids, 255 sheets);
now 70 load and draw, with 118 583 frames, and the atlas's size is the only wall left, and it pages: past 4096 the atlas
becomes several pages of one texture array, so it still loads on GPUs that stop at 4096. Pictures packed twice are packed
once. Games ask a sprite its sheet, animation and frame by name instead of reading id columns.

Step 6, the other doubles noticed on the way, turned out to need no code: each had already gone, become a test's oracle,
or belongs to the GPU animation work. What is left is filed as small rows of its own. The last piece on the branch, the
shadow of a falling `.lpc` body, follows in a second merge.

## Sunday 6 December 2026 (evening) — A Falling Body's Shadow Leans the Right Way

**A body falling over now casts its shadow from where it is over the floor.** The afternoon's fix (N-489) gave a body
lying on the floor its short shadow back, but the owner stopped the film on the frame in between: the body tilted in the
air, its shadow a smudge right under it leaning the wrong way, when the standing shadow a frame earlier had gone off
down-left with the sun. The in-between frames were still using this morning's standing shadow, squeezed down, and
squeezed it pointed nowhere in particular.

Now every point of the falling body casts from the spot of floor right under it (or from where it is drawn, for a part
already on the floor), along the light, by how high it is. That alone would have broken the standing case: a flat
drawing seen edge-on by a sun from the side has no width, and its shadow would collapse to a line. So the body keeps one
thing from the standing shadow: its own width still faces the light, as much as it still stands, and fades out as it
lies down. Its lean, and where each part of it is, follow the light honestly; a head that the pose's art holds far out
in front casts from under the head, even with the sun behind the character.

Standing frames and lying frames draw exactly as before; only the frames in between change, and a test sweeps a falling
body a hundredth of a degree at a time to check its shadow never jumps (this morning's version jumped 20 pixels at one
angle). The pictures and films compare the three falls under the scene's sun, a sun behind the character and one from
the side, and under the lamp.

One question went back to the owner with the films. He stopped on the second frame of a fall and it looked flipped.
That comes from the standing shadow's convention, which is older than any of this: a standing card turns to face the sun
on the side to the right of someone standing at the sun, so with the sun behind the character its silhouette is
mirrored, and the falling frames blend from that turned width. Turn toward the sun but never mirror (the one recommended
to him), drop the turn and keep everything physical (thin shadows under a side sun), or keep the convention: his call.

## Sunday 6 December 2026 — Which Frame Am I On?

**A sprite can now say which frame it shows, and setSprite can hold any frame of any animation.** Since the animation
clock arrived (DX-GPUANIM), nobody writes a sprite's frame anywhere: the GPU works it out from the time the animation
started and its rate. That made animations cheap. It also left games with no way to ask "is the hurt animation on its
second frame yet?" without doing the clock's math themselves.

`getAnimationFrame()` answers that, and `isAnimation('hurt')` asks which animation is playing without comparing
strings. Both are on the entity, and on `SpriteRenderer` by index. The frame comes from the same formula the emit and
the shader use, with the same float32 rounding, so it is the frame on screen. A test proves it: it runs pre-render's real
emit and decodes the GPU's animation record the way the vertex shader does, at seventeen times, over looping,
play-once, frozen, sped-up and turning sprites. If I nudge the formula by one frame, five tests go red.

Writing that test turned up a bug (N-490). `setSprite('civil1', 'hurt', -1)`, "show me the last frame of hurt", never
worked on a real sheet. It looked the frame up as if it were an animation of its own. In Predator's atlas, which packs
whole frames, there is no such animation, so the call logged an error and the civilian kept walking. Now a frame of an
animation is that same animation with its clock stopped on the frame. Asking the sprite gives back the sheet, the
animation and the frame, and handing those three to `setSprite` shows the same picture. It also survives a save and a
load into an atlas baked in a different order. The still stays put if a walker's code keeps setting its speed every
tick, and plays again only when the game calls `setSpritesheet` or `setAnimation`.

I checked it on screen on WebGL and WebGPU: before, the civilian showed walk_down; after, the last frame of hurt, the
same as a hurt animation that played once beside it.

The dead `animationFrame` column is gone too. Its only reader was the debug inspector, which had been naming frame 0
for every sprite since the clock arrived; now it names the frame you see.

## Sunday 6 December 2026 (afternoon) — A Body on the Floor Has a Shadow Too

**A character lying on the floor casts a short shadow that hugs it.** This morning's fix (N-486) took away the tall
shadow a lying `.lpc` body cast from its feet, and took too much with it: a part that rose less than two cell rows above
the floor's row cast nothing at all, and a body on the floor is exactly that. The owner looked at the pictures and saw it
straight away: the ones left on the floor had no shadow (N-489). Under a low sun a body on the grass with no shade
around it looks pasted on.

Now every layer of a pose on the floor is a slab: its own drawn pixels laid flat where they are drawn, six cell rows
thick (about 22 cm on a body 48 rows tall, a torso lying down), and the sun or the lamp casts the slab's top. Each corner
of the layer lands on its own spot on the floor, moved along the light's ray by the slab's height, so the shadow has the
body's outline and sits right against it, a little off to the side away from the light. It costs no second draw: the same
quad, its four corners placed differently.

A layer still standing casts the card N-486 gave it, and between the two nothing jumps: a layer that reaches between one
and two slabs above the floor blends the slab's landing into the card's, corner by corner, eased in (a straight blend
pulled the falling body's corners toward the card's cut too early and its shadow shrank before it lay down). A test sweeps
a falling body a hundredth of a degree at a time and no corner moves more than half a pixel a step. The sheets of a fall
backward, a fall forward and a hurt, sun alone and lamps alone, WebGL and WebGPU, show the lying bodies with their shade
back; the standing frames and every scene with nobody lying are the same to the pixel.

Two things stay open for the owner. Whole-frame LPC sheets, the kind Predator's civilians use, carry no floor row, so
their `hurt` frame still casts the standing card. And at a low sun a hand or a foot can show a sliver of grass between
itself and its shadow, because one slab shifts by about 11 px there; it closes as the sun climbs.

## Sunday 6 December 2026 (past midnight) — One Atlas, Many Pages

**The big atlas no longer has a size limit: past its largest side it goes on more pages, the layers of one texture
array, and everything still draws in one bind and one draw.** Every picture a scene shows lives in one big texture, and
until today that texture had to fit the GPU's largest side. A crowd of 70 different `.lpc` characters packs into an
8128x8192 atlas; one more batch of characters and the packer simply gave up. A phone whose textures stop at 4096 could
not even load that.

The answer is a texture array: one texture with layers, all the same size, that a shader picks by index. Each frame
stays whole on one page, and the texture table, the little texture where every vertex shader looks up its frame's
rectangle, now carries the page too, folded into a number that was already there (the trim's x, which never passes
65 536, so the page rides above it for free). The vertex shader takes it out and hands it to the fragment, which reads
that layer. Every program that reads the atlas does this, on WebGL and WebGPU: the sprites, their shadows in the sun's
and the lamps' maps, the depth and face passes, the particles, the collider and mesh fills.

Before building any of it I checked that the array itself costs nothing: the same scenes with the atlas as a one-layer
array, timed on the GPU against the plain texture, on both GPUs of this laptop and both backends. Everything stayed
within noise. One case read 8 % worse on the GTX 1650's WebGPU, and an A/A of the very same code read 12 % worse: that
light scene's frames are so short that the GPU's clock wanders between power states inside each run. Good to know for
the next time a 2 ms frame looks slower.

Then the pages. A scene whose atlas fits one page packs exactly as before, to the pixel. One that does not gets as many
pages as it needs, each picture on the first page with room. The surprise was the packing time: the 70-character crowd
on one 8192 page takes 204 seconds to pack; on four pages of 4096 it takes 32. The packer slows down a lot as its bin
grows, so smaller pages are much faster to fill, and on the GPU they draw at the same speed (within 3 %, a little
faster on one GPU and a little slower on the other). Every one of its 115 299 frames comes out with the same pixels
either way, and the crowd looks the same on screen, walking.

A GPU with smaller textures than the atlas's pages gets the atlas packed again for its own size. Baked atlases write a
PNG per page, the atlas cache keeps a PNG per page, and the atlas inspector has a page selector. And the texture table's
per-frame flags, which stopped at 786 432 frames, now cover any atlas the table can hold.

Last, a lesson from the morning: a sprite's pixels depended a little on the atlas's size, because the GPU's smaller copies
of a texture (its mip levels) do not line up with the frames when a side is not a multiple of a power of two. Padding
the atlas to multiples of 64 fixed it, and that is what lets a page change size without moving a single pixel.

**The pages stay 4096 a side** (the owner's call, later the same day; the plan had said 8192). Four pages of 4096 draw
as fast as one of 8192, the packer fills them 6.4 times faster, and a bake on pages of 4096 loads on GPUs whose textures
stop there, ARM's among them, where a bake on larger pages is refused. So `assets.maxAtlasWidth` and `maxAtlasHeight`
keep their 4096, and an atlas past them simply gets more pages.

## Sunday 6 December 2026 (late night) — The Same Picture, Packed Once

**The big atlas packs each picture once: frames that show the same pixels share one rectangle.** Every picture a scene
draws goes into one big texture, and until today a picture that appeared twice was packed twice. That happens more than
it sounds: an Adobe Animate export lists the same piece under many names (the demo's willian has 1 507 sprites on 511
rectangles), an LPC sheet repeats its idle frame in several animations, and a crowd of `.lpc` characters carries the
same weapons, frame for frame, in every character.

Now the atlas builder hashes each frame's pixels while it already has them in hand (the trim reads every sheet once),
and before packing it groups the frames whose pixels are equal, byte for byte; a hash alone never merges two pictures.
The first frame of each group is packed and drawn; the others point at its rectangle. Every frame keeps its own entry,
with its own trim offset, size, pivot and maps window, so nothing after the atlas notices: no id, no index, no save
changes. A frame with height or normal maps shares only with a frame whose maps match too.

The willian demo's atlas went from 2520x4094 to 1854x1854, two thirds fewer texels to draw, upload and keep on the GPU.
Predator's LPC civilians and the sunStreet people save about a tenth, the big `.lpc` crowds 3 to 4 %. Where nothing
repeats, the hashing costs about 1 % of the atlas build. No frame's pixels change, and the capture scenes with no
repeated picture are identical to the pixel on WebGL and WebGPU. The ones whose atlas changed size taught me something
I did not know: a sprite's pixels at its edges depend on the size of the atlas it lives in, a little, whatever changes
that size. Growing the old atlas by one empty row moves them just as much. Noted for later. The atlas inspector outlines
a shared rectangle once and says how many frames show it.

## Sunday 6 December 2026 (night) — Asking an Entity What It Shows

**A game asks an entity which sprite it shows by name now: `hasSprite()`, `getSpritesheetName()`,
`getAnimationName()`.** Until today the answer was two numbers in shared memory, `SpriteRenderer.spritesheetId[i]`
and `animationState[i]`, and Predator turned the first into a name for its death decals by hand. The owner did not want
a game reaching into the shared buffers for that: it should be a method. So the entity has three, and SpriteRenderer has
the same three by index for code that loops over indices.

The names come back the way `setSprite` and `setSpritesheet` take them, which was the interesting part. Every still
picture is stored in the big atlas's ids, so the atlas's own index says nothing about where the picture came from; a
small table, built the first time someone asks after the atlas loads, gives each of those ids back to the sheet that
declared it. `setSprite('props', 'barrel')` reads back as 'props' and 'barrel', a walking character as its sheet and
'walk_left'. One case did not round-trip: an `.lpc` character's head was stored as the rectangle of pixels it shares
with other parts, so its name was lost. A one-frame animation is now stored as itself; the head draws the same pixels
on WebGL and WebGPU.

Predator, carScene and littleCity read their sprites through the methods, and the guide no longer mentions the columns.
The walkers' check every tick got faster (6.6 to 3.9 ns an entity); the rest runs once a death or a state change.

## Sunday 6 December 2026 (evening) — More Than 255 Sheets, and a Head on Its Own

**A scene can have 65 535 sprite sheets now, and a character's head can be drawn by itself.** A sprite names what it
shows with two numbers in shared memory: which sheet, and which of the sheet's animations. Both were bytes, so a scene
stopped at 255 sheets, and a picture past a sheet's 256th animation could not be named at all. That second limit had
been patched over once already: the big atlas, which holds every picture of the scene, was cut into extra sheets of 256
(`bigAtlas@1`, `bigAtlas@2`, ...), so littleCity's 1 067th house was "sheet 5, picture 43". It worked, but every `.lpc`
character brings about 1 700 pieces, and a crowd of them ran through the 255 sheet ids. The owner's verdict was short:
255 sheets is far too few.

Both numbers are 16 bits now. The cut-up sheets are gone: a picture past the 256th is simply the big atlas and its own
index. The table that turns (sheet, animation) into a picture on the pre-render worker used to be one fixed grid of
256 by 256 entries; now each sheet has a row exactly as long as its animations, sized from the atlas when it loads. With
the room that freed, a character's piece became an ordinary sprite: `setSprite('rati', 'part_blown_down_head')` puts
rati's head next to rati. A crowd of 70 characters holds 115 000 pictures, more than 16 bits can count; a piece past
the 65 535th is named through its own character's sheet instead, so even the last character's head works.

Saves hold the same two numbers, so the save format moved to 10, and a save from before is refused with a message
saying which format it is. No converter: the owner wants one format, the current one. The pictures of seven scenes are
the same to the pixel on both backends, and the kernel that reads the new table runs as fast as the old one.

## Sunday 6 December 2026 (afternoon) — One Way to the Sun's Frames

**A directional sprite's shadow now gets its frame one way, whatever its sheet.** A character drawn in many directions
casts the frame the sun or a lamp sees, not the one the camera sees, and two WASM kernels pick it for every caster each
frame. They read the sheets' direction tables from a pool of a fixed 65 536 words, and the direction from a byte: a sheet
with more than 255 directions, or a scene whose tables passed the pool, was left to JavaScript passes on pre-render, a
second copy of the same rules kept in step by parity tests. No scene ever got there, so that copy cost nothing at run
time and plenty in upkeep.

Now the pool is as big as the scene's tables: Predator's 256 KB became 34 KB. It could not simply be sized with the rest
of the render memory, which lives inside Box2D's block and is fixed when the physics worker starts, long before the atlas
says what the tables are: waiting for the atlas would have made the start 40 % slower. So once the atlas is packed, the
page asks the physics worker for a second piece of that memory, one message each way while it is idle, and the start
stays where it was. The direction column is 16 bits: 65 535 directions a sheet. The JavaScript passes, about 480 lines of
pre-render, left the engine and live on as the oracle the kernels are tested against. A table that does not fit is now a
load error instead of a quiet slow path, and the pictures are the same to the pixel on both backends.

One lesson on the way: once the slow path was gone, the lamp kernel's rare cases made their calls from inside its loop
over the rows. They almost never run, but having calls in the loop at all cost it 7.8 %. Breaking out of the loop to make
them got it back.

## Sunday 6 December 2026 (late morning) — Lying Down in the Sun

**A character lying on the floor now casts the shadow of a body lying on the floor.** An `.lpc` character's layers all
stood on one ground: the feet's row of its action. That is right while it stands, walks or jumps, and wrong for a death,
a fall or a hurt's last frames: the body lies across the cell a dozen rows above the feet, so the sun took it for a body
standing on its feet and cast a tall shadow from them, off across the grass, under nothing.

The owner's `.lpc` files now say where the floor is in each pose: `groundY` on every entry of `frames`, the row of the
64×64 cell (the feet's row standing, the top of the drawn body lying). The engine reads it into the clip table: each
step's word that counts its layers keeps its frame's row in its high half, as an offset from the action's ground in
sixteenths of a pixel, so the GPU finds it in the same texel, by the same clock, as the layers it is about to cast. A
step whose row is its action's own ground keeps a zero there and casts exactly as before; so does every file without the
field.

In the sun's and the lamps' maps a layer of a step with a row stands on that row. What lies below it casts nothing (its
shadow would fall in place, under the body's own pixels); a layer across it keeps its standing part, its corners moved to
the row along its column so the picture is cut there and not squeezed; a layer that rises less than two cell rows above
it counts as lying, because a wide part a row above the floor would cast a long thin card across the sun. And the shadow
of what still stands starts where it stands: under the layer's own middle on the floor, not under the root's feet, so a
leg still in the air at the end of a fall casts from the leg. The sheets of a fall forward, a fall backward and a hurt,
before and after, sun alone and lamps alone, WebGL and WebGPU, show the long shadows of the lying body gone and the falling
body's shadow shrinking into it.

`cast: 'heightMap'` drew the same shadow as the default on these characters, and that is not this bug: a character made
of layers never casts by columns (N-487, for the owner to decide what it should mean).

## Sunday 6 December 2026 (morning) — The Same Picture Every Frame

**A still lit scene now draws the same light every frame on WebGL.** The crowd's lit capture (`lpcCrowdScene ?lit=1`)
sometimes failed against itself: the same 9 217 pixels, soft blobs on the grass along a few rows and columns, a little
lighter or darker. Reading the light back after every frame of one load told the story: about one frame in a hundred
took a different light, always the same different light, and the next frame was back. Main did it too, at the same
rate, so it was older than tonight's work.

Every input of the light pass was the same in the odd frames: its uniforms to the last bit, the lights' texture, the
tiles, the sun's and the lamps' shadow maps, the G-buffer. Drawing the light pass again a moment later gave the normal
light. What differed was one tap of the sun's shadow map, 17 levels of 255 (a fifth of the sun's shade), along whole
rows and columns of the floor. The light is drawn at a quarter of the canvas and the sun's map at half, so a floor
point's place in the map falls exactly on the corner of four texels, and on WebGL the GPU's texture unit chose which
of the four to read by its own rounding of that place. On the GTX 1650 it chose differently now and then, more often
when the GPU had other work right behind the light pass. WebGPU never flickered (4 500 frames): its pass works out the
texel itself, `floor()` of its own float, and reads it.

So WebGL reads the sun's map that way too: the texel the point lies in, then its neighbours whole texels away. 4 500
frames over three loads, one light. The floor's shade at those corners now always takes the same texel of the four,
the one WebGPU takes, so a lit WebGL scene's floor shade moves by one map texel (2 px) in places against the last
release, where the texture unit had rounded the other way. The two backends come closer for it: the crowd's WebGL and
WebGPU pictures differed in 220 682 pixels, now in 86 411 (the Adobe pieces' lit capture: 93 352 to 56 399). The
flipped trees and the DX capture scene draw exactly as before on both.

The instrument stays: `tests/bench/frameStabilityProbe.mjs` reads the light and the canvas back after every present
of a still scene and counts how many different frames it saw.

## Sunday 6 December 2026 (before dawn) — Seventy Different Characters in One Crowd

**A crowd can now hold as many different characters as the atlas has room for: 70 kinds of `.lpc` character drew
tonight in an 8192 atlas, 118 583 frames, on WebGL and WebGPU with not a line in the console.** Until tonight a frame's
place in the atlas was a 16-bit number wherever it travelled, so at 39 characters the ids ran out. Widening it meant
walking every place that keeps one: the render queue, the piece tables, the shadow casters' records, the shader that
picks a shadow's frame, the texture table the GPU reads. Each went in its own commit, and after each the pictures were
compared with main byte for byte, sun and lamp shadow maps included: nothing moved.

The shadow rows needed the most thought. Their frame rode in a float, with the shadow's turn hidden in its fraction and
a piece's code above the largest id; past 16 bits they would have collided. The frame is now a 32-bit word the shader
reads as an integer: the id, the turn, the piece flag and the mirror each in their own bits, no wider row.

Then the real test, baking a crowd of 81 kinds, found two walls the map had missed. The atlas itself: 81 characters do
not fit 8192 pixels a side, about 70 do. And pre-render's tables of frame sizes still stopped at 65 536, which no test
had reached; they now grow with the characters a scene brings, and cost nothing to a scene without them. Along the
way the bake tool learned to say when it fails (it used to exit quietly), and the shadow stamp lost its last generic
path, a 6 KB smaller engine.wasm.

## Sunday 6 December 2026 — Sweeping Up After the Full Rows, and One Sheet Id a Character

**The last pieces of the old 22-float shadow rows are gone, and an `.lpc` character now costs one sprite-sheet id instead
of about eight.** Last night's change left the full rows' leftovers lying around: the shadow maps still had programs for
them, the GPU queue still kept room for them, a wasm export had lost its last caller, and the stamp kernel kept a
special path only its benches used. Each went in a commit of its own. The shadow maps' caster rows got a small class of
their own instead of borrowing a whole sprite batch, which halves their memory (Predator: about 4.5 MB of CPU and 9 MB
of GPU buffers), and the queue shrank by 10.4 MB. engine.wasm lost 3.4 KB. Not a pixel or a shadow-map texel changed
against main, on WebGL or WebGPU.

Then the first wall of a big cast. Every 256 animations of the big atlas get a sheet id of their own, so a static sprite
fits in two bytes; an `.lpc` brings about 1 700 one-frame animations for its pieces, so each character quietly took
6.6 of those ids, and at 34 different characters the 255 ran out, with a hundred error lines. But nothing ever reads a
piece through a sheet: a character draws its pieces by global frame id. So those chunks now skip the pieces, and 255 ids
hold about 250 characters. The next wall is the 16-bit frame id at 39 characters; the map of every place that holds one
is written down, and widening it is the next job.

## Sunday 6 December 2026 (after midnight) — Every Shadow Frame from One Kernel

**A sprite's shadow now reaches the shadow maps one way: as a keyed caster row, its frame chosen in wasm.** Until
tonight pre-render could still send a shadow as a full row of 22 floats (its texture, its rectangle, its terms, all
over again every frame), with JS passes to pick the frame the sun or a lamp sees; and the keyed kernels, which already
did almost every caster, handed the rare ones back to the JS: a sheet standing on a contact, a sheet whose directions
are not evenly spread, a caster with no direction drawn yet, a lamp's ray right on the border between two directions.
A probe of sixteen runs (Predator, the lit crowd, the trees under the sun and lamps, the decorations, the Adobe pieces,
both backends, two with a resize) found 0 frames with full rows in 7 053, 0 sun rows left to the JS in 17 million, and
only lamp rays on a border, 0.01 % of the lamp rows.

So the full rows went with every JS pass that framed them, and so did their packs in wasm (pack_sprites, pack_casters
and their scatter, framed and general forms) and the scatter's inverse region (4 bytes a queue row). A frame before
Pixi has registered its keyed casters now simply casts nothing; none of them happens in practice, since Pixi registers
them before the workers start. The rare cases moved into gpuPack.c, ported operation for operation from the JS, with
V8's own atan2 (fdlibm, now one header shared with the visibility sweep), round and remainder, so the frames match
bit for bit. The first try put those calls inside the hot loops and cost the common casters 3 to 4 %; listing the
rare rows in the loop and finishing them after it made the sun's scan 8 % faster than before instead, and left the
lamps' kernel where it was.

engine.wasm ended 208 bytes smaller even with the new cases in it; the source lost 460 lines and the tests a thousand.
Not a pixel or a shadow-map texel changed against main on WebGL or WebGPU, the trees changing ways were filmed with no
jump, and Predator draws every frame keyed by row. One question is left for later: a sheet too big for the kernels'
pool (none exists) still gets its frame from the JS. Next: the big cast, with one sheet id per .lpc character and
frame ids past 16 bits (R-2236).

## Saturday 5 December 2026 (near midnight) — Piece Characters Only on the GPU

**A piece character (Adobe Animate or .lpc) now reaches the GPU one way: its root as one row, which the GPU expands
into its layers.** Until tonight pre-render could still break a character into a row for each of its layers on the
CPU, cast each layer's shadow from the CPU, sort the whole queue again because the expansion made it longer, and keep
every asset's frames and pieces in its own tables for that. A probe of twelve runs over every scene with piece
characters (crowds, the capture scenes, the painter stress, custom layers, a render-target layer, the platformer, the
mamushka dig) counted 654 466 roots in 4 802 frames: every one went as a GPU row, none was expanded on the CPU. The
cases that used to need it are load errors now, and every scene is keyed.

Five commits took it out: a bench of the roots' emit first, then the emit's layer loop (a root the GPU cannot take
yet is held back, no row), the CPU pieces' shadow rows in wasm and Pixi's programs for them, the presort that only ran
after an expansion, and the asset tables: a record went from 176 to 48 bytes, and an .lpc character's tables from 603
to 39 KB. engine.wasm lost 7.2 KB, the source 600 lines; the roots' emit kernel came out 6.5 % faster in its bench, no
scene being slower for it. On the way, one bug: a frame with piece roots on a custom layer only never told the emit
whether the GPU takes them.

Not a pixel changed against main on WebGL or WebGPU (crowds lit, Adobe pieces lit, decorations, trees under the sun and
lamps, with their shadow maps), and Predator draws every frame keyed by row. Next: the full caster rows, whose last
reason was these pieces (R-2235).

## Saturday 5 December 2026 (late night) — One Road to the GPU

**Every sprite now reaches the GPU one way: as a keyed frame, drawn by queue row.** The GPU keeps each sprite's
statics by entity; a frame sends the poses and what changed, and each instance carries only its row of the render
queue, whose pose the shader reads from the queue's own columns. Until tonight two other roads were still in the
engine, though no scene took them. A keyed batch could also draw from a pose stream gathered in the painter's order
(the form E-201 replaced because it read 16 bytes a row at random), and Pixi could still pack plain 15-float rows for a
batch without keys: a custom layer or the added glows in a scene without keyed sprites, which no longer exists.

Three commits took them out. The pose-stream form and its six wasm kernels went first: engine.wasm lost 31.8 KB
(456 718 to 424 957 bytes). Then Pixi's plain upload: a custom sprite layer and the added glows are always followers of
the entities' keyed batch now (sharing its statics, by entity), and a batch that cannot be one is an engine bug that
says so at load instead of drawing some other way. The casters' batch still takes its rows as they come; the plain row
kernel stays for pre-render, which packs the sun's caster rows with it. Tests that built custom layers without keyed
entities now build the keyed batch first, as the real init does.

Not a pixel changed against main on WebGL or WebGPU (glows, custom layers, decorations, crowds, trees under the sun and
lamps), and Predator draws every frame keyed by row. Next in this cleanup: the CPU piece expansion (the last casters
without a key), then the full caster rows that wait on it (R-2234).

## Saturday 5 December 2026 (night) — A Shadow of Its Own, Without Everyone Paying for It

A shadow caster can ask for its own way: no sun shadow or no lamp shadow, a card that does not turn to the light, a
paler shadow, a wider base, or a frame of its own (a tree that casts a lamp post). Until today one caster asking for
any of that sent **every** caster's sun shadow the long way: 22 floats a row instead of 7, two JS passes over them, and
with piece characters in the scene (Adobe Animate, .lpc) their roots expanded on the CPU. A back-off then gave up on
the pieces' GPU path for a while.

**Now each caster's way goes by key, like everything else keyed.** The wasm scan that already wrote the keyed caster
rows reads ShadowCaster's columns, packs each caster's way into a 16-byte record (the code bits, its own frame with
scale and anchor as halves, its base) and keeps it by entity. It lists only the records that changed since the frame
the renderer last took, and the renderer keeps them in a table by key (a texture on WebGL, a storage buffer on WebGPU)
that the sun's and the lamps' programs read. Working out the records costs: about 13 column loads a caster, 0.10 to
0.26 ms at 22 829 casters in a microbench. Moving the pointers into locals, a bit by entity and a loop of their own
did not move that number, so the scan only works them out while some caster asks (the same 30-frame check as before),
or until the renderer's table is back to the default. Predator, whose casters ask for nothing, runs the plain scan.

Not a pixel changed against main on WebGL or WebGPU, sun and lamp maps read back texel by texel, including a new
scene knob where every column of trees casts another way and, on film, changes way every second. The back-off is gone.
Left: the long rows' JS passes for the cases that still send them (a caster without a key, a map that does not draw
keyed rows), then the pose-stream form (R-2233).

## Saturday 5 December 2026 (evening) — One Way to Draw a Sprite

Since step 2 every real scene drew its sprites as keyed frames: the GPU keeps each sprite's statics by entity, and a
frame sends only the poses and what changed. The old ways were still in the engine, though no scene could reach them:
split frames in two streams, indexed frames, 15-float rows, and a renderer key for each (`renderer.indexedSprites`,
`renderer.keyedPosesByRow`). **Step 3 took them out, one path per commit.** First the two keys, then pre-render's
split, indexed and 15-float sprite packs: a keyed frame its kernel declines now goes with no rows, and Pixi keeps the
frame before. Then the gpuPack kernels that lost their last caller (indexed scatter and diff, the split G-buffer
words, the split pack): engine.wasm went from 466 277 to 451 963 bytes. Last, Pixi's side: the split upload without
keys, the opaque pass's pose kind, and the split program every keyed batch still built and never drew. That program
came with its edge, vertex-depth and mark twins, its light passes and its static stream. **Every keyed batch now
holds 44 bytes a sprite less on the CPU and 88 on the GPU, 11 MB and 22 MB at 250 000 sprites,** and compiles
fewer shaders when it loads.

The pictures did not change by a single pixel on WebGL or WebGPU: night lights with the G-buffer, an oblique camera
with walls, decorations, custom and render-target layers, additive glows. A sitting against the end of step 2 found no
worker slower: in Predator, pre-render went from 2.79 to 2.36 ms and Pixi from 1.61 to 1.18 on the GTX 1650, and the
Radeon came out even. The stress scenes for custom layers, crowds and glows came out even too. One suspect from step 2,
logic slower in two stress scenes, did not come back: logic in that scene moves 40 % from one sitting to the next on
the same code (R-2232).

Left: Pixi's plain upload. No scene reaches it, but test harnesses that build custom layers without keyed entities
still use it. It goes with the pose-stream form, the last internal way to draw a keyed frame other than by queue row,
which waits for the sun's caster values by key (DX-ONEPATH item 4).

## Saturday 5 December 2026 — A Game in One HTML File

The bundle only worked for people who already build their projects: workers load the game's classes by URL, so a scene
written in a `<script>` tag of the page, or in plain classic scripts, never reached them. On Thursday the owner stepped
off the one-path work to fix that. **An inline scene now reaches every worker as text:** when a scene class has no file,
`loadScene` finds the inline script that declares it and sends its source to the workers, which run it with
`GameEngine` stubbed. A classic script (no `import`, no `export`) runs as a function body whose top-level names become
its exports, and a classic scene finds its entity files among the page's scripts. **`config.container`** puts the
canvas in an element of a page that is not the game's. `tests/bundle_dist` holds one example per way to use the bundle:
one HTML, several classic files, ES modules with or without an import map, Vite, and a game embedded in a dashboard.

The review on Saturday found the idea right and the first cut costly. **Every scene started 7 seconds later:** the
entity lookup ran for ES module scenes too, and fetched every script the page had loaded (all of `src/` from source)
once per entity class. Predator went from 1.6 s to 10 s to its first frame. Now it runs only for a classic scene and
fetches each script once: 1 643 ms against 1 628 before. **The bundle's entity code ran slower:** the export harvest
was a nested function calling `eval`, appended to nearly every script a bundled worker evaluates, and in V8 that costs
the hot methods of every class the script declares (+13 to +16 % in a microbench). It became getters put in front of
the script, which cost nothing there and also fixed `await game.loadScene(...)` in an inline module (the classes used to
be read after the await, so the workers got none). The container follows its element's size, leaves the host page's
body styles alone and refuses a selector that matches nothing. Debug lines, 17 MB of bundle copies and a red test went.

Left: page-only code beside an inline scene (DOM, buttons) runs in the workers too and fails there; the examples are
checked by hand, not by a suite (DX-NOBUILD, R-2228).

## Wednesday 2 December 2026 (night) — When a Frame Goes Wrong, Keep the Last Good One

Keyed frames had three ways out to the old split frames: a loss check that paused keying for 30 seconds when a frame
sent many changes, a miss (the marks counted from a frame the GPU's table did not hold) and a pack the kernel declined.
Each one asked pre-render, through a FULL word, to write every sprite's statics again and to expand crowd characters
piece by piece on the CPU. All three are gone. A lossy frame stays keyed (the dense rewrite answers many changes); a frame
the batch cannot draw keeps the frame before on screen and asks for one frame with every sprite marked, then goes on;
FULL left the header. No decline turned out to be reachable for a scene that loaded, so it is a warning, not a path.

The first frames had the same smell. Pixi told pre-render its piece clips only after its first upload and registered the
sun's keyed casters only once the shadow maps had drawn, so every scene with `.lpc` characters spent its first frames
building them on the CPU, and a few kept frames in a row were enough to let the casters' "live" stamp go stale and fall
back again. Now both are said at load, before the start signal, and until they are, pre-render holds a character back
for a frame instead of expanding it. On film the old tree's first three or four frames of a lit crowd are a slightly
different picture; the new one is the steady picture from its first frame.

## Wednesday 2 December 2026 (evening) — Every Layer Reads the Same Table

Keyed frames sent a sprite's statics to the graphics card once, by entity, and then only when they changed; but only the
entities' batch did it. A sprite on a custom layer (a decal layer, a smoke layer drawn into its own texture) and every
additive light halo still went up as 60 bytes a sprite, every frame. Now they draw keyed too, and against the same
table: an entity has one statics row whichever queue holds it this frame, so a sprite that hops from the entities to a
layer and back needs nothing re-sent, and one that sits in two queues at once is sent once. Each layer's batch borrows
the entities batch's table, its "what the card holds" copy and its pack scratch, the way it borrows the atlas; the halos
even borrow its pose texture, since they are rows of the same queue.

The layers drawn into their own texture were the interesting part. Their sprites used to be turned into screen space
on the CPU, in doubles. Now the rows stay in world space and the camera goes in as the target's transform, the way the
mesh layers already did it. The pictures: a world layer, the decorations' layer and the halos 0 of 921 600 pixels on
both backends; the render-target layer 347 to 371 pixels by at most 2/255, and with the camera turned 20° about 670
pixels, some by up to 41/255: where a pixel's centre sits within a hair of a sprite's edge in the half-size target, the
GPU's float and the CPU's double put it on different sides. Nothing in a default scene draws 60-byte sprite rows any
more, which is what lets the next step delete them.

## Wednesday 2 December 2026 (late afternoon) — One Kernel, Two Workers

The engine has a knob that says who packs the sprites for the graphics card: Pixi's worker (the default) or pre-render.
Until today the two did it in different formats, and only Pixi's sent a sprite's statics once, keyed by its entity, and
then only when they change. Now pre-render runs the same keyed kernel. The hard question was what the graphics card
holds: pre-render runs a frame ahead, and Pixi sometimes skips a frame, so pre-render can't know which updates landed.
The simple answer works by construction: pre-render sends every sprite changed since the last frame Pixi drew, without
comparing, so a skipped frame or a value that changes and changes back still ends right. The pictures match Pixi's
byte for byte on both graphics cards. It costs something: in this mode there is no dense rewrite and no pose diff, so a
still scene makes Pixi send every pose every frame (1.4 ms instead of 0.27), and on the Radeon a churning scene costs
Pixi more than packing it itself would. The exact version, with pre-render keeping its own copy of what the card holds,
is written down for the day a game needs it.

## Wednesday 2 December 2026 (afternoon) — A Save Remembers What Its Sprites Are Called

Predator loaded from a save drew its houses as small green squares, its trees as grass and its lamp posts as 10 px dots.
Nothing in the load was broken: every column came back as saved. The save was the problem. It was made on 23 November,
and on 1 December Predator's atlas was baked again (a texture dropped, three built-ins added), which put every sprite
at another index. A sprite is saved as two numbers, its sheet and its index in that sheet, so the old house's index now
named the `target` frame. The benchmark kept reusing that save, because nothing in its name changes with the atlas.

A save now also holds the names of the sprites its entities show, and a load looks each one up in the atlas it runs
with, across bigAtlas's 256-sprite chunks too. A save made with the old atlas then draws its houses, trees and lamps as
they were. Saves made before this change have no names and still need making again after an atlas change.

## Wednesday 2 December 2026 — The Tree That Looked in the Mirror Every Other Frame

In Predator with the 3D light on, the trees' shadows "vibrated", the mirrored trees' most, while the sun moved. Stills
showed nothing; films did, once they were cut at the right spot: a count of the pixels that change and come back in
three frames found 188 one-frame jumps in a sunrise. Then the usual knife: with pre-render packing the sprites, 0; with
the sun pinned, 6; so it lived in the keyed path and needed a moving sun.

The cause was an optimization and a later feature that never met. Keyed frames send a sprite's statics (scale, tint,
alpha...) only when they change, and the emit stopped writing them into the queue for sprites that had not changed,
"since only the graphics card's statics table reads them". Months later, the shadow casters started taking the sign of a
sprite's mirror from the queue's scale column, by row. But a queue row holds another sprite every few frames (the y-sort
moves people in front of and behind the trees), and each of the two queue buffers kept whatever sprite it last wrote
there. A mirrored tree's shadow came out mirrored from one buffer and unmirrored from the other: every other frame.

The fix writes alpha and scale on every row again (tint and anchor are still skipped). The same sunrise: 188 jumps -> 0,
and the mirrored trees stay mirrored in all 1 404 frames. A test now fails if any row's scale or alpha is left stale.

## Tuesday 1 December 2026 (midday) — A Crowd Is One Row, and Its Shadow Too

**Phase 6: a character stops being a pile of rows.** A character made of pieces (an Adobe Animate one, or an .lpc one)
used to cost the queue one row a piece, 18 to 25 rows a character, all written by pre-render and all read again by
Pixi. In keyed frames it is now one row: the character's root, with its clip's layer count. Pixi's pack and the sprite
shaders expand that row into the clip's layers on the graphics card, from a table of every clip's pieces
(`pieceClipTable.js`). The queue shrinks about 83 %. lpcCrowdScene with 20 000 keyed characters, installed Chrome on the
GTX 1650, 3 pairs of 3: Pixi 8.12 -> 1.44 ms, pre-render 4.03 -> 2.58 ms, drawn 59.6 -> 60.1 fps. At 10 000: Pixi 3.43
-> 0.71 ms, pre-render 2.29 -> 1.43 ms. The pictures are the same, pixel for pixel (0 of 921 600 differ on WebGL and
WebGPU; the Adobe scene with mirrored, stretched, turned and translucent roots differs by 2/255 on the edges of the
stretched ones, float rounding), and a film of a walking crowd on both backends shows no flicker and no missing piece.

**The shadows travel the same way.** A lit scene used to bring the CPU path back, because the shadow casters were
rows too. Now a root is one caster row, so the sun's and each lamp's limits count characters, and the shadow-map
programs cast every layer standing on the clip's ground, turned with the root. Pre-render -44 to -66 %, Pixi -22 to
-36 % in the lit scenes (Adobe 2 000 characters: pre-render 1.72 -> 0.64 ms, Pixi 1.82 -> 1.24 ms; lpc 10 000: pre-render
3.03 -> 1.60 ms, Pixi 2.26 -> 1.72 ms), for about 0.4 ms of the card's shadow passes. A frame whose rows still went
full keeps last frame's shadows and backs off, 60 frames doubling up to 3 840. GPU particle groups among the entities
no longer stop the expansion.

**A regression, found by the guard and fixed.** The first version made the CPU path's emit kernel 12 % slower (37.4 ->
41.7 ms in the Adobe microbench, 8 of 8 pairs). The wasm of the piece loop was the same; TurboFan's register allocation
of the whole function had got worse around it (62 stack loads a row against 54). Moving the optional columns into loops
of their own halved the registers the piece loop needs: 37.15 ms, a tie with main. Copying the loop per mode, and one
loop for all the optional columns, were both worse.

**The CPU path casts whole characters too.** The owner decided the two paths must draw the same floor: the CPU path now
casts every piece of a character from its root's ground, one caster a character for the limits. The shadow maps match
the GPU path's: lpc 0 texels differ in height and opacity, Adobe 1 to 6 of 494 592. A piece whose alpha is 0 casts
nothing, as on the GPU (blue_character keeps 4 135 of 11 084 pieces at alpha 0; without the rule the hidden ones cast
too, 297 874 texels). Lit CPU path, what it pays: Adobe 2 000 Pixi 0.69 -> 1.22 ms, pre-render 2.81 -> 3.17 ms; lpc
10 000 Pixi 0.90 -> 1.65 ms, pre-render 4.15 -> 5.02 ms. Without shadows the piece loop is 12 % cheaper than before
(1.92 -> 1.69 ms an emit), since it lost its feet tracking.

**The Adobe willian stands on his feet.** His default anchor was the middle of the bounds' bottom edge, so his clip's
ground (the piece roots' pivot, now the shadows' too) lay 73 px right of and 25 px below his feet. It is now where the
feet touch the ground, read from the compiled asset (0.454, 0.941 of the clip's bounds).

**What is left.** Keyed frames are not the default yet (a scene opts in with `keyed`; adobeAnimateScene has no knob for
it). In frames where the CPU expands the roots, the G-buffer words are not written (the queue's rows are not the
collector's), so the face map draws nothing and a character's own shadow paints over it: the CPU path's characters shade
flat there, 180 000 to 190 000 pixels of lpc's 921 600 differ from the GPU path, Adobe 459 000. The floor matches; the
characters' own pixels do not. And the CPU path's lit cost, above, is the price of casting every piece as a full row;
the GPU path does not pay it. Registered as R-2215 to R-2219 (DX-GPUANIM).

## Monday 30 November 2026 (late night) — Characters Made of Pieces

**Phase 5: the owner's .lpc characters in the engine.** The LPC generator fork exports a character as one file: a zip
with an atlas of pieces and a document that builds every action, in four directions, out of those pieces. The engine
now reads it (version 3: each frame defined once, each action a list of steps that point at frames, with their
durations and events), turns it into the same kind of asset Adobe Animate characters use, and draws it the way it
draws those: one row of the render queue per piece. A scene declares a character by name and url, and an entity with
the new LpcAnimComponent plays an action facing a direction; turning keeps the step it was on, another action starts
from its first frame. The logic workers tell `onAnimationEnd` when an action played once is over and
`onAnimationEvent('fire')` when a step that fires starts, on screen or off. The pieces the generator cuts for blowing a
character apart come as named textures for particles.

**Two bugs on the way.** The crowd scene first drew all its characters on one spot: pre-render wrote positions into
the queue straight away whenever no Adobe character was active, and the new characters' pieces then overwrote the
positions of the ones after them. And the owner saw an atlas mostly empty: the packer spread 1 350 small pieces over a
4096 px square in a long staircase. It now packs again into a square sized to the pieces when the first try fills
less than 70 % of its box: 788 x 2332 became 982 x 982, and scenes whose atlas was already tight (Buenos Aires) are
packed once, exactly as before.

## Monday 30 November 2026 (towards midnight) — The Graphics Card Counts the Frames

**Phase 4: the GPU picks the frame.** On the fast path (keyed frames), each sprite's settings live on the graphics
card and only changes go up. Until now an animation's step was such a change: a few thousand sprites a frame in
Predator sent their new frame number to the card. Now the card gets the animation itself once (when it started, how
fast, which clip, whether it loops) and works out the frame on its own, at the same time the CPU used for that picture.
Only a restart or a real speed change goes up. In Predator's big battle that halved what the pack marks and sends: 2 200
marks a frame instead of 4 800, and the whole upload of the keyed sprites 0.3 to 0.5 ms quicker a frame on the Radeon,
on WebGL and WebGPU alike. Pictures of held frames came out identical to the CPU's, pixel for pixel, on both graphics
cards and both backends.

**The bug the owner caught.** Watching the measurement, the owner saw shots turn into long stretched sprites. Only
sprite rows wrote the new animation column; a bullet's trail that landed in a slot a sprite had used kept that sprite's
animation, and the card drew a civilian stretched along the trail. My test scenes had no shots, and my own film of the
battle showed the shapes, which I took for police cars tumbling. The pack now reads the animation only for the
entities' slots, whatever another slot holds.

**Writing less.** Writing the animation on every row made the pre-render's emit 13 % slower: that loop is bound by its
writes to memory. The card only needs a sprite's animation when the sprite's settings go up anyway, so the emit now
writes it only then, a few thousand rows out of 37 000. The emit's cost fell to 3–5 %, about 1 % of pre-render's frame
in Predator.

## Monday 30 November 2026 (later still) — Twenty Thousand Clips Nobody Winds

**Phase 3: Adobe Animate characters on the same clock.** Every Adobe character kept a clip time that pre-render pushed
forward each frame, all 20 000 of them in the Adobe demo, on screen or not. Now a clip has a start and a rate like any
sprite, and its frame is worked out only when its pieces are laid out for drawing. Pause, resume, `gotoAndStop` and
the playback rate move the start so the picture does not jump; a game that sets the rate every tick (the digger in
mamushka, the platformer's player) only moves it when the rate really changes. The clip's end is found by the logic
workers, like a sprite's, so the engine's special "animation ended" message is gone.

**A cull that knew the size.** The Adobe characters were culled by their clip's bounds without their scale. In the demo
they are drawn smaller than their bounds, so about 850 of them out of view were still laid out every frame; one drawn
larger could vanish at the screen's edge while part of it showed. The cull now uses the bounds' radius at the
character's scale, which also covers any rotation. Pre-render in the demo at its widest zoom went from 8.8 to 7.4 ms a
frame (−14.7 %), −11.8 % per queue row once the 4.7 % fewer rows are taken out.

## Monday 30 November 2026 (late night) — An Ending Nobody Has to Watch

**Phase 2: the logic workers notice when an animation ends.** A play-once animation used to end when pre-render drew
its last frame, so a soldier who died off screen finished dying only when the camera came back to him. With the clock
from phase 1 the end is just a time: the logic worker that ticks the entity checks, after the ticks, whether the
animation's clock is past its last frame, and calls `onAnimationEnd` then, drawn or not. Pre-render no longer keeps a
list of ends, nor a table per entity to avoid telling one twice.

**Once, and only once.** Each sprite keeps the start of the play whose end it already told. Another animation means
another start, so it ends again; a speed change moves the start but carries that mark with it, so a soldier whose walk
speed changes every tick hears his end one time. Two workers that both see an entity (a list moved it between their
reads) agree through a compare-and-swap. One surprise from the clock: a looping walk set to play once had already run
for a long time, so it jumped to its last frame and ended at once. Now it finishes the cycle it is in.

## Monday 30 November 2026 (night) — Animations on a Clock

**The plan.** The LPC generator fork I keep for my characters grew a GPU mode in its benchmark: 16 bytes a character
on the GPU, one clock uniform a frame, and the vertex shader picks each character's frame and lays out its pieces. On
the GTX 1650, 20 000 characters cost the CPU 0.7 ms a frame against 24 ms for Pixi with a particle per piece. WeedJS
gets the same idea in phases (`GPU_ANIMATION_PLAN.md`, DX-GPUANIM): one clock for every animation, then the frame
picked on the GPU, then Adobe Animate and `.lpc` characters expanded on the GPU.

**Phase 1: a sprite's frame is a time, not a counter.** Until now pre-render kept a little accumulator per sprite and
moved it one frame at most each time it drew that sprite. A sprite off screen stood still, a play-once animation that
ended off screen never ended, and a sprite in two layers ran twice as fast. Now each sprite has a start and a rate,
and its frame is how many frames fit in the time since the start. Nothing advances: the frame is worked out when
something draws it. `setAnimation` to another animation starts it at frame 0; a DirectionalSprite turning keeps its
walk cycle where it was; `setAnimationSpeed` moves the start so the frame on screen does not jump, and ignores changes
under 1/64, which Predator's walkers make every tick.

**Where the start lives mattered more than the arithmetic.** My first version kept the start in pre-render, which
checked each frame whether the animation or the speed had changed: the emit kernel got 14 % slower. Packing it in one
cache line a sprite, moving the rare path out of line, caching the frame: still 7 to 12 % slower, even when nothing
changed, because the code for the rare case sat in the hot loop. So the setters keep the start and the rate, and the
emit only reads two columns, as the old accumulator did: 3.4 % slower in the kernel, 1.7 % on pre-render in the scene
of 100 000 animated sprites. It also means the two numbers the GPU will need are already sitting in the component.

## Monday 30 November 2026 (evening) — The Halo Was Three Things

**A person's edge is all person.** The line round each person at night came first from their own outline. A pixel that
is at least half person writes depth, so the light gives it the person's light, but it was drawn half see-through, with
the floor behind it showing, and that floor got the person's light too. Now those pixels are drawn solid, the person's
own colour, so the light they take is right. The soft rim under half is still drawn soft, and lit as the floor. Only
where a texel of the picture covers a few screen pixels: a small picture stretched over a whole room keeps its long
fade. The bright edge pixels went from 5.3 % to under 1 %, and by day the outlines are crisp instead of washed with the
floor (N-480).

**Grass next to a person is grass.** What still shone was not the person: it was the grass beside them. Grass writes
depth, so the light took it for a person and gave it the person's light. Now, after the people are drawn, the grass
marks itself as floor in a draw of its own, only where it is the thing you see, and the light gives it the floor's.
That draw costs almost nothing: it throws away everything that is not floor-like before a single pixel is drawn, and
the GPU skips the hidden ones (0.05 ms of a 7.6 ms frame on the GTX 1650, the whole frame the same on the Radeon;
drawn pixel by pixel, the first version took 0.46 ms).

**Grass in front of a person grows from its root.** Lit as the floor under each of its pixels, a tuft standing in front
of someone took the light of the ground drawn behind them, which is their shadow: black blades across a lit chest. Now
a decoration stands on the line it is sorted at, the same line the depth already used, and each pixel above that line
is lit like the ground at that line. A tuft in a shadow goes dark whole; one in the light stays lit, whoever stands
behind it. A floor sheet hung from the top of the world has all of itself below its line, so it is lit as before. My
first try took the bottom of the picture as the foot, and two test floors lost their lamps' light (N-482).

**Predator's shadows follow the art's pixels.** Predator now lights each pixel of the art whole (`lighting.pixelArt`):
shadow edges step with the LPC sprites' pixels instead of being soft and blocky, and the shadow maps are read once a
pixel instead of five times. It does not change the halo; it just looks like the rest of the art.

## Monday 30 November 2026 — No Halo in the Dark

**People by a lamp at night had a thin lit line round them.** In Predator with the 3D lights, each person standing in
front of their own shadow showed a one-pixel line of lit grass along their outline, right over the darkness of that
shadow. It was not the light being drawn at half the screen's size: at full size the line was the same. It was the
edge pixels themselves. A sprite scaled by something that is not a whole number, on a smooth atlas, has pixels that are
part person and part grass, and the screen multiplies each pixel by one light. The engine gave a pixel the person's
light once it was half person, so the grass inside it showed lit, brighter than both the person's dark outline and the
shadow next to it. My rule for the fix was "when in doubt, make it dark": a pixel whose nearby light texels belong to
both the person and the floor takes the darker of the two lights. On big people it worked (the too-bright edge pixels
went from 11 % to 1.5 %), and I shipped it. Then I measured it everywhere else, and took it back the same day. The
screen cannot tell a soft edge's pixel from a solid one near the outline, so the rule darkened solid pixels too: small
people by a lamp, with the light at a quarter of the screen's size, lost most of their light, lit walls got a dark ring
inside their outline, and thin branches went dark whole. A softer version halved the halo and still drew dark lines on
walls. The halo is still there (N-480); fixing it right needs the screen to know which pixels are part sprite.

**Tools for looking at it.** A still scene with Predator's people round a lamp, captured lit, as drawn and without its
floor, so every edge pixel's share of person and floor is known and the light it should have can be worked out
(`spriteEdgeLightCheck.mjs`). A comparison that says which way two pictures moved, for a change that may only darken
(`captureLumaDiff.mjs`). Predator's camera can now be pinned from the address (`?cam=x,y`), and a script puts it on the
lamp with the most people round it and takes the picture (`predatorLampCapture.mjs`).

**Grass is part of the floor.** The other glow at night was the tall grass among the squad. A decoration should have no
light or shadow of its own: it takes the light of the floor it stands on, and a person's shadow falls on it as on the
floor; a thing with its own light is an entity. The grass already gave the light pass the floor, but it wrote depth, so
the screen counted it a person and lit it with the soldiers next to it. Letting it skip the depth took the glow away
(no blade brighter than its floor, against a thousand before), and broke something else: things are then drawn in a
different order, and a soft edge in front of a decoration blends with whatever was drawn before it. A test scene whose
floor is one big decoration got a dark bevel round every wall. The way that keeps the picture is to mark the
decorations as floor for the light only, in a draw of their own, which is still to do (N-482).

**Grass and barns at the people's scale.** The grass pictures were five times too big for the LPC people, so they are a
fifth of the size now and Predator draws them at about the people's waist. The barn stays as big as it was, but its
picture is at half the resolution, drawn twice as large, with half the views: a quarter of the atlas space and video
memory. Every barn is turned its own way, its shadow and its walls turned with it.

**The contact ring fits the scene.** Every physics scene got room for 65 536 contact events between a physics step and
the logic workers reading them. A fresh Predator battle at crowd 2.5 filled 90 % of it in its first step, because its
bodies are spawned already touching, and past crowd 2.7 contacts were lost: `onCollision` never heard them begin. Predator
had patched that with its own size. Now the engine sizes the ring itself (`physics.contactRingCapacity: 'auto'`, the new
default): four events for every pool slot of a type with a body or collider, which gives Predator 196 608 at crowd 1 and
393 216 at crowd 5, two and a half times the worst start measured. A scene with no `CollisionListener` gets 256, because
nothing is ever written into it, and saves 4 MB. A number in the config still wins (N-478).

## Sunday 29 November 2026 — Draw the Middle First

**A sprite's solid middle no longer pays for its soft edges.** bunnyMark on WebGPU spent most of its GPU time in the
opaque pass, and the reason was not the pass but the depth buffer under it: Chrome's WebGPU keeps depth as a 32-bit float
on Windows, and a draw that discards pixels loses the GPU's early depth test on a float buffer. So now every frame's
largest solid rectangle is found when the atlas is built, and the opaque pass draws just that rectangle with no discard,
while the blended pass draws the soft edges over it as before. WebGPU on a GTX 1650 went from 9.5 to 4.4 ms of GPU a
frame at 250 000 bunnies, and from 19 to 29 frames a second on an integrated Radeon (E-576). The same trick on WebGL
took the Radeon from 20 to 33 frames a second, because that GPU pays for every discard no matter the depth format
(E-577). Where the sprites fit 16 bits, WebGPU's canvas now uses a 16-bit depth, which NVIDIA reads and writes faster:
a crowd covering the screen ten times went from 10.5 to 5.9 ms on the GTX (E-578). Every picture stayed the same, pixel
for pixel, on both GPUs and both backends.

**How many people fit.** Predator's crowd knob used to stop at 2.5, where its 57 600 entities still fit 16-bit ids, and
it passed every rule there, so the real limit was unknown. The knob now goes to 5, with 32-bit ids, Box2D's memory and
its command ring growing with the crowd. The answer is 2.6: about 59 000 entities at 60 frames a second, every worker
inside its budget. Past that, it is not the average that breaks but the fierce battles: when the soldiers really fight,
logic's slow frames reach 24 to 33 ms (E-546, E-583). Two things fell out of the search: 32-bit ids cost logic 13 to
18 % against 16-bit ones in the same battle (E-582), and Box2D quietly drops contact events past 10 000 a step (N-474).

**Box2D, again.** The step's finish stopped reading an island for every body that keeps its island awake, and the
fields of a shape the finish touches now sit together in one cache line: physics -7 % in a big fresh battle,
bit-identical (E-323). The tree of moving shapes rebuilds a fifth faster after I learned that wasm's float min and max
run as little branchy sequences in V8; four of them per shape on a dependent chain was most of the partition (E-580).

**Bugs the lights still had.** In a flat view with walls and the light drawn below the canvas's size, a lit wall's
light spilled a texel or two onto the dark floor round it; the entities now mark the canvas's stencil in a draw of their
own, and the light's edges read it (N-299). A screen pass on WebGL drew both halves of the light on every pixel in
oblique scenes, so the scene came out much darker than without the pass (N-473).

**Things I believed that were not true.** Sub-millisecond waits in Chrome sleep; they do not spin, and a wait of a
millisecond or more ends half a millisecond late, not fifteen: that was Node (E-581). A function stuck below V8's top
compiler in Predator was not a V8 problem but a function that runs only in a battle's first seconds (E-292). Plain fields
a game sets in `onSpawned` live on one logic worker's object only, and the worker that ticks an entity changes as
entities come and go; the docs said so, but nothing warned. Now the debug build does (N-471). And the cache lines I
suspected two workers of fighting over cost less than 0.03 ms a frame each (E-437, E-439, E-440).

**The afternoon: what the big battle really costs.** Once Predator could go past crowd 2.5, its limit turned out to be
the opening fight, not the average. A soldier's line-of-sight ray looked for the nearest thing in the way when all it
needed was any thing in the way; stopping at the first blocker doubled the rays a second and took 37 % off logic in that
fight (E-583). The demo's people walked their whole neighbour list even when nobody of the other side was in it;
skipping that took two thirds off Predator's logic (E-582). The scans stopped reading collider offsets people never have,
and two caches that never acted because their interval was shorter than the tick now do: a soldier re-checks its sight
every 200 ms instead of 100, and the fight looks the same (E-588). A spark's sine and cosine are now computed inline,
another 12 % of the fight's logic (E-589). With logic out of the way, physics sets the limit; one cost there was
publishing poses in shuffled order after deaths fragmented the slots, now walked in slot order (E-587). Capacity is still
crowd 2.6, but the fight's logic went from about 44 ms a frame to about 19.

**Nothing lost, less thrown away.** Box2D's glue dropped contact events past 10 000 a step and joint events past 256;
both buffers now grow (N-474, N-476), and Predator sizes its own contact ring at big crowds. The renderer and spatial
stopped allocating every frame: the renderer's garbage fell from 244 to 67 KB a second in Predator and its collections
from about 20 to 6 a minute (N-158); the barrio's people and cars from 57 KB a frame to under 2 (E-590). Two orders of
release were wrong and Pixi said so: the sun's shadow map and the floor caches let go of a texture a bind group still
held (N-475, N-477). Predator's flash and particle pools now grow with the crowd, so its battle start no longer fills
them (N-331).

## Saturday 28 November 2026 (afternoon) — One Sun, and WebGL by Default

**The sun has one shadow model now.** A volume's shadow on the cheap shadow layer was shorter than the same shadow in
the sun's map under an oblique camera, about 1.2 times, and off at most hours, because the layer drew a straight line
between two ratios over the sun's elevation and the map used the real 1/tan with the camera's height scale. Making the
layer use the map's sums fixed the length, and the two knobs that only the layer read went away:
`shadowMinLengthRatio`, which promised a minimum the map never kept, and `shadowStretchAlphaFactor`, a fade most of my
scenes turned off. The layer's shadow is now as dark as the map's too: at 16 h the shaded floor keeps 45 % of the sunlit
floor's light on both, where the layer kept 69 %. A noon shadow comes from the sun not reaching the top of the sky;
Sun Street now stops it at 70 degrees (N-468).

**WebGL is the default renderer.** Measured scene by scene on a GTX 1650 and an integrated Radeon, WebGL drew as many
frames or more everywhere except Predator on the Radeon, and WebGPU lost a third of bunnyMark's frames on both. So a
scene that says nothing draws with WebGL, and switches to WebGPU by itself, with a line saying why, when it has a compute
shader or a look written only in WGSL (DX-BACKENDDEFAULT). What I thought was WebGPU leaving the GPU idle turned out to
be a measurement comparing milliseconds a tick with milliseconds a frame; the real gaps are GPU work: the opaque pass
that only exists on WebGL (25 ms against 5 in bunnyMark) and particles that cost a quarter more per instance (E-568,
E-569, E-570).

**Smaller wins.** WebGPU records the whole frame into one command encoder and submits every four passes, which takes a
third of the work off Chrome's GPU process on the GTX (E-464). Animation frames are compared against one word a sprite
instead of a 48-byte row scattered over 11 MB: 0.38 ms a frame off the renderer in Predator with the 3D light on WebGL
(E-361). Decorations that changed once stopped being re-sent every frame (N-469). The lighting's face map draws flat
sprites with their corners' depth where sprites are few and large, a fifth to a third of that pass in houseLight, and
leaves crowds as they were (E-378).

## Saturday 28 November 2026 (morning) — Chrome Was Copying Our Buffers at Every Draw

**A buffer marked "this changes" is copied whole each time it is drawn.** On Windows, Chrome's WebGL runs on Direct3D 11
through ANGLE, and ANGLE keeps a buffer Pixi calls DYNAMIC in a staging copy that it streams to the GPU at every draw,
until the draws have read more than three times its size in vertices. A quad drawn by instances reads four vertices, so
a big instanced buffer never qualifies: the mesh fill under a still collider was sent whole every draw, 1.7 ms of an
integrated Radeon's frame. Marking the buffers that hold still as STATIC took it to 0.94, and Chrome's GPU process from
about 420 ms of work a second to 70 (E-477). The same rule found the shadow columns' slots (3 to 8 % a draw on a GTX 1650)
and the fallback for GPU particle rings too big for a texture (35 to 60 fps at a million records) (E-565). The sprites'
own buffers stayed as they were: they change every frame, so STATIC copies them whole every frame instead, and that was
slower on the GTX 1650 everywhere. The rings now also go to the GPU straight from the shared memory, without a copy of
their own: GPU Galaxy's renderer 1.54 to 0.94 ms and 448 MB less memory (E-488).

**The renderer's biggest function was reading its rows out of order.** Every CPU particle is marked changed every frame,
and the keyed pack gathered each marked row's columns in the painter's order, jumping across memory. It now marks them in
a bitmap and reads them in the queue's order: in Predator with the 3D light, 3.2 to 1.6 ms a frame on WebGL and 3.6 to 2.2
on WebGPU, the same pictures (E-193).

**Render bundles on WebGPU would have saved a tenth of a millisecond.** The idea was to record each pass once and replay
it. Counting first: no instanced pass has more than three draws, and all the encoding a bundle could replace is 0.16 ms a
frame. What costs is around the passes, 0.67 ms a frame making, finishing and submitting command encoders, so the next
step is one encoder and one submit a frame (E-516, E-464).

## Saturday 28 November 2026 — WebGPU Stops Sending What It Already Has

**On WebGPU the renderer spent a third of its frame telling the GPU things it already knew.** A CPU trace of Predator with
the 3D light put 2.9 ms a frame in Pixi's buffer writes. The guess was that whole buffers went up where a few bytes had
changed; a probe that watched every write said otherwise: the changed bytes were spread over the whole buffer, so ranges
would not have helped. The real cause was older. The copy of the sprites' statics that lets a sun or lamp shadow row be
sent short and keyed was only made beside WebGL's statics texture, so on WebGPU every caster went up whole, 88 bytes a row,
every frame, and pre-render built those rows for nothing. Making the copy on both backends took the bytes per frame from
4.4 MB to 1.9, the renderer from 6.96 to 4.35 ms (-35 %) and pre-render from 6.94 to 4.40 (-37 %), with the pictures the
same to the pixel (E-562).

**Pixi 8.23, and how much of the renderer is Pixi.** The upgrade dropped five of our patches that Pixi now does itself,
ported the WebGL uniform stub, and found three bugs no anchor caught: every WebGPU program bound no group at all (our
layouts were objects, 8.23 loops over arrays: every WebGPU picture was blank until fixed), a pinned texture kept its old
view, and every parallel shader link threw. The question underneath was whether to keep Pixi or write our own GPU layer.
The trace answered it: Pixi's own code is 0.74 ms a frame on WebGL and under one on WebGPU once the buffer writes (ours)
are counted out. Not worth a rewrite (DX-PIXI823).

**Things that were drawn and should not have been, and things that were not drawn and should have.** A batch split into
pieces by a GPU particle group, with faces and height maps, drew only its people: the floor, the posts and the walls were
gone (N-463). A decoration on a roof sank behind the roof it stood on (N-450). The renderer sent nine thousand sprite rows
a keyed frame when a few hundred had changed; most were particles that had only moved in the list (E-492). The houses'
faces cannot become one piece without moving every later sprite's painter step, but their collection could leave
JavaScript: a wasm kernel took the town of 80 000 faces' pre-render from 10.5 to 8.6 ms (E-520).

**The bundle is small again.** The workers, shaders and wasm go inside gzipped, in one stream that starts inflating as the
file loads: 4.0 MB to 2.3. A first visit starts as fast or faster; a repeat visit 7 to 24 ms later, the inflate, which the
rest of the start hides in the bigger scenes. esbuild got its last chance: classic workers made it as fast as webpack, at
twice the size, so webpack stays (N-172).

**Elsewhere:** Box2D now hands over each body's speed, the length its sleep test already computed, so the particle worker
stopped deriving it (E-353); the spatial grid computes separation, centroid and nearest-of-a-type for the types that ask,
which took Boids' logic to a fifth, though the spatial worker paid for it and the sums will move to the logic workers
(E-199, E-564); look layers share their render targets, up to 32 MB less video memory (E-525); and a self-shadow that walks
the face map texel by texel exists, cleaner and two to three times dearer, as an option (E-423).

## Saturday 28 November 2026 (small hours) — The Rules Catch Up With the Work

**The owner asked for a second outside look at how the engine is measured, tested and optimized,** twelve days after the
first. Every internal document was read, the big ones by six readers, and the register was counted by a script. The way a
sitting is run held up: of the speed ideas closed with a verdict, 51 in a hundred won in September, 73 in October and 79 in
November, and about three keeps in four now read 10 % or more. What had fallen behind was everything around the sitting.

**The protocol was about CPU workers, and the work is on the GPU.** HOW_WE_MEASURE named a GPU metric the engine no longer
writes (its GPU clock went when it wedged Chrome's GPU process), while the recorder that reads the GPU today is in 107
records since 13 November and was in no rule. A day of runs had carried the wrong GPU's name, because Playwright's Chromium
draws on the Radeon here, and the GTX 1650's clock falls under a light load. The document has a GPU chapter now: the tools,
which GPU ran a number, the clock, how a GPU claim decides, and the picture as part of the measurement.

**Rules that lived in old reports moved into the protocol.** The premise before any code (a number that shows the cost, a
caller, the ceiling, the gain expected): October's reports say most losses were premises nobody had checked, and the word
was not in the protocol. The owner's clear-win rule of 17 November (7 pairs of 8 or better; 6 of 8 is more pairs or a tie).
And a look that side B ran the change, since four sittings had compared code with itself and read a tie.

**The documents said things that were no longer so.** The floor read 3 ms in the runner's manual and 6 in the code.
Multi-arm sittings, the capacity search, the replay and the input stamp were listed as planned and had been built. Five
plans said "not started" with their work done; the split of `pixiWorker.js` said so with the file at 4 413 lines of
11 481. The execution plan showed five rows open that the register had closed. A row's status lives in the register alone
from now on, and the plan says so at its top.

**What the look found and a document cannot fix:** 163 rows pending in the register and one with a rank; almost a commit a
record (620 in two weeks for 853), and records of 200 words where the rule asks for a few lines; no runner that refuses a
busy machine; nothing that runs by itself on a push; and the bugs that optimizations brought in found by the day's review,
by pictures and by games, rarely by the suite. Those are tools and habits to build, in the order the owner gives.

## Thursday 26 November 2026: A Floor Painted Once, and Sprites That Read Less

**The colour pass to the screen is the GPU's largest, and the GTX 1650 hides why.** It ran a quarter to a third busy, so
the driver dropped it to a third of its clock and every draw read slow for the wrong reason. On the laptop's integrated
Radeon the pass took 3.0 of 6.5 ms a frame in Predator, and two draws were most of it: the floor, 1.15 ms, and the people,
1.05 (3.4 with a crowd of 35 000).

**The floor did not need drawing.** A tilemap's pages covered the whole canvas every frame, though nothing in them moves.
Now they are painted into a picture the canvas's size when the camera or the canvas changes, and that picture is shown
while the camera holds, as the barrio's procedural floor already was (E-504). A camera that keeps moving draws the pages as
before. The floor's draw went from 1.15 to 0.33 ms on the Radeon and lost 84 % of its cycles on the GTX; the picture is the
same to the pixel on WebGL and WebGPU (E-400).

**Half of the people's cost was reading the atlas.** Under a one-pixel scissor their draw kept a tenth of its time, so it
was pixels; with one texel read for all of them it halved, so it was the reads. Zoomed out, every pixel read the atlas at
full size, at scattered places. Mip levels let it read a small copy instead: 3.07 to 1.26 ms. But the level the GPU picks
blurred the trees, and the owner saw it at once; one level sharper keeps the picture close to what it was and still takes
the draw to 1.73 ms, the frame's GPU time from 9.5 to 6.5. So the atlas has mip levels by default now, read one level sharp
(`renderer.mipmapBias`), except a pixel-art atlas, which stays crisp (E-204). The first picture shown of it was wrong: the
demo had its own line turning mip levels off, and both sides of the comparison had none.

**A lamp that blinked.** The owner saw a street lamp near the screen's edge go dark for a frame now and then, with the 3D
light at night. Filmed and read frame by frame, the post had its red halo in most frames and none in one of seven. Two
pixels at one place on the floor are ordered by a painter step made of the instance number's last seven bits, which wrap;
a halo is drawn a few instances after its own post, and the queue's rows move every frame, so whenever the post's step
sat near the wrap the halo fell behind it. Unshaded pixels now always go in front of what stands at their own place, and
the films count no dark frame (N-462).

**And the notes got shorter.** The page of every measure says its unit and which way is better, and CLAUDE.md keeps the
rules most tasks need, pointing to the rest.


**The owner read "neighbours +48 %" and did not believe it.** Rightly: it was the mean of a few kernels that had gone
300 times faster, and the median was +7 to +9 %. So the question was turned round: what got slower since the last release?
Every kernel that read slower was run again, alternating, and read to its cause.

**Four were real mistakes, and are fixed.** A sprite list drawn without Y-sort built the rows of the opaque pass every
frame, tens of thousands of them in JavaScript, to decide each time that the pass did not pay: the keyed lists already
waited a quarter of a second after a no, the others did not. Boids' renderer goes from 1.2 to 0.5 ms a frame, and from 2.0
to 0.8 with 65 000 boids. No kernel saw it; the scenes run without drawing on GitHub did, because everything else in that
scene had fallen 20 to 40 % (E-448). The persist walk of frames without keys had lost 6 to 16 % to the keyed ones the day
before (E-557), a light list's sort 10 % to a line removed two weeks ago (N-157), and an index list's filter 20 % to a call
that stood before its loop instead of after it (E-456).

**Others are prices.** A spawn and its despawn cost 70 ns more than in v0.14.0: parents, joints that are freed, hooks by
index, a despawn safe from two threads, each worth less than the noise when it is taken out alone (E-559). And some were
the instrument: the same bytes of code read 13 % apart in one bench.

**The start, with the bundle that grew 740 KB:** a second visit is 35 to 40 % sooner than v0.14.0's. The first one of a
browser is 10 % later in balls and 19 % in Predator, and it is not the bytes: the physics is made before the first step, and
the light's shader compiles for 650 ms, once (DX-BUNDLE).

**Then all 86 scenes.** The scenes without drawing on GitHub had been drawing: the browser's flag does nothing without a GPU on
Linux, and a renderer that ran two frames in eight seconds had been read as a number. With draw calls that do nothing it
runs 300 to 478, and Windows can be read too. Every scene of v0.14.0 and of v0.15.0 then ran against today's, there on x64 and
ARM, and here in a window. Their workers add up to 16 % less time than v0.14.0's. What grew was read one by one: a scene
that plays forty times the sounds, neighbour lists the owner asked for, physics that used to miss five sixths of a storm
of spawns because it ran in the middle of it. One was ours: the fix that stopped houses vanishing at the screen's edge cost
7 ns a sprite out of the view; the same test in SIMD, without a branch, is 60 % faster than it was (N-140). GitHub and this
PC moved the same way in 84 workers of 96, the renderer's the least: there they say where to look, and a GPU decides. Every
measure is kept now, and any two can be compared (DX-MEASURES).

**In the evening, a town that could not keep up.** On WebGL, the meshes of 38 000 houses drew at 40 frames a second while
WebGPU held 60. The cause was in ANGLE, the layer that turns WebGL into Direct3D: it binds a buffer straight to the GPU
only if the program said the buffer is static, and copies any other whole at every draw. Ours were 37 MB that change by a
few hundred KB a frame. Two lines saying static, and Chrome's GPU process does a fifth of the work: 60 frames on both
GPUs of this laptop (E-466). The same evening showed that this week's window runs had used the integrated Radeon, not the
GTX 1650 they were credited to; the GTX, run again, tells the same story.

## Tuesday 24 November 2026: Other People's Computers, and One Path for Every Sprite

**Every number came from one laptop.** The engine's kernels were chosen on a Zen 2 and checked on an old Intel. GitHub runs
a public repository's jobs for free, on Xeons, EPYCs, ARM servers and an Apple M1, so a branch pushed there now starts a
request: tests, kernels of one revision against another, races, demos, V8's machine code. Two revisions are always timed in
the same machine, alternating, because two virtual machines differ by 40 %. A kernel there is read to about half a percent;
the M1's times are noise, but its GPU is real Metal (DX-CI).

**ARM reads a lock's word before the data it guards.** The camera, the clocks and physics's lists are published by
sequence: the writer makes a number odd, writes, makes it even. On x86 the reads happen in order, so it always worked. On
ARM a test that did nothing else read a torn camera, tens of thousands of times on the worst machine. A fence in six
places made it zero in billions of reads, and reading the clock by its sequence, when it has not moved, made emitGpu 5 % faster than before the fences
(N-452).

**Measuring everything again.** 186 commits behind 111 hypotheses, each against its parent, and every case of 136 kernels on
four families of CPU. Every WASM kernel that ships beats its JavaScript on all of them. No idea that had lost came back; one
small case of a list kernel turned out slower on x64 (E-554). Where a JavaScript loop seemed to win by its shape, it was
Node's older V8: in the V8 that Chrome runs, the two tie.

**Safari, opened and closed the same day.** The browser hands a worker a shared memory and its buffer as two objects that
are not the same one, so no sprite was drawn. It took a packed init message and a copied atlas to fix, and 29 of 36 demos
came up. Then the owner answered the question that should have come first: Chrome only. The code went out again.

**"Could the GPU interpolate?"** It already did. Pixi could draw each sprite between the last two frames pre-render
published, through a batch and shaders of its own, and that path had stopped paying: on x64 its WASM packer lost to the
JavaScript it replaced. Taking it out was the obvious move, and the measurement said no: without it, bunnyMark's 250 000 sprites cost
Pixi 7.0 ms instead of 3.9. So the question became why the normal path was slow.

**Two loops over sprites that had not changed.** Pixi rebuilt the list of opaque sprites in JavaScript every frame; a kernel
now writes it, four sprites at a time (6.2 -> 4.1 ms, E-479). And pre-render, on a frame where nothing but poses changed,
walked every sprite a second time to write keys and stamps that already said the same. After three such frames both buffers
are known to hold the same sprites, and the walk skips all of it: at 350 000 sprites pre-render 8.2 -> 5.9 ms and Pixi 7.8
-> 5.9 (E-557). Reading that walk turned up a real bug, older than both: a sprite whose color changed at the wrong
microsecond could keep the old one until it changed again (N-459).

**Then it could go.** With the two paths level, the interpolation came out: 1 300 lines. Only bunnyMark used it, where it
drew the frame before and smoothed nothing, and wherever sprites enter and leave the view it blended one with another.
bunnyMark as it was against now, 400 000 sprites: Pixi 6.9 -> 6.4 ms, pre-render 7.7 -> 7.0, and a frame less of lag. Nine
captures, WebGL and WebGPU, differ in no pixel (E-556). On WebGPU the keyed sprites still gather their poses one by one,
0.4 ms at 250 000; that is the next thing to make the same on both (E-558).

## Monday 23 November 2026 (night): Shadows and Headlights That Belong to the Car

**A taxi with a shadow on the wrong side.** At 18:46 in Buenos Aires the owner saw a parked taxi cast a dark wedge towards
the sun, and a blue car whose headlights did not line up with it. On the light bench the same cars were right, with either
kind of shadow. The difference was the camera. The cars are drawn for a floor 0.736 as tall as it is wide; the barrio's is
0.5. A sheet has said which camera it was drawn for since artCamera, but the engine fitted only its heights: the card a car
casts for the sun still read its picture's depth on the scene's floor, so it stood 47 % too far towards the sun, and the sun
was turned round the car on the wrong floor, which picked the wrong frame. Giving the light bench the barrio's camera
brought the wedge up there too, which settled it.

**Half a fix looked worse.** Correcting how far the card stands took the wedge away and left a worse shape: against the
exact shadow it overlapped 35 %, less than the 39 % it had. With the sun's direction and the frame worked out on the art's
own floor too it is 59 %, as good as the same car gets with its own camera (58 %). On the light bench with the barrio's
camera the silhouette went from 3369 px off its height map's shadow to 1948 (N-440).

**The car pointed one way and drove another.** A rotation and a light's cone are the screen's angles; the cars' sheets list
their headings on the floor they were drawn on. DirectionalSprite compared the two as they were, so a car driving at 40
degrees was drawn at 34, beside its beam at 40. A sheet with an artCamera now keeps its directions where its pictures point
on the screen, worked out once at load, and the floor's for the lights' frames. Beam against picture went from 5.6 degrees
off to 2.1 on average (N-441). The light bench's pictures did not move by one pixel through any of it.

**"Why does the light pass behind the car?"** The owner marked in red where the lamps are. They are measured on the sheets
now, the bluish white pixels of each car's front placed in 3D by its height map, and the marks fell on them. Then came the
real question: the floor lit up from right under the bumper, and the bumper stayed dark. Lighting the car anyway left hard
white patches on its bonnet; moving the light up the screen and drawing a cone over the car looked right, and was two
tricks. "I don't like workarounds, let's talk." By the height maps only 8 or 9 pixels of a car's front face its own lamp, so
the bumper is rightly dark. The fault was the cone: every light was a point in 3D, but a cone was that point cut by a wedge
on the floor, as tall as the world.

**Cones that open from the lamp.** The light pass tests each pixel's place in 3D against the cone's axis. A level headlight
meets the street ahead of the car, as one does, and a wall at its own height; `tilt` leans it, and straight down it is a
ceiling lamp's round pool (DX-CONE3D). No light's data grew, and the light pass with 400 cones takes what it took. The tricks
are gone; the lamps keep their glow. The captures caught one thing on the way: seen straight from above, a car's length is
not its height, and the new cone cut off the far end of every rock and car until a flat view took a sprite as the floor it
stands on.

**Left.** The floor still takes every light whole whatever its angle: it is the engine's reference, and changing it would
darken every low lamp in every game. And Buenos Aires shows no police car: the barrio's package and the scene name them
differently (N-442).

## Monday 23 November 2026 (afternoon): A Light Pass That Stops Waiting, and Passes That See the G-buffer

**The light pass was waiting on itself.** Each light it visits needs two rows of the light data, its place and its
colour. Two of the face pass's arms tested the first row before asking for the second, and ANGLE's Direct3D compiler
keeps a fetch below any test that does not read it, so every light waited out one fetch before the next was even asked
for. The test now reads both rows, and the 3D light pass costs 4.6 % less on WebGL and 2.8 % less on WebGPU on the GTX
1650; in Predator's 3D light by night it went from 1.151 to 1.117 ms (E-408). A lamp's shadow reach is also packed once
a light instead of taken as a square root at every pixel, and the landing in its map needs no length inside the reach
(E-409). The pictures are the same pixels.

**Two ideas that read well and lost.** Writing each light's body once instead of twice (the cones' copy and the others')
cut the shader by 30 %, and made it 4 to 12 % slower: the floor's small body paid a real branch per light where the old
one had a select. Asking for a lamp's fourth row with the first two won 7.5 % on WebGL when every light is a lamp with a
tile, and lost a little everywhere else; real scenes have 28 to 45 % of such lights. Both stayed out. The new
`gpuPassAbab` tool runs the light pass's GPU kernel A against B from two worktrees in about three minutes, with an A/A
inside 0.2 %, which is what made these calls cheap.

**One light path.** The light pass's loop over every light, kept beside the tiled one since tiles came in, never ran
outside a benchmark; it is gone, with the two uniforms only it read (CR-37).

**Passes that see the G-buffer.** A screen pass can read the frame's G-buffer now: `uGbufIds` (whose pixel each one is),
`uGbufFace` (the surface's normal and height) and `uGbufSize`, on WebGL and WebGPU, with helpers that hide WebGL's
upside-down targets. The guide shows an outline drawn where the entity changes (DX-GBUFSHADER). And `renderer: 'auto'`
picks WebGPU where the browser has it and every look has its WGSL, WebGL otherwise (DX-BACKENDAUTO).

**The GPU process was drowning in commands.** Chrome runs the game's GL calls on a process of its own, and it was
spending up to 9 ms of every frame decoding them. Two things fed it. Each decal tile was a picture of its own drawn by
Pixi's sprite batcher, which holds sixteen pictures at a time, so in a Predator night it bound about 730 of them, and
switched texture units as many times, every frame. The stamped tiles now live as layers of a few array textures, and one
instanced draw a texture puts the ones in view on screen (E-552). GL calls a frame went from 1746 to 330 in Predator's 3D
light by night, and Chrome's GPU process from 539 to 145 ms of CPU a second (-73 %); at crowd 2.5 by day from 625 calls
to 245 and 287 to 194 ms (-32 %). The same pixels, checked with a new still scene of seeded decals. Our sprite shader sync
gave each program's textures the first units, and set the same sampler over and over; it keeps each texture on the unit
it already holds and writes a sampler once (E-417, E-389). On WebGPU, Pixi sent each render call's uniforms to a second
buffer by a copy in a submit of its own; it writes them now, and the frame's submits went from 12.7 to 7 (E-464), the GPU
process 11 % lower.

**The self-shadow walks.** Its eight steps over the face map projected each point from scratch; a step's place is
affine in its distance, so it starts from the pixel's own place and adds a step. The self-shadow pass is 4 to 5 % cheaper
(E-424).

**And decals are sent in bunches.** Every decal tile that changed went up to the GPU in a call of its own, a thousand of 1 KB
a frame in the decal stress scene. With the tiles as layers of one texture, neighbouring layers now go up together: Pixi
went from 2.08 to 0.81 ms there (-61 %), Chrome's GPU process from 931 to 225 ms of CPU a second (-76 %), and the GL calls
from 7 208 to 71 a frame. The stamped tiles also stopped keeping a copy of their texels each (E-270).

**Each lamp pays for its own shadow map.** Every lamp's tile in the lamps' shadow map had the same size, whatever
the lamp's reach. Each has its own now, by its reach, at most what it was. The tiles hold 52 % fewer texels by night and
41 % fewer by day in Predator; drawing it costs 25 % less on the GTX 1650 by night and 53 % less on the HD 620 (a medium
laptop's integrated GPU), and by day between nothing and 14 % less. Small lamps' shadow edges are a little coarser
(E-551). The first sitting called it flat: its B side's worktree was never made, so B ran A's code, and the two
identical map sizes it printed went unexplained at first.

**A look in several passes.** A layer's shader can be a list now, `shader.passes`, where each pass draws into a target
the next one samples, at a resolution of its own. A blur that reads 289 texels a pixel becomes a pass of rows and a pass of
columns. The platformer's bloom went from 5.06 to 1.62 ms raw on the GTX 1650, and the raw figure is the floor: the GPU
slows its clock when it has less to do, and at the same clock the gain is 83 % (DX-LAYERPASSES).

**Passes that only change a colour become one.** A SCREEN layer whose look maps each pixel's colour to another (a grading, a
vignette) can say so, `pointwise`, and write one function from colour to colour. The renderer writes one fragment for a run
of them, so a chain of three reads and writes the screen once: 0.412 to 0.155 ms on the GTX 1650, Sun Street's two 0.529 to
0.273 (-28 % at an equal clock). The fused chain skips the rounding to 8 bits between passes, so its pixels move by at
most 2 of 255 (DX-POSTFUSE).

**Drawing only the part of a tile that has blood on it** does not pay. The decal tiles' empty cells were found by a small
WASM kernel and skipped; the HD 620's decal draws lost 0.3 to 0.7 ms of a 15 ms frame, about what its runs differ by, and
the GTX 1650's are 0.15 ms to begin with. Dropped, with its kernel (E-553).

**What today's re-measure of Chrome's GPU process says:** light3d's extra over plain is 0.35 ms a frame, where 2026-11-16
found 2.7; an instanced draw 33 us where 79; WebGPU costs it 40 % more than WebGL at crowd 2.5, through its submits.

**From the other session working on shadows today:**
- Pre-render's JavaScript visibility gather is gone: the WASM gather is the only one, and the gather's regions are laid
  out in every case (CR-38).
- The floor along a caster's base stays shaded under the sun: a covered texel of the sun's map now holds at least one
  height step. Box outlines under the sun went from 1.5 px to 0.64 px (N-192, part four).
- The two shadow-map programs that were linked on first use, the two 100 ms frames at a scene's start, now link ahead
  with the others. Time blocked on links over a day cycle went from 215 to 22 ms (E-411).
- A Predator gate over the three: neutral.

## Monday 23 November 2026: One Way to Draw Shadows, and Halos That Belong to Their Lamp

**Shadows have one way now.** WeedJS drew them two ways: a classic layer that stamped a darkening card for each caster
and each light over every light, and shadow maps that take out one light at a time and fall on whatever has height. With
`lighting.shadowsEnabled` the maps are the only way. The keys `sunShadows`, `lampShadows` and `adaptiveShadowBudget` are
gone, and so are the layer's target, its composite, its stamps, its sun cards and solids, and the light cookies that
lightened them. About 2 000 lines left the engine and its tests (E-531).

The same shadows cost the same both ways on a GTX 1650, and 22 to 30 % less with maps on the ASUS laptop's two GPUs. The
light bench, which already used maps, draws exactly the same pixels as before.

**Things the merge had to fix:**
- A lamp's map dropped casters at its budget all at once. Each lamp keeps its nearest casters, and the K-th nearest
  popped in and out as people walked. The stamp kernel now fades the ones near the cut by how near the first one left
  out is, so the zoom budget could come back without popping (N-413).
- In a map, a light at the floor's height casts nothing. Gunfire, fires, explosions and headlights in the demos were at
  height 0, so they got one, and `Flash` takes an `elevation` now.
- Each muzzle flash changed the lamps' atlas layout, so a 4096 px texture was made again every few frames. It now grows
  at once but changes only after a new layout has been asked for two seconds (N-416).
- Code that only the layer used went too: the entity batch's keyed sun pass and the pack's shadow terms (the keyed pack
  got 8 to 10 % faster), the light pass's old input and the cone light's cookie (N-414, N-415).

After all that, Predator by night costs the same as before on this PC, and by day it is neutral. The ASUS's Intel GPU
still draws fewer frames by night, partly because more lights cast now.

**A dark crowd.** With maps, a person between a lamp and the floor takes out all of that lamp's light, and a crowd around
a lamp leaves little of its pool; the layer's stamps were translucent. `lighting.lampShadowAlpha` says how much of a
lamp's light its shadows take out, as the sun's `shadowAlpha` does.

**Halos a sixth the size.** A light's halo without its own `glowRadius` drew the wide gradient on a quad 0.85 of the
light's radius, though past 0.16 of it the gradient is under 1/128: most of its fill drew nothing. Every halo now draws
the compact glow on the part that shows (about 0.14 of the radius), and looks the same. With `lightGlow: 'sorted'`,
Predator's 3D light by night spent 4.3 ms of GPU a frame in the unshaded pass and now 1.3 ms; the `'add'` layer went
from 0.24 to 0.03 ms (E-547).

**Halos belong to their lamp.** `lighting.lightGlow` is `'sorted'` by default now: each halo is drawn right after its
own sprite, so a house in front of a lamp covers its glow, and the night does not darken it. Sorted halos used to cover
the lit floor under them and read as flat discs; they now add their light as the old layer did, from a built-in frame of
their own (`_lightHalo`) that the sprite shaders add instead of blending (N-418). Against `'add'` it costs about 0.7 ms
of GPU a frame. Halos as decorations attached to their lamp drew the same pixels at the same cost, so `light.glow` stays
the way to give a light a halo (E-550).

**A copy that read nothing.** Pixi keeps a copy of each keyed sprite's texture and scale for the renders' columns. It
read its updates through two views the constructor emptied right after making them, so every value it held was NaN
(N-417). Fixed, it now keeps only the sprites whose frame can cast columns, which saved the renderer about 2 % by night
in Predator (E-549).

## Sunday 22 November 2026 (morning to afternoon): The Engine Says What It Drops, Shadows Come Back, and the Renderer Comes Apart

**The engine now says when it drops something.** Several of its rings and caps fill up silently, and a game that hit
one just lost work without being told. Now each loss is reported once, in both builds:
- the physics command ring fills;
- a logic worker falls a whole contact ring behind;
- Box2D reports more than its 10 000 contacts of one kind in a step;
- a frame fills `bullet.maxImpactsPerFrame`.

The stress scenes built to hit those caps hit them, and Predator stays quiet (DX-CONFIGCHECK).

**Shadows and light that were wrong on screen.**
- A thin wall beside a rock or another compound solid cast no shadow. The lamp's polygon near the solid was 512 rays
  0.7° apart, and a wall standing between two rays was on none of them. The merge now keeps the sweep's own polygon
  wherever no solid is, and takes rays only along the solid. The shadows come back, the merge runs 20 % faster, and
  the polygon has 57 % fewer vertices (N-300).
- The light pass drew thin dark diagonal lines across a lit floor, from each lamp past each shadow side. It now
  measures a point against the covering edge's segment rather than the edge's whole line (N-409).
- With pixel depth and GPU particles drawn among the entities, the entity batch is drawn in chunks, and WebGL restarts
  the instance index at every chunk. A sprite the painter drew later could then lose the depth test to the one before
  it. The painter's step now counts from the batch's first instance (N-189).
- The owner saw the light bench's bus cast half a shadow at one facing. Seen from behind, the bus's near wheels hide
  under its body, so the card the sun casts measured its contact on the far wheels and stood on the wrong side of the
  bus. The contact now takes in the low body too. Thirty of the repo's car sheets had frames like that. Against the
  exact shadow from the height maps, the cards' error drops 13 % over twelve facings, and no facing gets worse (N-410).

**Pixi stops sending what did not change.** Keyed sprites' G-buffer words went up to the GPU every frame. Now they go up
only when they change: Pixi is 15 % faster at 150 000 sprites and 25 % faster at 80 000 (E-455). Later the same day the
words stopped being worked out every frame at all. Each sprite's word now rides in the statics its slot already keeps,
and goes up only when the sprite changes. The pack with the words costs what the pack without them does, half what it
did, and Pixi runs 11 to 12 % faster in Predator's crowd by night, with map shadows and with light3d (E-455 step 3). The same idea on
pre-render's path lost, because comparing cost more than the upload saved, so it was dropped.

**One shader, one file.** The sprite shaders had copies:
- a blend fragment byte for byte the normal one;
- pose and additive variants that repeated their base but for three to five lines;
- the 14-line header of Pixi's uniform groups in eleven shader files and six programs written in JavaScript;
- the tiled-UV function in seven places.

The variants are now made from their base when the renderer loads it. A shader file includes a shared chunk with one
line, `// #include pixiGroups.wgsl`. Every shader comes out byte for byte the text it had (N-303 CR-7, CR-14, CR-15).

**pixiWorker.js comes apart.** At over 11 000 lines, the renderer worker was the file every rendering change touched,
so only one person or agent could work on it at a time. Whole subsystems moved into classes of their own under
`src/render/pixi/`, as pure moves:
- the assets;
- the scenery and the tilemap;
- the MESH layers and the custom layers;
- the glow layer;
- the 3D shadow maps;
- the light pass with its G-buffer.

The worker's `initialize` became thirteen named steps. The worker is down from 11 481 lines to 4 844. Every capture
is byte for byte what it was, on both backends, and the Predator sittings over each step read unchanged (N-256).

Two lessons from the move:
- Code that reaches a field by name (`this[key]`) or is handed the whole worker as an object is invisible to a
  rename by text. Both happened once, and the captures caught them.
- A method's end is the parser's to say, not the first `}` at its indent: a shader's text inside a template string
  has those too.

## Sunday 22 November 2026 (early morning) — A Sprite That Stops Flickering, and Glows That Stay Inside the Canvas

**A sprite could flicker between two looks forever.** Pre-render keeps a sprite's row from one frame to the next when
nothing about it changed, and it learned "nothing changed" by clearing each sprite's dirty mark after drawing it. Logic
runs beside it, so a change could land just after pre-render read the row and just before the clear: the mark was lost.
One of the two queue buffers then kept the old look while the other drew the new one, and the sprite alternated every
frame until something else touched it. Pre-render now takes the marks before it reads the rows, so a change that lands
during the frame is seen on the next one (N-408).

**On WebGPU, an additive glow let the page show through.** The two backends add light with the same colour but not the
same alpha, and the WebGPU canvas was set up to blend with the page behind it. Under a bright lamp the canvas went partly
transparent. It is opaque now, as the WebGL one is in effect, and the two backends' pictures of the light gallery agree
within 5/255 where they differed by 52 (N-155).

**Less garbage in every worker's frame.** Each worker's frame loop made a handful of short-lived numbers every frame,
mostly doubles passed to calls the compiler did not inline. Those now travel in typed arrays: the frame loop's own
allocations about halved in every worker. The light visibility kernels stopped taking doubles as arguments too, and
pre-render's allocation on the flashlight scene fell from 127 to 55 KB a second (N-158). A lesson for the tools: code
that runs once a frame needs over a minute to reach the optimizing compiler, so a heap sample taken after the usual
eight seconds blamed it for allocations the warm code does not make.

**Still less engine.** The code-reduction plan went on: about 780 more lines out of the engine (old body-creation API,
the physics host packing views it could pass as they are, deprecated names, test-only math), and on the way a config
bug: the renderer's frame cap was read by its own copy of the code, because the shared one looked for a name that never
matched.

Every batch went through the Predator gate and read as unchanged within its noise.

## Sunday 22 November 2026 (small hours) — Forty Thousand at Sixty, and a Lighter Engine

**Predator holds its whole crowd now.** The capacity test asks how big a crowd Predator takes at 60 frames a second with
every worker's slowest frames inside the budget. Six days ago the answer was 1.55 times the normal crowd, about 24 800
people, and the spatial worker (the one that finds each entity's neighbours) was the one that broke. Tonight every size
up to the scene's top, 2.5 times (40 000 civilians and soldiers), passes, with the slowest worker's worst frames at 13 ms
of the 16.7 available. A second spatial worker for big crowds took the neighbour search off the critical path (spatial
-34 %), and physics got cheaper twice: its idle threads stopped scanning every task, and the pose it publishes each
frame is walked without nested loops. The scene can hold more than it can ask for: its pools stop at 2.5 because its
ids are 16-bit.

**Box2D keeps its memory.** Reordering the awake bodies every 30 steps used to take new buffers before freeing the old
ones, and the heap kept the room of both: at the biggest crowd Box2D's memory was 92 % full. It now sorts inside the
step's own scratch space and copies back. The peak fell 38 MB, physics did not get slower.

**Less engine to carry.** The code-reduction plan the owner approved started: about 1 400 lines out of the engine, the
shipped WebAssembly 27 KB smaller (variants that lost their races moved to the tests), the deprecated names gone, and a
real bug found on the way: a scene with 65 precomputed queries crashed, because a buffer nobody read was sized for 64.
Every step ran the full test suites, and the Predator gate read the batches as unchanged within its noise.

**A loaded battle shoots again**, and the gate that starts from a save now measures the mixed battle, where the fighting
lasts: the ordinary battle finishes sooner now that soldiers find their targets faster.

## Saturday 21 November 2026 (before midnight) — Shadow Maps Read the Short Form, a Loaded Battle Shoots Again

**The shadow maps stopped re-sending every caster.** With shadow maps on, the renderer sent every caster's full
description to the GPU each frame, about 1.1 MB, because the programs that draw into the maps only understood the
full rows. The light's programs now read the short, keyed rows that the plain shadows already used: a caster's
position, frame and height each frame, and the rest from a table the GPU keeps (E-395). The sun's map, the lamps' map and
the renders' columns all draw from them, on WebGL and on WebGPU. In Predator's map mode pre-render got 35.7 % cheaper on
WebGL and 38.5 % on WebGPU, and the renderer 21 to 24 %. With the columns too, Predator with light3d drew 59.9 frames a
second instead of 54.4, pre-render −30.5 %, renderer −15.9 %. Captures before and after match pixel for pixel.

**A loaded battle shoots again.** A restored Predator looked calmer than the battle it was saved from, and the gate
that starts from a save was measuring a lighter world (N-329). A new tool plays a battle, saves it, and plays the save
beside the original, so the two can be compared moment by moment. It showed that after a load the soldiers still aimed
but never fired: each gun remembered its last shot by the page's own clock, and a new page's clock starts again at zero,
so every gun waited for a time that lay tens of seconds in the future. The save now keeps the game's clock
(`Time.simNowMs`) and a load goes on from it, and Predator's guns time their cooldown on that clock. After a load the
battle fires about 7 500 bullet impacts a second instead of 370, and the loaded fight follows the original. A small gap
is left: the reloaded physics world is a few percent cheaper per awake body, likely because Box2D rebuilds it in one go.

## Saturday 21 November 2026 (late night) — Saving in Half a Second, Measuring the Same Battle Twice

**Saving a crowd takes a blink.** A save of Predator's biggest crowd took 3.7 seconds, and most of it was the blood on
the ground: each decal tile was turned into a PNG through a canvas, one after another. A tile is now its raw pixels
squeezed by the browser's own compressor, sixteen at a time (N-314). Saving dropped from 3.7 to 0.6 s at crowd 2.5 and
from 2.7 to 0.3 s at crowd 1. Loading got 11–12 % faster and the file 18–24 % smaller. On the way it fixed something
nobody had noticed: the canvas premultiplied the alpha, so every semi-transparent stain lost a little each time it was
saved. Tiles now come back exactly as they were.

**The same battle on both sides.** Predator is a fight, and two runs of it are two different fights. Comparing two
builds, the workers moved 4 to 7 % between runs of identical code, so a 3 % change could not be called. The benchmark
now starts both sides from one saved moment of the battle (E-210). Two runs of identical code now differ by at most
1.6 % per worker, and four pairs are enough to call a 3 % change. Reading the results also showed that a restored world
sleeps more than the original: half as many bodies awake. That is a load bug to chase (N-329). Until then, physics
changes are measured in the mixed battle, which still fights after a load.

**Two bugs in loading and in the light.** A player's load hands the entities of a class pinned to another logic worker
over to that worker, with their saved data. That worker wrote the data after logic0 had already remapped the entity ids,
so the old ids came back. The load now waits on a barrier until that worker is done (N-327, test first). Self-shadow
near the screen's edge read pixels outside the screen, so shading slid as the camera moved. The face map now keeps an
empty border (N-272). The owner watched the films and the edges hold.

**Box2D's idle threads stopped scanning.** While waiting for work, each of Box2D's spare threads checked every task's
status, over and over, sweeping cache lines the other cores were using. Now they check one counter (E-493). In
Predator's battle physics got 7.1 % cheaper, and every other worker got cheaper too: logic −8.8 %, spatial −4.5 %. A
fourth Box2D thread still earns its core: with three, physics slows by 18.7 % (E-319).

**Found, not yet fixed.** With shadow maps on, the renderer re-sends every caster's full description every frame, about
1.1 MB, because the programs that draw into the maps only read full rows (E-395). Teaching them the compact form is the
next big GPU job. A trace of Chrome's GPU process showed where its time goes: commands, draws and uploads, not the small
calls once suspected (E-412, E-415, E-416).

## Saturday 21 November 2026 (night) — A Battle That Leaves Almost Nothing Behind

The ECS pass ended with two leftovers in Predator's shot: the bullet's own config object and the sound's numbers. Both
are gone, and so is most of what the logic worker still threw away.

**Bullets from presets.** A weapon's bullet is now defined once, with its look, its trail and its damage, and each shot
passes only its place, its velocity and its shooter (E-541). The call is small enough for V8 to inline even into a
function that has used up its inlining budget, which is exactly where the shot lives. In Predator's mixed battle the
shot went from 34 KB of garbage a frame to 5–8 KB.

**A sound without heap numbers.** Every sound played wrote its gain and pan into a shared object, and passed doubles to
calls V8 did not inline. Each of those doubles became a small heap object (E-542). `play` now writes its numbers into a
typed array and passes only integers along. The camera has a form of `worldToScreen` that works in place, and the pitch
draw writes into the array too. Because `play` is now small enough to inline, the shot stopped boxing the muzzle
position it passes to it, so the rest of the shot's garbage disappeared with it.

**The soldiers' own code.** What was left came from the demo: the soldier's states kept the target's distance in an
object field and passed it as a double. It travels in a typed array now, with the same comparisons (E-543).

**All together:** in Predator's mixed battle the logic worker went from 49 KB of garbage a frame to about 1 KB, after
starting the day at 440 KB. The Predator gate for the engine changes found no worker slower. Logic read 4.6 % cheaper,
but that is not claimed: one load key, the decal tiles dirtied by blood, varied too much between runs.

## Saturday 21 November 2026 (evening) — The ECS Way, Finished

Friday morning ended with a list of what still made an object on the ECS way. The owner approved the order, and the
work was split by file between three agents, each in its own worktree: the statics, the effects, and the saves. This
PC merged them, rebuilt the bundles and ran the final pass with every trace.

**Everything an instance could do, an index can do.** Sending a message, telling the page, asking whether two entities
touch, setting layers, attaching a decoration, playing an Adobe clip, setting a mesh's tint: each has a static by index
now, doing the same work as the method (E-537). Reading an Adobe clip's frame made an object per read; it makes none.
The instance tables are allocated by the first instance that needs them, so a scene written the ECS way allocates none
at all (E-540).

**A shot no longer makes garbage.** One Predator shot made about five config objects and ten range objects for its
sparks, muzzle sprites and flash. Effects are now defined once as presets, and an emit from a preset allocates nothing
(E-538). In Predator's mixed battle the logic worker went from 440 KB of garbage a frame to 49 KB. What is left is the
bullet's own config (E-541) and the sound's numbers (E-542), and those are next.

**A save is columns, not a million objects.** At Predator's biggest crowd a save held about 1.1 million objects; it
holds about two thousand typed arrays now, one table per entity type (E-539). Loading a game in the page went from 8.5 s
to 2.4 s at crowd 2.5, and from 4.7 to 2.0 s at crowd 1. That is about what starting the scene fresh costs, so the
restore itself costs almost nothing now. On the way it turned up a bug: the stored format wrote NaN as null, and every
NaN column came back as 0. Saving still takes about 3 s; most of that is the decals' PNG tiles, encoded one after
another.

**All together:** with Predator's whole logic on one worker, logic went from 29.0 to 20.2 ms a frame (-31.7 %), and no
worker got slower. No steady deopt was left in the new code. The particle count moved in that sitting too. It was
checked in a mixed battle where logic keeps up on both sides: the same particles and the same bodies. The fight had
simply run at another pace.

The same day Predator's street lamps went dark by day, switched at once like real ones. The engine now skips any light
at brightness 0: no light, no glow, no shadow tile.

## Saturday 21 November 2026 (afternoon) — A Crowd That Could Not See Itself

The ASUS session's counter for full grid cells had a question waiting on this PC: how many of Predator's entities
fall out of the neighbour lists, and what cap would fix it. Predator capped its cells of 128 px at 32 entities, with a
comment from its first commit, "this is very important!!".

**Every crowd overflowed, even the default one.** At crowd 1 about 2 900 entries a frame did not fit their cell. That
is against 17 600 bodies. At crowd 2.5 it was 7 600. Those entities were in nobody's neighbour list. Soldiers missed
the civilians standing next to them, and flocking missed the neighbours it was supposed to push away from.

**64 left none, and cost nothing.** In one sitting at crowd 2.5 the cap went from 32 to 48, 64, and 96 px cells:
- At 48, about 530 entries a frame still did not fit.
- 96 px cells at 32 left about 150.
- 64 left none, and spatial dropped 10.8 % and physics 24 %. Part of that drop is the fight itself: once the soldiers
  saw their neighbours they shot more, and 9.5 % fewer bodies were alive by the end of the window.

The comment was right that the number matters; it was wrong about which way. Predator now uses the engine's default
of 64, and its numbers from before this change are not comparable with later ones.

## Friday 20 November 2026 (afternoon) — A Second Laptop on the Bug Queue

The owner split the work between his two machines. This PC keeps the speed and GPU work. The ASUS laptop (an
i7-7500U with 2 cores and an Intel HD 620) got a session of its own that only fixes bugs, one branch per bug, each
with a test that fails before the fix. It worked from 03:10 to 06:40, and its branch was merged here in the afternoon:
13 bugs fixed, one probe, one idea rejected. No speed was sought.

**A frozen world now holds what is put in it.** At a time scale of 0 (a game's hitstop, an editor holding the world)
the physics host skipped the frame whole. A body spawned, teleported or jointed during the pause reached Box2D only
at the next step, so raycasts and overlap queries missed it (N-81). A paused frame now syncs the bodies, commands and
joints and answers the queries, without stepping.

**Entities were falling out of every neighbour list, silently.** At crowd 2.5, Predator had 335 to 340 grid cells
over their cap of 32. About 2 600 entities (6.8 %) were in no cell and in nobody's neighbour list, so they were missing
from flocking, boids and the lights under walls (N-325). Spatial now counts them (`CELL_OVERFLOW`, "CellOver" in the
stats panel), and the debug build says which knob to raise. The count costs nothing the kernel can see (2.15 to 2.25
ms a frame against 2.17 to 2.26). The right cap for Predator is still to be measured here.

**The bundle on npm carried the folder it was built in.** Webpack wrote atlasCache's bare `import.meta.url` as the
builder's own `file://` path, so every published bundle held `file:///d:/xampp/htdocs/...`. A worktree also built
different bytes, because webpack followed its node_modules junction into the module ids (N-251). The bundles now
hold no path, and a worktree builds the main folder's bundles byte for byte.

**Mipmaps lost** (E-204). In Predator they cut the GPU frame only when zoomed far out (11.43 to 10.60 ms, -7.2 %).
They were flat by day at the default zoom (+0.6 %) and at night (-0.9 %), and they blurred the pixel art: the crowd
read as brown dots. Predator keeps them off.

The rest:
- Keyboard stopped making a string on every key read (N-247).
- A scene that dies while booting now ends a bench run in 15 s, where it used to cost about 10 minutes of the queue
  (N-254).
- The results pruner no longer deletes the capacity history (N-255).
- Four demos that opened on empty space now open on their floor (N-166).
- Predator's camera no longer jumps thousands of pixels off the squad at start when the zoom is pinned (N-248).
- The emit kernel shuts its stale gates (N-220).
- Four measuring tools were fixed: audioStorm's scoreboard row can decide now, logic0 at 7.2 ms here and 9.4 on the
  ASUS (N-161), plus N-237, N-243 and N-246.

## Friday 20 November 2026 (morning) — A Whole Game With No Objects

The small hours ended with a list of what still made an object on the ECS way: a spawn returned one, an FSM handed
one to its states, and some setters existed only on the instance. The owner wanted the whole of Predator written that
way, every soldier, fire, house, tree and coin on the floor, and WeedJS usable either way, the developer's choice.

**The FSMs lost their owner.** A state's hooks now get the entity's index: `onEnter(i, from)`, `onExit(i, to)`,
`onUpdate(i, dt, timeInState)`. My first idea was to pass a null owner when a type ticks with `tickAll`; the owner
called it a patch, and he was right. Code that wants the instance asks `GameObject.get(i)`.

**The statics became the implementation.** Every entity method now lives in its component as a static by index
(`SpriteRenderer.setAlpha(i, a)`, `Collider.setRadius(i, r)`, `RigidBody.setLinearDamping(i, d)`), and the
instance's method calls the same core. That cost the object way 20 % on the first try, and the reason was not the
extra call: TurboFan inlines a function's callees up to a budget, and the wrapper layer spent it, so `set y` was left
out of the frame loop. With the instance calling the core directly and the rare work moved into functions of its own,
the setters are back at parity with main.

**spawnIndex was slower than spawn.** `Kind.spawnIndex(config)` spawns with no instance and returns the index. Its
first version spawned 1.2 to 1.9 million entities a second, against 2.5 million for the spawn that makes an
instance. A profile showed why: every spawn and every despawn walked the class's prototype chain to see whether its
hooks were methods. Resolving that once per entity type took spawnIndex to 2.6 million: as fast as a spawn reusing an
instance, and a third faster than one that builds it.

**The engine still made objects behind the game's back.** Once Predator itself made none, an instance count per
thread found the engine's own: a bullet hitting a type with no `onGotShot` of its own, a contact ending on a coin
with no `onCollisionExit`, a despawn asked by the page, and hot reload, which made an instance for each of the 42 000
entities on every logic worker only to find they had no fields. Each now checks first.

After 40 seconds of Predator, main holds 106 627 entity objects across the page and its two logic workers. This
version holds none. Its threads hold 32 MB of JavaScript heap instead of 50: the page went from 13.3 to 5.9 MB, the
logic worker from 16.5 to 6.1. A repeating deopt in main's logic worker is gone too. With the whole logic on one
worker, logic went from 7.8 to 7.1 ms a frame, but the spatial and physics workers dropped even more in the same
sitting. Either the machine drifted, or 106 000 fewer objects freed the cores V8's garbage collector borrows. In the
mixed battle the two versions stay within the fight's run-to-run spread.

Still on the list: index forms for the last instance-only APIs (messages, decorations, Adobe animations, meshes),
presets so a gunfight's particle configs stop being garbage, and saves written by columns (E-537 to E-540).

## Friday 20 November 2026 (small hours) — The Same Game, Written as Data

I want WeedJS to be written two ways, and the developer picks. One is objects: an entity is an instance, with a
`tick()` and methods. The other is ECS: a type ticks all its entities in one static `tickAll` loop, reading and writing
the components' columns by index, and its hooks are statics that take the index. The engine had both halves for ticks
and hooks. I wanted to know what the second way buys in a real game, so I rewrote Predator's soldiers and civilians in it.

First I profiled Predator's logic. It was not computing much; it was waiting on memory. Each entity's tick touched the
entity's object, then its sprite component's object, then its FSM's object, and each first touch was a cache miss.
Most of the tick dispatch's time was finding the method on the instance. Most of the person's own tick was reaching
`this.spriteRenderer`.

So the rewrite went in steps, each measured against the one before. First, the people tick as one `tickAll` per type,
and their FSMs run through `FSM.tickAll`. Then the FSM states work by index: neighbours read straight from the
neighbour rows, positions from the columns, a soldier's tuning from its class. Then damage and death became static,
with `onGotShot` as a static hook. Logic went from 6.5 to 5.0 ms a frame after the first step. Against the instance
version, all of it took logic from 11.4 to 8.2 ms on one logic worker: 28 % less for the same game. The engine gained
the two static calls the people needed (`RigidBody.setVelocity`, `SpriteRenderer.setAnimationSpeed`), and the guide a
section with both ways side by side. The rewrite also turned up two old bugs: the trash bins' sparks and the explosions
each used an engine object they had never imported.

The owner's idea was to mix soldiers and civilians from the start, so every soldier fights from the first frame and
the logic works hard. There, the two ways came out even: once everyone shoots, the time goes to work both styles share,
like finding targets, casting rays and spawning particles, and each run's battle goes differently. The ECS way pays
where the cost is being an object.

What still makes an instance on that path: a spawn returns one, an FSM hands one to its states, and a few setters have
no static form yet. Those are next.

## Thursday 19 November 2026 (night) — Lists Nobody Read

This morning a visualRange started to mean one thing: this entity's code reads its neighbours, so it gets a list from
the first frame. The other half of that promise was the demos. Many of them had set a visualRange years of commits ago,
for reasons long gone, on entities that never look at anyone: 20 000 water drops, 10 000 boxes, 10 000 bugs, a city's
trees. Each now paid for a list every frame.

So I went through every demo and stress scene. Where nobody reads the neighbours, the visualRange is gone. The others
still see exactly what they saw, because whether an entity shows up in someone's list depends on its own size, not on
its visualRange. In waterAndBoxes the spatial worker went from 2.6 to 0.4 ms a frame, and in orientedBox from 5.5 to
0.25 ms. The scenes that exist to load the spatial worker keep theirs. On the way, the scoreboard had let this through as
"load matches", because a count going from zero to thousands was never checked. Now it is.

The laptop then caught what the averages hid. In a scene of 9000 entities standing still, spatial took a quarter of a
millisecond on most frames and 8 to 16 ms on one frame in twenty. A list whose entity has not moved is kept, up to an
age cap of 15 frames. Every list was built on the same frame, before the game started, so every list hit the cap on
the same frame and was rebuilt there, forever. Now a list's first age depends on its block of ids, so each frame
rebuilds one block. Spreading by every fifteenth id instead also killed the spike but made the average frame 50 %
dearer: the lists rebuilt together then lay all over the world. In blocks they stay together, and the worst frame
went from 20–28 ms to 4–5 ms with the average unchanged.

## Thursday 19 November 2026 (evening) — A Pass That Drew People to Throw Them Away

With pixel depth on, every sprite layer is drawn twice: an opaque pass that writes each solid pixel's depth, then an edge
pass, blended, for the soft pixels around a sprite's outline. The edge pass took every instance again and rasterized the
whole quad, only to discard each pixel the opaque pass had already drawn. In the barrio that was 0.55 ms of the GPU frame
spent on 5000 people producing nothing.

**With a nearest atlas, most frames have no soft pixels at all.** The atlas already knows, frame by frame, whether any
texel has an alpha between 1 and 127. Sampled nearest and without mipmaps, a frame without such texels has pixels that are
either the opaque pass's or empty, as long as the sprite is drawn at full alpha. So the edge pass's vertex shader now sends
those instances off screen before a single pixel is rasterized. The barrio's edge pass went from 0.55 to 0.06–0.09 ms on
the GTX 1650. On the laptop's Intel HD 620, where pixels are the whole cost, it went from 2.4 to 0.8 ms and the frames
drawn rose 7 %. A sprite faded below full alpha still goes through, since its half-transparent texels can fall under the
opaque cut. A linear atlas gets nothing from this (filtering softens every edge), and neither does WebGPU yet, where one
vertex entry serves both passes. In Predator's light3d mode the people cost about 1.6 ms in their two passes, and a probe
with a one-pixel scissor said 95 % of it is filling pixels: that one needs the depth from the vertex, so the GPU can
reject hidden pixels before shading them.

## Thursday 19 November 2026 (afternoon) — Sending Only What Changed

Every sprite the renderer draws in a painter-sorted frame reads its statics (scale, anchor, tint, which frame of the
atlas) from a texture by its row. Whenever any of them changed, the whole texture went up again. In the barrio that is
every frame, because 5000 people step through their walk cycles: 480 KB a frame from the renderer to Chrome's GPU
process, to say that a few hundred people moved a foot.

**Pre-render now says which rows changed.** It already writes every row each frame; now it also compares each one with
what the renderer may hold. That is one of the two buffers pre-render alternates, depending on whether the renderer took
the last frame or skipped it, so a row is listed when it differs from either. A row whose frame alone changed goes as 8
bytes, the rest as 64, and the renderer writes them into its texture with the same scatter the keyed batches already used,
on WebGL and WebGPU. With the camera still, the barrio's uploads went from 873 to 414 KB a frame. On the laptop with the
Intel HD 620, Chrome's GPU process spends 74 % less time on that texture and the renderer 6 to 8.5 % less on its frame;
the frames drawn rose 2 %, inside what two identical runs differ by there (3.8 %). A panning
camera shifts the rows as people come and go, so there everything goes up as before: past a quarter of the rows, a list
costs what the texture does.

## Thursday 19 November 2026 (midday) — How Soft a Shadow Is, the Developer's Call

Every pixel of the light reads the sun's shadow map and each lamp's in five texels, its own and the four around it in a
cross, and averages them: that is what makes a shadow's edge soft. Reading one texel would save a tenth of a millisecond a
frame on the GTX 1650 and give hard edges on the map's steps. I put the two side by side to choose, and it is not mine to
choose: a pixel-art game wants the hard edge, a painted one the soft, and a game on a small GPU wants the tenth of a
millisecond. So it is a knob.

**`lighting.shadowSamples`, any count from 1 to 9.** Each count takes the most even layout it can of the 3 × 3 texels
around the point, the same on both sides of it: 1 the centre, 4 the cross's arms, 5 the cross, 8 the ring, 9 all of them.
The odd ones out are 2, 3, 6 and 7, which take a row or a diagonal more than the other way, so their edges soften more along
it; the guide says so instead of forbidding them. In Predator the light pass took 0.95, 1.03 and 1.10 ms in the afternoon
with 1, 5 and 9, in a GPU frame near 7 ms. The default stays 5, the cross it always read, in the same order.

**`lighting.lightCullingTileSize`.** The light sorts its lights into screen tiles and each pixel loops over its tile's
lights only (tiled light culling); the tiles were 16 px, fixed. A scene can now ask for its own size. In Predator at night 8, 16 and 32 px drew the
light alike, because its lamps are big next to any of them; 8 px only made the tiles' texture more than three times bigger. A scene of many
small lights may want smaller tiles, and now it can have them.

## Thursday 19 November 2026 (before dawn) — A Game That Survives Its GPU, and Lighter Physics and Logic

A driver that resets, a laptop that switches GPUs, a phone that sends the tab away: the page loses its GPU. Until tonight
a WeedJS game ended there. On WebGL the browser gave the context back and Pixi rebuilt its own pieces, so the floor came
back and every sprite, light and static stayed gone; on WebGPU the last frame froze. Both under a red error.

**Back from a save.** The simulation never lived on the GPU, so the game does not have to die with it. The renderer now
tells the page, the engine saves the running world in memory the way a hot reload does (every entity at its own index, the
plain fields of their instances, joints, water, decals, what the scene keeps itself) and loads the same scene again from
that save. On WebGPU at once, on WebGL when the browser hands the context back. A probe loses the GPU on purpose and
watches the game come back on both backends. The first restarts took 8 to 14 seconds for Predator's 17 500 entities;
the decals were being encoded as PNG for a save that never leaves memory, and the save made a round trip through the file
format it never needed. Without both, Predator is back in 3.6 seconds, most of it the ordinary load.

**The second contact point.** Predator's people are circles, and a circle touches with one point. Box2D's wide solver
works on four or eight contacts at once and still computed a second point for every one of them, with zero masses, in
every stage. It now skips that point when no contact in the group has one. Nothing changes in the results, bit for bit;
Box2D's step is 8 % cheaper in the crowd harness and Predator's physics, the worker that limits its crowd, is 6 % lighter
at its biggest crowd. The change had waited since Saturday on a branch built in a cloud machine.

**Physics, three smaller ones.** Box2D now writes each moved body's slot as its finalize finishes the body, instead of a
serial walk after the step; publishPose copies a block of rotations only when Box2D stamped it, so Predator's people,
who never turn, stop rewriting the lines pre-render and Pixi just read; and the tree's moved flags are worked out by the
refit from the children instead of an atomic per ancestor. Each won where it could be measured alone (the export 0.35 to
0.08 ms a step, a publish up to 38 % cheaper), and together in Predator physics read 3 % lower and pre-render 9 % lower,
with no scene worse.

**A third slower at a quarter million.** The ASUS found why logic grew a third slower at 250 000 entities: since entities
can have parents, every position write read the parent column, a megabyte that fell out of the cache, for entities with no
parent too. It is read now only while some entity has a parent, and the write is back within 8 % of what it cost before.

**Hooks without instances.** Every entity hook (a collision, a shot, a message, a spawn, the screen) can now be a static
function of the class that gets the entity's index, and one table in the engine drives how each is called, its types and
the guide. A type that only uses those never needs an object per entity, and the dispatch no longer makes instances it
did not need: Predator's logic step is 12 % lighter at its biggest crowd.

**Also.** A tickAll type with a tickInterval now gets a share of its entities each frame, as a tick() type does. A body
asleep that a command teleports stays marked asleep, so a push given in the same frame wakes it instead of being lost.

## Thursday 19 November 2026 (small hours) — A Start Without the Stumble

The bundle's load waterfall, the start a player gets, showed one thing the source builds had hidden under their slower
loads: the first physics step after the start took about 200 ms. Physics made the scene's bodies in it, 18 000 of them in
Predator by night, drained the 52 000 commands their spawns had queued, then stepped with every contact new. A dozen frames
lost as the game begins, every time.

**Ready before the start.** The owner's rule for this plan is that a game starts with everything ready, so the bodies are
now made before it: once the world is spawned, the scene asks physics to make them and waits. That moved about 140 ms into
the load, so two more changes followed to pay for it. Most of those commands were each spawned body's two position commands,
sent by its x and y setters and applied to a body physics had just made from those same values; a body made in a sync no
longer takes the commands its own spawn queued before it, and a setter inside a spawn no longer sends one. And physics
now makes the bodies while logic is still spawning the world, beside it on another core, instead of after it: what is left
for it to do once the spawns are in takes 4 ms. The last of it was Box2D meeting every pair at once in its first step; a step of no time, which finds
the pairs and contacts without solving anything, now runs in the prime too. The first physics step after the start takes
18 ms where it took 200: as long as any other.

**The developer's reload.** A source build fetches each worker's modules one by one, and the physics worker loaded its
sixteen scripts in a row, a second in the barrio; its entry now fetches them all at once and runs them in order. The
renderer used to upload the atlas only once its init came; the page now hands it the pictures as soon as the atlas is in.
The debug overlay, which every worker of a source build evaluated through the engine's index, loads when a game shows it.
Predator by night now reaches its first frame from source in about 1.6 s on a warm reload.

**And physics, again.** Box2D can put its awake bodies back in id order so its step reads memory in order; it cost one
step 6.5 ms, which made it lose on the frame's tail. Spread over the next few steps and run on Box2D's own threads, it now
costs 1.3 ms and then 0.5 ms a step, and it is on by default: Predator's physics step 12 % cheaper at its biggest crowd,
its tail lower too.

**The whole plan, measured once.** Against the engine from before it, timed from the moment the page asks for the
scene: Predator by night starts in 913 ms from the bundle on a warm visit, where it took 3.1 s (-71 %), and in 1.6 s from
source (3.5 s); the barrio in 1.9 s from the bundle (3.5 s). A cold visit gains 9 to 43 %. bunnyMark, with almost nothing
to load, starts as it did.

**Also.** A scene can list its own files (a level, a map, a binary table) beside its images and sounds, and get them
before preload() runs; the barrio fetches its floor and its scene file that way. The atlas cache names a bundle's code by
the hash of the sources it was built from. One idea was dropped on paper: starting the atlas worker when the engine is
imported, which would start it about ten milliseconds earlier, since a page's modules all load before any of them runs.

## Wednesday 18 November 2026 (late night) — Spatial's Long Frames, Spread Out

The start-up work left two scenes breaking on the same thing: spatial's tail. Predator's capacity was not set by
spatial's average frame but by its periodic long ones, and a capacity is judged on the 99th percentile of every
worker's frame. Two days earlier the frame-by-frame samples had shown why: logic's staggered updates give each class
of entity only a few phases inside spatial's refresh period, so a whole class asked for its neighbour lists on the same
few frames of every period. Predator's civilians refreshed on 4 frames of 16; by night at crowd 2.5 spatial ran 3 ms on
some frames and 28 to 46 ms on others.

**Spreading the refresh.** Each class's slots now take their turn by blocks of entity ids, one block per tick of the
period, so every frame refreshes a slice of the class and every list still arrives two frames before its tick. A second
cycle hid under the first: lists kept by reuse (an entity that did not move) all reached the reuse cap together and were
rebuilt together, every 31 frames, whatever the spread did. Those lists now wait for their own refresh frame. In
Predator at crowd 2.5 spatial's 99th percentile went from 16.1 to 8.7 ms and its long frames from 5 to 14 a window to
none; the scene holds crowd 2.4 (38 400 civilians and soldiers) where it held 1.6 (25 600), and physics is now what
breaks first. It is the default.

**Starting spatial when logic is done** was the other idea: let the neighbour search run in the part of the frame logic
leaves free. In Predator it cut spatial's own work 17 %, and with the spread its 99th percentile reached 6.9 ms. In Boids,
whose logic frame is long, it did the opposite: 70 000 boids instead of 91 000. So it is a setting, off by default, and the
guide says when to try it.

**Smaller things the night turned up.** The barrio's page took 205 ms to send its ten workers their init, because each
message carried its own copy of the flowfields; they now live in shared memory once, and it takes 53 ms. The physics
worker spends most of a second of a source start loading its scripts one by one, but it now ends together with the atlas
and the workers' own scripts: in a source build every worker evaluates the page's whole engine graph through the scene
module, about a megabyte more each, and that is the floor to lower next. Two "regressions" the laptop's scoreboard had
reported were the instruments: the scoreboard counted a worker's waits as work, and an audio kernel's bench timed its
workers' start-up when a slower disk outlasted its fixed 300 ms wait. Both tools are fixed.

## Wednesday 18 November 2026 (night) — Scenes That Start Sooner, and Room for a Million

The owner asked a plain question of the backlog: of everything left, what would help most, what is short and worth it,
and what would you do today. Then he said to do it all, in that order: the short ones first, then the scene start-up
plan, then the big items. Most of it ran in parallel: agents on separate files and worktrees, one measurement at a time
on the machine, and the second laptop running a bisect on its own.

**The short ones were mostly about pixels nobody saw.** Water & Boxes drew each drop with the light gradient, whose
visible falloff is only the inner 16 % of its radius: at its scale, 4 000 drops filled a 2 000 px square each of
near-transparent texels, 7.8 ms of GPU a frame for the water. The compact glow is the same curve over its whole texture;
the drops drawn with it cost 1.3 ms, at a clock the GPU now idles down to. The platformer's bloom ran a "separable" blur
that was nested, 289 texture reads a pixel; read in pairs through the texture's linear filter it is the same blur in 81
(11.3 to 5.2 ms). Pixi read the whole render queue three times a frame to pull the light glows out; one pass does it, and
the keyed-pack scene's renderer got 8.5 % cheaper. One idea lost, as its Box2D cousin had: loading the next entity's
neighbour row early, the way a prefetch would, made spatial's publish 4 to 8 % slower, because a WebAssembly load is not
a prefetch and holds its place in the core until its data arrives.

**A regression since the last release, found by the laptop.** The ASUS's scoreboard said a texture-upload stress scene
cost its renderer twice what v0.14.0 did; the main PC agreed (11 to 41 ms). The laptop bisected 1 774 commits in eleven
steps to one: E-504, which made a worldRect layer cache its picture in a target by default. The same GL calls ran either
way; the CPU was waiting inside the upload. A probe narrowed it: painting a picture into the target in the frame it was
uploaded left every later upload of it slow, for good, even after the cache was given up. Now a frame with an upload
draws the layer directly and paints the next time, and a picture written every frame gives the cache up: 12.7 ms again,
and the barrio keeps its cached floor.

**Then the start-up.** First a tool, because nobody knew where the seconds went: every phase of a scene's start marked on
the page and in every worker on one clock, and a runner that prints the waterfall. Predator by night took 3.3 s to its
first frame from source, and the waterfall said why: the page packed the atlas (1.4 s, its maps page alone 0.6 s),
parsed a 15.7 MB tilemap (1.7 s) and read every decal texture back, all on the main thread, while the workers sat idle
for two seconds waiting for their init. So the workers now start at once with a boot message, engine.wasm compiled once
on the page and shared; Pixi opens its GPU device and links its programs under the asset load; the programs a pass used to
make on its first draw are made at init (the renderer's hitch after the start, 109 to 36 ms); the atlas is packed in a
worker and cached by a hash of its inputs, the tilemap parsed in another; Box2D stopped zeroing a block of memory that was
already zero (440 ms). Predator by night now starts in about 2 s from source on a warm visit, and in about 1.15 s from the
bundle, whose new file mode, with the workers and wasm as cacheable files, takes 39 % off a cold visit.

**And the ceilings.** bunnyMark already held the engine's 500 000 entities at 60 fps, so the cap, not the speed, was its
limit. Only one field was narrower than a million: the spatial worker's pair stamp, 19 bits. With 20, the engine takes
1 048 575 entities, and bunnyMark holds 570 000; past that the GPU gives out first. Scenes with physics stopped at 65 535,
because Box2D kept a static table of that size; sized from the scene now, Boids holds 85 000 boids where it was capped at
65 000. The batch's Predator gate and both LiquidFun gates read neutral.

**What is left.** Both of those scenes now break first on the same thing: spatial's tail, its periodic long frames, which
is the next work (a second spatial worker that runs when logic is done, and a spread of its refresh that keeps the mean).
Box2D can put its awake bodies back in id order every few steps, 4 % off a step in the crowd harness, but at a 6.5 ms cost
in one step; Predator is reading it now. The start-up still waits about a second for Box2D's own worker in a source build,
and keeping the workers alive across scene changes waits for the owner to say what a game may count on.

## Wednesday 18 November 2026 (evening) — A Silhouette's Shadow, Right at Any Hour

The owner was turning the sun in the light bench and the cars' shadows were wrong in two ways. At 13:30 the pickup's
shadow was "totalmente desfasada": squeezed under the car, on the sun's side. And as the sun's direction changed, the
shadows shook. With the cars casting their height map everything was fine. The fault was in the silhouette, the cheap way
a sprite casts with the sun: one quad, the picture of the object as the sun sees it, laid along the sun's ray.

**The first suspect was the art, and it was innocent.** The cars' sheets keep, for each frame, the heading it was drawn
at, as a tool measured them, and those headings are uneven: frame 06 at 54°, where 48 frames a turn would put it at 45°.
The owner did not believe it: a pack rendered from 3D models turns in even steps. So it was measured again, three ways
that share nothing. The width of each silhouette, which the car's height cannot change in this projection, fits the kept
headings to 2.3 px and even turns to 4.6. The long straight edges of each frame's outline give headings within 1 to 3° of
the kept ones (frame 06: 53.8°). And the eye: frames 00 and 01 are almost the same picture. The pack's turn eases in and
out. The experiment he asked for, the same scene with the frames taken as even 7.5° turns, made the shadows worse, not
better: 1614 px apart from the height map's shadow against 1366, and the shadow's centre 17 px off against 1.4.

**The bug was in the card.** A sprite that casts its silhouette is a card standing on the floor: each row of the picture
above its foot is taken as that much height, and each point lands where the sun's ray through it meets the floor. For a
person or a tree, drawn standing, that is right. A car is a render seen from the camera's pitch: a row up the picture is
partly height and partly floor farther from the viewer. Taking it all for height is right for exactly one sun, one as
high as the camera looks down: 44° in the bench, which is why 16:00 always looked fine. Higher, and the far half of the
car lands at a fraction of its distance: at 13:30, at 40 % of it. At 10:00, with the sun at 78°, the whole picture
collapsed onto the card's foot, which stands on the car's side nearest the sun: a dark wedge on the wrong side. That wedge
was already in the backlog (N-297), blamed that morning on the cars' height map. It was the card all along. Lower than
the camera, the shadow ran long: 85 px too long with the sun at 20°.

**The card leans back.** When the atlas is made, each frame of a render now gets one more number, measured from its
height map: how many px of height one row of its picture rises, along its top edge. The shader splits each row by it:
that share is height, the rest is depth on the floor. The card is no longer a wall but a plane leaning away from the sun,
from the contact nearest it to the object's far top edge, which now lands where it should at any hour. Against the exact
shadow worked out from each frame's height map, every frame of two cars: the far edge was 25 px off with the sun at 67°
and is 2 now; 38 px off at 30°, 2 now. The number rides in the fraction of a float the texture table already had (a
render's contact is always a pixel's centre, so its fraction was free): no new buffer, no wider table.

**And it stops turning with the sun.** That was the shaking. The card shows the frame nearest the sun's view, which on
these sheets can be 6° to a side, and it always faced the sun: so the whole shadow turned with the sun, then jumped back
when the next frame took over. Pre-render now tells the shader how far the frame's own view is from the sun's (a code in
the fraction of the row's frame id), and the card stands the way its frame was drawn: the picture's floor stays where
the car is, and only its heights fall along the sun's ray. With the sun at 45°, where the old card was at its best, a
2.5° step of the sun moved 779 px of shadow, with jumps of 1676; now 398, with 583. The height map's shadow moves 297.

**A new tool, and a reference that lied a little.** `lightBenchSunTurn.mjs` loads the bench once and turns the sun in
place, a capture a step: the silhouette, old and new, against the height map's shadow. Its first numbers said the new
card was still far from the reference, and part of that was the reference: the height map's solid is built of 8 px
columns drawn wider than their cell, so its shadow is some 5 px larger all round than the object. Rebuilt with 2 px
columns, the reference moved towards the card (1510 px apart became 1366, from 2890 before the fix), and what stayed is
real.

**What a card cannot do.** It is one plane, and a car's cabin stands over its body. Some columns of the far edge land a
few px long or short. The floor under a diagonal car is pressed towards the sun by the share of height: 9 % of its depth
with the sun at 64°, where the wall pressed it by half. And that share changes from a side view to an end view, which is
the small jump left at a new frame. The exact shadow is still the height map's. A closer card exists on paper: the
picture laid flat and read twice in the fragment, the object taken as a box of one height, so the floor is exact and the
same at every frame. Not built.

Both backends draw the same picture, to the pixel. Nothing else in the bench moved: the trees, the person, the barn and
the props cast as they did.

## Wednesday 18 November 2026 (night to afternoon) — One Light for Every Camera

It started with a question from the owner: now that the engine has normal maps, height maps and a G-buffer, what does
"self lit" still do? The answer was a second light system. A flat camera (`camera.pitch` 90 or 0: the top-down demos,
the flashlights, the landing scene) lit with raycasted lighting, a pass of its own from the spatial worker to three pairs
of shaders, where normal maps, height maps, `unshaded` and the shadow maps did nothing, and a lamp could cast walls and
nothing else. To light a wall's own pixels it painted a "self-lit" fill and invented a sphere normal for it. About 5 000
lines, and 3 500 of tests, that no other camera used. The plan, DX-ONELIGHT, was written on Tuesday; it was built the
next night, in the owner's order: the code first, the measuring after.

**Walls are something the developer asks for, not something a camera angle implies.** `lighting.walls: true`, whatever
the pitch. Pre-render still sweeps each lamp's visibility polygon on the CPU, as it did, and publishes one row a lamp:
the polygon and, for each edge, which wall made it and how much light that wall lets through. The one light pass reads
the row inside its loop over the lamps: it finds the edge in the pixel's direction and tests which side the pixel is on.
Inside, full light. Outside, a pixel of the wall that stopped the light is lit by the rule the shadow maps already had
(a pixel skips its own entity), which replaced the self-lit fill and its made-up normal; anything else gets what the
wall lets through. So a flat view now has what an oblique one has: normal and height maps, `unshaded`, the sun's and the
lamps' shadow maps, particle lights, the dither. The surprise went the other way too: the sweep works on any floor
scale, so oblique cameras got walls.

**Two things the engine decided by itself are options now.** How much a sprite's own normals show is
`lighting.normalShading`, for the sun and the lamps apart; the automatic strength nobody chose is gone. The owner's eye
on the first pictures: at full strength the sun's normals darken everything too much, a fifth of the view losing 43 % of
its light, because every upright face that does not look at the sun loses up to 60 % on a picture that already carries
its painted light. What he wanted was not less of it but a different shape: almost nothing shaded, and that little,
dark. So the shading has a `subtract` (0.5 comes off before anything shows) and a `strength` that goes past 1 (what is
left darkens faster): `min(max(shading - subtract, 0) * strength, shading)`. He named the knob: `wrap` was rejected,
`subtract` says what it does. And the shadow modes say what they are: `'layer'` and `'sorted'`, where both said
`'sprite'`.

**The pictures showed two faults before he accepted it.** A rim of bright pixels round the houses: the light pass runs
at a quarter of the resolution, and a light tile that straddles a wall's outline lit the floor beside it. "Ante la duda,
que queden oscuros": the walls' edges now use the entities' depth per pixel, as the sprites' edges did. And the cars'
bonnets went dark under a sun behind them, which was the art's maps and not the light: the tool that fits a body to each
car's silhouette had put the windscreen over the bonnet and sloped half of every bonnet. It now measures the cabin on
the side view's glass and holds the nose to 3 px. 27 sheets were redone; a hatchback's bonnet went from 88 to 183 of 183.

**Then the old pass was deleted.** It had stayed behind a debug knob to compare against. The owner accepted the pictures
and the numbers and asked for the lines to go: Pixi's fans, self-lit fills and wedges with nine shader files,
pre-render's published polygons and self-lit queue, their config keys. `src/` is 2 783 lines shorter for the deletion
and 1 529 shorter for the whole branch, which added a feature. What proved that nothing moved: a real pre-render worker
before and after, 1 856 of 1 856 rows bit for bit over eight configurations, and the still scenes 0 px apart on both
backends. The timing: 360 moving lamps, pre-render 2.934 to 2.938 ms; Predator's gate at two and a half times its
crowd, no regression; the bundle against the source with 720 moving lamps, 5.501 to 5.518 ms. The shaders run on the
four GPUs here.

**What is left.** A wall's shadow keeps a third of the lamp, as the old pass had it: the owner kept it. A wall with no
sprite of its own reads dark inside its outline, where the old pass drew a lit block. Near a compound solid a lamp's row
can miss a wall seen only between two rays (N-300), and the bright rim still shows in flat views, which have no depth
per pixel (N-299). The sweep stays on the CPU and the lamps' shadow maps stay an option of their own: the owner asked
whether he had to choose between them, and he did not.

## Tuesday 17 November 2026 — Instruments That See What the Machine Actually Does

Chrome's profiler says which function took the time. It does not say why: whether the CPU waited on memory, whether
TurboFan boxed a number, whether a thread was really running or asleep in `Atomics.wait`, whether the GPU was painting or
idle. Between 13 and 16 November the engine got a set of instruments for the "why". This is what each one shows, and the
first thing it found.

**The CPU, instruction by instruction.**

- **d8, V8's own shell (debug build).** It is the only V8 here that prints the machine code TurboFan writes: Chrome's
  release builds have no disassembler. A small kit bundles an engine kernel for d8 with esbuild, and the hot loop can be
  read instruction by instruction.
  - The first lesson was about the tool: in Chrome's V8 a megamorphic `this.x` is a short inline check of a map cache,
    while Node 22's older V8 calls a stub. Chrome's code is read in d8, not in Node.
  - Then the findings: rebuildOwnedRows re-checked every array's map at every entity (−10 to −16 % once hoisted). Pixi's
    glow split ran three passes where one would do (−64 to −71 %). And V8 inlines a setter that receives a heap number up
    to 75 bytes, whatever its optimized code already holds, which is what keeps `set x` fast.
- **Hardware counters per JS and wasm function.** AMD's profiler cannot see JIT code at all: it drops every sample
  outside a loaded module, so Chrome's JS and wasm were invisible. Windows' own recorder (WPR) keeps every sample with its
  instruction address. Mapped to V8's code log, each sample lands on a function. Two scheduled tasks the owner installed
  once start and stop it without a prompt.
  - One capture per counter: instructions, cache accesses, or cache refills.
  - First reading, Predator: one function of the demo's AI took 9.6 % of all of Chrome's instructions, and the keyed sprite
    pack refilled the cache five times per instruction.
  - Later, with a Box2D build that keeps its names: b2ExecuteBlock takes 10.9 % of the refills and b2CollideTask 8 %, in
    proportion to their time, while spatial's gather takes 12.6 %.
- **Who really runs, and where.** The same recorder logs every context switch, which gives each thread's real time on a
  core. Chrome's profile counts a thread asleep in `Atomics.wait` as busy; this does not.
  - Box2D's pool threads take about 2.25 cores in Predator: they spin waiting for work.
  - Threads hop between the CPU's two core complexes 24 to 50 times a second.
  - Chrome's GPU process wakes 8 times a frame.
- **Deopts and garbage, as they happen in Chrome.** A V8 log summary separates steady deopt loops from warm-up, and a heap
  sampler names the allocation sites in each worker.
  - Two loops ran forever: spatial's publish, 391 deopts a run, and a Box2D pose read, 287. Both now 0.
  - The direction picks made 365 KB/s of garbage in logic, now 24.
- **AddressSanitizer on the wasm kernels.** Every export of the C kernels runs under ASan, with each array in its own
  allocation of exactly the size the call uses: 892 cases, no finding.
- **Cache lines shared between cores.** A false-sharing audit builds the scene's real shared buffers in Node and ranks the
  cache lines that two workers write. These are estimates, not measurements, and they gave twelve hypotheses.

**The GPU, draw by draw.**

- **A timer around every draw** (`glFrameRecorder --gpu-draws`). WebGL's timer queries wrap each draw, clear and blit,
  labelled by pass, program and bound textures, and each recording logs the GPU's clock.
  - Its first finding was against an earlier tool: timing whole passes had counted the GPU waiting for the CPU, and three
    hypotheses built on that idle time were dropped.
  - `--probe-scissor` runs chosen draws under a one-pixel scissor. What survives is vertex work; what disappears was
    painting pixels. That is how bunnyMark's cost showed itself as 87 % fill, which led to drawing solid pixels first and
    half a million bunnies. The flashlights' glows went from 4.83 ms to 0.007 under the scissor: all fill.
  - It also counts redundant calls by program: 94 of the 130 useless sampler uniforms of a frame came from one place, the
    volumes drawn into the lamps' map once per lamp tile.
- **The same on WebGPU** (`webgpuFrameRecorder`). Predator at night costs the GPU the same on both backends (5.9 against
  6.0 ms), but WebGPU submitted 17 times a frame.
- **What the GPU itself reports** (Nsight Systems). It shows how busy the graphics engine is, how often its units issue an
  instruction, and how much memory traffic there is. With the 3D lights, the GPU was 78 % busy, mostly waiting on its own
  texture fetches. After the light tiles, 33 %.
- **The shader as the GPU gets it.** On Windows, Chrome turns WebGL's GLSL into HLSL (ANGLE) and compiles it with
  Direct3D's compiler. Dumping that HLSL and compiling it the same way gives the real cost: the 3D light pass was
  1 131 instruction slots, 24 temporaries, 31 texture samples, 45 divisions, and 699 ms to link.
- **Chrome's GPU process** (`gpuProcessTrace`). It times the process that runs the GL commands: 2.6 ms a frame on its main
  thread, 79 µs per draw with the 3D lights.

**The frame and the scene.**

- **Every worker's tail.** Every frame's time per worker, not only the mean: p50, p95, p99, the longest frame, and the
  frames over 16 ms. The per-frame series showed spatial's hitches coming every 32 frames, an autocorrelation of 0.68 at
  lag 32.
- **The critical path:** which worker finished last in each frame.
- **Capacity:** how many entities a scene holds at 60 fps with every worker's p99 in budget.
- **Replay:** a worker's recorded inputs, replayed in Node or d8.
- **Several arms in one sitting:** one baseline and several variants per round, in rotated order.
- **The first frames:** a probe that times every shader link the Pixi worker waits for.

**What did not work, so nobody tries again.** AMD uProf cannot see V8's JIT or wasm code. RenderDoc and Nsight Graphics
cannot capture Chrome's GPU process: hooking it turns Chrome's GPU off. And WPR's counters lie when a capture keeps too
many samples: one capture mixed two threads' functions, and two runs of the same scene differed sixteenfold. Count
fewer samples, and compare by function name.

## Monday 16 – Tuesday 17 November 2026 (night) — How Many Can It Hold?

By Monday evening the owner asked for an outside look at how we work, as if an engineer had joined that morning. The
answer was uncomfortable. We judged every change by one worker's mean time in one scene, needed 3 % to keep it, and
spent ten to fifteen minutes of a single laptop on each sitting, so a 2 % idea cost as much to measure as a 40 % one.
The big wins of the last days had not come from that: they came from design changes, the light tiles, early depth,
indexed meshes. And the rule had just rejected a change that halved the hitches, because it raised the mean. The owner
said yes to all of it: a capacity metric, the frame's critical path first, a front for the long pole (physics) and one
for the tails, a replay to measure fast, and a triage of the register.

**Which worker sets the pace.** The frame clock already stamped every worker's start and end in every frame, so a small
tool reads them and says who finished last (E-223). In Predator with 38 000 people at night, physics gates 80 % of the
frames, by a median of 4.9 ms over the next worker, and stays within budget (p95 15.6 ms). Spatial gates only 18 %, but
it causes 53 of the 64 frames that go over 16.7 ms. Physics sets how many entities fit; spatial sets how smooth it looks.

**Capacity, the number that answers "is it better".** `runCapacity` grows a scene's load knob until something breaks,
bisects to the edge and re-runs it. A load passes when the page presents 59 frames a second, the renderer draws them, and
every worker's p99 stays under 16.7 ms. The first baseline: Predator holds about 25 000 to 27 000 civilians and soldiers
(it breaks first on spatial's tail, then on physics), keyedPack 265 000 sprites, bunnyMark 499 999 bunnies, and boids
65 000. The last two did not break at all: they hit walls. bunnyMark hit the engine's 500 000 entities, and boids hit a
physics scene's 65 535, a check that counts every entity instead of every body. One lesson about the metric itself: the
same search moved 10 % between two sittings an hour apart, so a verdict needs several searches a side.

**A replay instead of a scene.** The spatial worker's inputs are now recorded from a live Predator: each frame, only
the columns that changed. They are replayed into the real worker in Node or in d8, with no browser and no other worker
running. The Node and d8 replays publish identical neighbour rows on all 600 frames, and a four-pair comparison takes
four minutes instead of fifteen plus the queue.

**The hitch that did not want to go.** Spatial's tail is periodic: it swings from 3 to 46 ms in a 32-frame cycle,
because the typed neighbour refresh put a quarter of the civilians' lists in each of four consecutive frames and none in
the next twelve. Spreading the refresh over every frame of the period halved the slow frames, from 78 to 37 a run, but
raised spatial's mean by 12.6 %. Refreshing in two bursts sat exactly halfway. The replay said why the mean rose, and it
was not what we thought. On identical inputs the spread costs spatial nothing (+1.3 % in Node, −2.2 % in d8, inside the
noise). The extra time in the scene comes from running beside logic and physics all the time instead of in bursts:
cores shared with another thread, cache lines crossing between cores, or a lower clock. The capacity check did not move
either, so the spread stays on its branch with the next experiments written down.

**The first frame.** Pixi linked each shader program the first time it drew with it, and waited. Predator at night
blocked 2.1 s in its first frames, 1.3 s of it for the light pass alone. Now the Pixi worker links every program it made
during start-up at once, on the driver's threads (`KHR_parallel_shader_compile`), and reports ready when they are done.
Blocked time fell to 0.54 s, and the first drawn frame went from 1.3 s to 70 ms. The programs a pass makes on its first
draw are the next 620 ms.

**On the physics front,** E-298's idle spin became a knob, built and still to be measured. Sorting the bodies by place
(Morton order) made Box2D's step 5.8 % faster in the crowd harness, 15 % right after the sort, fading as the crowd mixes.
That points at re-sorting every couple of seconds.

The register went from 215 pending rows to 18 ranked by milliseconds on the long pole, and 32 small ones parked. Main
was left tidy for the night, with its bundles rebuilt and tested. And after bunnyMark, the next ask was easy to guess:
entities up to a million, as decorations already are (DX-ENT1M). At 500 000 bunnies the GPU uses 9.2 of its 16.7 ms,
so bunnyMark should go well past 800 000 once the cap moves.

## Monday 16 November 2026 (afternoon and evening) — Half a Million Bunnies

The GPU, draw by draw, over 21 demos and stress scenes. The biggest cost was not a light: bunnyMark's one draw of
160 000 bunnies took 16.1 ms a frame. Under a one-pixel scissor, where the GPU paints almost nothing, the draw took
3.1 ms even with 250 000 bunnies: about 12 ns a bunny of vertex work. So 87 % of it was painting pixels.

The painter draws its sprites back to front and blends each one over what is already there. At 250 000 bunnies the
screen is covered 115 times, so every pixel was painted 115 times, once for each bunny on top of it, although only the
top one shows. GPUs have a trick for this, early depth: a pixel behind something already drawn is thrown away before its
shader runs. But it needs a depth written by something nearer first, and the painter draws the nearest last.

A bunny has no soft pixels: 41 % of its texels are fully transparent and 59 % fully opaque. So the entity batch now draws
two passes (E-448):

- First, only the frames whose texels are all 0 or 255, nearest first, with the depth test on and depth written, no
  blending, and keeping only the pixels that come out exactly opaque. A table built when the atlas loads says which
  frames are binary.
- Then every sprite, in painter order as before, blended, testing depth without writing it. Every pixel hidden behind a
  nearer solid one is rejected before its shader runs.

The edges, where linear filtering makes alpha fractional, still blend as they did, and the image is identical: 0 of
921 600 pixels differ.

This is a depth two-pass again, and in September we killed one ("Sprites Should Composite Like a PNG", "Kill the
Two-Pass", 22 and 23 September). That one put the y-sort key into the depth. A sprite's nearly opaque core (alpha 254/255
after linear filtering) wrote it, and the rim blended in a second pass that did not follow the painter. Depth remembered
one winner per pixel and forgot the sprite that belonged underneath, so fringes showed the background colour. A rim
behind could blend over a rim in front. And the alphas that linear filtering invents on a hard atlas fell out of both
passes. We went back to one painter on the CPU, one blend, no Z, and it stayed.

This two-pass keeps that painter whole:
- **Its second pass is the September painter:** every sprite, back to front, blended, in the order the CPU computes.
- **The depth is that order itself, not a separate key:** the painter slot the GPU pack already wrote.
- **Depth only drops what could not show anyway:** it is written only where the final alpha, texture times tint, is
  exactly 1, where source-over replaces whatever is under the pixel.
- **Fractional alpha never writes depth:** rims, soft frames and glows blend as they always did.
- **Only binary frames enter the first pass.** A frame with a single soft texel never does, and the fractional edges that
  filtering makes on binary ones go through the normal pass.

That is why the picture comes out identical this time. The depth is the painter's own order, which the GPU pack already wrote, so nothing is sorted
again, and there is no `gl_FragDepth` to switch early depth off. WebGL 2 cannot read instances backwards. So the opaque
rows are built when the statics change, and their poses are read in the vertex shader from a texture the GPU fills
from the pose buffer each frame; uploading the poses twice had doubled Chrome's GPU-process work. A frame decides whether
the pass pays: it costs about 9 ns a sprite of vertex work and saves about 80 ps a covered pixel. Predator zoomed out does
not run it; zoomed in, its colour pass drops by a quarter.

At 250 000 bunnies the GPU went from 23.5 ms a drawn frame, two frames drawn in three, to 5.3 ms in every frame. The
bunnies held at 60 fps went from about 160 000 to 499 999, the engine's cap. There the GPU uses 9.2 ms, and every
worker stays under budget.

The afternoon had smaller wins in the same spirit:
- The emissive glow is drawn only through a stencil mask of the glowing instances: 0.826 to 0.095 ms in Predator at
  night.
- The collider and UV fills read their rows as vec4 attributes and their vertices once, indexed: volumeStress 8.1 to
  5.3 ms a draw, 88 to 37 MB.
- `set x` and `set y` compare and store inline, and the shipped bundle stopped making a closure in every setter call.
  terser had been writing one-caller functions into their callers as functions called on the spot: 389 of them in the
  worker build, now 49. A tick past TurboFan's budget got 20 % faster in d8, with no garbage left. A release check now
  reads the shipped setters' bytecode.
- rebuildOwnedRows' map checks and the setters' arguments off the heap: boids spatial −5.5 %, keyedPack logic −13.2 %.

Two bugs the owner spotted on screen were fixed. Decorations, bullets and trails drew at an older frame's pose, because
by-row frames uploaded only the list's length of poses (N-202). And 256 keyed sprites drew from statics nobody had
written since the start (N-238). The tools learned to report each worker's tail (p50, p95, p99, the longest frame, the
frames past 16 ms), to time WebGPU draw by draw, and to run several changes against the same base in one sitting.

## Monday 16 November 2026 (morning) — The Light Pass Stops Looking at Every Lamp

Predator's GPU frame, pass by pass: 4.7 to 5.8 ms plain, 14.5 ms with the 3D lights, 5.5 ms of it in the light pass.
Nsight showed the GPU 78 % busy with pixel work waiting on its own fetches. ANGLE's HLSL showed why: 1 131 instruction
slots, and a loop over every lamp for every pixel.

The light pass now loops only over the lights that reach its tile (E-205). A 16-pixel tile keeps a bitmask of its
lights in a small texture, written once a frame. The 3D light pass went from 5.5 to 1.47 ms, byte for byte the same
image. Predator with 38 000 people at night drew 41.7 frames a second before and 58.7 after.

The rest of the morning went to the passes around it:
- The volume mesh fill reads its row as six vec4 attributes and takes its corner from the vertex index: 1.86 to 0.82 ms
  a draw. volumeStress draws 34 to 42 frames a second instead of 17.
- Pixi's GPU batch: the lamps' map volumes in one draw (GL calls 1 069 to 697), glows at half resolution (the
  flashlights 5.38 to 3.21 ms), the tilemap by chunks (−34 to −44 %).
- The sun's frames of full caster rows went into the pack: pre-render −14.3 % in Predator by day.

Measured in one sitting against the main pushed at dawn, Predator at night went from 46.5 drawn frames a second to 60.
By day the GPU's draws went from 12.8 to 6.6 ms a frame, and the GPU from 78 % busy to 33 %. PR #12, a branch of
twenty candidates from the night before, was merged after its gate (pre-render −3.2 %).

## Sunday 15 – Monday 16 November 2026 (night) — Paying Back What the Light Cost

The merge had a price, and it was measured that same night against the main before it. Predator with 38 000 people:
pre-render +26.5 %, about 1.5 ms a frame. Its people had become `DirectionalSprite`s, so every caster row now picked
the frame the sun saw and the frame each lamp saw. Scenes lit as before: about +5 % in pre-render and Pixi.

The fixes went at that cost directly:
- The keyed caster scan writes the sun's frames as it goes (E-372): pre-render −8.6 %.
- The lamps' frames: a ring walk and a radix select (E-315), 30 ms to 6 ms in their kernel.
- The frames passes fused: lampFrames −35.5 %, light3dCompare's pre-render −25 %.
- The G-buffer words written in the keyed pack (E-387).

The night's integration, measured against the main pushed at dawn: Predator's pre-render 7.44 to 6.42 ms (−13.9 %). The
same night, an AddressSanitizer harness ran every wasm kernel's export (no finding), and a false-sharing audit ranked the
shared buffers by the cache lines they move between cores.

## Sunday 15 November 2026 — The Light Comes Home

Sunday was for making DX-LIGHT3D good enough to merge, and fast enough not to cost the crowd scenes.

The cost came first:
- **Directions on tick frames.** A staggered type resolves its sprites' directions only on the frames it ticks: logic
  −32 % in the directional stress scene.
- **The sun's and the lamps' frames:** pre-render −9.6 % in Predator.
- **A lamp's self-shadow** only inside its radius, and ES 3.0 reads: that pass 3.33 to 1.61 ms on WebGL, 3.54 to 1.60 on
  WebGPU.
- **The shadow maps** take their depth from their vertices (the sun's map −35 to −48 %), and their caster columns are
  cut where they leave a lamp's reach (the lamps' map −65 %), drawing only the rows that cast columns. Predator with the
  3D lights went from 34.5 to 60 frames a second.
- **The G-buffer.** A GPU tournament with real waits picked the multiple-render-target G-buffer, a third cheaper, as the
  default.

A long list of visual fixes made it look right:
- shadows that follow a sprite's scale;
- cars drawn by their real headings;
- a solid's card that takes its light's frame;
- a face the sun cannot reach that takes no other shadow;
- lamps whose light ends at their radius.

Two features were added. `lighting.pixelArt` lights each world pixel whole. The lamps' map became a panorama, a floor
half and a ceiling half. Two steady deopt loops went too: spatial's publish (391 a second to 0) and Box2D's pose epoch
(287 to 0). The garbage of the direction picks fell from 365 to 24 KB/s in logic. A scoreboard of the sixteen catalog
scenes found no regression in scenes without the new lighting. At 22:34 the branch was merged into main, and its bundles
were tested that night.

## Saturday 14 – Sunday 15 November 2026 (night) — Sprites That Cast What Each Light Sees

The idea came from a small web app, a light and shadow bench, where a farm of sprites was lit as if it were 3D: props
rendered from 32 directions with their height and normal maps, cars, trees, an LPC person, lamps. The shadow of a tree
climbed a car's roof, a lamp lit the side of a barrel that faced it, and a person walked around a table and was in front
of or behind each part of it. On Saturday that became a plan, DX-LIGHT3D, and a branch: a camera the scene declares once,
`DirectionalSprite` (say where an entity looks and play `walk`; the engine picks `walk_left`), the maps packed into a twin
page of the atlas, the faces' pass turned into a small G-buffer, a shadow map for the sun, self-shadow, and the bench
itself as a demo, `demos/lightBenchScene`.

The night went to making the engine's farm look like the bench's. The owner could hardly see the shadows: at 4 pm one
took out 13 % of the floor's light, because the map used the sprite shadows' opacity, which scales by the sun again and
lightens a long shadow, a 2D trick that means nothing once the shadow is a ray. Now the map takes out `Sun.shadowAlpha` of
the sun, and the bench's shadows are as dark as the prototype's, about 60 % under the sunlit floor. Each asset casts the
way the bench cast it: the cow, the cars, the fence, the trees and the person a card standing on its base, the barn and
the furniture their solid, from a line in the sheet's json. A fence's card stands along the fence instead of turning to
the light, and a render's solid keeps the view the camera sees, which fixed a fence whose shadow was that of a fence
turned a quarter. One idea is still off: sweeping a solid north to its footprint, as the bench did, loses the barn's
walls.

Then the lamps. The plan had two options for their shadows, a cube map a lamp or rays by screen tile; what got built is a
third, the sun's map with a point light: one square tile a lamp, each keeping the highest point that lands on each texel,
and the light pass taking each lamp out on its own. Two lamps light each other's shadows, the sun's shadow does not dim a
lamp, each lamp casts the side of a person that it sees, and a car's headlights are not stopped by the car. Self-shadow
learned to look towards the lamps too. Depth per pixel arrived: in the bench, the table now hides the end of the fence it
stands in front of. A sheet can glow: a fire keeps its colour at night, and a person who walks in front of it hides it.
And `ShadowCaster` started to become one component for every way of casting: a card, a solid or nothing, for the sun and
the lamps apart. On a real GPU every scene with maps had failed under WebGPU (one binding missing from a layout); that was
fixed, and the sun's map, the solids and self-shadow now run there too.

None of that may cost the crowd scenes, and it did. The first gate against main, Predator with 38 000 people, read logic
25 % slower and pre-render 54 % slower. The profile said why: the sun's frame of every person, an `atan2` and a direction
lookup each, was 30 % of pre-render; `DirectionalSprite` cost each logic worker 0.6 ms; and the people's sprite had
become their last component, past the eight that get a fast field. A uniform direction table now takes the direction
already drawn and turns it by the sun in whole steps: pre-render 9.34 to 7.21 ms, -22.5 %. Moving required components
before the ones that need them was neutral alone, the wrong way (+7.8 %, within the noise): the people have eleven
components, so their state machine went past the eighth instead. Twelve fast fields fixed that: logic 7.39 to 6.43 ms, -13.6 %. One
idea lost honestly: working the sun frames out in entity order as a method of the worker stayed in V8's middle tier and
cost 31 %; as a plain module function it is a tie. The second gate against main still reads logic 13 % and pre-render
25 % slower, both under the 6 ms floor where the rule cannot judge them. The cost is real, and it is the price of
Predator's people turning with `DirectionalSprite`; winning it back, WebGPU for the rest, the volumes and walls of
`ShadowCaster`, and the measuring phase are what is left.

## Friday 13 November 2026 (evening) — Collect Every Lead First, Then Measure Them All

Until today each idea was found, coded and measured on the spot. Today it went the other way: first a harvest with no
measuring at all, then a campaign that takes the list in order. The harvest ran every scene the engine has, 65 of them,
through four lenses: where each worker spends its CPU, line by line; where it makes garbage; where V8 throws compiled
code away; and Box2D's own functions by name, from a build that keeps them. It wrote twelve new leads. The deopt pass found
no new loop, only one already known and already judged not worth its fix.

While the passes ran, the changes were written on branches of their own, each with its tests. Then the owner scenes were
probed: a verdict now needs the owning worker at 6 ms or more, and many stress scenes ran far under it at their default
load, so they got knobs.

The spatial worker was the big one. With two spatial workers, each re-read the head of every neighbour row nobody reads,
a cache line per entity, just to see it was still empty; only a row's owner writes it, so a byte per entity now remembers
that it was empty last frame (-39 %). Without a physics worker nobody said which entities moved, so the grid was rebuilt
whole every frame; now the worker compares each collider's bounds with the ones it last binned and rewrites only what
changed, byte for byte the same grid (-34 %). And the grid stopped writing the count of every empty cell (+34 % in a
sparse world's kernel). Together, 145 000 still entities: the spatial worker from 7.67 to 2.32 ms, -70 %.

The navigation lookup scanned all 64 flowfield slots with an atomic load each, for every agent, every frame. A plain read
of the slot's target first, and the atomic only on a match: logic in the nav stress scene from 6.20 to 3.02 ms, -51 %.

Garbage went too. A tick's three doubles were boxed again for every entity (2.8 MB/s to 28 KB/s); the collider fill passed
its corners through module variables (3.5 MB/s to 0.3); each sound played built a closure (7.3 MB/s to nothing); the
bullet collect carried a double from one bullet to the next (650 KB/s to 60). Where that was timed, the frame did not
move, GC was already cheap, and nothing got slower. The bullet one went into main; the other three wait on a branch
for Predator's gate with every keep together. Two ideas lost honestly: rewriting the painter's index list only past what it holds saved
1.2 %, exactly what the trace said and under the 3 % bar, and a smaller `rng()` still was not inlined.

## Friday 13 November 2026 (afternoon) — Lights Masked by Sprites in One Batch, and a Million Decorations

A self-lit sprite with a mask drew one mesh per sprite and light, each with its own buffer uploads and uniforms: Sun
Street made 168 draws and 329 buffer uploads a frame for it. Now every masked sprite goes into one batch per texture, with
its own small shader on both backends. In a stress scene with 20 000 of them, Pixi went from 10.35 to 1.38 ms, -86.8 %,
and the pixels came out identical on WebGL and WebGPU. Pixi also stopped re-creating its float data textures every frame:
the light data was uploaded twice per frame with `texImage2D`, now it updates in place.

The decoration pool learned to hold a million: the free list's index grew to 20 bits, its tag shrank to fit. That went
into a bundle for the Buenos Aires game, on a branch of its own.

The bar moved too: a speed verdict now needs the owning worker at 6 ms, not 3. Under that, the noise is a large share of
the number.

## Friday 13 November 2026 (morning) — Physics That Stops Asking the Time

Box2D asked JavaScript for the time about 800 times a frame in Predator, and each answer was a fresh number on the heap:
the profiler's clock read `performance.timeOrigin` on every call, the scheduler's spin read the clock every 64 turns, and
every yield read it for a timer this build does not have. Three fixes in Box2D's C, both of its builds: the origin read
once, the spin counting turns instead of time, the yield processing its queue without a clock. The physics worker's
garbage in Predator went from 634 KB/s to 87.5. On the clock it is a tie, and that is fine: it was never the time, it was
the garbage.

The same hunt elsewhere: the WebGL shader sync rebuilt its plan at nearly every bind (Pixi 1.27 MB/s to 0.27), the
LiquidFun splat boxed three doubles per particle (1.57 MB/s to 0.11), the mesh fill's pose went through a scratch object.
And the spatial passes learned to bound a turned box without a call, +21.7 % in their kernel.

## Sunday 1 November 2026 (afternoon) — Shadows That Know Who Cast Them, and Grass With a Name

The keyed frames left the shadows behind. Each caster is a sprite whose statics are already in Pixi's texture, yet
pre-render still packed 22 floats a caster for the sun and copied that row again, with a light, into every point-light
stamp. Now Pixi writes, in the keyed header, the queue frame its texture holds. While that frame is no more than two
behind, pre-render writes keyed caster rows instead: a position, a key and the shadow terms, 7 floats, and 11 with the
light for the stamps. Pixi draws them with a shadow program that reads everything else by key. The first build never
ran a single keyed row: the GPU pack's view of the queue had no key column, so 22 860 casters of 22 860 looked keyless
and every frame quietly fell back. A probe that counted the keyed frames found it in minutes. With the column in,
pre-render at Predator's crowd 1.5 went from 6.23 to 5.21 ms, -16.8 %, every pair agreeing. Then the casters stopped
being listed in JavaScript at all: one C pass finds them and writes their rows as it goes, -6.5 % more.

Zooming in took all of it away. Past zoom 0.5 Predator draws its 20 000 grass blades, and they had no key, so each went
up whole every frame, 64 bytes a blade. After ten losing frames the keyed frames paused for half a minute, and the keyed
shadows paused with them. A blade now has a key, its pool slot past the entities. The emit keeps, per slot, the statics
it last sent: scale, alpha with the zoom's fade, tint, texture, anchor, 32 bytes. A blade is marked changed only when one
of them moves, or when Pixi has asked for everything again. At crowd 1.5 and zoom 0.6 the renderer went from 4.08 to
2.60 ms, -38.2 %.

The day's last gate, wave14 against main at Predator's defaults: pre-render 4.41 to 3.30 ms, -23.6 %, no worker worse.
Merged, bundles rebuilt and tested.

## Sunday 1 November 2026 (early afternoon) — Is the Bundle Slower Than the Source?

The shipped bundle read spatial and pre-render 5 to 10 % slower than the sources it was built from, twice in a row.
The bundle is what npm installs, so that would be a bug.

It was not one. The spatial and pre-render code inside wave13's bundle is wave12's, byte for byte, but for one constant.
The WASM it embeds is the source's, byte for byte. A CPU trace of Boids, where both sides move the same 20 000 entities,
put every hot spatial function at the same speed, and the bundle's spatial at 454 ms a second against 469. Terser does
rewrite every function called once as an inline anonymous function, the loops E-179 kept apart among them. A probe in
Chrome timed both shapes at 145 to 150 µs a call. Boids with eight pairs said neutral.

What moved was Predator. Its physics decides how many bodies move, and that swung by a third between runs. During one
sitting my own Chrome was eating almost two cores. So every merge's bundle check now runs Boids with eight pairs beside
Predator, on a machine I look at first.

## Sunday 1 November 2026 (late morning) — Still Frames Cost Nothing, and the Sun Draws What Is Already There

The particle worker tested all 20 000 grass blades against the screen every frame, even when nothing had moved. The
decoration pool now counts list changes and moves in a header. The worker skips the screen test and the snapshot copy
when neither count, the camera nor an attached blade moved: -50.9 % with a still camera. The particle lists' C kernel
also learned to write sixteen entries at once when a block is all on screen or all off.

Then the shadows. Pixi's copy and upload turned out to be 80 % casters: 1.6 to 2.1 MB a frame, against 0.38 MB for
the keyed sprites. The sun's pass now draws the entity batch's own instances, already uploaded, with three floats of
shadow terms a slot. The first sitting read +0.0 %. The trace showed why: the new stream fell outside the batch's
arena and was copied word by word. With the arena sized for it, the renderer at crowd 1.5 dropped 4.4 %, six pairs of
eight. Wave13's gate against main: the renderer -12.4 %.

## Sunday 1 November 2026 (morning) — Keep the Sprites on the GPU, Send What Changed

Predator keeps 95 % of its sprites' statics from one frame to the next (texture, scale, anchor, tint), and the renderer
sent all of them, 60 bytes a sprite, every frame. The keyed frames keep a texture with each entity's statics on the
GPU, and a frame sends 24 bytes a sprite: the pose and a key, plus the rows that changed.

The first build was 30 to 44 % slower. Pixi compared every sprite's statics against its key table, which cost three
times the old pack, and scattering the changes into the texture stalled on one `gl.getParameter` a frame, a question
the GPU process answers. So the comparison moved to pre-render. Comparing there cost pre-render 12 %, and flags set on
change cost it 6 to 8 %, because the walkers set the flag on every tick. Split apart in the kernel, the culprit was
the store behind the flags. Version eight keeps no store, and marks a sprite when its flag, its texture or its
repetition changed. Against main over eight pairs: the renderer -16.7 %, no pair worse; the same build with the keyed
frames on and off: renderer -15.7 %, pre-render -1.7 %. Wave12 merged with it.

## Sunday 1 November 2026 (small hours) — Bodies That Sit Still, and Four Bugs Out of the Way

The pages-site work had left four engine bugs on the list. `Joint.getJointCount()` with no argument never returned.
`X.spawn({ speed: 2 })` on a key with only a getter threw and stopped the logic worker; it now warns once and skips the
key. `collisionMask = 0` collided with every layer, because Box2D read 0 as "the default"; now a body collides with
none, as the guide always said. A bundle's workers could not load a module with `export default`. Each fix came with a
test that failed first.

Then the moved-bodies list. Box2D wakes bodies that never actually move, and every awake body counted as moved, so
spatial redid their cells. The solver's export now compares the pose and leaves a still body out. In the Adobe scene
with 40 000 characters, physics went from 5.24 to 3.97 ms, and spatial fell 84 %. Neighbor lists are built only for
entities that read them: spatial -29.2 % on a quiet machine. The decoration screen test lost its branch, its form chosen
from how often visibility flips along the list: -10 % on Predator-like grass. Interval buckets rebuild only when their
own type's list changes: -16.8 % of logic in the churn scene. Wave11's gate against main came out neutral, and its
bundle no slower than its sources.

## Saturday 31 October 2026 (night) — A Faster Loop That Was Slower

Whether each decoration (in Predator, a blade of grass) is on screen is tested every frame, and that is 17 % of Predator's particle worker. I wrote the test without a branch: every decoration is written to the visible list, and the answer decides only whether the list grows. In its kernel, on Predator's grass, with about half of it on screen in random order, that ran two to three times faster: 7.8–12.2 → 3.8–3.9 ns a decoration. With almost nothing on screen it fell from 18 353 to 13 021 calls a second, because the branched loop stops at the first failed test and the branchless one always writes.

So the win is real where the answer is random and the loss is real where it is not, and the grid scene is the second kind. Its 40 000 decorations stand in spawn order, a quarter of them on screen, and the answer repeats from one blade to the next, which is exactly what a branch predicts. The particle worker went from 0.756 to 0.892 ms, +18 %, worse in 3 of 4 pairs. That is under the 3 ms floor, so it is not a verdict, but it is the wrong way, and more than the kernel's extra 1.1 ns a decoration predicts. Rejected as built. Next: keep both loops and pick one per frame from how often the last frame's answers flipped.

## Saturday 31 October 2026 (evening) — Neighbors Nobody Asked For

The `pages-site` branch went into main this evening with its bundle check: the production bundle against its own sources. Predator read every worker 7 to 12 % lower on the bundle, mostly drift shared by all of them; read against the other workers, logic was still 5.1 % lower, and painterMove tied. The bundle is not the slower side.

Then Wave 11, the next batch, began with the spatial worker, which builds a neighbor list for every entity that has a visual range, even in scenes where no code reads one. An accessor now marks its type the first time its code reads neighbors, and the worker skips the pass for a type nobody marked; active lights keep theirs, since pre-render reads them for occluders, and a type's first read gets its lists a frame or two late. On movedBodiesMixedScene, 22 000 entities with a range of 170 and no reader, spatial went from 4.36 to 0.95 ms (−78.2 %, no pair worse). Predator's types do read, so its accessor pays for the mark, 4.40–4.60 → 4.55–4.95 ns a read, and its gate came back neutral.

The scene I had picked to own the change was the wrong one. adobeAnimateScene's characters have a range of 0, which the pass already skipped, and the 37 % of its spatial worker that went to `_findNeighbors` was the skip itself: it wrote every skipped entity's row count on every frame, a dirtied cache line each. Writing a row only when it is not already clear took spatial at 20 000 characters from 4.53 to 3.12 ms (−30.4 %, none of 8 pairs worse) and made logic 5.7 % slower, in 7 of 8 pairs, in a worker this code never runs in. An A/A moved logic 2.1 %. The change writes less shared memory, not more, so I suspect two busy workers contending, but nothing I measured shows it. It stays out of main until a fit of logic against its load, or a second scene, decides.

## Friday 30 October 2026 (small hours) — A Front Page That Is the Engine, and the Five Bugs It Found

The repository got a front page, and the front page is the engine: its name in Box2D bricks that spring home when the pointer shoves them. GitHub Pages serves the repository from a subfolder and cannot send the isolation headers, so the first job was where it runs. The service worker from the 23rd sits at the repo root, adds the headers and answers the demos' root paths under their own URLs; below the site root the scene picker runs the debug bundle through an import map.

The first night found three engine bugs. A sweep of the 32 scenes started 30 clean; two threw `simplify2 is not defined`, because a bundle's workers leave `export default` as it is and a module ending in one never registers (N-96). The landing's bricks flying home with `collisionMask = 0` stayed jammed, 709 of 1 261 still far from home after seven seconds, because the Box2D glue reads a mask of 0 as the default mask (N-97); with `1 << 31` all were home in three seconds. And `GalaxyArm.spawn({ speed })` threw "which has only a getter" and stopped all four logic workers (N-98).

Then the page became a tour of six chapters: the title, then a lake of LiquidFun water under a waterfall; jelly a swipe cuts in two; lanterns and crates on ropes beside a plank bridge, lit by ray-cast lights; a night camp whose fire and explosions are GPU particles; and a card that shows each worker's step against a 60 fps frame, live. At 1440×900 every chapter held 60 fps, physics at 3.1 to 4.7 ms, logic 0.7 to 1.6, the renderer 1.2 to 1.9.

The ropes were the fourth bug. A swipe removes the joint nearest the stroke: 125 joints became 122, yet the lanterns kept their height for 1.4 seconds. `syncJoints` built the new list of live joints in the array it was still reading the old one from, and `Joint.remove` swaps the last active joint into the removed slot, so the new list overwrote the removed entry before the pass that destroys joints read it. Only a joint that was last was ever destroyed. The new list goes into a second array now (N-99). Probing it also froze the page: `Joint.getJointCount()` with no argument walks a list that never ends (N-100). N-97, N-98 and N-100 were still open when I stopped.

## Thursday 29 October 2026 (afternoon) — Send the Order, Not the Sprites

E-159 had already taught painterSort, where nothing moves, to keep its statics while the draw order stands (pre-render −29.9 %, Pixi −65.1 %). painterMove has 300 000 y-sorted sprites, a tenth of which cross a neighbor every swing, so its order moves every frame, and every frame scattered all 60 bytes of each sprite into draw order for Pixi to copy and upload.

But only the depth follows the order, and the depth is a function of the draw slot. So the statics stay in the queue's row order, written and uploaded when they change, and an indexed frame carries the pose and the row to fetch them from (a texture on WebGL, a storage buffer on WebGPU): 24 bytes a sprite instead of 60 (E-162). On WebGL it drew the same pixels in a 40-step lockstep check, and painterMove's pre-render went 37.3 → 19.8 ms (−43.6 %), Pixi 4.99 → 2.28 ms (−54.4 %). On WebGPU, −28.0 % and −17.5 %.

painterSort, whose order holds, was the guard, and it caught something: pre-render −9.4 %, but Pixi +0.49 ms, because an indexed frame sent its slot pairs though they were last frame's. They go up only when the order moved now: pre-render −11.7 %, Pixi −13.7 %. No layout loses to the old frames in either stress scene, so indexed frames are the default where pre-render sorts; Predator on that path was neutral.

Pixi's cost is almost all upload, except in Predator, where 2.2 ms of a 6.5 ms renderer step was Pixi's other work, and the call tree pointed at the decal tiles: 800 sprites, a texture each, never culled, under a container the camera moves every frame. As a render group they cost the renderer 5.0 % less, and hiding the ones outside the view took another 3.2 %, at the edge of Predator's noise. The culling's check, six camera views, found one drawing a tile with another's texture, 10 746 pixels the same on every run: a raw upload had landed on whatever texture unit was active because Pixi's own bind skipped it, and Pixi still believed that unit held its old texture (N-94).

Wave 10, the afternoon's batch, went into main three times; at the last, the production bundle ran Predator's logic 6.2 % faster than its sources. That evening carScene logged two GL_INVALID_OPERATION warnings, Pixi's integer texture formats allocated with the wrong enum (N-95).

## Thursday 29 October 2026 (morning) — The Entity Was Carrying Too Much

Wave 9, the day's batch of work, began with a CPU profile of 34 scenes, and Predator's top line was the shadow stamp, 37 % of pre-render. The old fixture for it, one frame with 48 lights picked by hand, had said about a quarter of what the scene's own calls cost. A tool replays the stamp's real inputs, and packing the casters' x and y in the grid's own order took a call from 1.139 to 1.005 ms (−11.8 %). Predator's pre-render read +0.9 %, inside what four pairs can see.

The second line was the component getter, 36 % of waterAndBoxes' logic: 20 000 balls each reading `this.rigidBody.speed` a tick, about 23 ns a read where the kernel that had timed the getter said 6.7. That kernel read a hot cache; a tick reads an entity, its slot array and an element, three objects out of cache. A class's first eight components became fields of the entity, and minimalTick's logic fell 17.6 %. painterMove's rose 13.9 %: each of its 300 000 entities had grown by eight fields, and a tick loop reads every entity's bytes. An entity now declares only the fields of the components its class uses, and its config, worker and flags moved to prototypes. Against the code before the fields, painterMove's logic went 8.87 → about 7.5 ms and minimalTick's 3.33 → about 2.1. Despawn found the logic worker through the worker's global, 91 % of its own time; bound once, spawnStorm −27.8 %.

A second map found four more costs, all V8 giving up on sites that see too much variety: loops that read or write by many different names, and closures of one function literal, which share one set of type feedback. A spawn config's x and y by name: spawnStorm −22.4 %. Each component field's accessors compiled apart: 26.6 → 8.8 ns a field access in Chrome, and the guide now says a CSP must allow `unsafe-eval`. emitGpu's key check and the CPU emit's config merge likewise, in kernel: −23 % a call, −36 % to −54 %.

An agent read the riskiest commits apart from me, three times, and found six of the morning's eight bugs, among them a hot swap that reloaded the page on every edit to an entity class. Predator, branch against main: logic 3.57 → 3.31 ms (−8.1 %). Seventy-three commits went into main before noon.

## Thursday 29 October 2026 (small hours) — Particles That Do Not Freeze With the Page

A GPU particle ages by the simulation clock, and that clock was stepped once per main-thread frame. When the main thread stalled, every GPU particle hung in the air while the CPU particles went on. I decided to change it that night: the clock keeps wall time times the time scale, any thread can read it, and a worker saw it move 40 ms in 40 ms while the main thread stood still. By four the other GPU particle features I had planned (a clear, a follower, wind) were behind speed and bugs.

The gate said GPU Galaxy, eight million particles on WebGPU, paid for the clock. Presented frames fell 55.0 → 50.1 a second (−8.2 % over the pairs, four of four worse), and a two-pair bisect put −9.4 % on that one commit. It was not the load (204 164 records a second a ring against 203 418), not the cadence: with wall time every tick of every arm emits, and a knob that gave the old cadence back returned 14 % of logic but not one frame. With E-161 on the branch, which makes the emitGpu calls of one frame share a group (300 movers went from 18 048 groups a second to 60), the gate read −4.9 %.

For the rest I watched the card with nvidia-smi. The GPU did the same work per drawn frame, 2.67 against 2.69 % of its time at the same clock, and sat idle more, 79.6 → 74.9 % busy, while the page's frames slowed, main 56.3 → 53.1 a second and every worker following. The frames were not lost on the GPU. So the clock moves once per main frame again, and its readers carry it on only when the main thread has given no frame for 100 ms: presented 51.8 → 54.7 fps (+6.0 %), and a stalled page still does not freeze the particles. E-174 went after what was left: every read of a running clock had asked the wall clock, 321 ns in Chrome against 1.5 for a typed-array read, and each frame loop notes its wall time now (emitGpu 1 285 → 625 ns a call). Eight pairs on Galaxy read +1.6 % presented, after −9.4, −4.9 and −2.1 %. Identical code moves that scene 1 to 2 %, so I cannot say whether the last 2 % was ever the clock.

## Wednesday 28 October 2026 (night) — Work That Was Already Done

The spatial workers keep an entity's neighbor list while it stays inside its skin, which saves the gather, but a kept list was still published again every frame: 46 and 61 % of the spatial worker's time in the two scenes that keep nearly all theirs. I wanted a row left alone when nothing it reads has moved (E-136). After a frame where any pose a worker writes differs from the one already there, it adds 2 to a generation in the publish memory; a kept row that last saw the same generation is skipped, and a test holds every row to the full publish. `stationarySpatialWideScene` went from 11.54 to 5.16 ms, −55.2 %, no pair worse. It only pays when no pose moves anywhere: a scene where bodies move on most frames gets 2.3 %, Predator nothing.

The idea that lost the same day was a neighbor gather in float32x4. I captured a frame in Node and replayed it in Chrome, which decides: 9 to 12 % faster, with rows identical to the double gather's once it decided in double near the range edge. The scenes said no. Boids came out 1.4 and 3.0 % dearer in the two forms I built, the second in every pair: its cells hold so few ids that a block of four mostly loads rows the scalar loop skips. A kernel win does not ship past a scene 3 % worse.

Then physics, on Boids. A trace gave `publishPose` 13 % of the physics thread, and 42 % of that was one line, the per-body generation load that a fast path skips while no body has respawned. Boids never respawns, and the fast path never ran: the workers' buffer list carried the generations but not the epoch that says whether they moved, so physics never bound it. With it: physics 7.18 → 6.67 ms, −7.2 %, no pair worse. An earlier screen blamed Predator's respawns; it never latched anywhere.

The force and torque pass, a Box2D call per body, became one call (W28, on the wave8 branch): 14.1 → 11.8 ns a body, velocities bit for bit the old calls'. The first sitting read 1.7 % worse, and a probe showed why: the batch never ran. A SharedArrayBuffer posted to a worker is another object than the module's own, even when it is the same memory, so the check for Box2D's memory said no. Boids −1.9 %, two pairs of four worse; Predator neutral.

## Wednesday 28 October 2026 (afternoon) — What the Service Worker Costs a Player

The service worker is what lets a static host serve a game with SharedArrayBuffer, and I had never timed what it costs a player. The new tool measures from the navigation to the renderer's first published frame: ten runs in rotating order, a fresh browser context each, after one visit that is not counted.

For a deployed bundle the answer is good. The first visit costs about 125 ms, once, 572 against 698; a return visit is inside the noise of real headers, 429 against 443. Predator through the worker shows no difference in any worker, since it only touches loading. Rewriting every response instead of page loads and worker scripts tied on the bundle and lost 17 % from source, so the narrow filter stays.

From source it was not good. A return visit through `npm run dev:sw` took 1 431 ms against 1 063 with real headers, and Chrome's Static Routing API, which should have kept the worker out of the way, only tied it. The page's own 175 modules were not the cost: 140 to 153 ms controlled or not. The slow requests were the engine workers' module imports, 728 of them, 55 ms each with real headers and 204 through the worker. A probe worker that logged every request explained it. The filter that picks out worker scripts also matched their imports, since a module worker's imports carry the worker's destination too; their mode is `cors`, a worker's own script `same-origin`. So all 728 went through fetch and a new Response, and the routing rules sent them to the handler for the same reason, which is why routing tied. The worker leaves `cors` requests alone now: 1 415 → 1 114 ms on a return visit from source, real headers 1 071; the bundle is unchanged.

The rest was ticking boxes. All eight bundles pass the first visit, the return visit, the hard reload and real headers, 32 of 32; Firefox 159 passes three of three; a worklet loaded by URL receives its SharedArrayBuffer through the worker; `npm run dev` still swaps a script in place. One case cannot work, and is written down now: an isolated game portal embedding a game from a host without the headers refuses the frame, because that response comes before a worker can be installed. The host has to send them; itch.io's SharedArrayBuffer option does.

## Wednesday 28 October 2026 (morning) — A Million Particles on WebGL, and the Engine's Code in Predator's Logic

PR #5, the GPU particles branch, merged before five. GPU Galaxy had left one wall standing: on WebGL it drew 262 144 particles at 60 frames a second and 15 to 44 at a million, while WebGPU drew four million at 60. I suspected the upload, a `bufferSubData` every frame into a ring the GPU is still drawing from. A kernel that draws instanced quads from records in the engine's layout, in a visible Chrome window, said no: at a million records a frame took 50.9 ms with no upload at all and 51.4 with the frame's records. The cost was the attributes: seven instanced vec4 attributes 51.1 ms, three 25.3, one 11.6, about 7 ms per attribute per million records, because ANGLE's D3D11 fetches them slowly. The same records in a texture, read by instance id: 6.1 ms. WebGL's rings are textures now (E-157), and GPU Galaxy at a million went from 144 frames in eight seconds to 480, 18 → 60 fps; two and four million draw at 60 too. One triangle per particle instead of a quad lost (E-158).

Then Wave 7, the list Monday's profile of every scene had produced: about half of Predator's logic was the engine's own code around the game's. Component getters read a name from an object filled in whatever order each entity first touched its components; they read a numbered slot now, 23 → 6.7 ns a read, Predator's logic −8.0 %. The tween tick passed its eased value to a function too big to inline, a heap number per live tween per frame: −14.2 % with 131 072 tweens. Every type reset three accelerations, body or not; deleting those stores outright, to see the ceiling, gave −22.4 %, so types without a body got their own copies of the loops: −18.0 %. A class that overrides only `onCollisionEnter` had the empty `onCollisionStay` called for every touching pair, every frame: +64 % in the contact kernel. The FSM tick took two changes together to win, +6.4 and +11.3 %; each alone tied or lost.

Three leads said no. The neighbor accessors cost 1.5 ns over reading the row, and the only faster form needs private fields. `getTileId`'s divisions were not its cost. And the three Box2D solver threads the profile showed at 1 000 ms/s were waiting: Windows says the whole renderer process used 73 ms/s over its 36 threads. The sampler counts a blocked thread as busy.

## Tuesday 27 October 2026 (late night) — Two Demos That Found What the Tests Had Not

Blastforge, the demo that fires explosions from the engine's particles, began as a port of a standalone explosion lab, and that evening I brought the rest of the lab home: all 32 of its preset fields, two of which the demo had dropped, with a slider each; a Speed control on `Time.scale`; four grounds with blast light, shockwave rings, heat haze and scorch; a 64×64 frame guide at the cursor; and a Pixel size from 1× to 6×. That last one needs a layer's resolution to change while the game runs, which the engine could not do. `Layer.resolution` has a setter now, any worker can write it, and the renderer remakes the layer's render textures when it moves, the way a canvas resize does.

Doing it found a bug the tests had never seen (N-83). A resize released the bind groups on a look layer's old render textures before destroying them, and a layer that sorts with the entities draws its regions through a bind group of its own, so the release destroyed that one too. The next frame threw inside Pixi and the layer drew nothing from then on. In Chrome: Blastforge, `scene.resize(1100, 700)`, then a fireball: no fire, no smoke, only its ground light. Main never had it; the regions came with the branch. They go to an empty texture before the release and onto the new target after, and a test runs the real resize on one and fails without the fix.

Past midnight the other demo went in. GPU Galaxy keeps as many GPU particles alive as the engine can: each logic worker runs one arm of a spiral and refills its own ring at the rate that keeps it 97 % full, every dot living five seconds. On the GTX 1650, WebGPU held 4 194 304 slots 96 % full at 58 to 60 frames a second, and 8 388 608 drew 36. When a frame's new records crossed the end of a ring, Pixi, which keeps one pending range per buffer, uploaded the whole ring, and a ring of a million particles is 112 MB. The two pieces go up as two ranges now (E-156). At 8 388 608, four pairs: renderer 3.87 → 3.23 ms, −16.6 %, presented 57.4 → 60.0 frames a second. WebGL was the other wall, 15 to 44 at a million, and it got a row of its own.

## Tuesday 27 October 2026 (evening) — GPU Particles Must Not Make Garbage

PR #5, the GPU particles branch, where particles are written once into a ring and moved by the vertex shader, stood within 2.4 % of main in the CPU particle scene after the afternoon. The evening went to garbage, which Chrome shows and Node does not: I read the branch with the heap profiler on every worker.

The biggest find was not in the branch. Pixi's WebGL shader sync walked every shader's groups and resources with `for…in` over integer keys on every draw, and V8 builds a key array for each such loop. Every WebGL draw in every scene made garbage: 7.4 MB/s in the GPU particle scene, 0.7 in Predator (E-148). The build swaps the sync for a plan per shader, checked against the group slots' identity and key count. Pixi's garbage in Predator went from 1 214.5 to 522.6 KB/s.

The branch's own path came next. `emitGpu` drew every number through a closure TurboFan cannot inline, so each came back boxed. It reads its config into typed samplers once per call and takes its random numbers in batches: 66 to 80 % faster, and with the feed syncs' closures written out, logic's garbage went from 1 838.6 to 106.5 KB/s. One site Node never showed: the proxy collector's growth helper built its arrays through an arrow function that captured a local, so every call allocated a context, for every group, every frame. Node inlined it away. Chrome did not, and pre-render fell from 175 to 16 KB/s. Pixi's WebGPU path had the same disease in more shapes (E-152): `for…in` over bind groups and vertex buffers, a string key per cached bind group, an options object per draw, a double used as a map key. Patched at build time, with byte-identical frames: Pixi's garbage 6 000.7 → 131.2 KB/s, and the renderer 5.22 → 3.63 ms, −35.6 %. The loops cost time as well as garbage.

Then the gate against main. Predator: no worker worse, the renderer 5.91 → 5.12 ms. The particle integrate scene: pre-render 3.66 → 3.93 ms, +7.0 %, four pairs of four. Not the evening's work; the branch against the afternoon's commit was level. The ground-row key alone cost 3.1 % against main's formula, and in that scene nothing y-sorts, so the key orders nothing. One loop skips it when no layer y-sorts: pre-render −4.3 %, and the branch 4.6 % under main there.

## Tuesday 27 October 2026 (afternoon) — What a Pull Request Costs Main

PR #5 is the GPU particles branch, and the afternoon went to the question a branch owes main: what does it cost the scenes that never use it? In the CPU particle scene, with nothing y-sorting, pre-render was 10.9 % slower, four pairs of four. The branch keys particles on the ground row they stand on, so a spark in the air no longer slips behind a tree it is in front of, and the key used `Math.round`. A trace put the extra 150 ms per eight seconds inside the inlined `Math.round`. `floor(y + 0.5)` gives the same key for every float32 y, and a parity test holds them equal (E-153). The branch came to +2.4 %, under the 3 % bar.

The integrate kernels cost too. The branch gave each tween pass six per-property eases, inlined; the module more than doubled, and the ease helper that clang inlines only while it has one caller became a call for every particle. Against main the double kernel ran 14.3 % slower. A particle with mixed eases now takes its tweens out of line, each kernel's own path is main's code again, and the gap is 1.7 %. The WebAssembly had also been built with a different clang than the pinned one, and it was rebuilt.

The y-sort proxies, which put a cloud of GPU particles between the trees in front of it and behind it, sorted the frame's groups by insertion: 1.5 ms a frame at 2 048 live groups. They sort runs of 32 and merge them, and a frame already in order costs about one pass: 0.25 ms (E-154).

And a bug. Pixi's WebGL uploads a buffer's last update range only at the next draw that binds it. A ring that published records in a frame that drew none of them, because its layer was hidden or every group was off screen, lost them, and a cloud emitted off screen was missing when the camera got there. Each range flushes as it is published now; WebGPU writes at once and never had it. Along the way `emitGpu` became the only way to emit, and it warns once, not every call, when it writes over live particles or cuts a call to the ring.

## Monday 26 October 2026 (night) — Particles the CPU Never Touches Again

I wanted particles with no CPU cost per frame and no 65 535 ceiling. It began with three corrections to the ones that do cost. A falling particle that reached the floor used to land; with `bounces`, `bounciness` and `bounceFriction` it rebounds, and a rebound weaker than two frames of gravity counts as a landing, so the floor's behavior runs as before. A spark in the air was keyed on `y + z`, so it sorted as if it stood further north and slipped behind a tree it was in front of; it keys on its ground row now, the way a sprite keys on its feet, and is still drawn at `y + z`. And the emitter kept one ease per particle, the last tweened property's, so `alpha` on `quad.in` beside `scale` on `quad.out` eased both on `quad.out`. Each property keeps its own now.

Then the new kind. A GPU particle is written once and computed in the vertex shader from its spawn record and its age. Nothing reads it back, so it has no collisions, no decals and no floor, and it is not saved. Every thread that emits writes 112-byte records into its own ring of one shared buffer, a group row per `emitGpu` call, and Pixi uploads only the new records, as one range, and draws the live window as one or two instanced draws. It also needed a clock every thread agrees on, because each worker kept its own accumulated time and none could agree on "born at" and "now". The clock's block grew from four bytes to sixteen: a double behind a seqlock, written by the main thread alone, advanced once a frame by the clamped frame time and stopped by a pause or a hitstop. `Time.simNowMs` reads it anywhere, and the particles age by it.

The last piece was smoke behind a tree. With `sortWithEntities`, a GPU group draws among the entities at its `sortY` instead of at its layer's z-index, and the painter is untouched: its packed order is sorted by key, so a group's place is where its key would be inserted, a binary search over the packed instances. Headless, in 150 lockstep frames of a stress scene of y-sorted trees, smoke columns and fire, the sorted output is the same picture on WebGL, on WebGPU and with Pixi packing the entities, and the frame's collect and write cost 7.5 microseconds for 64 groups over 20 000 packed entities in Node. There are no frame times yet.

## Monday 26 October 2026 (afternoon) — Merged, Released, and What Is Left

In the afternoon the WASM migration merged into `main`: eighteen kernels in one `engine.wasm`, and the JavaScript they replaced under `tests/reference`. The merge message could claim only what a sitting had measured, against the last commit before the migration: pre-render −42 % on Predator and −70 % in the Adobe demo with 10 000 characters, −39 % and −76 % on four cores, no scoreboard row worse, the first two seconds no worse, the one-module build neutral. 1 986 node tests passed, 85 demo tests, and 61 scenes boot in Chrome and in Firefox 158. Two things were left open: Chrome's GPU process keeping about 87 MB after `destroy`, and physics 7 % dearer in the Adobe demo. At four I released v0.13.0, the first release since v0.12.210 on Saturday morning.

Then I asked where the time is now. The sweep profiled every scene one at a time, headed, from source, with six seconds of warm-up and an eight-second window: 64 of 65 scenes, since one failed on an import that another session was writing into `gameObject.js` at that moment. That was the catch: the machine was not quiet. A session working on the visual editor in the same folder ran headless scene loads in the middle of it and left half-edited spawn checks in three files from about 17:08, so two groups of scenes need profiling again before they decide anything.

What it said. Box2D's solver threads read 1 000 ms/s in every scene with physics, even with no bodies: in BunnyMark physics steps in 0.13 ms with nothing in the world, and the threads sit 99.6 % in one function. Either the sampler counts a thread blocked in its wait as busy, or they spin; an OS thread-time check decides. About half of each of Predator's two logic workers is engine code around the game's: the component getter 14 and 10 %, `neighborCount` 8 %, the interval bucket 8 %, against 27 % for the game's own code. In the Adobe demo one getter is 44 % of logic. Spatial is the largest engine sum: `gather_batch` adds up to 1 599 ms/s over 18 scenes, `publish_batch` 1 447.

That became Wave 7 of the plan: nine hypotheses (E-139 to E-147) ranked 1 to 9, Box2D's threads first, then the logic items, spatial, the tweens and Adobe on the GPU; the open review items; and a triage of the 39 older pending rows in the register, 14 done, 22 stale and 3 small speed items.

## Monday 26 October 2026 (small hours) — A Total Is Measured, Not Added

The second batch of JavaScript copies left `src/` overnight: the painter sort, the sprite collect, the decoration sway, and the visibility sweep, gather and raster. Each lives under `tests/reference` now as the oracle its kernel's parity test compares against, and where a kernel cannot take a configuration, an error names it. Booting every scene keeps paying: after Sunday's gpuPack removal it found Pixi reading a queue buffer that pre-render may be writing (N-76), and the new tests found two re-init bugs, a painter binding and a sway binding that kept the last init's.

Then the question the migration owed me: all of it against the last commit before it, in one sitting, not added up from the kernels' records. The fear was the start, when workers compile modules while others are busy. It did not hurt: in the first two seconds Predator's pre-render went from 14.36 to 7.08 ms (−52.5 %) and physics from 18.69 to 10.62 ms (−43.3 %). The scoreboard's 40 rows came out seven kept, seven ties and none worse: ray casts −37 % in logic, the visibility pass −49 %, bullets −53 %. The runner still tells me not to claim a faster WeedJS: three rows failed on loads that were not comparable, and twelve more are protocol ceilings, rows whose scene cannot reach 3 ms in the code they test. Then four physical cores, since every gain so far was measured on sixteen logical processors: Predator's pre-render 4.87 → 2.87 ms (−39.0 %), the Adobe demo's 45.7 → 11.1 ms (−76.4 %). Physics reads +7 % in the Adobe demo, where pre-render now runs at 60 frames a second instead of about 24, so the machine's other work grew; or the block moved Box2D's heap. Both are suspects.

Sunday's loose ends closed. `game.destroy()` had kept the last scene's memories alive through the components' static views: Predator was +579 MB over its start after destroy, and is +156 MB now (N-75). And the grouping of the kernels, which I had screened on Sunday as saving 1.3 KB and under a millisecond of compile a worker, got built, because the plan puts it last: eighteen sources linked into one `engine.wasm`, 240 471 bytes against 241 765 apart, compiled once per worker and instantiated once per memory. Of 88 named functions, 65 are the same code byte for byte and 23 differ only in the indices of their calls. Every owner scene is within 1.3 %.

## Sunday 25 October 2026 (afternoon) — Pixi Copies Faster, Then Gets Slower on Purpose

Pixi copies the render queue's rows into arrays of its own before it uploads them, since Saturday showed that uploading straight from shared memory slows every other worker. In the Adobe demo at minimum zoom that copy, 15.7 MB a frame, was 65 % of Pixi's busy time. `TypedArray.set` from a view of a shared memory copies word by word; WebAssembly's `memory.copy` between two memories is the engine's memmove, and in Chrome 15 MB took 1.99 ms by `set` and 1.25 by `memory.copy`. So the entity batch lives in an unshared `WebAssembly.Memory` of its own (W30), and the copy is a module I assembled by hand, because C has no syntax for a second memory. Four pairs showed spatial, which the change cannot reach, 4 % worse in every one, and an A/A in the same sitting moved physics +2.6 %, so I added four: Pixi 7.94 → 6.55 ms (−17.8 %, none worse), spatial +0.6 %. The glow, cookie and caster batches got memories too: Predator's Pixi −8.1 %, −3.6 % against the other workers.

Then I made Pixi slower on purpose. On a presorted frame nobody reads the sort keys or the shadow terms, 16 of a piece's roughly 61 bytes, so the emit stops writing them (E-138 again). Pre-render went from 13.13 to 11.37 ms (−14.5 %, none worse) and the renderer from 6.57 to 6.92 ms (+5.5 %, worse in all four), and the gate's letter says REGRESSION. The call is which worker bounds the frame, and at that zoom it is pre-render, at 11.4 ms, against physics at 7.7 and the renderer at 6.9: the change took 1.76 ms off the worker that sets the limit and put 0.35 ms on one 4.5 ms below it, so the frame's headroom grew. Kept, to be looked at again if a scene where Pixi is the limit takes the same path.

By the afternoon the emit's JavaScript had left `src/`: the kernel writes every row type now, and an Adobe asset with no room in `preRender.adobeTablesMB` is an error, not a quiet fall back. Predator was neutral. The Adobe demo read pre-render +4.6 % in its first four pairs, REGRESSION again; an A/A of that scene gave +1.4 %, and eight pairs of the real comparison +2.5 %, worse in seven, under the 3 % line and in no phase timer. Kept as hygiene. Spatial is the open one, +3.65 % though no change reaches its work, except that the batch moved several regions inside Box2D's block; a layout effect is the first suspect.

## Sunday 25 October 2026 (small hours) — Two Shortcuts That Never Ran

Two optimizations measured as ties tonight, for the same reason: the code that was meant to take the shortcut never ran in a scene.

The first was in bullets. A quarter of the bullet stress scene's pre-render was the part of the emit that handles rows the kernel hands back to JavaScript: bullets and their trails. The kernel writes them now, and at 64 000 bullets pre-render went from 4.19 to 3.61 ms (−14.1 %). The same profile showed the collect sending each of 32 700 bullets a frame through the general dispatch to land on the one collector they all land on. I gave it the shortcut sprites already had: write the collector's rows yourself when the layer mask is zero. It tied, 3.605 → 3.665 ms. A bullet's mask is never zero: `BulletPool.spawn` gives every bullet the entities layer's bit. Accept that bit too, and 3.623 → 3.016 ms (−17.3 %, E-137). A shortcut on "no mask" has to check the mask the spawn path writes by default.

The second was bigger. In the Adobe Animate demo at minimum zoom, 20 000 characters expand into 261 744 queue rows, pre-render is saturated, and a third of it is the pack writing each row to its painter slot, a random write per character's run of pieces. On a queue already in order the kernel screen says 2.41 ms instead of 5.31, so a frame whose emit expands its rows now sorts the collector first. The first pair tied: 20.64 → 20.29 ms. The gate read last frame's emitted-row count from a field the frame loop clears before the collect runs, so the presort never ran in a scene, and every unit test passed. Read from a field of its own: 20.52 → 15.82 ms (−19.7 %, E-138). The renderer read +18.4 % with its busy time per second unchanged: a saturated pre-render had been delivering fewer frames, so more of Pixi's steps now had a new queue to commit. A consumer of a faster producer.

Two things lost. The Adobe expansion in float32, four pieces to a vector (W27b), was +55 % in its kernel and 2.1 % slower in the scene, because that loop is bound by its stores, not its arithmetic; reverted. And Pixi's pose pack through the kernel, which a profile said was 71 % of Pixi's time in BunnyMark, tied at −2.0 %: in Chrome that packer costs about 2.3 ms a frame, and Node's 11 ms had overstated it five times. Meanwhile the bundles took the kernels gzipped: 310 KB of raw base64 became 81 KB.

## Saturday 24 October 2026 (evening) — Do the Kernels Add Up, and a Firefox That Was Not Firefox

Phase 6 was the question every kernel's own record left open: eighteen kernels, each measured alone, across four workers on one machine. Do they still win together? I cut the sitting short, so it became one pair per scene, all JavaScript against all WebAssembly on one build. Predator: pre-render 5.40 → 3.72 ms (−31.0 %), spatial 6.04 → 4.94 (−17.8 %), Pixi 3.86 → 3.53 (−9.8 %), and logic, which has no kernel, +1.4 %, inside its A/A limit. The particle stress scene −52.6 %. BunnyMark at 250 000 bunnies: Pixi 6.09 → 2.01 ms (−67.0 %), pre-render 14.05 → 8.75 (−37.4 %). I skipped leave-one-out: every winner has its own pair on record, and no worker gave a gain back here.

Covering what the kernels still handed back to JavaScript turned up two bugs. A bullet's owner column stayed 16 bits at 32-bit entity ids, so a shooter past index 65 535 was cut: its own bullets could hit it. And a scene with physics off could not spawn a type with a RigidBody at all; the spawn reset wrote fields only Box2D's heap binds, and logic threw on the first spawn. The bullet tick and the visibility gather work without physics now, in a block of memory of their own: 40 000 bullets, particle 5.09 → 3.29 ms (−35.7 %).

Then Firefox, where every kernel seemed to lose: in Playwright's Firefox 153, spatial +155 % and pre-render +106 %. It was the browser build, not the engine. A two-loop probe over shared memory ran its integer loop at 5.78 ns an element in Playwright's Firefox and 5.4 in the same binary started by hand, against 1.08 in release Firefox 158 and 1.07 in Chrome; the float loop 20.7 against 1.3. The same loops in JavaScript cost the same in all four. The runner drives the installed Firefox now, and there, on Predator, all WASM against all JS is pre-render −36.2 % and spatial −10.3 %. Physics read +26 %, but in three of four pairs it moved about twice the bodies on the WASM side, which I read as load. All 61 scenes boot in release Firefox. Safari is out: it does not matter.

At ten that night the JavaScript started to leave. Once a kernel's tests are green and its scenes boot, its JS copy moves under `tests/reference`, where its parity test compares against it, and its switch goes. By midnight the decals, navigation, mesh corners, shadow stamp, particles and spatial search had lost theirs, and booting found what the tests did not: the destructible-terrain scenes have a mesh layer with no geometry, which the first version of the mesh-corner change refused.

## Saturday 24 October 2026 (afternoon) — A World Bigger Than the View, and Two Ports I Did Not Make

A scene with a world much bigger than its view paid for every sprite in it: with the visible count fixed at 18 643, doubling the world from 250 000 to 500 000 static sprites took the collect from 2.03 to 3.70 ms, because the cull tests every one. Static scenery is opt-in now. A type that declares `static isStatic = true` does not move after it spawns, so pre-render bins those entities in a grid of its own and the collect walks only the cells that meet the view, drawing exactly what the linear cull drew (E-127). At 500 000 sprites with 2.5 % in view, pre-render went from 4.23 to 1.35 ms (−68.0 %). Pixi's half of BunnyMark followed: a moving plain sprite changes only the 16 bytes of its pose, so the packer writes its other 44 only when something changed, and at 250 000 bunnies the renderer went from 4.95 to 1.70 ms (−65.6 %) and pre-render from 9.21 to 7.01 ms (−23.8 %).

Most of the afternoon, though, was profiles saying no. The plan had the contact classifier going to C. On the hunt scene it was 63 % of logic, but 55 % of that function is the game's own `onCollisionStay`, which stays JavaScript whatever classifies, and 35 % was the generation check. I had guessed scattered reads. It was the `Atomics.load` itself: read plainly, since a missed bump is caught on the next frame's walk anyway, the stay loop got 31 % faster in its kernel and the scene's logic went from 4.12 to 3.59 ms (−12.9 %, E-131). The port was dropped. The next one, compound outlines in WASM, was 0.6 % of pre-render even in the worst case, and that trace pointed elsewhere: Pixi's self-lit batch wrote every fill triangle as three fresh vertices, though a ring's vertices are shared by about three triangles. Indexed, the same 142 triangles come from 152 vertices instead of 352, and Pixi went from 3.36 to 2.88 ms (−15.6 %, E-135).

Predator's profile gave the shadow stamp as 46.7 % of pre-render, and in it a sort nobody read. With `maxShadowsPerEntity` each light's kept casters land in slots that order themselves by distance and light index, whatever order the casters arrive in, so sorting them first changed nothing (E-133). Without it Predator's pre-render is 12.0 % lower. A screen also found SpawnStorm warning 470 times a second that `createBody` had failed, when it had only lost a race with a despawn: warnings 112 083 → 0, and physics −6.9 % while holding 2.2 times the bodies. And scenes past 65 535 entities, which had been taking the JavaScript spatial search silently, run the kernels at 32-bit ids now (W8b): 70 000 stationary entities, spatial 18.6 → 12.2 ms (−33.0 %), and a scene may hold 500 000 entities instead of 300 000.

## Saturday 24 October 2026 (late morning) — Kernels Meet Their Scenes

By eight, agents had screened another round of kernels in Node. A Node win is not a scene win, so the rest of the morning put each on its own scene in Chrome, against the same build with only its switch off.

The biggest was the sprite collect, 70 % of BunnyMark's pre-render. Without physics it already had what it needed in the render-queue memory: 5.25 → 4.74 ms (−9.4 %). With bodies it has to read poses Box2D publishes, so the render-queue memory now lives inside Box2D's own memory (Phase 4), a block the physics worker allocates at boot, with Transform, Collider and both pose buffers beside the queues. One kernel reads a body and writes its row with no copy. Predator's pre-render went from 4.36 to 3.76 ms (−13.3 %, no pair worse).

The pairs said what a kernel's win is worth: its share of the worker. The bullet tick in C took the bullet scene's particle worker from 4.84 to 3.17 ms (−33.9 %). But the particle lists in float32 were +49 % in Node and −1.5 % in the scene, since the lists are a small part of the step by now.

Pixi's sprite pack in C came back too (E-123). I had reverted it on Friday because logic got 6 % dearer, in a worker it cannot reach, and blamed a faster Pixi overlapping logic. On one build, with a switch the only difference, the price showed on every other worker: physics +9.5 % and spatial +6.3 % in all four pairs. The other difference was where the upload read from: straight from the shared rows. Copied into an array of Pixi's own first, the price vanished and the renderer kept −10.6 %. Probably Chrome copying shared-memory uploads on other threads; I did not trace it.

The gate changed twice. Workers keep exact running totals of the frames they publish, where the runner sampled one frame in six; and an A/A that swung every worker 5 to 15 % together taught me to read each worker against the median of the others in the same pair, which brings that A/A down to 2 to 7 % a worker. Read so, the batch passed at eight pairs: pre-render −17.9 %, renderer −6.4 %, no pair worse.

In the small hours, before any of this, Box2D's memory became a per-scene setting, 128 MB by default instead of a fixed 512, since no shipped scene peaks above 89.7 MB, and the version number stopped counting commits: only `npm run release` changes it. Over the morning, pools of particles, decorations and bullets learned to pass 65 535 slots; 200 000 particles ran in Chrome at 60 frames a second.

## Saturday 24 October 2026 (morning) — BunnyMark's Persist Frames, Four Agents, and a Folder That Moved

BunnyMark draws 250 000 bunnies, and on almost every frame nothing about them changes but their positions, which the collect already wrote. Pre-render still walked all of them twice to make sure, and once more after any frame where something did change. All three walks are now one C call in the same memory as the queue, then one walk instead of two, and finally a walk that leaves alone the shadow terms of a scene with no shadows. Pre-render went from 6.1 to 5.2 ms.

Four agents worked in parallel on four more kernels: grass sway, decal stamping, mesh corners and the navigation flow fields. I ran their timings one at a time. All four won; the flow field search runs sixteen times faster than the JavaScript. Grass sway is wired, and runs in its own corner of the render-queue memory.

Then a Predator gate said everything got slower, physics included, which none of the changes touch. The gate runs the new code from the main folder, and an agent was editing files there. The gate can now take the new side from a worktree of its own, so the agents can keep working while it measures.

## Saturday 24 October 2026 (small hours) — The Shadow Stamp in C, and a Minimized Window

The shadow pass was half of Predator's pre-render once the emit went to C: every light gathers the shadow casters in its range, keeps the closest ones, and each kept caster is copied into the stamp queue with the light. All of it is now one C call on the render-queue memory, the same bits out, down to which caster wins a tie. In its kernel it runs twice as fast as the JavaScript; in Predator pre-render went from 5.29 to 4.69 ms, 10 % with every pair agreeing.

The night's real lesson was the gate. One sitting said physics got 18 % slower from a pre-render change, which cannot happen. I had minimized the Chrome window the benchmark opens. With the flags the bench launches Chrome with, the page never finds out it is minimized, but Windows slows the window down anyway, and for half an hour every sitting measured that. The runner now asks Chrome four times a second whether its window is minimized, puts it back and measures that run again, and restores a window that opens minimized. Measured again that way, the emit and the stamp both held. An A/A still leans one way, so the gate has one more ghost to find.

## Friday 23 October 2026 (late night) — The Emit in C

Pre-render's emit writes the render queue: every visible sprite and grass blade gets its pose, scale, tint, texture and shadow terms copied into the columns Pixi draws from, and every animated sprite's clock moves on. In Predator that is about a fifth of pre-render, and E-98 had already taken the JavaScript as far as it went. The next step was C.

The first kernel sitting tied: 882 against 885 calls a second, both sides stuck at 47 nanoseconds a row. The same kernel on a small population was twice as fast as the JavaScript, so something in memory was eating it. It was the queue itself. My bench gave it 32 768 rows, a power of two, which puts every float column exactly 128 KB from the next, and every column of a row in the same cache set. At 33 000 rows the JavaScript got 11 % faster and the C 2.4 times faster. Predator's real capacity, 119 298 rows, does not alias; the bench now uses it, and the C runs the emit 2.17 times as fast as the JavaScript, with the same bits out.

What made it doable tonight is that the emit needs no physics memory: the collect already writes the poses into the queue, and the queue already lives in a WebAssembly memory for the pack kernel. What had to move were the components the emit reads, SpriteRenderer, ShadowCaster and the decorations, and a component could only bind from byte 0 of its own buffer. Now it binds at an offset, and those three live in the render-queue memory with the emit's own state beside them. The kernel writes the sprite and decoration rows; particles, glows and bullets are listed and written after it in JavaScript, so a frame with a few bullets still goes through C. Thirty frames with and without the kernel come out byte for byte the same.

In Chrome the emit went from 1.24 to 0.92 ms, less than in Node, because in the game those columns arrive cold from the logic workers. Predator's pre-render went from 5.05 to 4.67 ms over eight pairs. The gate called it a regression on spatial, which barely reads what moved; a pair with only the kernel switched off did not reproduce it, and an A/A, the same code on both sides, called a regression too, on the renderer, at 6.6 %. Tonight this machine moves one worker or another by 4 to 8 % for no reason, so the owner's sign across sittings is what I read, and finding out why the gate drifts is now on the list.

The next prize is in plain sight: the shadow pass is half of Predator's pre-render.

## Friday 23 October 2026 (night) — Animated Sprites Keep Their Persist Frames

The render queue has two buffers that alternate. When one buffer's frame moved an animated sprite on to its next frame, the other still remembered the old one, and its persist check gave up: in a scene of animated sprites nearly every frame was a full emit. A test with two sprites on different periods kept 20 frames of 60 on the persist path. The check now gives that row the current frame's texture, the one the full emit would write, and carries on: 58 of 60, and the two full emits are each buffer's first frame. A new stress scene, 100 000 civilians walking on the spot at different speeds, all in view: pre-render 8.89 → 7.10 ms, −19.3 %.

The Predator gate for this and the two collect changes before it said "regression" twice, and both times it was the machine. Four pairs: pre-render +7.1 %, physics +14.3 %, every worker worse, while other work ran beside it. Eight pairs on an idle machine: pre-render −0.3 %, and spatial +6.8 %, a worker none of the changes reaches. Then an A/A, the same code on both sides: one side came out 5.0 % faster in pre-render, four pairs of four, and 7.4 % faster in logic. Tonight, on this machine, a four-pair Predator verdict cannot see 5 %. The changes stand on their own scenes.

And this log caught up. It had stopped on 18 October with a sign bug in the painter; everything above that, and the Saturday below it, was written tonight from the commits and the measurements on record.

## Friday 23 October 2026 (evening) — No Headers, No Homework

I wanted a game to run on GitHub Pages without the person shipping it ever reading the words "cross-origin isolated". SharedArrayBuffer needs two headers on the page, and a static host cannot send them. The usual answer is coi-serviceworker, a service worker that adds them. This is the same idea, our own and narrower, and the engine does the setup.

`weed-sw.js` adds COOP and COEP to page loads and to worker scripts, and to nothing else: images, sounds and WASM go straight to the network. `GameEngine` registers it before anything loads, waits until it is active, and reloads once. It never replaces a service worker the site already has. Every way it can fail has its own sentence in the error overlay: plain HTTP, a Firefox private window, the browser built into an app, a game embedded by another site, a missing file, another worker. The template's `npm run build` copies it next to `index.html`, and it is on by default.

The first bug it found was older than the plan. `new GameEngine()` built its presenting flag on a SharedArrayBuffer, so on a page without isolation the constructor threw a ReferenceError, and the message DEPLOY.md promised for exactly that page had never once appeared. The flag is a plain buffer there now.

Then the hard reload broke it, twice. The isolated page's COOP moves it into a new browsing context group, and that group gets a copy of the tab's sessionStorage. The marker that says "I already reloaded once" was cleared in the copy, never in the original, and a hard reload, which skips the worker and so has no COOP, sees the original. A hard reload within ten seconds of a first visit looked like a reload loop. The marker counts to two now. And in Chromium a reload issued while a hard reload is still loading comes back without the worker, while the same reload issued after `load` has it. The gate waits for `load`.

Eleven cases in Chromium against a server with no isolation headers, all passing: first visit two loads, return visit one, hard reload two, a stopped worker, real headers (nothing registered), a missing worker file, no service worker API, another worker owning the folder, an embedding site, plain HTTP, and the folder rule.

Then it failed in my own Chrome: "the page reloaded twice and weed-sw.js still does not control it". My DevTools had "Bypass for network" ticked, from some other day, and that box keeps every service worker off the page while DevTools is open. Through the DevTools protocol it reproduces exactly, three loads and that message; "Disable cache" does not. A player never has DevTools open with that box ticked. The message now opens with the box to untick.

On a first visit I could see the menu and the debug bar for about a second before the reload took them away. The engine now lays a black veil over the page from its constructor whenever it is going to try the worker, in the top layer so no z-index rises above it, and lifts it unless the page reloads. The smoke test hit-tests the page's UI every animation frame before the reload: exposed for 75 frames before, for none after. And the debug bar showed its bare HTML for two frames on every load from source, because its stylesheet is a fetch. It stays hidden until the stylesheet is in.

`npm run dev:sw` is the dev server without the headers, to see what a GitHub Pages deploy will do. Both dev servers now open with the logo, the URL, how that mode isolates the page and whether hot reload is on, and they log only failed requests: a demo page asks for hundreds of modules, and the banner was gone in a second. From source the engine looks for `weed-sw.js` at the site root, because its workers load from `/src/`. All of it is on `main`.

## Friday 23 October 2026 (afternoon) — Lights Per Frame, Not Per Light

Raycasted lighting cost Pixi per light. Each light drew an umbra disc and a visibility fan as two meshes, each with its own uniforms: over 700 draws a frame in `visPolyStressScene`, and most of Pixi's step was Pixi's own work per draw, the shader binding and the buffer bookkeeping. The light's terms became vertex attributes, and every light's disc and fan went into one mesh, in light order, so the additive blend sums in the same sequence. Renderer 5.47 → 1.36 ms, −75 %, and Pixi's garbage 36.5 → 8.7 MB/s. Pixel-identical on WebGL and on WebGPU.

What was left was the self-lit pass, each occluder's own footprint lit again, with a transmit wedge behind occluders that let light through. It was still a render call per light, 46 % of what remained. The scene could not show it: the engine caps self-lit fills at 512 a frame, which gave only a few dozen lights a pass. With the cap raised to 65 536, the same move, one mesh with every light's fills and then its wedges, took the renderer from 3.40 to 1.20 ms, −65 %, and the garbage from 8.7 to 1.8 MB/s. The rest of that was one call: `_emitTransmitWedge` took nine doubles per occluder per light and boxed them all, even when it returned at its first line. Through a module array, 6.8 → 0.3 MB/s. No committed scene had a transmit wedge in it, so the stress scene grew a `?block=` knob, and the lockstep visual suite now holds both lighting scenes pixel for pixel.

Before that, the visibility sweep itself stopped making heap numbers: 37.0 → 2.7 MB/s, pre-render −4.1 %.

Adobe Animate characters write their pieces into consecutive queue rows under one sort key, and the painter radix sorted every piece. It sorts the runs now and expands them, the same order a stable sort of every row gives: pre-render −9.8 %. The pieces and every plain sprite also wrote zeros into the tile columns every frame, though only a repeating sprite ever writes anything else there: those zeros are written only once something has tiled, −10.2 %. Hoisting the piece loop's 23 columns into locals made it +3.6 % slower, four pairs of four. Twenty-three more live values in a function that size spill. It went back.

The rest lost. Caster positions in bin order for the shadow stamp tied in its kernel; the stamp's loads were cache stalls, not arithmetic. Splitting the decal pixel loop by blend mode tied; TurboFan already handled the branch. The decal stamp in plain C tied JS, 50.2 against 49.9 ms; the loop is bound by its bytes, and what is left there is SIMD with a tolerance, or the GPU. Pixi's own sprite pack through the WASM kernel made the renderer 9 % cheaper and logic 6 % dearer, seven pairs of eight, in a worker it cannot reach. A faster Pixi overlapping logic is still a slower Predator. Reverted. And every kernel rebuilt with the optimisation flags came out byte-identical or tied: the pinned clang already did it.

## Friday 23 October 2026 (late morning) — 250 000 Bunnies: Pre-render From 21 ms to 6

BunnyMark at 250 000 sprites. The first number was wrong: pre-render read about 5 ms because a frame skipped for backpressure published a step of zero, and the average mixed those in. Counted per frame that built a queue, it was 21.7 ms.

Pixi first. Uploading 24 of the 68 bytes a sprite carries (garbage on screen, a ceiling, not a change) halved its step. So the pose-interpolated sprite became two streams: the pose every frame, the statics only when pre-render says they changed. Renderer 13.6 → 3.2 ms, and the page went from 55 frames a second to 44. A fast Pixi was handing the GPU frames faster than it could finish them, and the browser dropped what it never showed. Pixi now waits on a fence two frames back before it draws: presented frames 54.8 → 59.9 on WebGL, and +38 % on WebGPU, which counts finished work against submitted work. On top of that the split was renderer −67.7 % with the page at 60. The pair runner judges presented frames now; a renderer that gets faster by dropping frames is not faster.

Then pre-render, six steps, none of them WASM:

- The Y-sort line was computed for every sprite though BunnyMark does not Y-sort: −36.4 %.
- A frame where only the sprites moved still ran the emit loop just to count the rows: −3.7 %. On the way, a bug: sprite animations froze on those frames, because the emit loop was the only place they advanced.
- A sprite with no layer mask went through `collectRenderable`'s type dispatch and bit scan to land in the one collector it always lands in: −14.2 %.
- The poses went into a stash and were copied into the queue; with no Adobe row in the frame they now go straight into the queue's columns: −14.1 %.
- The collect called `_writeRenderable` per sprite, and each call re-read a dozen fields from `this`. The loop writes those rows itself, the columns taken once: −15.8 %.
- `_displayPose` was a call per sprite, for a branch a sprite without a body reduces to three loads. Read inline: −18.4 %.

21.7 to 6.07 ms per queue, every step better in at least three pairs of four. What cost the time was dispatch and loads, not arithmetic. Parity tests hold each step to what the general path writes, column by column; two mutants of the collect fail them.

## Friday 23 October 2026 (morning) — Garbage First, Then the Pack in C

The morning was heap numbers. The sampling heap profiler now reaches every worker the page starts, the Box2D thread included, and a Node version of it shows the same allocation sites in a kernel.

The bullet and ray path made 279 MB/s in the particle worker. The cause is a V8 rule the code kept breaking: a double passed to a function TurboFan does not inline becomes a heap number, and the global `Infinity` in a branch that never ran turns the variable it merges into into "any value". The traced ray lives in a module `Float64Array` now and only integers cross the calls: 2.1 MB/s, the bullet stress −26.6 %. `castAll` reuses its results: the ray stress logic −25.8 %. The same rule, over and over: sort keys passed per renderable (22 MB/s to 0.05, −4.0 %), `Atomics` results outside the small-integer range, which Chrome returns as heap numbers (the body dirty words became 16-bit halves: logic −4.0 % in the spawn storm), body creation through a 25-field options object (24 MB/s to 0.4, a tie), a closure per spawn (a tie), `setSprite` building a cache key string per call (−3.1 %), and the public `Ray` methods, too big to inline into game code (17.6 MB/s to 0.3, a tie).

Then the first big WASM win on the render side. The render queues moved into one `WebAssembly.Memory`, and the instanced-row pack went to C: 3.1× in its kernel, but only −3.5 % in the painter stress scene, because at 300 000 rows the pack was bound by its gather, reading 18 columns in painter order across a 14 MB queue. Reading the queue in order and scattering each row to its slot: −18.3 %. The same scatter in Pixi's JavaScript pack was +6.4 % and went back.

Predator gated each batch. One gate flagged physics +3.6 % on a change that cannot reach physics; the second sitting said −7.9 %. Across the day's gates Predator's physics moved from −9.3 % to +6.7 % with nothing reaching it. That is the floor of what a Predator gate can see.

## Friday 23 October 2026 (small hours) — Half the Particle Worker in C

Three WASM kernels shipped before six. The spatial candidate gather: the cell walk, the dedup and the range test, in double, the JavaScript arithmetic, for a whole batch of entities per call. Predator spatial 5.20 → 4.21 ms, −18.6 %, six pairs of six. The particle integrate, `ParticleComponent` living in a `WebAssembly.Memory`, the dead list drained back through JavaScript in its order, and rotation through fdlibm compiled in: the particle stress −31.3 %, the state identical after every one of 60 frames. The active and visible particle lists, 16 slots at a time with empty blocks skipped: −15.1 %, and +1 070 % in the kernel on Predator's sparse 10 000 slots. Sorting each gather batch by home cell first kept the cells in cache: boids spatial −8.4 %.

Two smaller ones. Adobe Animate assets are looked up by id, not through their name and a string-keyed map: −9.6 %. Box2D reads its clock through `emscripten_get_now` instead of WASI's, which made a BigInt per call: a tie, kept because it removes work nobody reads.

The plan for what comes next got its map. A sweep profiled every scene the way the first premise question profiled four, and added the decal stamp, the Adobe Animate emit, the Box2D glue and its clock reads to the candidates. And the decision that unblocks the biggest of them: the engine's shared data will live in Box2D's memory, so a kernel can read bodies without a copy.

## Thursday 22 October 2026 (night) — Questions Before Any C

I wanted to know which hot loops would be faster, or more predictable, in WebAssembly, and I wanted the answer to be measured one loop at a time before any of them met another. The record already said when WASM pays. On 6 October a SIMD publish that copied its data in was +126 % in its kernel and made Predator's logic 9 % worse; the same publish working in place cut Predator's spatial 14.6 %. SIMD did nothing for a gather. So the rule going in: the data already lives in WASM memory, one call does a batch, and the loop needs something JavaScript does badly.

The plan, E-76, set its rules before its first kernel. Freestanding C, built by one script with pinned flags, maths in double wherever JavaScript does it, no fast-math. A kernel owns no memory: one import, the memory, no start function, no globals, no data, a check after every build that says so. One memory map, every region on its own cache line. One loader that refuses any other import. One switch per module, so a bench can time both paths in one build. A coexistence test runs three modules in four threads against canaries and must match the solo runs byte for byte. Kernels are timed against the shipped JavaScript, never a copy, alternating sides, warmed to TurboFan; Node screens and Chrome decides. My first numbers were on battery, which halved the clock. The rest are on AC.

The first defect was in the module already shipped. It had been built by emcc with a command nobody recorded, with WASI imports, a start function that wrote at address 1028, and a stack pointer inside the 128 KB header. A second module in that memory would have collided with it. The freestanding rebuild went from 1 354 bytes to 876.

Five questions. Where the time actually goes, profiled again after the morning's import fix, because every share on record predated it: Predator's spatial neighbour search was 61.8 % of its worker, Pixi's pack 33.9 %, the decoration sway 45.1 % of the particle worker. Whether compiled fdlibm matches `Math.*`: in Node atan2 matched; in Chrome none of them did, each off by one ulp in 3 to 17 % of inputs, but sin and cos agree after float32 rounding, so a float32 rotation can stay identical. What a call into WASM costs: about 4 ns, free per batch or per light, real per entity. How close each shipped loop is to its floor. And whether the shipped float32 publish agrees with the double JavaScript path: on 35 million real candidate pairs over 45 Predator frames, it never disagreed; on three million pairs placed one float32 step from the range edge, 0.9 % did. The C went to double the same night: 571 bytes, and in Chrome, on Predator's rows, a little faster than float32. Its Predator gate was neutral.

## Thursday 22 October 2026 (evening) — The Source Was Slower Than the Bundle

Predator ran faster from the bundle than from source, in every worker: pre-render 12 % faster, physics 6.5 %, spatial 3.8 %, the renderer 3.3 %. Same code. The difference was the imports. A native module import is a live binding: a cell read at run time with a check that the binding exists, which TurboFan cannot fold. webpack turns the same import into a getter it inlines and folds away.

Four hot modules now copy their imports into module constants, and a test fails if one stops. From source: spatial −16.2 % and pre-render −22.7 % in the minimal tick, three of three. Predator: the particle worker −27.6 %, six of six, and the bundle got faster too, −17.9 %. Copying into locals at function entry did not reproduce. Self-contained workers made the bundle 64 % bigger and went back. None of it shows in Node.

On the way: the seeded random kept its state in a double that passed 2⁵³ at call 4 917 760 and stopped being mulberry32 from there. The state is an `Int32Array` now, and the first 4 917 760 numbers are unchanged.

The visual editor got a plan, no code: for me first, inside the debug panel, the fastest in-page version before any bundle. A level is a scene file. The first milestone is to open the platformer, press E, drag a platform, widen it, save, reload, and still have it.

## Thursday 22 October 2026 — Save, Reload, Keep Playing

Hot reload that throws the game away is a page refresh with extra steps. Now a change saves the scene, reloads, and restores it, every entity at its own index with its plain fields. Boids had lost all 40 000 boids on the first try; thirty demo scenes came back identical after the fix. Then better: a changed game script is swapped into the running page and into every worker, with no reload at all. On Windows, reading a file moved its last-access time and pinged the watcher, so the page reloaded while it loaded; it pings only when the content changed now.

Spawning had too many doors: `scene.spawnEntity`, `game.spawnEntity`, `GameObject.spawn(Class, cfg)`. There is one now. `Enemy.spawn(cfg)` returns the instance or `null`, `Enemy.despawn(entity)` and `Enemy.despawnAll()`, the same on every thread, and the page holds the same instances the workers do. 123 stress-scene call sites moved. A pinned entity's collision callbacks and messages run on its own worker. Seven demos could not run from the bundle at all; the blob loader had three bugs. `setAnimation` with the animation already playing built a string every call: 7.5 million calls a second to 48 million, no garbage. Two older bugs surfaced in this work: spritesheet ids followed load order instead of declared order, so ants drew as fire, and an active list lost an entity whose index was reused at once, so Predator's flashes froze.

## Wednesday 21 October 2026 (evening) — An API I Would Want to Use

I went through the API as someone writing a game would, and said no more often than yes. No engine UI or text, no auto-generated fields, no input action maps, no restructured `static config`, no Tiled object spawning for now, no timers per entity. The rules that came out of it: an instance method asks about its own entity, and asking about another is a static that takes the index; a condition that repeats warns once, not per call; a duplicate API is deleted and its callers moved, no aliases.

What went in: `this.is(Coin)` and `GameObject.is(other, Coin)`; `applyForce`, `applyTorque` and the impulses on the entity itself; `setDisplaySize`, `collider.fitToSprite`, `flipX`; `loadScene(url, { data })` with progress; `onSaveGame` and a per-entity save filter; entity messages, `sendTo` and `onMessage` through a shared inbox; tweens with delay, repeat, yoyo and a callback, cancelled on despawn; `onAnimationEnd`. Workers print a game's `console.log`; a throw in game code names the entity and no longer stops the worker; a full pool warns once and counts what it dropped; the SharedArrayBuffer error names the two headers. `npm create weed-game`, a first-game guide that builds Coin Rush, a deploy guide, and a page for people coming from other engines.

## Wednesday 21 October 2026 (later) — One Undeclared Field

One field, written for the first time after the frame loop had started, reshaped the pre-render worker's object, and every method that had seen the old shape deoptimized: 688 deopts of one code object over about eight seconds. Declaring 47 pre-render fields and 52 Pixi fields in their constructors took pre-render's deopts from 726 to 221, and the particle-emit stress 9.6 %. The same lesson had a second half: a field declared `null` that later holds a typed array is typed "any value", and per-entity code that tests it pays: starting it as an empty array of the same class was +17.7 % and +17.8 % in the emit kernel. Both are rules in CLAUDE.md now, with an audit script.

Garbage, in Chrome, where Node showed none: pre-render made 30 MB/s of heap numbers through a pose scratch object and comparators that returned `a - b`. A typed scratch and comparators that return a sign: 0.27 MB/s; the scratch alone took Predator's pre-render down 8.7 %. The contact "begin" set became a stamp per slot: Predator logic −9.5 %. The particle ease function shrank from 717 bytecode bytes to 245, under the 460 TurboFan inlines: +22 to 29 % in its kernel, minor GCs from about 15 per thousand steps to none, the tween stress −10.3 %. Audio `play()` had started walking its bus list on every call, a regression of ten times; −86.6 %. A save of 4 000 entities encodes in 83 ms instead of 345, byte-identical.

A turned camera culled with an axis-aligned box twice the size of the view at 45°: sprites tested in view space now, 30 589 queued to 15 997, pre-render −38.3 %; particles the same way, −29.4 %.

Lost: a getter profile that got slower, three spatial kernels −4 to −10 %, a wait that only moved between workers, a Box2D build without its thread pool (a tie). Removing the pack's fast path made the renderer 18.7 % worse in Predator, which is why it is there. `Time.scale` above 2 now really runs more physics, up to four steps a frame; at scale 3 Balls physics is 7.0 → 11.5 ms, the work it used to skip. The merge to `main` was gated on Predator and failed once on a load key `main` did not publish before passing on matched load.

## Wednesday 21 October 2026 — Compound Shadows at a Third of the Cost

A light near a compound occluder, rings built of many fixtures, was the slowest thing in the lighting path, and the review had left it open. Five changes, every one bit-identical against a golden or a parity test. A compound-only light merged against its circle placeholder three edges per bin: pre-render 6.47 → 4.07 ms. A cos/sin table for the polar bins: 4.03 → 2.32 ms, so 6.47 to 2.32 for the two. Each sweep edge tests only the rays inside its own arc: +1 451 % in the merge kernel, the boxes variant 11.61 → 3.46 ms, −69.8 %. The outline rastered in chain order, reusing the previous edge's angle: −20.8 % with 64-segment rings; its first version crossed TurboFan's 460-byte inline limit and lost 7 to 14 %. The merge without atan2 was a third cheaper inclusive and tied in the scene. The compound edge table went into typed arrays: rebuilds 12 to 18 times faster, the remesh-every-frame renderer −29.2 %. A sparse array of solids had fallen into dictionary mode; filled densely, lookups went from 35 to 108 million a second.

## Tuesday 20 October 2026 — A Review of Forty-Seven Commits

Forty-seven commits from 17 to 20 October, read line by line and turned into a plan: 29 bugs, 12 measurement defects, 11 pieces of dead code, 13 duplications, and the GC, deopt and speed items. 28 of the 29 bugs were fixed the same day, one commit each, a failing test first wherever Node could show it, and the test checked by breaking the code it guards. A headed smoke run of the planet, the terrain and the city after each batch caught one regression of my own.

The ones a game would have felt. A sound freed on the audio thread stayed on its bus's list, so another bus reused the slot and a quiet click could drop while a louder one stole an explosion. Chain colliders solved the ray with a negated denominator: real hits missed, rays pointing away hit, and the old test expected the wrong answer. Sprites flickered at 30 Hz after one tint change, because one dirty flag served two alternating queue buffers. Traffic cars steered toward what they were avoiding. A body spawned into a slot could be created under the old generation, then destroyed and recreated, dropping its joints. Skinned polygons weighed one to four times the mass they were given. A throw during a restore hung the load forever, and a save could catch a physics step half done. `despawnAll` never freed fixtures, so every load leaked the terrain's. No cull handled a rotated camera: at 90°, two bands of about 200 pixels drew nothing, and the planet scenes rotate every tick. Clicks used the eased camera, 90 pixels off at 600 px/s.

Then the waits. A synchronous overlap or ray query from logic only woke physics if it was an AABB query; anything else waited a whole physics frame. Logic was 16.6 ms of which 16.5 was waiting. Every query kind wakes it now: 2.9 to 3.4 ms, −82 %.

Two rules came out of the measuring. Merging three copies of a light packer through one helper ran 10 to 30 % slower, and one `if (turned)` inside the loop cost 21 %: the copies stay, tied by a test. And the test suite's random crashes were each Box2D test instance committing 512 MB; free commit fell from about 6 GB to 0.2. One shared instance, and the suite went from 13.6 s to 10.2.

## Monday 19 October 2026 — Rings That Cast Shadows, and Fingers

Each edge of a moving compound solid was its own occluder in the light sweep. A 512-bin polar nearest-hit replaces them: the compound stress, 40 moving rings and 24 moving lights, pre-render 37.9 → 6.9 ms. Clearing a body's shapes read 32 ids and stopped, so a body with 96 shapes kept 64 of them; the WASM does the work now, which made it slower to clear and correct. Closing a spawn window scanned every pending flag; a list of the marked slots is about 1 150 times faster at 65 536 entities.

The mouse became pointers: the cursor, a pen and up to four fingers, `isDownAt`, `pinchRatio`, the pinch centre. Particles can light the scene, one additive quad each, `lighting.particleLights`. Saves learned shared resources, chains, fixtures, meshes, navigation, time and tweens. Box2D's thread pool stopped starting four threads before anyone asked, the cap went from 4 workers to 32, and the option is `numberOfPhysicsWorkers`. The Box2D planet was rebuilt on the destructible terrain's grid: 4 182 lines deleted; chunks that break off become loose islands, and the ship carries lights.

## Sunday 18 October 2026 (evening) — Every Worker Was Waiting for the Screen

A new campaign, and its rule: every hypothesis gets a probe of its premise and a named primary before any run. The first probe found that `WAIT_MS` had been published as zero and never incremented anywhere. Measured for real, every worker was idle 75 to 99 % of the frame, and step plus idle came to 16.67 ms on each: they were all paced by the screen. A shared frame clock showed it from the other side: over 302 Predator frames every worker started within 0.06 ms of the main thread. The idle is the vsync. Running without the frame limit made pre-render 4.8 % slower.

Moving the sprite pack from Pixi to pre-render made the renderer 36.6 % cheaper and the slower of the two 12.6 % slower: pre-render is the critical path. Caching the shadow stamp's cell won 79 % in its kernel and lost 3.1 % in Predator; a 52 KB table traded divides for cache misses. Four allocation hypotheses in a row were wrong, so allocation count stopped being a reason to try something. A 32-bit entity id costs 1.73 times the 16-bit one, because the key becomes a double. Four Box2D threads are confirmed: Balls physics 10.7 ms with one, 5.8 with four. And the September regression that had "no mechanism": the changed function ran only on logic, but it wrote shared memory that three other workers read. "Worker X cannot run this code" is not "worker X cannot be affected".

## Sunday 18 October 2026 — Sprites That Sort The Way They Draw

Little City, zoomed all the way out, entities flickered for one frame now and then, fighting over a zIndex. Not Predator, not at the same zoom. Deleting the people, the cars and the trees did not stop it, which ruled out almost everything I would have guessed. Two defects, and they are one defect: the Y-sort line and the Y-sort order were two different ideas about what a sprite is.

The order first. The painter does not re-sort every frame. It keeps last frame's order, pulls out the slots whose key changed, and merges them back. The rebuild path, `radixSortIndicesBySortKey`, buckets on `ord >>> shift` — unsigned, correct. The merge compared `ord` directly, and `ord` is a JavaScript number with bit 31 set for every **positive** float key. Read as a signed int32, every positive key was *smaller* than every negative one, so half the city sorted behind the other half. Keys are `Math.round(footY) * 128`, so a key goes negative the moment an entity sits above the world origin. Little City's world is 4992 tall and its camera is free, so `minZoom` makes the view exactly the world height and `latchCamera` pins the camera to `y = 0`. World `y = 0` lands at the vertical middle of the screen. 170 queued rows carried negative keys, 22 of them within ten pixels of the origin: houses and trees, on the wrong side of their neighbours for a frame. Predator's squad camera stays inside the map, so its keys are all positive and the identical code is correct there. That is the entire difference between the two scenes.

One frame, and only one, because `painterSameSet` takes the reinsert path only when the visible set size is unchanged. Change the size and it rebuilds by radix, which was never wrong. Right, wrong, right, wrong — and only the rows that had actually moved changed, which is why it never looked like a sorting bug at all.

No trace and no benchmark for this one. I read, then replayed the real `sortKey` column out of the shared render-queue buffer through the real painter functions, in the page, over live frames. Twelve rebuild frames, zero inversions. Eighteen reinsert frames, eighteen inversions, every one of them at the sign boundary and never between two keys of the same sign — which is the shape a wrong comparator makes and nothing else does. In Node, against the shipped module, 500 frames with every key positive came out sorted 500 out of 500; 500 frames with half the keys negative came out wrong 499 out of 499. The fix is one call: `floatBitsToOrd`, already in that file, already carrying the `>>> 0` the merge's private copy had dropped.

Then the part I do not like. Sixteen painter tests were green the whole time, and the checker had the same bug: it compared `keysU32[a] <= keysU32[b]`, which is the ordinal order only while every key is positive. Every key in every one of those tests was positive. A reference that shares the bug is a mirror — the keyboard keymap said that on 14 October, and here it is again, in the test instead of the source. The checker orders by ordinal now, and the mixed-sign cases are the ones that matter. The suite went from 1039 to 1047.

The sort line had the mirror image of it. `inheritTransformRotation` says a sprite carries its own rotation instead of taking the body's, and three places honoured that: the emit, the pixi self-lit path, and the sort line. Before, only the sort line ignored it, and the fix was already sitting uncommitted in the working tree — I kept it. A `Car` sets the flag to 0, leaves `spriteRotation` at 0 so the sprite is drawn axis-aligned with its facing baked into the frame, and calls `setFixedRotation(0)`, which is the *free* flag, so the body steers. The sort line was therefore built from the steering angle while the sprite was drawn unrotated, off by `ox·sin θ + oy·(cos θ − 1)` — tens of world pixels at ninety degrees, changing every time the car turned. 300 of Little City's 9608 entities take that branch, all of them TrafficCars, so it was never dead code.

That function was a method on the worker, which is most likely why nothing covered it. It is `spriteSortFootY` now, in `sortIndexByKey.js`, next to the key it feeds, and it has eight tests. Two things I decided rather than asked. The feet-anchor early-out stays in the worker as well as in the helper: lifting it out of the worker would resolve a texture the early-out used to skip, and that resolver can warn. And the cached component arrays are dropped in `initialize()`, because a first call that arrived before they existed would cache nulls and silently pin every sort line to the pose for the rest of the session. Live, after both edits: 74 frames at `minZoom`, camera at `y = 0`, about 108 negative keys a frame, zero inversions.

The radix still has its own inlined copy of the transform. It is correct — it only ever feeds `&` and `>>>` — and it is the hottest loop in the file, so it stays, with a comment saying why it agrees with the merge. I did not benchmark the `floatBitsToOrd` call against the inline expression it replaced: 208 thousand reinserts a second on a 20k-slot moving set, and V8 inlines it, but that is a number from a loop I wrote, not from a scene.

## Saturday 17 October 2026 — Chains, a Gear Train, and a Camera With Manners

Box2D chain shapes came in, and a gear train to show them, and a scene where you drag a mesh's vertices along a chain. The camera got a deadzone and a shake. Time got a scale, with its own clock so the simulation can slow down and speed up, and the physics API a prismatic joint. The night before, the engine was pinned to Box2D 3.2.0: Balls physics 20 % cheaper at the same body count, the LiquidFun pass 3.7 % slower in its kernel, so the scoreboard as a whole was not a keep, and the pin stayed for the bodies.

## Thursday 15 October 2026 (later) — A Planet You Can Dig

I wanted the round planet from the old page. A million cells, a brush, a walker that sticks to the dirt, and water that sits in the holes. Box2D cannot be that grid. The ground is a bit array the scene owns. The picture is one world rectangle, and the scene shader colors it. WebGL and WebGPU each have a file. The engine does not know it is a planet. It copies bytes into a picture.

The call is the same shape as a uniform. `Layer.get('planet').updateTexture('cells', PlanetGrid.cells, x, y, width, height)`. The name is the picture. The array is the shared field the game just wrote. The rectangle is the part that changed. A private array, one thread only, is rejected. A compute pass that already writes that name is rejected too.

I asked where the time went. A stress picture, the whole thing every tick, put 89 % of the renderer inside the copy to the card. The JavaScript around that call did not show up. Asking for the one row that changed took the renderer from about 10 ms to about 0.17 ms. The brush already asks for the dirty chunk. There was no engine edit left in that trace.

## Thursday 15 October 2026 — A Mixer I Can Hear, and Then See

I wanted guns, voices, and music to be different things. One gain on the master was a mute switch with extra steps. A scene now names up to eight buses. Each one has a volume, a pan, a mute, a cap on how many voices it will keep, and a compressor. A louder shot on a full bus replaces the quietest voice on that bus instead of dying in a queue of slots the mixer will never play. The master sits after the buses, with its own compressor. `play` takes the bus name. `SoundManager.channel('sfx')` is the handle.

The Audio tab is the mixer desk. A status line for the context, the rate, the latency, the voice count, and how many plays were dropped. One card per bus, with a fader, a pan, mute, and the two sounds that bus is playing right now. Under that, the live voices, the loaded assets, and the stereo output: the history, the two peaks, and one RMS, because the level ring is not a stereo RMS. No icons. A colored edge on the card is enough. The fader you are dragging is not overwritten by the next refresh.

Then I asked where the time went. A stress scene that only calls `play`, 800 times a tick, put 96 % of the logic worker inside `_writeSlot`. The line was not the claim. It was the walk. Every play on the voice bus still visited the gun slots and the music slots to find out they were not voice. At 800 plays the step was 6.6 ms, under the 8 ms bar, so the knob went to 1200. Headed, live source, detailed stats off, logic was 8.8 ms.

Each bus now keeps the slots it actually holds, and the quietest voice and the one after it. A shot that is not louder than that minimum is a drop after one read. A louder shot takes that slot. The walk, when it still happens, is that bus's list, not the whole table. The worklet updates the list when a one-shot ends. The kernel, same voices left on the buses, same drop count, was 21 thousand calls a second to 262 thousand, five rounds out of five. The scene went from 8.8 ms to 0.28 ms. The fast side is under 8 ms. The baseline had cleared it, and the step got cheaper, so the keep stands. Predator is not that number. Last time this function showed up there it was 4 % of logic.

## Wednesday 14 October 2026 (later) — Make the Mesh Busy, Then Look

The gallery is eight pictures. It can show that `setMesh` and a rope and a polygon all draw. It cannot say where the frame goes. I wanted a scene that fills the vertex arena and then a trace of that scene, before another guess about what to speed up.

The stress scene is one mesh layer: rigid fans that only turn, grids whose vertices are rewritten every tick, ropes rebuilt every tick, quads with their own UVs, and a smaller set of boxes that still fill from the collider. Headless, the renderer sat at 2.4 ms, under the floor. Headed, the same scene was 3.8 ms, which is enough to judge.

The trace does not point at ear-clipping or at `Math.sqrt`. Half of the renderer's busy time is the upload of the instance buffer. A quarter is writing the three corners of each triangle whose vertices moved. The pose table was walking every triangle to store one pose per entity. A grid of 768 triangles was writing the same pose 768 times.

Walking that table once per run of triangles, instead of once per triangle, was 2.9 thousand calls a second to 11 thousand, and the table matched. Loading an entity's vertices once for the whole run, instead of once per triangle, was 28 % more calls a second, and every float matched. Dropping the unary plus on `writeVertices` was slower. That one stayed out.

Headed, after both edits, the renderer was 3.03 ms and then 2.76 ms. Against 3.78 ms that is about 23 % cheaper. The second window fell under 3 ms. The baseline had cleared the floor and the changed side was cheaper, so the keep stands. The upload of triangles that actually move is still half the trace. An indexed mesh would shrink that. It was not this change.

The write-up is [`MESH_API_TRACE_REPORT.md`](./reports/MESH_API_TRACE_REPORT.md).

## Wednesday 14 October 2026 (night) — Hand the Renderer a Mesh

`MeshRenderer` could already fill whatever the collider was. What I wanted was a mesh I write myself. Vertices, a subdivided plane, a rope, a polygon, optional UVs, in a shared arena the Pixi worker reads and gameplay writes. The Box2D worker does not bind that pool. If an entity has called `setMesh`, that geometry is what gets drawn. If it has not, the fill still comes from the fixtures. A debug overlay draws the triangles. Mesh Gallery is the scene that lines the cases up so they can be looked at.

The arena is first-fit spans. Replacing meshes of different sizes will fragment it. The upgrade, when many entities draw the same mesh, is one shared asset id. `MeshGeometry`, `setVertices`, `setPlane`, `setRope`, `setPolygon`.

## Wednesday 14 October 2026 — The Plan Was a Reading of the Source

The math-allocation audit started as a census of `src/`. Seventeen hypotheses, written down before a trace of the scene they were supposed to speed up. The first run measured the wrong scene. `npm run … -- --scene X` ate the flags, so a Predator command came back as Balls. The harness now refuses a capture whose body count and symbols are not the scene that was asked for.

Then the real Predator trace. Pre-render 8.4 ms, physics 7.9 ms, spatial 7.1 ms. Not one function from the math census is in it. Visibility polygons are absent. `Math.sin` is absent. Decoration sway is real and small, about 3 % of a worker that is 11 % of the frame. Physics is still 3.48 cores, and two thirds of that is `wasm-function[102]`, the mailbox, the same function disassembled on the morning of 1 October. The largest JavaScript costs are ones this plan never named: `packInstancedRows`, the neighbor walk, shadow stamping. The list and the machine agreed on almost nothing. That is why the trace comes before the kernels.

The morning was twelve bugs. None of them is a speed claim. The one that freezes the game: the renderer consumes a queue frame, then returns early because the GPU is unavailable, and the release lives in a `finally` that return never reaches. `renderQueueSync` stays put. Pre-render decides it is more than a frame behind and skips every frame after that, with no error. A looping sound pitched past its own length reads off the end of the channel. The sample is `undefined`, the interpolation is `NaN`, and the output clamp lets it through because `NaN > 1` is false. The audio context stays poisoned for as long as it lives. A sync Box2D query on the main thread calls `Atomics.wait` and throws a `TypeError` that names neither the thread nor `queryAABBAsync`. The query snapshot reader took the index before the count. Path reconstruction wrote one past its buffer. The decal dirty flag had two writers. A moved-body view could straddle two publishes. The list-update queue grew without a bound while its consumer was paused. The suite went from 812 to 873.

One of the cleanups shipped a bug the test agreed with. Caching `Object.keys` and `Object.values` of the keymap looks like the same list twice. Numeric keys `'0'` through `'9'` come out of `Object.values` first, as array indices, so the held state of `a` was written into the slot for `0`. The parity test built its lists the same way and passed six for six. A reference that shares the bug is a mirror. It now inverts the map and asks which key owns the slot, and it calls `updateKeyboardBuffer` instead of a transcription of it. `flattenKeyMap` does the pairing in one `Object.entries` pass.

I also repeated the worktree mistake from 30 September. `git worktree remove --force` followed the `node_modules` junction and emptied the main repo again. `npm test` stayed green, because `node:test` needs no packages. The sitting died later, on `Cannot find package 'playwright'`. A green suite does not mean the benchmark can run. `pretest` and `prebench` now resolve `playwright` before anything is measured.

What the hypotheses actually did:

The sway-frequency bucket is cached instead of recomputed per decoration. Kernel −18 % at 65 535 decorations, exact parity. The stress scene moved −5.8 %, four pairs of four, and the worker is under the 3 ms floor, so the product verdict is neutral. An earlier sweep of that scene was void. The decoration count in the command never arrived at the worker. Once the parameter landed, the cost is linear: 22.3 ns per decoration.

`collectVisibleEntities` hoists what the loop was rereading. The worker headline was −12.6 %. The loop that changed, `COLLECT_MS`, is −6.7 %. The gap is `EMIT_MS`, which jumps about 1.3 ms when the pose-only shortcut does or does not fire. The keep is the 6.7 %.

`gatherInstancedRows` copies each sprite row in a loop instead of one `subarray` per row. At the real depth, 45 568 rows, the kernel is 1.32×, and the output is bit-identical. A `PerformanceObserver` over that run counted zero GC events on both sides. The allocation story was the reason to do it, and there is no allocation in the number. The sprite-pack scene did not move a judged 3 %. It stays as a kernel keep.

`Math.hypot` against `Math.sqrt` of the two squares is about 16× in the kernel, at every magnitude from a thousandth to ten million. About 64 % of in-range pairs are bit-identical. The rest differ by a few ulps, inside float32. Hygiene. A decoration spawned at angle +0 skips `cos` and `sin`. The test is `Object.is`, so −0 still takes the transcendental and keeps its sign. The all-zero case is −24 % of that spawn microbench. The fully rotated case is +6.7 %. No scene. The Predator trace does not name `setRotCSFromAngle`.

The visibility polygon got four small edits and no sitting, because the trace names none of those functions. The constant end direction is hoisted. The ε samples use a first-order expansion. An arc of at most four steps uses angle addition. `normalizeAngleSigned` drops `%`. The gate was written down first: a three-circle fixture snapped from the old sweep must stay within 1e-4 world units. It passed. Comparing squared distances before the occluder square root did not ship. That extra branch already lost four pairs of four on 6 October, and Predator has no visibility-polygon vehicle that would show the loss.

Sorting packed spawn keys instead of a comparator was +147 % in the kernel at 256 items, and −0.6 % on the spawn storm, three pairs of eight the wrong way. Dropped. That sitting was also dirty: a toolchain check launched Chromium in the middle of the pairs. The gate no longer prints a percentage for a worker under 3 ms. Minus 21 % of 0.238 ms is not a result.

The decal dirty scan and the `castAll` comparator were left alone. The scan is also the early-out, and at 64 000 tiles it costs 0.57 ms. The ray stress that is actually hot is `castRayClosest`. It does not run that sort.

Balls lockstep had been failing on both sides of the board. `spawnBalls` scheduled 9000 `setTimeout`s, and headless Chromium did not get them out inside 120 seconds, on this tree and on the tree the audit started from. The balls are created before the flush now. Lockstep passes. Physics is 8.013 ms to 7.997 ms, a tie, 9004 bodies awake on both sides. The scoreboard against that morning's revision is still not a faster engine. LiquidFun, the coupled liquid scene, and decal blit came out a few percent more expensive. A first pass had also blamed the ray, the tilemap, and the painter radix. Those files were not edited, and a second sitting of them flipped sign. The keeps that belong to this day are visPoly's pre-render and the sway-bucket kernel.

The essay is [`MATH_ALLOC_AUDIT_IMPLEMENTATION_LOG.md`](./reports/MATH_ALLOC_AUDIT_IMPLEMENTATION_LOG.md). The rows are in [`HYPOTHESIS_LOG.md`](./HYPOTHESIS_LOG.md).

## Friday 9 October 2026 — Count a Particle Pair Once

`FindParticleContacts` walks the nine neighboring cells and never checks that it is standing in the particle's real cell. Two diagonal cells can land in the same bucket, and the pair is pushed twice. The filter marks only those aliases. Contact count unchanged, 25328. One worker got 16 % more expensive in the microbench. Four workers, 3.6 %. Balls physics +0.9 %. The liquid stress +1.5 %. Both scenes tie on load. It stays because the pairs were wrong. The step did not get cheaper.

## Monday 6 October 2026 — One Wait for Three Thousand Rays

The campaign opened on a Predator A/A that was neutral, and on the same mailbox as 1 October: three helper threads at 100 %, `wasm-function[102]` still about 60 % of them. The pool stays at four. The other obvious lever was how many of our own workers to run, and every change made a worker it did not own more expensive. Two spatial workers cut spatial 35 % and raised the renderer 8 %. Three logic workers cut logic 16 % and raised the particle worker. One logic worker nearly doubled logic. The default stays at one spatial worker and two logic workers.

A synchronous `queryAABB` posted from logic after the physics step sat inside that step until the next animation frame. The stress was 16.6 ms of logic for 201 bodies. The physics worker now wakes on the shared status and services the query between frames. Logic fell to 0.15 ms. Predator did not move. Leaving that wake armed all the time made the LiquidFun query worse, physics +4 % and logic +15 %, so the always-on form went back. The keep is the query that waits only when a query was actually posted.

Neighbor lists were still being copied out of WASM. Poses, candidates, and `neighborData` already live in one `WebAssembly.Memory` the size of the scene, so the filter writes the published row where the readers already look. Kernel +118 %. Predator spatial went from 7.94 ms to 6.64 ms, every pair better, and no other worker crossed 3 %. A SIMD build of a publish that still copied was +126 % in its kernel and made logic and pre-render worse in the scene. That one went back. The neighbor cap stays at 1024. A visual range of 400 with 32 entities in a cell can pass 64, and the readers already stop at `neighborCount`.

`ParticleEmitter` takes `renderOnly`, default off. One shared counter says how many emitters asked for it. Zero means integrate and emit never touch the column. Above zero, those particles age on the CPU and stay on the compute layer that already draws them. If the shader does not move the pose, nothing is drawn. This is an opt-out of the CPU integrate, not a new GPU integrator.

The busy Box2D ray stress was 50 ms of logic because each of 3072 `castRayClosest` calls was its own trip through the shared buffer. They go into one pending batch, and the physics worker casts them in one pass. Logic went from 49.9 ms to 16.6 ms. Physics went from 6.3 ms to 4.5 ms. 2800 bodies on both sides.

The rest of the wave lost.

Eight sprite fields packed into one block were 26 % cheaper to read, in a microbench that did not do the write. With the extra write on emit, sixteen Predator pairs put the renderer 8 % slower. The write ate the read. Dropped.

Skipping the second separating axis in `b2CollidePolygons`, once the first axis had cleared the speculative band, passed the WASM tests and made Balls physics 4.6 % worse, six pairs of eight. The binary and the C went back. Predator was not run. A scene that rises 3 % ends that wave.

Three edits taken from the trace after the ray keep, all reverted. Caching the squared range in the candidate loop made spatial 9 % slower, four pairs of four. The half-extents change, and the branch does not pay. Skipping the previous pose when interpolation is off looked like a win for four pairs and tied at eight, while physics and logic, which never call that function, had moved with it. Taking `|| 0` off the bounds half-extents made pre-render 5 % slower, four of four.

Against the revision the campaign started from, Predator spatial is 7.27 ms to 6.50 ms. Logic and physics came out higher, with the variation around 10 %, and the runner does not call that a regression. The scoreboard is not one verdict. The query wake, the neighbor publish, and the ray batch are the product keeps. Eleven rows failed or went the wrong way, some of them because the stress sat under the 3 ms floor, and the Box2D ray row had no baseline on the old revision because that scene used to publish 0 ms. The rows are in [`HYPOTHESIS_LOG.md`](./HYPOTHESIS_LOG.md).

## Thursday 1 October 2026 (later) — A Hundred Sines for Twenty Thousand Blades

The morning entry closed the grass question: a faster sine is not a measurement when twenty thousand blades have twenty thousand frequencies. Quantizing the frequency still leaves a distinct phase on every blade, so a lookup of the sine is the wrong shape. What stayed is a grid. `sin(i * 0.1)` and `cos(i * 0.1)` are built once. Each frame does a hundred sines, and the blade loop is a product. Thirty-two buckets and a hundred tied in the kernel. A hundred stayed. `particle.swayFrequencyBuckets` defaults to 0, so every other scene keeps `Math.sin`. Predator writes the grid `1 + bucket * (2/99)` at spawn. Against the old worker the kernel was +35 %, within 1e-3 of the real sine. The particle step went from 2.03 ms to 1.81 ms. Physics rose 3.6 %, five pairs of eight the wrong way, which is short of a regression.

The loop also grew a shear. `SWAY_LOOP_SKEW` stores a sentinel in `rotC` and the angle in `rotS`, so the quad shears instead of turning, and the shadow pass can tell that value from a cosine. Grass that bends is still a sprite the shadow system is allowed to drop.

A dynamic collider fill whose published rotation was still zero was painting the old orientation. The pack takes the live Transform in that case.

The GPU clock came out. Timestamp queries, and `onSubmittedWorkDone`, wedged Chrome. The WebGL timer queries were coming back empty. The performance panel stopped printing those milliseconds. What it shows for the sprite path is the last upload, and whether the queue that frame was new.

The procedural tree is a demo: a plant that grows, drops dead branches, and dies. The index opens a scene from the URL, so a refresh comes back to the one you had open.

## Thursday 1 October 2026 — The Thread That Was Waiting, and the Load That Was Not

The trace we had been reading was already a day old. Neighbors, the spatial cell walk, and the painter radix had landed since then, so I took another CPU profile of Predator before believing any percentage. The shape of the threads barely moved. Emit was still a quarter of pre-render. The pose publish on the physics thread still spent almost half of itself on one atomic load per body. And the three Box2D helper threads were still pegged, sixty percent of that time inside a single wasm function whose name the binary had thrown away.

LTO strips the name section, so the index in the profile is just a number. Disassembling the shipped wasm showed that `wasm-function[102]` is not the solver's spin loop. It is Emscripten's pthread mailbox: read the clock, compare-and-swap a word, time out. The solver spinner the C file still marks with a todo is a different function, and it is not in the top of the profile. That changed the experiment. Cutting the pool from four threads to two should have freed a core if those threads were only waiting. Predator said otherwise. Physics step went from 8.7 ms to 10.9 ms, every pair worse. The renderer and the pre-render worker did get cheaper, which is what less idle spinning looks like, and it was not worth a solver that fell behind. The four-thread build went back.

On the JavaScript side the same rule kept showing up. Emitting sprites in entity order instead of cell order is a beautiful memory story and a sort that made the real pre-render worker 69 % slower in the kernel, checksum identical, so it never saw a scene. Hoisting the shadow-caster columns looked like a 7 % win until the same edit was measured inside the worker's own function, where it tied. The win had been the act of recompiling the method in the bench, not the hoist.

The one that stayed is smaller than the trace made it sound. Pose publish now skips the per-body generation load when nothing has respawned since the last clean pass. The kernel more than doubled. Predator did not move: physics is still the wasm step, 8.7 ms either way, and nothing else regressed. A doubled function that is not the bottleneck gets to stay, and it does not get to be called a faster game.

The soldier scan that is twelve percent of logic looked like a win for eight pairs and disappeared when the sitting was extended to sixteen. It also changes which civilian gets shot for a few frames. It went back. A faster sine for grass was never a measurement: twenty thousand decorations in that scene have twenty thousand different frequencies.

## Wednesday 30 September 2026 (night) — The Kernel Said 138 %. Predator Said Nothing

Second round, same night, same rules: kernel first, then the patched `src/` in a worktree, then a parity test, then eight counterbalanced Predator pairs. Six ideas went in. Two changed the scene, two only changed their kernel, two got thrown out. The ones that got thrown out taught me the most.

The best result came from the one I almost dropped. The spatial worker walked every cell of its rows, read every cell count, and kept a per-entity marker so an entity spanning two cells ran once. But `rebuildOwnedRows` already touches every entity with its position a few microseconds earlier. It can just write down which ones live in this worker's rows, and the neighbor search walks that list. In the kernel this tied, dead even. In Predator spatial went from 4.18 ms to 3.46 ms, every pair better. The kernel runs the three spatial workers one after another on one thread; the browser runs them at the same time over one shared grid, and that is where walking cells and stamping markers actually hurt. It also fixed a bug nobody had hit: an entity whose home cell was full never got its neighbors refreshed again.

The neighbor getters on `GameObject` went the other way. Reading `Grid._neighborData` directly instead of building a view and calling through it was 28 % faster in the kernel. The first eight Predator pairs said −5.7 % for logic, but only five of eight agreed, so I added eight more. Sixteen pairs: −0.1 %. It stays, as a kernel claim, because nothing got worse.

Then the pack. Pixi spends 38 % of its time in `packInstancedRows`, and its lines are all first reads of each column through the painter's index list, which looks like random access. Invert the list once, read the queue in order, write each row where the painter wants it. The kernel said +145 %. On the way there, the kernel itself turned out to be wrong: with sprites and casters timed in the same process, the function had seen both kinds of call before the clock started and ran almost twice as fast as it does in an engine worker, where it only ever sees one. Each case now gets its own `worker_thread`. That also reproduced the deopt I thought was gone, an OSR'd loop bailing out on a property store after the loop, though fixing that store alone changed nothing. With the kernel fixed, the patched `src/` was still +138 %.

Predator: the renderer didn't move, and pre-render got 5 % slower in eight pairs out of eight. A trace with the change in it showed the new function at 36 % of Pixi, about where the old one was. It runs; it just isn't faster. The queue it reads was written by pre-render on another core a moment earlier, so every cache line has to come over from that core no matter what order you ask for it in. In the kernel the data sits warm in the core's own cache, and order looks like everything. Reverted.

The query copy got thrown out too, more strangely. A per-element copy loop became one `TypedArray.set`: +21 % in the kernel even with the lists in shared memory like the engine has them. Predator regressed twice in a row, on workers that never run that copy. I ran an A/A sitting, the same code on both sides, to make sure the harness wasn't tilting things. It wasn't. I can't explain Q1, so it doesn't ship.

The painter's radix sort did the four histograms in one read of the keys and skipped any pass whose byte is the same for every key. Sprite keys are `round(y) * 128`, so the low byte never changes. That was +48 % in the kernel, identical order against a reference radix, and −2.9 % on the renderer in Predator, a hair under the line. It stays.

What's left needs tools that don't exist yet: a pre-render kernel built from the real worker, and a physics harness that can reach code living inside the Emscripten post-js. One idea, a faster sine for decoration sway, isn't a measurement question at all, because it changes the numbers you see on screen.

## Wednesday 30 September 2026 — The Trace Says Where, Predator Says Whether

I had a folder full of microbenchmarks and I no longer trusted most of them. Some measured hypotheses we had dropped weeks ago. Worse, a whole family of "campaign" runners worked by copying old snapshots of worker files on top of `src/`, running a scene, and copying them back. If a run crashed halfway, the working tree was left holding code nobody had written on purpose. The want was simple to say: a benchmark never edits the engine. It calls the real function, or the real worker, and it prints a number of operations per second. Then every optimization idea gets tested with that number first, and only then with a real scene.

So the first day was mostly deletion. Eight campaign folders, their runners, twenty-odd one-sitting A/B scripts, a test that copied files around. Their verdicts stayed in `HYPOTHESIS_LOG.md` and their code stayed in git history. What replaced them is small. A kernel imports the actual worker module in Node with a `self` stub, sends it the same `init` message the browser sends, and times the method on that instance, with a checksum of what it produced. A hypothesis lives inside the bench as an exact textual diff over the shipped method source, compiled in memory; if the anchor text no longer matches the engine, it throws instead of quietly measuring something else. Comparing against another revision means a git worktree in a sibling folder, never swapping files in the working tree.

That rule got tested the hard way. On Windows, `node_modules` in each worktree is a junction back to the real one, and `git worktree remove --force` follows junctions. It deleted every package from `@babel` to `f` in the main repo before I killed it. Now the junction is unlinked with `lstat` first, and the helper refuses to delete a worktree whose `node_modules` is a real directory.

### Reading the trace like a profiler, not a spreadsheet

The old trace summary counted samples per function. It could not say which thread, or how many milliseconds, or which line. The new parser streams the Chrome trace, weights every sample by the real time until the next one, splits by worker (`logic@…`, `spatial@…`, `preRender@…`), reports self and inclusive time with callers, and prints the hottest lines of each hot function with the source text next to them. A CPU-only capture preset brought the trace from 190 MB to 7 MB. One thing I could not fix: Chrome on Windows samples about every 630 µs no matter what interval you ask for.

That changed the conversation. Instead of "`_gensMatch` is 30 % of logic", the trace said "62 % of that function is this line", and the line was two `Map.get` calls per contact pair per frame.

### Contacts: a bug first, then two wins

While building a reference model for the contact flow, I found a real bug. `_applyContactBegin` stored the two body generations in the order Box2D sent the event, and the stay pass compared them in `(min, max)` order. When the event arrived as (larger id, smaller id) and one of the bodies had respawned, the pair was purged while the bodies were still touching: no stay, no exit, `isCollidingWith` false. It is fixed, and a test pins it.

Then the table itself. Tracked pairs moved from a `Set` plus two generation `Map`s to one `Map` from key to slot and four `Uint32Array` columns, deleted by swap. The stay pass walks columns and hashes nothing. The contact kernel, running the real `LogicWorker` on the pairs that actually touch in a captured Predator frame, went +84 % at contact density and +216 % in the dense regime. In Predator, logic went from 6.61 ms to 4.12 ms.

The second trace, taken after that, still had the same function at 19 % of logic, and the reason was sitting in plain sight. Predator runs three logic workers. Each one validated every pair every frame, but only fires callbacks for the third it owns. The other two thirds of the work existed so that `isCollidingWith` would answer correctly on any worker. Now the foreign pairs sit in a second table and are validated when someone asks, plus a sweep every 30 frames so the table does not grow. Kernel +73 %. Predator logic 4.43 ms to 3.87 ms, no pair of the eight worse.

### Audio: a full parking lot

The captured Predator frame had all 2048 audio slots busy. Every `play()` walked all of them doing `compareExchange`, found nothing, and dropped the sound. A CAS takes the cache line exclusive even when it fails, and three logic workers were doing it at once. Reading the slot with a plain `Atomics.load` before trying the CAS is the old test-and-test-and-set trick. Saturated with three threads: +53 %. Empty pool: 19 % slower, which is 37 ns becoming 46 ns, against microseconds saved when the pool is full. Predator logic −6.1 %.

### Spatial: one read, 29 %

The hottest line in the spatial worker was `candData[candBaseA] > 0`. Predator runs 1024 max neighbors and a neighbor tick interval of 15, so almost every entity takes the "skip this frame" branch, and that single read lands at the head of a 2 KB candidate row per entity. One cache miss per entity, sixteen thousand times a frame. A dense per-entity count array holds the same number. Spatial went from 6.12 ms to 5.13 ms. Inlining the circle bounds in `rebuildOwnedRows` won 13 % in the kernel and did not move Predator by a consistent 3 %; it stays as a kernel claim.

### The ones that lost

This part is the reason the method exists. Giving every `GameObject` component cache the same shape per class won 8 % in its kernel and made Predator logic 4.4 % slower, six pairs out of eight. The kernel had three synthetic classes; Predator has real ones. It was reverted. A specialized `packInstancedRows` without the branches that never change per call was 24 % slower: those branches always go the same way, and the branch predictor had already made them free. Swapping distance and index together inside `takeClosest`, instead of sorting a permutation, lost 4 to 6 %: moving two arrays costs more than one indirection. Hoisting two counters and two statics out of the spatial loop gained under 3 % and did not ship.

Physics was a diagnosis, not a fix. The trace showed thousands of samples in `_emscripten_get_now` and three Box2D threads at 100 %. A kernel counting WASM import calls per `step_world` found zero: the solver never asks for the time. The cost is the pthread pool spinning while it waits for work. That fix belongs in the Box2D build, not here.

### The method got corrected along the way, three times

The Predator gate runs A B A B, eight pairs of ten seconds against ten seconds, and watches every worker, not only the one the change touched. The first spatial sitting ran A before B every time, and every worker the change did not touch looked 2 to 6 % worse. Drift inside a pair always landed on B. The order is now counterbalanced. A regression also has to be consistent now, at least six of the eight pairs worse, because a +3 % median out of eight scattered pairs is noise.

One gate read +1.8 % and was wrong: the "before" copy of the file had been saved in the same batch as the edit and already contained half of the change. Baseline copies are saved in their own step now, and checked.

And at the very end, the kernel comparison against `HEAD` flagged `packInstancedRows` 11.9 % slower. The file had not changed. Five processes of the same code on the same tree gave 1875 to 2128 ops/s; one process per side cannot resolve 3 %. The comparison now runs five alternating rounds per side, takes medians, and also asks the rounds to agree: the new side has to win at least 23 of the 25 round-against-round comparisons. The same "11.9 % slower" comes out as a tie.

Predator also turned out not to be deterministic across two runs of the same commit, not in pose hashes and not in pixels. Its lockstep visual check only catches a black canvas. Behavior is locked by parity tests instead: the contact table is checked against a reference model on every pair, every frame, with respawns and deactivations.

After the campaign, the second trace had logic at about 305 busy ms per second, down from about 620, and spatial at about 335, down from 424. That was before the second contact change. The third trace, with it, has logic under 200.

### Against main

Then the whole branch against `main`, 24 commits back, which also carries the earlier pre-render, shadow and pack sessions. Every one of the 28 kernels runs on both sides. None is worse. Spatial is +36 %, the saturated audio claim +90 %, shadow stamping +41 %, decal premultiply +36 %. The contact kernel is +320 % and its checksum changed, which is exactly the bug fix and nothing else: I checked it against a build that has only the fix.

In Predator, eight counterbalanced pairs, every worker kind got cheaper and not a single pair went the other way. Logic went from 5.22 ms to 2.99 ms, spatial from 4.80 to 3.88, pre-render from 8.08 to 6.00, the renderer from 4.91 to 3.66. The load gate flagged the pair anyway, and it was right to. The branch also has the adaptive shadow caster budget, so it draws 20 % fewer casters than `main`. The renderer and pre-render numbers are partly less work, not only faster work. Logic and spatial never touch a caster.

The deopts I had lined up to chase next were gone. The `packInstancedRows` store that deopted 421 times in steady state deopts five times now, none of them steady, after this morning's change to that loop. The OSR exits in the neighbor search all land in the first two seconds while the world fills up. The CPU profile still shows where the time goes. The deopt log just doesn't show any of that time being wasted on deopts anymore.

## Friday 25 September 2026 — F5 Is Not Alt-Tab

The presenting path from 21 September kept the sim alive and only stopped the canvas. That is correct when you hide the tab. It is wrong when you hit F5. Burning Boxes is the scene that shows it: a 1000×750 fire lattice, Jacobi twenty times, vis-poly lights, OffscreenCanvas WebGPU in a worker. Play five seconds, refresh, Chrome is gone.

`visibilitychange` and `pagehide` used to do the same thing: store 0 on the SAB and post `presenting: false`. The worker then called `unconfigure()` on the swapchain. That call waits for the compute queue. Chrome is already tearing the document down. The GPU process never comes back.

They are split now. Hide writes the SAB immediately so the current frame can skip the rest of its submits, including `ComputeLayer.step` before `queue.submit`. The presenting post waits one turn. F5 fires `pagehide` in that same turn with `persisted === false`, cancels the post, and `terminate()`s every worker. No `unconfigure`. The bfcache case (`persisted`) still only stops presenting. Alt-tab still gets the unconfigure on the next turn, which is the TDR fix from before.

The demo found it again. The contract is in the engine: [WORKERS_ARCHITECTURE.md](../guide/WORKERS_ARCHITECTURE.md#presenting-vs-pause).

## Wednesday 23 September 2026 — The Sort Key Sits on a Pixel

A sprite's Y key was the raw pose times 128. Half a pixel of Box2D noise flipped two neighbors that had not crossed. `Math.round(pose.y) * 128` for sprites and Adobe pieces stops that. On the moving 300k grid, reinsert went from 205 to 1985 ops/s in the kernel because the jitter no longer counts as a change. Pixi stayed put: 23.8 ms to 24.4 ms, inside the 3% line. That is a bugfix, not a speed win.

A fractional entity id inside the pixel would have kept same-pixel ties stable when the queue repacks. It doubled Pixi (24.4 ms to 50.6 ms) and pre-render spent the window in the backpressure skip. The fraction is gone. Ties on one pixel stay ties.

Precomputing the float-to-ordinal once was 6.4% more ops/s in Node and 11.5% more expensive on Pixi (24.4 ms to 27.2 ms). The extra array is gone. Pixi's `Buffer.update` already uploads the same typed array. No copy to delete there.

Numbers: `tests/results/ysort-quantize/report.md` (not kept).

## Wednesday 23 September 2026 — One Hook, `onSpawned`

`setup()` is gone from `GameObject`. Pool construct no longer runs a lifecycle hook. Spawn still applies `spawnConfig` keys first, then `onSpawned`, then `syncMassFromCollider`. Same cadence as before, one name.

## Wednesday 23 September 2026 — Reinsert Is the Painter

`renderer.painterSort` is gone. `ySorting` is the only knob: on, reinsert (radix only when the slot set changes); off, no sort. Radix-every-frame and decimate were measurement knobs. They are not a public API. Predator no longer names a sort mode. Tree, Rock, and Barrel now call `setSprite` in `onSpawned`, so a recycled pool slot is visible again.

## Wednesday 23 September 2026 — Kill the Two-Pass

The GPU two-pass is gone. One painter, ENTITIES treated as a sprite layer, no `entitiesParticleBatch`, no `coverageMesh`, no `BATCH_DEPTH.SORT_KEY`. `renderer.painterSort: 'off'` now means reinsert. Predator no longer pins the old path.

What actually broke persist+Adobe was a write-index mismatch, not `_painterSameSet` and not Predator's shard count. `_type0PersistHit` used to approve a frame that still contained type 6, then `_writeType0PosesOnly` wrote at the collector index. Adobe expands one collector row into N emit rows, so those writes land on the wrong queue slots. Persist now returns false the moment type 6 is in the list. Predator itself has no Adobe; the leftover two-pass plus a hard alpha discard on the merged particle list is the more likely reason that scene needed `'off'`. Particles now share the blend batch (`alphaDiscard: false`).

`updateSpritesFromRenderQueue` and `updateCustomLayers` both call `_uploadSortedSprites`. `InstancedSpriteBatch.upload` / `_uploadPose` share `_beginUpload` / `_finishUpload`. Depth is always painter index. The second `maxItems` particle buffer is gone.

`painterShardedStressScene.js` already covers two pre-render workers. `painterAdobeStressScene.js` is the Adobe-piece sibling. Unit tests encode the persist type-6 guard and the missing two-pass symbols.

Headless smoke (`--src`, 3s/3s), no crash: `PainterSharded2WReinsertScene` renderer 1.109 ms at 60 FPS; Bichos 1.612 ms at 60; littleCity 0.529 ms at 60; `PainterAdobe2WReinsertScene` 1.184 ms at 60; Predator 26.708 ms renderer / 36 FPS (loaded, two pre-render workers, default reinsert). No demo currently opts a custom sprite layer into `ySorting` (they pin `false` or are TILEMAP); that path is the same `_uploadSortedSprites` call the unit tests already lock. Windowed pixel check still wanted.

## Wednesday 23 September 2026 — One Painter, Not Two

Predator still had `renderer.painterSort: 'off'` in its config, added the same day the reinsert default shipped, with no comment saying why. Deleted it to see what would happen. Sprites disappeared, swapped texture, drew at the wrong z-order — the exact class of bug the previous entry was supposed to have killed. Put the line back.

Traced the algorithm by hand first. `_painterSameSet` (now `painterSameSet` in `sortIndexByKey.js`) approves reusing last frame's order whenever the count matches and the slot-number set matches. Predator is the only Y-sorted scene running `preRender.numberOfPreRenderWorkers: 2` — each worker owns an entity-id block and writes its slice of the queue at a prefix computed fresh every frame from sibling counts. The published queue is always dense from zero, so two workers' counts can move in opposite directions and leave the total the same while every slot past the boundary holds something else. That felt like the bug. It is not, or at least not by itself: `reinsertChangedSlots` only asks whether a slot's key changed, not why, and a shard reshuffle changes the key at the boundary every time. Proved it with a unit test — dense set, same count, values reshuffled underneath, still lands sorted — and with a new stress scene, `painterShardedStressScene.js`, two pre-render workers and culling doing the reshuffling for real. No corruption in either.

Checked the other two things Predator has that the stress scenes never did. Adobe piece expansion — not applicable, Predator does not use `AdobeAnimComponent`. Particle sortKey scale — same `Y_SORT_K` as entities, not it either. Found something else on the way, unrelated: `Tree`, `Rock`, and `Barrel` set their sprite once in `setup()` and do nothing in `onSpawned()`. Pool recycle zeroes `spritesheetId` and `renderVisible` on every respawn, and nothing puts them back for those three. If any of them is ever destroyed and its slot reused, the new one is invisible forever. Predates this session, independent of `painterSort` — an invisible entity never reaches the queue, sorted or not — so it does not explain what reappeared, but it is real and it is not fixed.

Could not get further than that here. This sandbox has no GPU — WebGL and WebGPU both fall back to SwiftShader, and a full Predator boot (asset load plus the initial spawn) would not finish inside a two-minute budget. Even Balls, much lighter, needed over two minutes to reach 3504 of 9004 bodies. So the sharding half of the hypothesis is proven clean in isolation; the exact Predator regression — sharding plus decorations plus particles plus bullets plus glow plus lights, all sharing one painter-sorted list — is not proven either way.

Shipped the part that was unambiguous: the main queue and every Y-sorted custom layer now call the same four functions (`createPainterState`, `painterSameSet`, `radixPainterOrder`, `orderPainterSlots`), instead of custom layers being stuck on the old GPU depth path unconditionally while the main queue got the fix. `renderer.painterSort: 'off'` stays as a real fallback on both paths, not deleted — Predator is still using it, and deleting it before someone with a real GPU confirms `reinsert` is correct there would be trading a documented, working escape hatch for a codebase that only looks cleaner.

Numbers and the full trace: `tests/results/painter-shard-coverage/report.md` (not kept).

## Tuesday 22 September 2026 — Sprites Should Composite Like a PNG

Stacked bugs looked wrong. A soft edge, or a fire with real alpha, would show the background color in a fringe. Zoom made it obvious. The PNG itself was fine. The draw was not.

Y-sort used to stuff `sortKey` into GPU depth and, when the edge was transparent, draw the sprite twice. The almost-opaque core wrote Z. The rim blended in a second pass and did not. That is not how a PNG works. A PNG is source-over, back to front. Depth remembers one winner per pixel and forgets the sprite that should have been underneath. A linear sample on a hard-edged atlas invents alphas that were never in the file, and the 254/255 cut then threw those pixels out of the pass that paints. Sampling the whole atlas as nearest made the bugs crisp and broke everything that is actually a gradient: fire, and the radial glow on lights.

Sorting every index, every frame, on the Pixi worker, was the obvious fix and it lost. On 300k static sprites Pixi went from 15.2 ms to 26.2 ms. That pair stays dropped.

The version that stayed is smaller. With `ySorting`, entities, particles, decorations, bullets, and liquid share one list. Pixi keeps last frame's order and only pulls out the slots whose `sortKey` changed, then merges them back. One blend. No Z. No second mesh. Glow stays an ADD batch after that, because that blend cannot share the draw, but its own indices follow the same key.

On a moving grid of 300k, 10% crossing a neighbor every frame, that reinsert landed at 30.1 ms against the two-pass at 30.6 ms. The two-pass samples were 41.6 and 19.7, so this is a tie, not a speed win. A full radix on the same scene was 38.3 ms. Sorting only every third frame was 28.0 ms and draws a stale order in between, so it is not the default. `renderer.painterSort` can still force `off`, `radix`, or `decimate`. Unset, Y-sort means reinsert. No Y-sort means no sort. Bunny does not enter this path.

I tried rounding atlas frames and turning smoothing off on the pack blit, so nearest would not sit on a half pixel. It shifts every sheet that comes in with a fractional rect. Bichos and Predator already looked right without it. That rounding is gone.

Checked in the demos, zoomed, with the ground and without: Bichos and Predator both composite. Fire sits on the bugs the way a PNG would.

Numbers: `tests/results/sprite-painter/move-report.md` (not kept). The dropped full sort: `tests/results/sprite-painter/report.md` (not kept). Where the workers do it: [WORKERS_ARCHITECTURE.md](../guide/WORKERS_ARCHITECTURE.md).

## Monday 21 September 2026 — I Looked Away and the Tab Died

It kept happening that when I left the tab in Chrome and came back, a scene with a compute shader was hanging. The tab crashed. Not even the HTML elements worked. Burning Boxes: the fire lattice covers the whole world, Jacobi twenty times a frame, vis-poly lights on top. I would play for a minute, switch to Cursor or another tab, come back, hit F5, and Chrome was gone. The second time I did not even get to F5. I just returned and the tab was already dead. GPU memory was stuck at 51 MB the whole time, so it was not a leak filling up. It was the driver.

Pixi's ticker was still calling `getCurrentTexture` after Chrome had dropped the swapchain. I first tried skipping only the present. The worker kept submitting the fluid in the background. Same hang. `pause()` was the wrong button anyway. That is the debug freeze. It did not even stop Pixi — `usesCustomScheduler` left the ticker running. I did not want the boxes to freeze when I alt-tab. I wanted the canvas to stop touching the GPU.

So now there are two APIs. `pause` / `resume` stop every worker, and Pixi actually `ticker.stop()`s. `setPresenting` is just the compositor. Hidden tab or `pagehide` posts `{ presenting: false }` to the renderer only. Not `blur`: that also fired when I opened DevTools, and the canvas died while the tab was still in front. The queue still consumes so pre-render does not stall. Then nothing: no fire dispatch, no lighting RT, no swapchain. Visible or `pageshow` calls `rebindSurface` (WebGPU `configure` again; WebGL has no swapchain) and starts the ticker. `presentWhenHidden: false` is the default.

`device.lost` and `webglcontextlost` go through `reportError` if the driver comes back and the page is still alive. A TDR that kills the tab will never print. That is the browser.

The demo found it. The contract is in the engine: [WORKERS_ARCHITECTURE.md](../guide/WORKERS_ARCHITECTURE.md#presenting-vs-pause).

## Monday 21 September 2026 — 250k Bunnies, and the Sprite Shouldn't Step

The mark is 250k. Physics off, ids at 32, `skipCull`, `renderer.interpolation` on. Pre-render still packs every frame. When it falls behind the display, the picture should keep moving instead of hitching on the last queue.

`preRender.interpolation: true` blends the last two **physics** poses while packing. Bunny does not want it. No rigid bodies. It would only make the pack heavier.

`renderer.interpolation` is the display clock. Pre-render publishes two queues. Pixi stores both x,y on the entity instance (17 floats, and only when the flag is on — everyone else stays at 15). The shader mixes them with `uPoseAlpha`. A frame where the queue did not change does not walk the sprites again. It writes the alpha. Rotation, scale, tint, and the texture stay on the new queue. If the count changes, that frame snaps. Particles, glow, shadows, and custom layers are not in this.

The first time I looked, the selection box slid and the sprites stepped with the publish. The box was never the interpolation. Debug reads live `Transform`, and logic was still at 60. The sprites were the queue. The alpha was a `Float32Array`, and Pixi's WebGL path for an `f32` is `if (cv !== v) uniform1f`. Same array every frame, so it uploaded once and stuck. A new number each frame is a different `v`. Then they slide.

The 0.8/0.2 in the timer is not the blend. It only smooths how long the gap between publishes was. The blend is time since the last publish, divided by that gap. If pre-render keeps up with the display, there is no in-between frame and you will not see a mix. That is fine. The flag is for when it doesn't.

The Performance tab will still look wrong if you multiply the columns. Step is the last `update()`. FPS is how often the loop woke up, averaged over 60 samples, cheap backpressure skips included. Load is step against 16.7 ms. Twenty-four milliseconds next to 137 fps is those three clocks.

Headed, 175k, pre-render slower than the display: pixi median 4.29 ms down to 2.32 ms. The samples split into quiet frames and upload frames, so the spread is ugly. Pre-render's own step did not get cheaper. The mark is the 250k scene, not that row.

Numbers: `tests/results/renderer-interp/report.md` (not kept). Where it sits in the workers: [WORKERS_ARCHITECTURE.md](../guide/WORKERS_ARCHITECTURE.md).

## Sunday 20 September 2026 — I Wanted this.x = 10 Without a Solver

The want was a board game. Cards. A mark of 65k sprites that write `this.x` themselves. I did not want a Box2D world sitting next to that, compiling WASM, spinning a worker, and stepping an empty solver so a typed array could exist.

`config.physics.enabled` defaults true. That is still the engine. `false` is the opt-in: no `box2dWasm.js`, no physics worker, no HEAP bind. Pose is five float channels on a Weed SAB. `bindWeedPoseFields` runs once at init. After that `Transform.x` is a `Float32Array` and the hot loop does not ask which buffer it is. Pre-render already reads live `Transform` when pose publish never ticks — same path as a sprite with no `RigidBody`.

Queries and `explode` throw if you forgot the flag and called a solver API. `this.vx` stays unbound. A null-check on the getter would tax every scene that does use Box2D. Do not.

We measured it as Bunny Mark C against A. `logic0_STEP_MS` did not move a clean 3% — both sides were under the 3 ms floor. The win is boot, not the frame. The playable mark now sets the flag. Stress A still boots WASM beside the same `tickAll` so we can measure the tax. D, the solver moving the bunnies, stays dropped.

Contract: [PHYSICS.md](../guide/PHYSICS.md#scenes-without-box2d). Numbers: [HYPOTHESIS_LOG.md](./HYPOTHESIS_LOG.md), `tests/results/bunny-mover/report.md` (not kept).

## Saturday 19 September 2026 — The Tilemap Was Smooth. The Car Wasn't

The want was simple once the GID pages were in: drive a police car across a 50,000-pixel map at 1200 px/s and have the _car_ stay glued to the road. The background had just become honest — one camera matrix, no chunk stream. Then the sprite started hitching every four seconds, straight and fast, while the tilemap kept sliding.

Two `requestAnimationFrame` loops. Physics publishes a pose. Logic follows it. Pre-render packs the sprite from the same latch. When the clocks lap — 60 against something like 59.75 is about four seconds — physics skips a publish so it will not overwrite the slot pre-render is still reading. The sprite freezes on the last snapshot. `followEntity` did not. It kept easing the camera toward that frozen point. The tilemap is the camera. The car is the sprite. The world slid under a parked drawing.

Look-ahead had already learned this lesson: freeze HEAP velocity until pose xy actually publishes. The missing half was the pan. Logic now stamps the pose generation it latched. If `poseReady` has not moved, `followEntity` holds the camera and still stamps `followUsed` so pre-render's slide is a no-op. Next publish, both jump together. The ship in the terrain demo uses the same call. The contract lives in [PHYSICS.md](../guide/PHYSICS.md#display-pose-publish). The test is `followEntity holds pan when pose generation is unchanged`.

## Saturday 19 September 2026 — I Didn't Want a Tile Library

CarScene at full speed used to hitch every time `@pixi/tilemap` built another chunk. `CompositeTilemap.tile()` on the CPU, then the first GPU upload on present. `STEP_MS` stayed under a millisecond and the frame still stuttered, because the cost was not in `update()`. Every `tilemapCull` knob we tried moved the hitch; none of them deleted it.

The want was a Tiled map that is already a texture. Raw GIDs in the SAB — flags and all — packed once into RGBA8 pages, 2048 tiles on a side because that is WebGL2's portable max. One world-space quad per non-empty page. A shader that does `page UV → tile → texelFetch → atlas`, same contract in GLSL and WGSL. After create, the pixi worker only moves the parent container. Empty GID 0 discards. We do not raise the page size to `MAX_TEXTURE_SIZE`: carScene is 2082 tiles wide, and a 2082-wide NPOT page hitchs the driver the same way the chunks did.

`pixiTilemapModule.js` is gone. `tilemapCull.js` is gone. `config.renderer.tilemapCull` is ignored if a scene still sends it. The query API (`getTileId`, `hasTile`) did not change. The old Hyp 7 cull scratch is a measurement of a path that no longer exists; do not reimplement `listVisibleChunks`. Spec: [TILEMAP.md](../guide/TILEMAP.md).

## Friday 18 September 2026 — A Grid Is Not a Component

I wanted a world that is a field of cells, not ten thousand entities with an `x` and a `y`. Amount, material, a marching-squares mesh — that is one blob, sized by the map, shared with every worker. `Component` is the wrong shape. Components are SoA × `entityCount`. This is one SAB per class.

`SharedResource` is the name plus the schema. The scene declares it:

```js
static sharedResources = [
  [WorldGrid, { cells: { type: Float32Array, length: COLS * ROWS } }],
];
```

`WorldGrid.cells[i] = v` on main and on every worker after bind. No Atomics. No FieldView. One writer per field, same rule as Mouse. The subclass needs `static scriptUrl` or the worker cannot `import()` it and `bindFromInit` throws — better a boot failure than two threads writing the same cells. Pin the writer with `forceProcessOnLogicWorker` so `tick` does not stride across logic workers.

The destructible terrain demo is how this got tested: one `WorldGrid`, one manager forced onto a logic worker, carve and fall. The demo is not the product. The product is a typed array that is not pretending to be an entity. Layout: [MEMORY_STRUCTURE.md](../guide/MEMORY_STRUCTURE.md) §1b.

## Friday 18 September 2026 — One Body, Many Shapes

Worms-style dirt is not one box. It is an island: one rigid body, N convex polygons, and you replace the list when the player carves. The primary `Collider` slot is one shape. That was the whole API until this week.

`ColliderFixture` is a global pool (`physics.maxFixturePoolSize`, default 0 — opt in or the replace calls no-op). Intrusive list per entity. `replacePolygons` / `replacePolygonsFlat` / `clearFixtures`. WASM adds every fixture to the same body. Mass sums. Spatial uses a cheap oriented box so the grid does not transform every vertex; rays and `pointInCollider` stay tight and report `fixtureIndex` (−1 is the primary). MESH fill fans the fixtures, or the primary box / polygon / display octagon if the pool is empty. Light occluders still see only the primary. That is a known hole, not a forgotten one.

The terrain demo is the champion scene, not a special case inside the engine. Isolation work for the pool (MF1–MF5) is in [HYPOTHESIS_LOG.md](./HYPOTHESIS_LOG.md). The API is in [PHYSICS.md](../guide/PHYSICS.md).

## Monday 14 September 2026 (evening) — The Fire Was There. The Light Wasn't

The want was a drip of fire that lights the cave the same way a crate does. Burning Boxes already had the pieces: Q writes LiquidFun onto the fire compute layer, `lightIntensity` on the emit, a group splat ADD into `lightingRT`. The crates shoved. The compute fire showed up. The landscape stayed black. Turning the intensity from 50 to 5330 did nothing. The instinct was the shader, or a missing uniform, or to cheat and also splat Q onto oil. That last one is a demo hat pretending to be an engine fix.

The pack already refused to draw a slab unless `sqrtLightIntensity[gid] > 0`. Reach is `10 * sqrt(I)`, same helper as `LightEmitter`. Pixi and logic bind the groups SAB with `groupFlags` between `lastIndex` and `viscousScale`. The physics host bind skipped that column and still claimed it mirrored the util. Stamp wrote `I` and `sqrt(I)` by group id into physics columns 11–12. Pixi read those bytes as `angle` and `lightIntensity`. Column 13 — the one pack uses for radius — was never written. Always zero. Intensity could not save it.

One layout. Physics bind, init payload, `weedjsPost` `handleInit`. Then Q lights the rock wall. Oil stays caramel. Crate `LightEmitter` still does the crates.

The same afternoon, the sibling C tree was still compiling `box2d_wasm.*`. Weed had renamed everything to camelCase and loads `/src/box2d/box2dWasm.js`. The copy script papered over it by dropping both names into the engine folder. Glue camelCase still `locateFile("box2d_wasm.wasm")`. Two copies, they drift. `BOX2D_WEED_INTEGRATION` now emits `box2dWasm.js` / `.wasm`. Lab `build_wasm.bat` stays snake. Weed copies only camelCase. The leftover snake files in `src/box2d` are gone.

## Monday 14 September 2026 (later) — Don't Compute What Nobody Reads

Yesterday logic was cloning eight thousand Box2D contacts for a scene that never asked. The same pattern was still sitting in the other workers: physics copying the contact ring into a SAB nobody drained, the particle worker `hypot` of every dynamic body so `RigidBody.speed` would be fresh for readers that didn't exist, keyboard edge flags on spatial and pre-render, and balls asking spatial for neighbors they never looked at. The want was not a new system. It was to stop paying for opt-in features on scenes that never opted in. One hyp at a time. Headed bench, live `/src`, Predator as the guard — that scene has `CollisionListener` and it does read speed.

Physics still published every begin/end pair, `Atomics.load` on generation per endpoint, even when `anyTypeNeedsCollisions` was false. WASM still has to generate contacts. JS does not have to copy them. Scene now stamps `publishContactRing` from whether any registered type has `CollisionListener`. Balls is false. Predator stays true (Drop listens). The balls physics STEP did not move a clean −3%: BOX2D itself wandered by more than the afterStep copy is worth. Predator physics was flat. The skip still ships. A file that existed only to wrap `=== true` did not.

`RigidBody.speed` was the clearer win. Particle was walking every dynamic body, every frame, for a number Balls never reads. `GameObject.deriveSpeed` defaults false. Person, Boid, Car, CarPart, the flowfield walker, and Bug set it true — the types that already touched `this.speed` or `RigidBody.speed[i]`. Balls particle STEP went from 0.243 ms to 0.083 ms. Predator still derives, and its particle STEP did not go up. That is the contract: the scene that needs the number still gets it.

Keyboard and gamepad edges were running on every AbstractWorker, including the ones with `needsGameScripts = false`. Main already snapshots in `Scene.updateInternal`. Logic still needs the edges for `isPressed`. Spatial, particle, and pre-render do not. The call sat outside `STEP_MS`, so the benches could not show it. The skip is still the right site.

Balls had `visualRange = radius * 3` and never used the neighbor list. That is a demo hat, not an engine one. Spatial already `continue`s at `visualRange <= 0`. Setting the default to 0 dropped balls neighbor time from 5.3 ms to 0.87 ms, spatial STEP from 6.2 ms to 1.7 ms. Floor keeps a range. The pile looks the same.

One hyp did not ship. Particle writes `Grid.cellSleepingData` every frame. Production spatial does not read it — `SLEEP_NEIGHBOR_SKIPS` stays zero. The debug overlay **Sleep Cells** does. Skipping the write to save particle time would have lied to the overlay. Skipping it only on Balls would have been special-casing a demo inside the engine. Cancelled.

Sleep itself got a closer look because the magenta overlay flickered while the cyan cells looked right. They are not the same buffer. Entities sample live HEAP `RigidBody.sleeping` on a rAF that does not wait for `world.step`, and they also required `SpriteRenderer.isItOnScreen` with no AABB fallback — colliders already had one. HEAP pose tears during substeps; that is why display pose is double-buffered. Sleeping had no snapshot. Cells are a particle-worker aggregate, one bit per cell, viewport only. Writing `RigidBody.sleeping[i] = 0` from a predator FSM `onEnter` did not wake Box2D either. `addAcceleration` already does, and `applyForcesAndTorque` passes wake. Those HEAP pokes are gone. Despawn still clears the byte so a reused slot is not a stale 1. Mamushka far-LOD stays `setAwake`, not `rigidBody.static` — that would be a body-type change, frozen walls, welds as anchors. The overlay now uses the same `isOnScreen || viewport AABB` idea as colliders, and it pins the published pose.

Numbers in `tests/results/skip-work-hyps/`. The two that moved: particle hypot nobody asked for, and neighbor search for balls that never looked.

## Monday 14 September 2026 — One Name, Several Layers, and the Pool Stay Off the Hot Path

The want was the same sentence twice: a crate that draws on ENTITIES and still feeds fire, oil that splatters one layer and heats another, and a call site that says `layer: 'oil'` instead of `Layer.getId(...)` stuffed into a u8. One mask. Bits are layer ids. Omit the field and you land on ENTITIES. `setLayer('fire')` on a compute-only layer keeps the sprite where it belongs.

That comfort almost paid for itself in the worst currency this engine has. Every visible sprite walked `0..Layer.count` with two method calls per slot. Every compute pack walked the whole collider pool to find the handful that actually subscribed. The old dense feeder list was still allocated — SharedArrayBuffers, spinlocks, counts — and the helpers that filled it had been deleted when `layerId` became a mask. The infrastructure survived. The write path did not.

The list comes back as a diff on the mask, not a second API. Spawn and despawn write bits; add and remove run then, not every frame. Pack copies the live indices out from under the lock and walks that snapshot. Collect bit-scans `mask & _spriteQueueBits` instead of testing every layer id. On the collect microbench the old loop is 0.177 of the new one — five times the work for the same set. Sweep pack at 512 bodies went from 167 ms to 88 ms. The all-fed no-sweep case is a hair slower (copy plus lock when every body is already in the list) and that is the honest number: the win is a large pool and a small subscription, which is the scene, not the microbench that feeds everyone.

The compute stress bench had been shouting a 404 with no URL. Chromium does that. The missing file was `/demos/img/bola.png`, a demo texture, not an engine one. The bench now uses `_white`. The static server prints the path when something is actually gone.

## Sunday 13 September 2026 (evening) — The Random Was Working. That's Why It Lined Up

Two nights ago `Math.random()` got replaced with `rng()` across every demo, so nothing could quietly reintroduce the non-determinism the lockstep test had just killed. BallsScene was the first place it showed on screen: colors in bands, small balls on the left, big ones on the right. Swap `rng()` for `Math.random()` and the pile looked random again. The feeling was that the seeded generator was broken.

It wasn't. Mulberry32 was fine. Main and logic0 each built `seededRandom(123456)` — same seed, two closures, two copies of `t`. Spawn on main burns two draws for `x` and `y`, then posts the entity. `onSpawned` on the worker burns two draws for radius and tint. Floor never touches `rng()`, so both streams still sit at the start when the balls begin. Draw 1 on main is draw 1 on the worker. Radius is a linear function of X. Color is a function of spawn Y, and gravity keeps spawn-Y in the pile, so the bands survive.

`Math.random()` only looked honest because it is a different stream. The engine PRNG was being too faithful: one seed, cloned onto every thread, lockstepped by accident.

The want is that `rng()` is seeded, deterministic, and safe to call from whichever thread happens to own that bit of the spawn. Mixing the worker id into the seed is the smallest thing that holds. Main gets `'main'`. Logic0 gets `'logic0'`. Same scene seed, independent streams, same stream if you run it again. The demo did not need a workaround. The engine had been handing every worker the same dice.

## Sunday 13 September 2026 — Eight Thousand Balls, and Logic Doing Physics's Job

BallsScene on the overlay: eight thousand circles in a pile, physics working as hard as a pile that size should, and the **logic** worker sitting at sixteen milliseconds. Tick was five. Entity was a fifth of a millisecond. Rays were zero. The step was still sixteen. The expensive work wasn't in the meters.

The contract was already written down. If no type in the scene has `CollisionListener`, logic does not drain contacts. Zero Sets. Zero iteration. Balls and floors never opted in. The kill switch, `anyTypeNeedsCollisions`, was false. Then contact-hit rings landed. Physics always allocates `hitSab`. Logic always bound it. `useBox2dHits` became true on every scene, listening or not, and that boolean was ORed into the gate **without** the listener check that joint-breaks already had. One `true` reopened `processCollisionCallbacks()`, which still built the full pair Set — `previousCollisions`, a BigInt generation Map, `Atomics.load` on every live pair in the Stay pass — for every Box2D contact in the pile. Physics solving eight thousand overlapping circles is expected. Logic cloning that graph, on a scene that never asked for enter/stay/exit, is not.

The overlay had been making it worse on purpose. `GameEngine({ debug: true })` is the DebugUI. Fine timers are a profiler. They had been collapsed into one: opening the overlay forced `collectDetailedStats`, so every entity `tick` got two `performance.now()` calls around it. Eight thousand of those is not free, and the Tick chip was summing quantized crumbs into a number that looked like work. Overlay stays overlay. Profiler stays `debug: { collectDetailedStats: true }` on the scene that actually wants it.

And `Keyboard.m` in every ball tick was going through a Proxy: `in` check, `toLowerCase`, alias table, map lookup, for a key that never changes name. Comfort API. Not a hot-path tax. Getters get stamped once at `initialize()` now. `Keyboard.m` is a property read. `isDown('ArrowUp')` still normalizes, for the cases that need a string.

The demo did not break. The engine had quietly started doing physics's bookkeeping on the logic thread. The meters couldn't show it, because that work ran before the timers started.

## Friday 11 September 2026 (night) — Same Hundred Steps, Same Pixels

Once the test could actually run, it lied in a useful way at first. Two lockstep runs, `LiquidFun` and `OrientedBoxScene`, same hundred steps, same 16.67 ms each time — and the pixels didn't match. Not close. Different.

The instinct was to blame the obvious thing: Box2D's own solver runs four worker threads in production, and threads plus floating point is a classic recipe for "of course it's not deterministic." That instinct was wrong, and finding out why mattered more than the fix itself. `FindParticleContacts` — the part of LiquidFun that finds which particles are touching — was already splitting its work across worker threads and dumping each thread's contacts into its own bucket, then concatenating bucket 0, then 1, then 2, then 3. Same contacts, every run. Different order, depending on which thread happened to finish first that particular run. Addition in float32 is not associative. Walk the same list in a different order, get a very slightly different number, and a few frames later a puddle has drifted into a different puddle.

The fix wasn't turning multithreading off — production runs four Box2D worker threads and the test had to respect that, not weaken it into something that would never actually ship. The fix was bucketing by block of work instead of by which thread happened to grab it, so the merge order was always the same regardless of which thread finished when. Rebuilt the WASM, ran the lockstep suite again. `liquidfun`: zero of 921,600 pixels different. `lfstress`: zero of 921,600 pixels different. `Math.random()` got replaced with `rng()` across every demo the same night, so nothing else could quietly reintroduce the thing just fixed.

## Friday 11 September 2026 (afternoon) — Is the Engine Even Deterministic?

The idea, stated as a hypothesis and not a fact: run every worker at a fixed timestep, take a screenshot, run it again the exact same way, take another screenshot, and compare. If they ever came back all black, something broke the renderer in a way you couldn't miss. If they matched pixel for pixel, the engine was deterministic. "but that's a hypothesis i wanna confirm before writing these tests."

It did not go smoothly. A step got skipped without a report back, and got called out directly: "wait, is the engine deterministic? you didnt stop to tell me the report." Then a real moment of doubt about whether to keep going at all: "should we remove the extra code you introduced then? if we cannot make it work deterministically.. what do you think?" The answer was to try harder, not to walk away — a real test design, stated in plain terms: "scene init, make time not run. advance 16ms 100 times. take a screenshot." That is, almost word for word, the test that ended up shipping.

One more decision mattered as much as the test itself: Box2D running single-threaded is trivially deterministic, but that's not what ships. Production runs the multithreaded WASM, so the test had to run against that, threads and all — plus every shader-driven scene, LiquidFun and the water demo included. No shrinking the problem down to something easy to pass. Test the real configuration, or the test proves nothing.

## Thursday 10 September 2026 — Fire, and Both Hats at Once

A prototype sitting in a sibling folder, `box2d+fire_sim (lbm)`, showed a compute shader driving a fragment shader to make bodies actually burn. The want, stated with the project's whole ambition behind it: "i want to allow custom computeshaders in weedjs, no fallbacks, no backwards compatibility. we're building the best 2d web game engine on the planet."

And then the line that is this whole project's rule, said out loud in the moment it actually mattered: "i dont want WeedJS to have a built-in fire shader. I want to allow devs to put their own compute shaders. So we're wearing both hats now: change the engine AND create a new scene that uses compute shaders." The engine gets a real, generic compute-layer API — any dev's own WGSL, not a baked-in fire effect. The burning-boxes scene gets built on top of that API, as a demo proving the API is worth having, with `ignite()` as a method on a GameObject subclass that only exists in demo code. Neither hat worn instead of the other.

## Monday 31 August – Thursday 3 September 2026 — SIMD, Job Stealing, and a Number That Went the Wrong Way

A question that started the week, aimed straight at the part of LiquidFun still costing the most: "there's still a piece that isn't Structure-of-Arrays and isn't using SIMD — make a plan." That piece was the biggest remaining cost in the whole step.

A real architectural question followed it, about whether the machine was being asked to do too much at once: sixteen hardware threads, four already claimed by Box2D, more for LiquidFun, more still for collisions on top of whatever the browser's own workers needed — "I still don't want the CPU maxed out the whole time," just because it technically could be. That question led somewhere better than adding more threads: since Erin Catto's own Box2D already used job stealing to balance work across its pool, why not put LiquidFun's contact-finding into that same job system instead of giving it threads of its own. `liquidfun uses the job stealing system that box2d uses` shipped that week, one pool, shared, instead of two pools competing for the same cores.

Not everything that week landed clean. A SIMD pass on the SoA rewrite came back with a real, honest number moving the wrong way: "it runs, but it's worse — the stress scene went from 5 ms to 7 ms." The response wasn't to defend the work already done. "Revert all of it, then?" "Ok, go ahead." The wrong path was gone by the end of the session.

## Monday 24 August 2026 (evening) — Two Particle Systems, One Clean Line Between Them

The water shader experiment from the night before turns into a real property: texture scale on the emit call, controllable the same way every other sprite in this engine controls its texture. Then the split that had been overdue since the very first LiquidFun bug: `ParticleEmitter` stays exactly what it always was — WeedJS's own CPU particles. `LiquidFun` becomes its own class, its own surface — `LiquidFun.setGroupViscousScale`, and everything else that touches real physics-obeying particles, living apart from the system that never touched Box2D at all. Two particle systems. One clean line between where each one's API begins.

## Monday 24 August 2026 (afternoon) — The WASM Heap Was Already Shared Memory

While working out how to expose LiquidFun state to every worker, not just the main thread — the same comfort `Camera` and `Mouse` already had — a wrong assumption I'd been carrying finally got questioned: wait, is a WASM heap really not a `SharedArrayBuffer`? It is, when it's built with `shared: true`. There was never a reason to copy particle position and alpha out of it every frame. That one correction is the reason LiquidFun's pose today lives directly on the WASM heap instead of a second buffer somebody has to remember to keep in sync.

Before that: a real, curated decision about which of Google's original LiquidFun 1.1 features actually deserved a place here. Yes to `SplitParticleGroup`, `JoinParticleGroups`, contiguous group ranges, solid and rigid particle groups. No to color-mixing particles, repulsive and reactive particle flags, destroy-oldest-particle logic — features that exist in the original but didn't earn their keep in this engine. Not a port of everything Google ever shipped. A port of what this engine actually needed, checked line against line against the real source so nothing got left out by accident: "i feel you're not telling me things... what of google's architecture we're not respecting?"

## Monday 24 August 2026 (morning) — Dulce de Leche

`LiquidFunSystem.js` had a viscosity preset by then, and it wasn't behaving: "this dulce de leche thing, even tho i put a very very high strength is not acting viscous.. am i doing it right?" The want behind fixing it, in full: "i want the devs of my beloved weedjs to be able to have oil thin + thick dulce de leche, or even change the viscosity of a particle group as it melts. you dig? can we do that without fucking up liquid fun c that so far runs like a charm." Landed on per-group viscosity as the fast path, with per-particle melting kept as a real idea for later, not shipped yet because it wasn't clearly worth what it would cost.

Along the way: `getLiquidFunParticleGroups()` silently returning an empty array every time, a `RangeError` on a 256-length typed array that shouldn't have existed, and a real complaint about the API's own honesty — hiding viscosity behind a named material string instead of just exposing the number was, in so many words, "kinda stupid," because the people using this engine deserve full control with a clean surface, not a preset menu standing in the way.

## Sunday 23 – Monday 24 August 2026 — Real Interpolation, No C Changes Needed

A long fight with motion that never looked smooth no matter what got tried. Extrapolation felt wrong with gravity in the picture — it can't predict a collision that hasn't happened yet, so a falling particle would extrapolate straight through a floor it was about to hit. `fixedFPS` turned out to change the simulation's actual speed, not just how often it got sampled, which wasn't the intent at all. The fix, once found, didn't touch the C side at all: LiquidFun already tracked enough state that real interpolation was possible in JS, once the previous position was captured properly. Extrapolation got removed outright.

Lifespan for particles came right after — random-range lifetimes, `{min, max}` — and a real check against Google's own docs turned up something already built and simply unused: `SetParticleDestructionByAge`. The original engine had already solved this. The job was noticing that, not reinventing it a second time.

## Sunday 23 August 2026 (evening) — SIMD Must Work, or Fail Loud

Comparing this engine's LiquidFun port against Google's original for fidelity, then hunting every micro-optimization available. The real line on SIMD: "we should assume there is simd... i'm the only person who is gonna compile this code.. i dont wanna add extra complexity. Also, if it is not working, i wanna know it, and throw an error, and fix it. SIMD must work!" No silent scalar fallback pretending to be fine.

Built a real benchmark scene specifically so every optimization had a number attached to it — five thousand water particles, a thousand of something else, same scene, every time. Then the payoff, with the number still fresh: physics STEP_MS down to 2.860. Good enough to commit right there. And immediately after: the benchmark scene needed more particles, because 2.86 ms was already too fast to trust as a stress test. You don't get to celebrate a good number without making sure it's a number that will still mean something next week.

## Sunday 23 August 2026 (morning) — First Contact, and Catching Myself Reinventing the Wheel

The first real session with LiquidFun particles actually moving in WeedJS, and almost everything about it was wrong. Particles didn't collide with each other — spawn any number of them and they'd collapse into a single flat line the instant they touched the floor. They compressed far past where real water should — "i need thousands of particles to fill a little space." They climbed straight through walls while supposedly colliding with them. At three thousand particles, the physics step already blew past the 16.67 ms frame budget.

The moment that mattered most wasn't a bug, it was a question aimed at the process itself: "isn't this solved in the original liquid fun??? can't you take a look at the original repo? i feel you're trying to reinvent the wheel." Right alongside it, the architectural line that held for the rest of the project: WeedJS's own CPU particles (`ParticleComponent`, `particleWorker`) and these new LiquidFun particles are never the same system and must never get mixed — not the same gravity pass, not the same buffer, not the same anything, except where they're deliberately asked to touch.

## Tuesday 28 July 2026 (evening) — Gamepad, and Sleeping For Real

`GamePad` joins `Mouse` and `Keyboard` as a real input class, same shape, same comfort. Then back into Box2D's own C source to find the real sleep exports — `body_set_awake`, whether `b2World_EnableSleeping` exists — because sleeping had been broken since the migration and I wasn't going to fake it with a JS-side timer. A sequenced contact ring lands not long after, with joint revision tracking, so a stale contact from a body that already got despawned and reused can't wrongly fire a callback. By the time August 1st closes this stretch out: savegames work, `DecorationSpatial` replaces putting every blade of grass in the spatial hash, and the neighbor-reuse work from earlier in the year finally ships its real defaults.

## Tuesday 28 July 2026 (late afternoon) — Making It Small, and Breaking a Few More Things on the Way

Bundle size, for real this time: `wasm-opt` on the binary, gzip before the base64 encode, one debug build and one prod build, both landing in `dist/`. A real memory deep-dive, seeded by a small, sharp observation — entity IDs never go above 65,535, so why was anything using a wider type than `Uint16` to hold one. Found a jsDelivr URL that already worked for the published package and put it in the README, because apparently `import` from a CDN was already possible and nobody had written it down.

More crashes on the way: `Invalid typed array length: 100000` out of nowhere in the Pixi worker, a contact ring overrunning and clearing its own state mid-frame. Fixed both, then went hunting for dead code and backwards-compatibility shims with a very specific instruction to be ruthless about it — if it's not part of the real public API, and nothing uses it, delete it, don't preserve it out of politeness.

## Tuesday 28 July 2026 (afternoon) — Merged to Main, and a Real Fight About Attribution

Built the actual `dist` bundle with Box2D living inside it for the first time, fixed it so the shipped demo didn't quietly depend on files that only exist in the source tree. Then: "i wanna checkout to main, merge this branch into main, update the readme and all the docs, mentioning our awesome version of box2d 3.0 (better than the phaser one!)" That confidence was earned by that point, not posturing.

And a real, all-caps moment that afternoon, over Cursor stamping its own co-author line onto commits without asking: "I WANNA REMOVE CURSOR AGENT FROM THE COMMITS IN GITHUB! REMOVE IT FROM EVERYWHERE! SUCH A DISRESPECT." That anger is exactly why a rule exists in this repo, to this day, forbidding any tool from adding attribution to a commit that isn't mine.

## Tuesday 28 July 2026 (morning, continued) — Congrats, Man

Nine in the morning, after the crash gauntlet: Box2D 3.0 WASM, data-oriented, our own hooks and wrapper on top, SIMD, multithreaded. Actually integrated, actually running. Said it out loud to no one in particular and meant it. Then didn't just take that win at face value — ran a completely independent audit pass over the whole integration before calling it done, line by line, as if someone else had written it. Trust the work. Still double-check it before you ship it.

## Tuesday 28 July 2026 (early morning) — The Crash Gauntlet

`box2dWasm.js` failed to even load one of its own generated files. Fixed that, and hit `createDistanceJointLocal failed` — the WASM joint table, full. Fixed that, and hit the real wall: `Aborted(OOM)`, a genuine out-of-memory abort deep inside the WASM heap, with a native stack trace running through function indices instead of source lines. One demo had a pool of 50,000 `ConstraintBox` slots left over from before the fork — cut to 600, because nothing in that scene ever needed more than a few hundred at once, and the WASM heap doesn't forgive being asked for that much space by accident.

Fixed the heap properly after that: 512 MB, fixed, no growth allowed. And a question that mattered more than it looked like: if Box2D's own memory ever did grow, would WeedJS even notice — because growth means a new `ArrayBuffer` under the hood, and every existing typed-array view into the old one goes stale silently, still readable, just wrong. Locking the heap size sidestepped having to answer that for now. It's still an open question for later.

## Tuesday 28 July 2026 (before dawn) — No Backwards Compatibility, Change the Demo Files

Debug view stopped showing colliders and neighbors right after the migration — first thing to fix, because you can't trust what you can't see. Then a real decision, stated plainly: unify the whole engine to speak Box2D's own language. Box versus polygon stops being a real distinction, because Box2D already treats every box as a four-sided polygon. `drag` gets checked against Box2D's `frictionAir`. `Constraint` starts becoming `Joint` — `DistanceJoint`, `RevoluteJoint`, `WeldJoint` — matching Box2D's own vocabulary instead of a name WeedJS made up two years earlier. And the rule for all of it: "do not keep anything for backwards compatibility, change the demo files." No shim layer pretending the old names still worked.

## Tuesday 28 July 2026, 2:32 AM — Stop 0, Then I Test

Started from a plan and the WASM files already sitting in a sibling folder, copied in fresh that same night. The whole rollout ran one deliberate step at a time: "only do stop 0. then stop, i test, and i tell you when to continue." Position and velocity sync landed first, the most load-bearing piece — set a transform, set a velocity, watch it actually move. "it works fine!" Then: "go." The rest of the day built on that one working step.

## Monday 27 July 2026 — Should We Just Compile Box2D Into WASM?

Woke up still fighting yesterday's boxes and decided to stop guessing and copy the source. Box2D 3.0 doesn't use OBB the way I'd built it — it uses SAT against real polygons, capped at eight vertices per shape. Started rebuilding around that: a real polygon collider, matching Box2D's own limit, not my own invented shape.

It got worse before it got better. Boxes still vibrated and now dropped through the floor in `OrientedBoxScene`. Then a completely unrelated system broke as collateral damage — `BallsScene`, which had nothing to do with polygons at all, started letting balls crush into each other and fall through a floor that wasn't even rotating. Fixed that, and found the real cost of the day: the balls-scene physics worker was running at 18 FPS. It had been 50 the day before. Same scene, same entity count, just a slower solver underneath it now.

Kept pushing on the polygon rewrite anyway. Boxes stopped vibrating and started rotating in slow motion instead. Fixed that, and stacked boxes started drifting sideways until they spun off on their own. At every step, the same question kept coming back: why am I reinventing what Box2D 3.0 already solved.

So I asked straight out, no hedging: should we keep trying this? What if there were a real `PolygonCollider` component? Does any other engine even use Verlet the way I do? And the question underneath all of them — should we just compile Box2D 3.0 to WASM and make it write into our own SharedArrayBuffers instead of its own memory?

That question is the whole next chapter. I didn't know it yet, sitting there that evening, but I'd already half-decided.

## Saturday 25 – Sunday 26 July 2026 — Boxes That Would Not Stop Vibrating

Went digging through `phaser-box2d`'s own OBB and collision code, comparing it against mine, hoping to borrow enough to stop the shaking. It didn't go well. "boxes dont even stack now! and they vibrate all over." Tried again — the balls started vibrating too, and they'd been fine. "still very wrong!" Tried a third time and lost ground I'd already had: "now everything's broken and we're back to before, vibrating on the floor with no collisions." By the end of one session I was asking out loud whether the boxes' center of mass was even computed right, because nothing else explained what I was seeing.

In the middle of all that, a real fork in the road: given how complex OBB and friction were turning out to be, and given that the old circles-plus-constraints trick in `ConstraintBoxScene` was working _better_ than the real oriented boxes I was trying to build — what if I just kept not thinking about angular velocity at all? The problem with that answer was obvious too: circles don't stack. They're round. A box made of circles drifts until the curves find a compromise instead of sitting flat.

I asked which existing 2D engine would be easiest to bolt onto this architecture. The next evening, half-serious, I asked for a plan to bring in Rapier instead of fixing what I had.

## Friday 24 July 2026 — Oriented Boxes, and a Real Test of the Hypothesis

`OrientedBox` lands as a real collider shape. `Ray` gets extended to actually intersect one, `PhysicsDebugRenderer` can draw one. And right alongside it, in the same commit: `ConstraintBoxScene` — the old trick, circles held rigid by a distance constraint, the same approach the first car used back in February — built as a direct side-by-side against `OrientedBoxScene`. This was the actual test of the hypothesis: could constraints fake a rigid rectangle well enough that real oriented boxes were never necessary? Building both scenes at once was the only honest way to find out.

## Tuesday 9 June 2026 — Lock-Free, For Real This Time

The free list becomes a real Treiber stack — compare-and-swap push and pop, not just an atomic counter that could still race under the wrong conditions. The initial ordering gets an eight-way interleave, so when multiple cores start popping from it at once, they're not all fighting over the same handful of cache lines. `copyWithin` replaces manual array shifting for active-entity lists — same operation, no per-element loop.

Pixi stops re-walking the world every frame it doesn't need to — stale-frame gating, skip the pass entirely if nothing new arrived. The leftover sprite-animation code path gets removed outright, because the render queue already is the renderer; that second path was dead weight pretending to be a feature. Ray traversal, `PreRenderWorker`, `Grid`, `Mouse`, `Camera`, `Keyboard` all get touched the same evening — not one big idea, just a night of sanding down rough edges across the whole render and input path.

Then quiet. Six weeks pass before the next real push.

## Friday 15 May 2026 — Quiet

`jsconfig.json` lands, a small thing. Then nothing of real weight for months. Not every stretch of a project is a story. Some of it is just maintenance, breathing room, other things pulling focus. The next real push doesn't come until the physics rewrite in July.

## Sunday 3 May 2026 — A Platformer, Just to See

`PlatformerGameScene`, a real character controller, platforms you can stand on. Not because the engine needed a platformer — because if the public API can't hold up a genre this different from flocks and top-down shooters without fighting you, the API isn't actually general. First real type definitions land the same day, `weed.d.ts`, so an editor can tell you what a `GameObject` has before you guess and check the console.

## Friday 1 May 2026 — The Biggest Cleanup Day

One day, an enormous amount of ground covered. Visibility-polygon buffers get reworked in both Pixi and pre-render. Decorations get generation tracking and active-list locking so a decoration that's mid-despawn can't get reused out from under something still reading it. Query results get precomputed into real snapshots instead of recalculated live. `BulletPool` and `ParticleEmitter` warn you now instead of silently doing nothing when their pool runs dry — that used to just fail quiet, which is worse than crashing.

The first real unit tests show up in the repo today — `buildSceneMemoryUsageReport`, `preInitializeEntityTypeArrays`. Small, but it's the first time "does this function actually do what the comment says" gets checked by code instead of by eyeballing a demo.

And `Ray` grows up: `castWithInfo`, `castAll`, `linecast` all take an optional `out` parameter now. January's fix was an internal pool nobody outside `ray.js` could see. This is that same idea, made a real public contract — pass your own object in if you need a result to survive past the next Ray call, otherwise you're borrowing a shared one and you'd better use it immediately. Mass finally syncs properly between `Collider` and `RigidBody` instead of drifting apart. Version 0.5.2. A README that actually describes what's here now, not what was here in November.

## Friday 10 April 2026 — QuerySystem, Round Three

Third real pass on the query system this year. Precomputed queries get versioned, so active-entity tracking doesn't have to guess whether its cached answer is stale. `Keyboard` gets held-state and press counters, same idea `Mouse` got back in December. `BulletPool` and `BulletComponent` graduate into the public `WEED` namespace — they'd been living as demo code for months before that.

## Friday 3 April 2026 — Adobe Animate Joins the Engine

A whole new animation pipeline: characters authored in Adobe Animate, playable in the engine. Same day, immediately after landing it: a pass to eliminate per-frame allocations across the entire pipeline, with enough exclamation marks in the commit message that I clearly meant it. Ship the feature, then don't let it get away with being slow just because it's new.

## Wednesday 1 – Thursday 2 April 2026 — A Real Benchmark Harness, Decorations Get Parents

Playwright tracing and memory snapshots, wired into an actual benchmark script — thirty thousand lines of trace data from one run, because now there's a real record of what a frame costs instead of a feeling. Decorations become children of GameObjects, with real z-index, so a tree can move with whatever it's attached to instead of being stuck to world coordinates forever.

## Wednesday 25 – Saturday 28 March 2026 — Balls Were Escaping, and Headless Was Lying

A real bug — "balls were escaping!!" — chased down alongside manual loop-unrolling in the physics worker and real profiling on particle and physics timings. Then the bigger lesson, the one that changes how every benchmark gets run from here on: headless Chrome renders WebGL and WebGPU differently than a real window does. "we need to run it with headless:false, otherwise webgpu and webgl work differently." Ran the benchmarks headed after that. Called the headless results "headless torsos" in the commit right before, which in hindsight was a pretty good description of what they actually were — bodies with nothing real behind the numbers.

## Sunday 22 – Tuesday 24 March 2026 — Constraints Get Dense, Bodies Get Mass Properly

A dense array of active colliders, built once per frame, holding only the ones that actually have collision candidates — the comment I left on it says exactly why: "eliminating thousands of empty loop iterations in sub-stepping." Constraints get the same dense treatment. A distance-constraint stability fix. Mass initialization gets refactored so a dynamic body without a collider-derived mass defaults sanely instead of quietly being wrong. Sleeping comes back into the mix, clouds cast shadows, and the interleaved entity-position buffer that had come and gone before shows up again in the spatial worker — apparently that idea just keeps being worth revisiting.

## Sunday 15 – Monday 16 March 2026 — Layers Own Their Backgrounds, Collisions Get Layers and Masks

A real overhaul of how layers work: backgrounds belong to layers now, not scenes, and custom layers can route particles, decorations, bullets to themselves by `layerId`. `Collider` gets `collisionLayer` and `collisionMask`, and `Ray` takes the same mask, so you can finally ask "does this hit anything on this specific layer" instead of "does this hit anything, and I'll check the type myself after." `CameraInOutListener` so an entity can react to entering or leaving the viewport without polling `Camera` every tick. `Layer.alpha` synced across workers with atomics.

## Saturday 14 March 2026 — Visibility Polygons

The lighting system's fifth real form this year. Not a shader, not `LightEmitter`, not a projected blob — actual raycasted visibility polygons, `LightOccluder` as a component, so a light can be genuinely blocked by geometry instead of just fading with distance. "ok. we need another type of shadows," and this time it's the type that can hide behind a wall. Production builds start stubbing debug code out of the bundle entirely around the same time — the debug UI was never meant to ship.

## Friday 13 March 2026 (afternoon into evening) — One Debug-Draw API Instead of a Pile of Overlays

Raycast visualization used to be its own one-off thing. Replaced it with `DebugDraw` — lines, circles, text, real primitives, synced across threads so what you see matches what's actually happening on whichever worker owns the data, centralized on `Scene` instead of scattered wherever a raycast happened to need to show itself.

## Friday 13 March 2026 (morning) — Consolidating Debug, Hunting a NaN

`DebugUI` split into real submodules instead of one growing file. Browser hardening — no context menu on right-click, because a game shouldn't feel like a webpage. `Mouse` gets real press/release edge detection instead of just "is the button down right now." A NaN hunt in physics that took most of the morning. And max-acceleration properties stripped off of every entity that had one — `Ball`, `Boid`, `Box`, `Bug`, `CarPart`, all of them — because that cap had been fighting the physics more than helping it for a while.

## Wednesday 11 – Thursday 12 March 2026 — Layers With Shaders, and Waterrr

Custom layers can carry their own shader now, not just a look. `WaterAndBoxesScene` is the proof — `WaterBall` entities, a metaball fragment shader, collision-triggered particle bursts. This is a **look**, built entirely in demo code (`demos/gameObjects/waterBall.js`, a `.frag` file) — not LiquidFun, not real fluid physics. That's still months away. `RenderQueueLayout` lands the same window, so every custom layer computes its buffer size the same documented way instead of each one inventing its own math.

## Saturday 7 March 2026 — A Real Audio System

Audio queue, a scene-selection screen so you're not always booting straight into Predator, spatial sound, real metrics for audio in the debug UI. An FSM/tick-decimation bug caught and fixed. Canvas auto-resizes now instead of assuming a fixed size. And after a week of fighting the build pipeline across babel, webpack, and worker bundling: "bundle works fine!" — four words that took a lot longer to earn than they read.

## Tuesday 3 March 2026 — Self-Driving Cars on a Flowfield

A car can load an external, static flowfield and just follow it — no player, no input, the field does all the steering. First real README/philosophy pass on the project, and a new gif to go with it, because by now there's actually something worth showing someone in twenty seconds.

## Sunday 1 – Monday 2 March 2026 — Cars Get a Voice

AI-driven cars, tuned until they stop feeling like a boat. Sparks and smoke when they crash into something. And the first real sound effects on GameObjects — not a beep, actual audio tied to actual events.

## Wednesday 18 – Friday 27 February 2026 — Chasing a Flicker

Scene-unload memory leaks patched — `Grid`, `NavGrid`, `SpriteSheetRegistry` all get reset methods now, so switching scenes doesn't leave the last world's ghosts in memory. `Flash` loses its `Collider` entirely, so it stops paying spatial-hash rent it never needed to pay in the first place — it doesn't collide with anything, why was it in the grid. A `Car` class gets deleted outright, didn't survive contact with wherever the redesign was going. And the balls-scene flicker that had been bugging me finally gets traced down: a stale `visibleEntitiesData` buffer, one frame behind where it should be. Removed the buffer, went to direct visibility checks instead. Sometimes the fix for a flicker isn't a new system, it's deleting the one that was lying to you.

## Monday 16 February 2026 — Sun, and the First Car

`Sun` becomes a static class every worker can read from directly — one shared source of truth for shadow direction and the day/night cycle, instead of each worker guessing. `heightMultiplier` replaces `shadowRadius` for how tall a shadow gets cast.

And the first car. I didn't have oriented boxes yet — that's still five months away. So a car is two circles, `CarPart` front and back, joined by a `Constraint` distance-joint holding them a fixed distance apart. The sprite draws at their midpoint, rotated to the angle between the two circles. It looks like a rigid rectangle. It's actually two dots and a spring pretending to be rigid. Part of the hope was that this might just be enough — that constraints could fake rectangle physics well enough that I'd never need a real oriented box. Steering came right after: speed-sensitive, so it doesn't feel like a boat at any speed.

## Saturday 14 February 2026 — The Worker Born in January Gets Deleted

`nav_worker` — maybe a month old, built in January for pathfinding — removed outright. Its job folds into `particleWorker` and a brand new `preRenderWorker`, because it turns out pathfinding and shadow-queue building didn't need a whole dedicated thread to themselves. Real physics constraints land the same day — joints, cloth, something you can actually build a ragdoll or a rope out of. Render queues get double-buffered so `preRenderWorker` can write the next frame while `pixiWorker` is still reading the current one.

## Thursday 12 February 2026 — Any Worker Can Spawn Now

Atomic spawn and despawn through SAB-backed free lists. Before this, every spawn request had to route through worker 0 first, because that was the only one allowed to touch the free list safely. Now any worker can claim a slot atomically. One less thing that has to funnel through a single point.

## Wednesday 11 February 2026 — I Hate Synching Shit

Light glow sprites fold into the main particle container instead of needing their own separate one. Shadows stop disappearing the instant their caster walks offscreen. Job stealing ripped out of the spatial worker, in my own words: "i hate synching shit dedup in spatial worker." The dedup logic across workers cost more than the load balancing was worth. Flashes get fixed by removing flash logic from the particle worker entirely — it never belonged there, it belonged with `Flash` itself.

## Tuesday 10 February 2026 — 150 FPS Render, But Shadows Broke

`particleWorker` starts building the actual render queue that `pixiWorker` just consumes, instead of Pixi walking the whole entity list itself every frame. 150 FPS. Same commit: shadows broke. Spent the rest of the session rebuilding shadows on top of the new queue — entity type and index carried along with each item, a texture lookup added, the whole thing pre-sorted before it ever reaches Pixi. You don't get the speed for free. You get the speed, then you pay off what it broke.

## Monday 9 February 2026 — A Real Bundle

First real `dist` build. Then an ESM version alongside the UMD one. Then telling the minifier to stop mangling the names that other code needs to actually find at runtime.

## Friday 6 – Saturday 7 February 2026 — 130 to 150, Then 160 Without Touching Anything

The single densest GC day yet. `QuerySystem` caches subarray views instead of slicing fresh ones. Neighbor arrays become `Uint16Array`. `gameObjects` gets pre-allocated in `LogicWorker` so V8 never sees a sparse array. Collision keys get normalized so there's no pair cache to maintain at all — the inverse Cantor pairing function recovers both entity IDs straight from the key, no lookup, no cache. A texture-id typed array replaces a `Map` in the renderer. Visible lights get precomputed into two pools instead of walked fresh every frame.

The particle worker goes from 130 FPS to 150. Physics hits 160 on the exact same Predator demo, without touching anything, ten seconds after boot — sometimes the number moves because the JIT finally finished warming up, not because you did anything that day. Active-entity tracking goes from an O(N) full rebuild every frame to O(1) incremental updates on spawn/despawn, and the active list gets sorted, because it turns out the workers process a sorted list faster.

One optimization shipped and got reverted in this same window: skipping neighbor updates for sleeping entities. Looked free. Wasn't — stale `RigidBody` data on entities that had despawned and respawned was causing false positives. Left a note to come back to it once despawn actually clears component data instead of leaving it stale.

## Wednesday 4 February 2026 — Collision Candidates!!!

Neighbor search moves to a spiral pattern around each cell instead of a flat scan, with early returns once you've found enough. Then the real win: a collision-candidate list built once per frame and handed to the physics worker directly, instead of physics re-deriving who might be touching whom from scratch every substep. My own exclamation marks in the commit message, not mine to add.

## Wednesday 5 February 2026 — Flowfields That Know About Walls

Averaging a flowfield now actually accounts for unwalkable cells instead of blending straight through them like they weren't there. A nicer-looking tilemap the same evening, unrelated, just something that had been bothering me.

## Tuesday 3 February 2026 — STOP FUCKING AROUND WITH THE PHYSICS WORKER!

Earlier that day: `QuerySystem` gets real `SharedArrayBuffer` support, and the particle and physics workers start filtering to active entities only instead of walking the full list and checking a flag per entity. Small, real wins, the kind that don't need a story.

Then, that evening: spatial workers switched from interleaved row ownership (`row % totalWorkers`, so worker 0 gets rows 0, 4, 8, 12…) to block-based ownership — each worker owns a contiguous chunk of rows instead of scattered ones. The hypothesis: entities near each other in the world are more likely owned by the same worker, so fewer neighbor lookups have to cross worker boundaries. That one stuck.

Then, two hours later, this commit. The actual code change is nothing — one blank line in `physics_worker.js`. What really happened is in `todo.txt`: I deleted a whole paragraph I'd written to myself about Morton-code cell indexing for cache locality, turning `QuerySystem` into bitmasks instead of string keys, removing every division in favor of multiplication. No bug. No revert. I caught myself sketching next-level physics-worker research instead of shipping anything, and the commit message is me telling myself to stop.

## Sunday 1 February 2026 — Static Properties, After Decades

Neighbor search used to check a 3×3 box of grid cells around each entity — nine cells, including the far corners, even though the actual search area is a circle, not a square. Fixed it properly: `generateSymmetricalCirclePattern` precomputes a real circle-shaped list of cell offsets for every possible search radius, once, at startup, cached in a map. A second cache remembers which actual cell indices that shape points to for a given cell, so even the offset-to-index math only happens the first time.

A GC sweep across the particle, Pixi, logic, and nav workers — reusing sets and arrays instead of allocating fresh ones every frame. Separation force only kicks in when a soldier is idle, not constantly. And somewhere in the middle of all this, a small realization, exactly as written: "i think just now i understood why they are called static properties.. after decades of using them :P"

## Monday 2 February 2026 — Sleeping Bodies, Sleeping Cells

Bodies that stop simulating once they're not moving. Then, later the same day, cells themselves learn to sleep too — a whole region of the grid can stop doing work if nothing in it is active. A note to myself mid-session: "this is a commit to leave the physics worker alone for some time." Muzzle lines and a sway calculation land on the shooting side, unrelated, just because they were next on the list.

## Saturday 31 January 2026 — Mouse Stops Pretending to Be an Entity

Tick intervals staggered across entities so they don't all recompute the same thing on the same frame. `invertedMass` for collision response. Shooting. Punching. And Mouse, which became a GameObject back in December because that made the plumbing easier, stops being one — it wasn't the right fit, and the mapping-table lesson from a month ago made that obvious the moment I looked at it again. Month closes on a version bump.

## Tuesday 27 – Friday 30 January 2026 — Predator Becomes a Game

Loading entity layouts straight from JSON instead of hardcoding spawn points. Dropping and picking up items. Flowfield pathfinding that's actually nice to watch instead of just technically working. Decals stamped in multiply mode that can span more than one tile. People dying with a real death state, blood left behind where they fell. Soldiers running `FSM` behavior, checking line of sight with `Ray.cast` before they engage instead of just measuring distance. This is the week the demo stopped being a stress test and started being a thing you'd call a game, even a rough one.

## Sunday 18 – Friday 23 January 2026 — Giving Entities a Place to Navigate

`NavGrid`: A* and flowfield pathfinding, a smart cache, its own dedicated worker. My own commit message that day was three emoji long — `:O :D :(` — and honestly that's a more accurate changelog than most of what I write with actual words. DebugUI moves onto its own canvas so the Pixi worker isn't also running a UI on the side. A neighbor-count bug that had been wrong for even longer than the one two weeks ago finally, actually, gets fixed.

## Saturday 17 January 2026 — The Ancient Lockless Proverb

The payoff to that `Atomics.add` toy from back in November, in `sharedArrayBuffer_hack`. `Atomics.wait()` ripped out of the spatial workers, completely. Double-buffering instead — read from a stable buffer while the next one gets built in the background, one frame of latency traded for workers that never block on each other again. My commit message that day got a little theatrical about it, and I stand by every word.

Same day, smaller but it bugged me more: `Ray.castAll()` was building a fresh `{entityIndex, distance, hitX, hitY}` object per hit, every single call, and sorting a throwaway array on top of that. Fixed it the same way I fix everything now — a pool of hit objects that grows lazily and gets reused, `outHits[i]` written into instead of pushed, `.length` truncated to how many hits actually happened instead of the array being thrown away and rebuilt:

```js
let out = outHits[i];
if (!out) {
  out = { entityIndex: -1, distance: 0, hitX: 0, hitY: 0 };
  outHits[i] = out;
}
out.entityIndex = hit.entityIndex;
out.distance = hit.distance;
```

Same object, every call, after the first few grow the pool to size. `Ray.castAll` never has to ask the garbage collector for anything again.

## Thursday 15 – Friday 16 January 2026 — Shadows That Actually Look Right

Spatial worker stops resetting markers it doesn't need to reset every frame. Shaped shadows. Glows come back better than they were before I broke them in December. Fire and Rock show up as new entities, purely to give the shadow and lighting systems something harder to chew on. Ray gets new methods. Scattered helper functions finally start collecting into one `utils.js` instead of living wherever I happened to need them first.

## Tuesday 13 – Wednesday 14 January 2026 — Shipping It, Finally Fixing the Neighbor Bug

Flashes cast real shadows now, not just light. First real npm package — you can `npm install` this thing instead of cloning a repo and hoping. Light culling with a reusable pool so I stop allocating a lights array every frame just to throw it away. And a neighbor-count bug that had been quietly wrong for a while finally gets tracked down and fixed.

## Tuesday 13 January 2026 — Raycasts, and a Grid Class of Its Own

I didn't want a raycast worker. I wanted `Ray.cast()` to just be a static method any worker's entity tick could call directly, because the spatial grid already lives on a SharedArrayBuffer — no message, no round trip, just read the same memory `spatialWorker` already wrote:

```js
const hitEntityIndex = Ray.cast(fromX, fromY, toX, toY, maxDistance);
```

Underneath that one call: DDA — walk only the grid cells the ray line actually crosses, cell by cell, stepping toward whichever axis boundary is closer, instead of testing every entity in the world. `utils.js` picks up the real geometry underneath it, `rayCircleIntersect` and `rayBoxIntersect`. It wasn't cheap on allocation yet — every cell check that found something built a fresh `{entityIndex, distance}` object — but the traversal shape was right, and that's the part that's hard to get right. The allocation would get fixed later, once I actually felt it.

Same session: grid rebuilding moves onto the particle worker for load balancing, and neighbor lists get double-buffered — logic can read last frame's neighbors while spatial is still writing this frame's. Shadows still a little buggy. Less than before, in my own words that night.

## Monday 12 January 2026 — Ten Thousand Civilians, and Deleting December's Idea

I wanted a finite state machine that felt like writing a normal class, but stored its state the same way everything else in this engine stores state — flat, per-entity, in a typed array, not a JS object living somewhere on the heap.

The trick: `FSM` is itself a `Component`. That's it. That's the whole idea. It gets `state`, `time`, `nextState` as SoA arrays for free, the exact same machinery `Transform` and `RigidBody` already use — one entity, one row, no allocation per entity, no allocation per tick.

States themselves are classes, never instances — `onEnter` / `onUpdate` / `onExit` as static methods, looked up by a small integer index into an array of state classes, not by name, not through a map, every frame:

```js
class CivilianBehaviorFSM extends FSM {
  static states = { IDLE: IdleState, FLEEING: FleeingState };
  static initial = this.states.IDLE;
}
```

And transitions don't happen the instant you ask for them. `changeState(i, this.fsm.states.FLEEING)` just writes an index into `nextState[i]` — a request, not an action. The actual `onExit`/`onEnter` pair runs at the top of the _next_ tick, before that state's `onUpdate`. Queuing it that way means a state can never trigger its own exit mid-update by accident, and the write pattern stays exactly as boring and cache-friendly as every other array write in this engine.

Ten thousand civilians ran on it the same day, as the real test. Not ten. Ten thousand — because that's the number that tells you whether a state machine design actually holds at engine scale or just looks nice in a demo with five guys standing around.

And in the same session, almost as a coda: `MainThreadLogicHelper` — the whole "main thread as an extra logic worker" idea from December — deleted outright, nearly 500 lines gone. I never did solve the tab-focus throttling problem it ran into. Turns out I didn't need to. I just needed to stop needing it.

## Thursday 8 – Saturday 10 January 2026 — Decorations, Pools, and Never Showing 20,000 at Once

Decorations skip the spatial hash entirely — they don't move, they don't need neighbors, so why pay for it. Typed arrays for everything that still wasn't one. A real stats buffer instead of guessing. A `PIXI.Particle` pool, because the whole point is you're never rendering all 20,000 entities on screen at the same time, so stop pretending you need 20,000 live sprites. More GC reuse on collision result objects. `cantorPair` replaces inline pair-key math for neighbor lookups. Tilemap backgrounds land.

## Wednesday 7 January 2026 — Too Good to Be True

A spatial hash optimization that looked completely free — cut the visual range on lights, skip some neighbor work. It wasn't free. Something broke in a way that only showed up once you actually played with it, and I reverted the whole thing that same afternoon. My own words in the commit message still say it best.

## Monday 5 January 2026 — An API That's Easy to Write, and Expensive to Get Wrong

I wanted a query API that felt effortless to use in entity code and did real work underneath, without the person writing `tick()` ever having to think about it:

```js
const allPrey = query([RigidBody, PreyBehavior]);
```

That one line is pre-calculated at scene load and reads as an O(1) lookup at runtime — not a scan. `QuerySystem` is the whole reason that's true. Same day: Pixi starts interpolating poses whenever it's running faster than the physics worker, so a slow physics tick reads as smooth motion instead of stutter.

## Sunday 4 January 2026 — Tried a Shortcut, Walked It Back

Another GC pass through `GameObject` and the physics worker — fewer reads, less garbage, delta-time-scaled acceleration caps instead of hardcoded ones. Then, same evening, walking two of those changes straight back out: the time correction, the acceleration limit. Sometimes you ship the fix and the revert on the same day, and that's not failure, that's just how fast you can find out something was wrong.

## Friday 2 – Saturday 3 January 2026 — New Year, New Toys

Player and camera actually following each other, real friction, a proper `Camera` class. Boxes with colliders. The debug UI gets an eraser and a spawner — tools, not just readouts. Entities can spawn by class reference or by a plain string name, whichever's convenient at the call site. Small, useful things, the kind you only get around to once the big scary architecture work has a break in it.

## Monday 29 – Tuesday 30 December 2025 — A Real Flash, and a Real Scene

Two births the same night. `Flash.create()` — a real short-lived light, not a particle pretending to be one, and flashes that cast shadows too. Then, hours later: `Scene`. Well over a thousand lines that used to live loose inside `gameEngine.js`, wired by hand in an HTML file every time, moved into an actual class you load — `PredatorScene`, `BallsScene`. You stop copy-pasting boot sequences and start writing a scene. The next evening: folders reorganized, `loadScene` gets smarter, tile backgrounds get a scale knob.

## Thursday 18 December 2025 — Let the Particle Worker Carry Its Own Weight

One focused commit. Angle and linear speed move onto the particle worker, since it already owns everything else about how a thing looks and moves on screen. The physics worker gets lighter, and it's the right worker for that job anyway — physics should care about forces, not about which way a sprite is facing.

## Monday 15 December 2025 — Can the Main Thread Pull Its Own Weight?

Dense day. The shader does the whole look now — no more tint as a crutch underneath it. `MainThreadLogicHelper` shows up: the main thread becomes an extra logic worker too, four hundred lines of it, with one catch I had to account for immediately — if the tab isn't focused, the browser throttles `requestAnimationFrame` right down, so that "worker" just stops ticking while you're not looking at it. Visibility and screen-position math move onto the particle worker, because it had room to spare and physics didn't. Drawcalls get watched. Light glows show up by the end of the night.

## Friday 12 – Saturday 13 December 2025 — Shadows That Actually Follow the Light

Light formula refined, every component gets an `active` flag. Then I actually sat down with the profiler and went looking for garbage collection pauses, and found two real ones. `particleWorker` was building a brand-new camera-bounds object, every single frame, just to check what's on screen — so I gave it one scratch object, `_cameraBounds`, and started writing into the same one instead. `pixiWorker` was worse: every frame it built a fresh array and a fresh `{entityId, sprite, y}` object per visible sprite, just to sort them by depth — so that became `_ySortPool`, a pool of objects reused frame to frame, only truncated to the active count before sorting.

Then the big one: projected shadows, wired into the real rendering pipeline this time, not a test file. `ShadowCaster` as a component. The trick is a rotation, not a flip — point the shadow sprite away from the light with `atan2`, then stretch it, width from the caster's radius, length growing the farther the light is:

```js
const angle = Math.atan2(dy, dx);
shadowRotation[shadowIdx] = angle - Math.PI / 2; // FIXED: was + PI/2, now - PI/2
shadowScaleX[shadowIdx] = widthScale;
shadowScaleY[shadowIdx] = lengthScale; // 0.8 to 2.3, based on distance from light
```

Had that sign backwards once, shadows pointing the wrong way. Still a little slow. Still a little to go, in my own words that night.

## Thursday 11 December 2025 — Lights and Decals, Proven Alone Before Proven for Real

Decals that actually stick to the ground and don't look wrong when they do. And lights — but tested first in an isolated `tests/shader.html`, five hundred lines of nothing but the shader itself, before any of it touched the real pipeline. Only after that held up: a real `LightEmitter` component and a `tallLight` demo entity to hang it on.

## Monday 8 December 2025 — The Particle System Gets Its Own Worker

Quick warm-up first: `rng()` and seeded random tried out in the demos, Pixi upgraded to v8. Then the real event, same evening: `ParticleEmitter`, `ParticleComponent`, and a brand-new `particleWorker` — a whole separate system, but built from the start to Y-sort and render exactly like everything else, not bolted on as a second pipeline nobody trusts. First real use: blood particles on `Predator`.

## Friday 5 – Saturday 6 December 2025 — The Indices Don't Match. Why Am I Even Mapping Them?

Made Mouse a GameObject, and right after that, indices started mismatching. I could have patched around it. Instead I asked why there was a mapping layer between an entity and its data at all. There wasn't a good reason. Ripped the whole thing out — entity indices are just absolute now, no lookup table anywhere in the engine. That commit message has more exclamation marks than any other I've ever written, and I meant every one of them.

Same run: `entityType` moved into `Transform` where it belonged, the texture packer got loud about warnings instead of failing quietly, the first real bundle came out the other side, and boids and prey finally shared a scene without stepping on each other.

## Thursday 4 December 2025 — 15,000 Prey and a Debug UI Worth Looking At

Reworked the spatial worker and got back to 20 FPS with 15,000 prey on screen — a number I'd lost a few days earlier and wanted back. Classes resolve their own asset URLs automatically now, spawn configs got simpler, and the debug UI stopped being an afterthought. First one I actually wanted to leave open while I worked.

## Monday 1 December 2025 — Input as a Class, Finally

`Mouse` and `Keyboard` became real classes instead of scattered event listeners. Anchors on sprites so rotation doesn't happen around the wrong corner. Animations map by name now, not by index — the kind of thing that seems small until you've debugged an off-by-one in a spritesheet at 1 AM one too many times.

## Sunday 30 November 2025 — No Barriers, and Ten Thousand Balls Sorted Themselves

Busy night. Pixi's particle containers came in, Y-sorting became a real property instead of a hack, and 10,000 balls ran clean.

Then the bigger thing: multiple logic workers, splitting entities across them. And barely more than an hour later, ripping out the barriers between them — no waiting, no lockstep, each worker just runs. That's not a performance tweak, that's the actual philosophy this engine still runs on today, and it landed as real code this one night. A texture packer that keeps sprite names alive through the pipeline came out of the same session.

## Thursday 27 November 2025 — 3 FPS, Then 60

Got predator and prey running together for the first time, and the frame rate fell off a cliff. 3 FPS. Stripped fields nobody was reading, moved getters and setters onto actual component instances instead of poking raw arrays everywhere — and by the end of the night, 60 FPS, with `Flocking` as the first custom component I ever wrote for this engine.

## Wednesday 26 November 2025 — The Component Owns the Memory Now

This is the one that mattered more than I understood at the time. `Component`, and right alongside it: `Collider`, `RigidBody`, `SpriteRenderer`, `Transform`. Each one owns its own SharedArrayBuffer and its own properties instead of the entity holding everything. That split is still exactly how the engine is shaped now. Everything since has been built on top of this one commit.

## Sunday 23 November 2025 — The Container Was the Bottleneck

Every GameObject had been holding a Pixi container, because that felt like the natural place to put "the thing you render." Ripped them out. Same scene, same entity count: 38 FPS became 50. The abstraction that felt free wasn't.

## Friday 21 – Saturday 22 November 2025 — Verlet Should Be Simple. It Wasn't.

Built a whole new physics worker around Verlet integration — position and previous-position, velocity implicit, the same trick from `ropeball` years earlier, except now it had to live inside this engine's component system. First night, it didn't work, and I said so in the commit message and went to bed. Came back the next evening and pushed through it across the physics worker, the spatial worker, and both demo entities that depend on it. It worked.

## Thursday 20 – Friday 21 November 2025 — Let the Renderer Trust What Spatial Already Knows

The spatial worker already figures out which entities are near the camera every frame. Why was the renderer asking that question again on its own? Made spatial flag on-screen entities directly so the renderer just reads the flag. Auto-getters landed on every entity class for the logic worker. Squared distance got precalculated once instead of recomputed everywhere. Spawn and remove finally worked for real, and separation force moved into the physics worker where it belonged.

## Tuesday 18 November 2025 — Only One Loop

Animated sprites work tonight, `spriteConfig` gets standardized, and the moral of the whole session, in my own words at 4 AM: "only one loop!" If you're iterating the same entities twice for two different reasons, you already lost. Life mapped straight to tint after that, so you could watch the simulation dying in real time instead of just trusting a number.

## Monday 17 November 2025 — Predator, Prey, and the First Real Cleanup

Cleaned up the entity classes so adding a new one didn't feel like a chore, and `Predator` and `Prey` showed up as the first real tests of whether any of this actually worked as an engine, not just a flock. Later that same day: split things into a proper `lib/` folder, stopped registering classes nobody ever instantiates, and circle-vs-circle collision finally landed. Small day on paper. Everything after this assumed these pieces existed.

## Sunday 16 November 2025 — Six Threads to Light a Candle

I got greedy. Not just a light shader — a whole extra worker, `lighting_worker.js`, doing real physics: lumens over distance squared, the actual inverse-square falloff, like light works in real life. A `Candle` entity that flickers. A fragment shader in `pixiWorker` waiting for tints from all of it. I even wrote three design docs before I was done, because I could already see the shape of it in my head and wanted to get it down before I lost it.

And then it just did not work. I was standardizing buffers everywhere else in the engine that same night, and something in that broke it, in a way I never actually figured out. There's a commit that says "the lighting system doesnt work," and not long after, one that says "no more lights, for now" — and the whole thing is gone. The worker, the entity, all three docs. Deleted like it was never there.

That stung a little. But it taught me something real too: I can design a system before I understand the plumbing under it, and the plumbing will let me know when it's not ready. Lights would come back. Just not that night.

## Sunday 16 November 2025 — Back to Pixi, and a Skeleton Every Worker Can Share

Woke up, looked at the Three.js renderer from the night before, and went back to Pixi. Tried a shader-based Pixi worker on the way there too — built it, ran it, and knew immediately: don't want it. Left it in the repo anyway.

Then the real thing: `abstractWorker.js`. Init, pause, resume — one shape that every worker in this engine would extend from now on, instead of each one reinventing its own boot sequence. The Three.js renderer and the shader-Pixi experiment got moved out into their own folder instead of deleted. Wasn't ready to throw that work away, just ready to stop looking at it every day.

## Saturday 15 November 2025 — A Repo, a GameObject, and Fifty Thousand Boids

This repo already had leftover files in it from the SharedArrayBuffer hack — must have started it from that same scratch space. Cleaned that out, dropped in a `vercel.json`, and realized: wait, this one's actually wired to Vercel. So I pasted the whole `render_from_webworkers` prototype in — `GameFramework`, all four workers, the whole Pixi library file — just to see something alive on a real URL instead of `localhost`. That's the moment this stopped being a folder on my machine.

A few hours later, `gameFramework.js` became `gameEngine.js`, and inside it: a real `GameObject` class for the first time. Not much to it yet, but it was the first shape that said "this is an entity," not "this is an index into an array, good luck."

Then I just wanted to see something break. Kept raising the boid count until it didn't — fifty thousand of them, fleeing the mouse, and nothing gave. Tried rendering all of it with a Three.js `InstancedMesh` in its own worker, one draw call for the whole flock, just because I could. It worked. That feeling, that a browser tab can hold fifty thousand moving things and keep breathing, is the whole reason I kept going.

## Saturday 15 November 2025 — Can I Get SharedArrayBuffer Somewhere I Don't Control the Server?

A string of small commits, one right after another, all rewriting the same two files. GitHub Pages won't let you set response headers, so the trick has to happen client-side — a service worker that intercepts every fetch and stamps the isolation headers onto the response before the browser sees it, then forces one reload once it takes control.

The demo itself was a toy — a few workers hammering `Atomics.add` on a shared array, just to prove the isolation actually took.

That same afternoon, WeedJS got its own repo on Vercel. This was the last thing I checked before starting the real thing.

## Friday 14 November 2025 — Can I Stop Wiring Buffers by Hand Every Time?

Every prototype so far started the same way: create the workers, build the buffers, post the init message, wire the ports, by hand, again. `GameFramework` is the first time that setup itself became an API instead of a copy-pasted boot sequence — one class, config in, workers and shared buffers out.

## Thursday 13 November 2025 — No Boid Object, No Wall Around the World

`node server.js` learns to send the two isolation headers. That's the whole trick — and `SharedArrayBuffer` stops throwing. No more transferring a buffer back and forth between workers. One buffer. Both workers hold a view of it, at the same time, always.

Then `class Boid` is gone. Position, velocity, rotation — each one its own typed array, Structure of Arrays instead of a pile of objects. Same night: 35,000 boids. Then a camera you can pan and zoom, and culling right behind it, because the two only make sense together — once the world is bigger than the screen, you need a way to move the view and a way to stop drawing what it can't see.

## Wednesday 12 November 2025 — Is the Worker Architecture Actually Faster, or Does It Just Feel That Way?

Ten days of an experiment that didn't survive, gone in this one commit. What replaced it: `main_thread.js`, a real toggle. Same `Boid` code, same everything, just workers on or off, so the worker version finally had something honest to be measured against instead of a vibe.

And the sprites stopped snapping. Position used to just jump straight to the new value the instant it arrived. Now it blends toward it a little at a time. The logic worker ticks slower than Pixi renders; that blend is what hides the gap from the eye.

## Sunday 2 November 2025 — Can Two Workers Talk Without the Main Thread in the Middle?

New scratch folder, `render_from_webworkers_and_multithreading`. Twelve hundred boids, still plain objects with a naive neighbor loop — the win tonight isn't the algorithm, it's the wiring.

Built a `MessageChannel` on the main thread, then immediately gave both of its ports away — one into the logic worker, one into the Pixi worker. Now they talk to each other, directly. The main thread just handed out a canvas and got out of the way.

Double-buffered arrays for position, rotation, scale, transferred — not copied — straight from one worker to the other every frame, with a flag so logic never outruns the buffer Pixi is still drawing from.

The main thread renders nothing and touches no boid data. It's not "free" the way `_webworkers` was free. It's not even in the conversation.

## Thursday 28 April 2022 — Can Physics Run on Its Own Clock, Away from the Screen?

Before there was any engine, there was `ropeball`. Ten thousand circles, and a question: can the physics live somewhere the render loop can't touch it, and still look smooth?

`RopeBallEngine` runs on Verlet integration — no velocity field anywhere, just current position and previous position. Velocity is just the difference between the two, implicit, free. Collisions get resolved by nudging positions directly, not by pushing forces around.

Ten thousand balls means naive collision checking is out of the question, so the world becomes a grid of chunks, and each ball only checks the balls in its own chunk and the ones next door.

The physics worker runs its own interval, on its own schedule, completely separate from whatever the main thread's render loop is doing. The main thread keeps the last two frames of positions and interpolates between them, so the screen can paint faster than physics ticks. Physics at 60, paint at whatever the monitor wants.

That interpolation trick is one I'd carry into every worker architecture after this. Physics doesn't have to run at render rate. It just has to leave enough breadcrumbs for render to fake the rest.

## Saturday 8 April 2023 — Can Code Run Without Freezing the Page?

I had a scratch folder called `_webworkers`. No framework, no plan, just a question: if I run something heavy, does the page have to freeze while it runs?

Web Workers were the answer. `worker.js` is where I proved it — a pool of them, sitting idle until I hand one a job. Whichever worker is free gets marked busy and shipped a function, literally stringified and `eval`'d on the other side. Ugly, but it proved the point: the main thread asked a question, a second thread answered it, and the page never stopped painting.

That's the whole engine, in embryo. Years before there was any GameObject or SharedArrayBuffer, there was just: the CPU has more than one lane, and JavaScript can use more than one of them.

## Saturday 11 January 2025 — Can a Worker Keep Its Own Clock?

Almost two years later I came back to that same folder and asked a different question. So far every worker had been a function-in, result-out box — the main thread decided when it ran. What if the worker just kept its own time?

`interval_worker.js` runs its render loop inside the worker itself. Not triggered from outside, not polled — the worker has its own clock and posts a frame back on its own schedule. That's a different animal from a job queue. That's a thread that lives.

Still posting an array of plain objects every frame, one per boid-to-be. Hadn't learned yet that was expensive. That lesson was next.
