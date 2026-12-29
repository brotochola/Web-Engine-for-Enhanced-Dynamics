# Engine code rules

The rules for code in `src/`, each with the measurement behind it. CLAUDE.md keeps one line of each.

- **No `Math.hypot`** (slower): `Math.sqrt(dx * dx + dy * dy)`. The lint fails on one in `src/`
  (`no-restricted-properties`, eslint.config.js).
- **Declare every field in the constructor** of worker classes and per-frame objects. A field
  first written after the frame loop starts reshapes the object and deoptimizes every method
  that saw the old shape (review N-32: one warning flag cost pre-render ~8 s of per-frame
  deopts). The lint rule `weed/fields-in-constructor` (scripts/eslint/) checks it on every class
  in `src/workers/` and `src/render/pixi/`; `tests/node/workerShape.test.js` checks the shapes of
  running workers (fraction fields, the warnings, the render queue's columns). A field that
  holds fractions must start as a double (`NaN` if it must also be falsy): a Smi-to-double write
  also moves the object to a new map. A field that will hold a typed array starts as an empty one
  of the same class, not `null`: from `null` V8 types it Any. That costs where per-entity code tests
  the array's truthiness (`if (arr) arr[i] = …`): 15 % of the emit kernel (E-71). Loops that only
  index a hoisted local tied (E-73). `tests/bench/fieldTypeAudit.mjs` lists the candidates.
- **Hot loops:** don't merge copies through a shared helper or add a loop-invariant branch inside
  them; that cost 10–30 % (review R8). Send the rare case to its own copied loop instead
  (E-41, E-51, E-52 do this). Keep hot callees under TurboFan's 460-byte inline limit when they
  take or return doubles (a non-inlined call boxes them: E-59). Before a release and after touching
  one, `node tests/bench/functionSizes.mjs --vs <rev>` (12 s, no browser) lists what crossed the limit since `rev`
  (N-548: the facing pass went over it in v0.18.0 and no suite said so).
- **Nothing rare after a hot loop in the same function.** Until a function has optimized code of its own, each call
  enters its hot loop's OSR code from the interpreter, and V8 keeps that OSR code after a deopt that falls outside the
  loop (one inside it throws the code away). A call, a store or a property load after the loop that had not run when
  the OSR code was compiled has no feedback and deopts at every call that reaches it: the bullets' ends 322 times in
  bulletStressScene's 14 s (E-668), spatial's rebuilt rows 246 to 285 times a worker (N-466). Let the loop write each
  item's slot unconditionally and count it only when kept (no store waits on a path that rarely runs), return the
  count, and do the rare work from a caller with no loop (BulletPool's `_findSpent` and `_endFound`).
  When the function's first call may go over thousands (a scene's first step moves every body), it need not be rare: V8
  compiles the loop during that call, before the lines after it have run once (N-735: `publishMovedBodies` left its code
  107 times in 8 s of one run and never in the next, by when the compiler's thread was done). There the loop is alone in
  its function. The `deoptScenes` task ([CI_MEASURE.md](CI_MEASURE.md)) finds these in every scene, and V8's
  `--no-concurrent-osr` with `--trace-deopt` in Node, both without that luck.
  That function is not to be a tiny one: Maglev takes one of 100 bytecode bytes or less into its caller, and an inlined
  loop's turns do not count for the caller's tier. Under a caller with no loop, one call a frame, it runs as Maglev code
  for the first 16 000 calls, four minutes and more (a loop of 32 bytes over 8 000 words in Chrome 159: 10 to 15 µs, then
  4). `summarizeV8Code.mjs` lists these as `inside` their caller. Time such a loop with one call a turn of the event loop,
  as the engine calls it: in a tight loop of calls the caller is compiled at once, and nothing shows.
- **A plain copy is `dst.set(view)`, not a loop,** the view made once; where the count changes, a block of 1 024 at a time
  (`copyMovedBodies`). It is the browser's own copy from the first call: 2.4 µs for 8 000 words, where the loop took 6 to 8
  in its first four minutes and 4 after (N-735). For sixty words the loop wins by 0.2 µs.
- **No doubles across a call TurboFan may leave out.** Inlining is transitive and has a budget
  (920 bytecode bytes per function), so splitting a callee into small integer-argument functions
  only moves the boxed call deeper. On a hot path, write the doubles into a module `Float64Array`
  and pass integers; results come back the same way (E-85: the ray path made 279 MB/s of heap
  numbers). The global `Infinity` in a branch that never ran is a load without feedback, and
  TurboFan then boxed the double the other branch stored in the same variable: use a module
  `const INF = Infinity`. A loop variable seeded from a parameter that was never used as a number
  (`let min = maxRadius`) is typed any value, and each double assigned to it is boxed: seed it
  with `+maxRadius` (E-95). An exported module const is not folded: TurboFan loads it from its export cell (a
  tagged value and a hole check), so `r < CLOCK_RATE_MAX ? r : CLOCK_RATE_MAX` made a tagged phi and boxed every
  `r` it kept (13 KB a frame of littleCity's walkers, E-673): cap with a module const that is not exported.
  `tests/bench/heapSampleNode.mjs` shows these in Node; run the kernel
  long enough that warm-up (which boxes everything) does not dominate.
- **Waits between workers (Windows):** when nobody notifies, Chrome 158 ends an `Atomics.wait` on its next 1 ms tick
  (0.4 to 1.1 ms past its budget, R-2171). Node is not Chrome here: 22 spins a wait under 1 ms and sleeps a longer one
  to Windows's timer period (about 15 ms), and 24 sleeps both that long, so no test may time one. Never wait in
  sub-ms slices (N-146: physics burned a core); bound a wait that must stay short under 1 ms (E-219: 0.95 ms); sleep
  long waits on a word every party notifies (the frame chain's bell). Node tests that publish from another thread time it by a wall-clock
  deadline given ahead: a thread released from a wait took 1.5 ms to run here.
- **Per-entity doubles in typed arrays, not object fields.** In Chrome, x and y stored into a
  scratch object allocated a heap number each (shared map transitions make such fields tagged),
  and a double returned from a callee that a big caller did not inline was boxed: pre-render made
  30 MB/s of garbage that way (E-66). Write results into a Float64Array or the destination array.
  Sort comparators return a sign, not `a - b`. Check with `tests/bench/heapSampleWorkers.mjs`
  (Chrome); Node's V8 does not show it.
- **Columns a line apart.** A layout of per-entity arrays starts each one at `nextColumnByte` (schemaLayout.js) past
  the one before, as laySchema, layoutRegions, layChannels and renderQueueLayout do, never back to back: with 1 024·k
  entities, back to back columns start a multiple of 4 KB apart, a store to one and a later load of another wait on each
  other (4K aliasing) and a row's columns share one L1 set (E-691, R-2991 on Zen 2: the bunny collect 26 % slower, the
  child walk 3x; E-113: the queue's C emit 2.4x). Still back to back after E-691: Transform's link region, the logic
  capture's slots, the published pose slots and Box2D's channels.
- Correctness-sensitive reorders keep the output bit-identical, with a golden or parity test
  (E-41, E-42, E-50 examples in `tests/node/`).
- Prefer behavioural tests on real code (`tests/bench/workerHarness.mjs` loads a real worker in
  Node) over assertions on source text.
- **Physics takes nothing from a column it writes** (N-744). Box2D's exports write each body's place, turn, velocity and
  sleep into Transform's and RigidBody's columns while logic ticks, and logic writes there what it asks for. So physics
  would find its own last step, logic's next frame (whose commands wait: N-701) or the last entity of the slot, by which
  thread got there first; six bugs came of it. What logic wants of a body is a command (`box2dCommandRing.js`); what
  physics needs to know of one it asks Box2D (`bodies_read_state`). A new export looks at the slot's life before it writes
  its row (`b2WeedBodyLives`), under its thread's word (`columnWriters.js`).
- **Before changing what a shared number means, list who reads it** (`grep`), the copies too: `Transform.life` is copied
  into logic's captures only when a life ended (N-751).
- **An `Atomics` call costs 7 to 10 ns, a load too** (d8 16.0 and Node 24, the line in the core's cache: `load` 7.5, `store`
  8, `add` 9.5, `compareExchange` 10.5; a plain access 0.3): V8 calls a builtin for each. So in what runs per entity one
  of them is the barrier and the others are plain. What follows an `Atomics.load` is read after it, and what comes before
  an Atomics write is written before it, on x64 and on ARM; an ARM CPU may turn two plain reads round. So a run of plain
  loads goes after one atomic one, of the value the rest is judged by (`columnWriters.js`: the count of ended lives, then
  the exports' words), and a plain store before the atomic add that comes anyway (`Transform.endLife`). N-744's first
  version had seven more of them a birth: +6 % of logic in a scene of births alone.
- **Who only looks at a ring writes nothing in its header** (N-744). On ARM, V8's `Atomics` take a count by a load and a
  store that fails if somebody wrote the line in between, and then start over. A drain that stored READ on every look, on
  an empty ring too, kept two writers from getting a slot: 2.7 to 4.3 million commands a second became 0.5 to 3.0 on
  GitHub's ARM machines, with the ring empty 9 looks in 10; x64 showed nothing. No command was lost, so no case of
  `raceStress.mjs` said "bad": the count itself was the finding. Read it, not only the verdict.

## Evidence from V8

- These tools read what V8 prints, which changes with Chrome: `node tests/bench/toolTruthCheck.mjs` says whether they still
  read it right ([HOW_WE_MEASURE.md](HOW_WE_MEASURE.md), "Reading where the time goes").
- V8 evidence: add `--js-flags="--log-deopt --log-ic" --v8-log-dir <dir>`, then
  `node tests/bench/summarizeV8Deopt.mjs <dir>` (deopts, IC states, steady vs warm-up). A CPU
  profile names inlined code by its source function, so a helper listed there may well be inlined:
  ask `--trace-turbo-inlining`, and compare inclusive times when work moves into a callee (E-64).
- Tiers in Chrome come from the code log (`--log-code`, `summarizeV8Code.mjs`). On Windows `--trace-opt` prints to
  the renderer's stdout, which Chrome does not hand over, and `--redirect-code-traces` (with or without `-to`) crashed
  the renderer at start (Chrome 158): ask d8 (`D:/perf-tools`) why a function tiers or not.
- A function that ends a run in Maglev with no deopt may just have stopped being called: TurboFan waits until its
  Maglev code has spent about 16 000 calls' worth of its own bytecode (a loop's iterations count). Count its calls
  before calling it stuck (E-292: Predator's fleeing state ran 350 to 1 450 times a worker in the battle's first
  seconds and never again, so it stayed in Maglev at the default crowd and reached TurboFan at crowd 2.5).
- V8's maybe-bool flags (`--efficiency-mode`, `--battery-saver-mode`) take `--flag` or `--no-flag`; `--flag=false`
  turns the flag on, then reports an error. In efficiency mode (forced, or by Chromium's source a hidden page, whose
  workers Blink sets to the lowest priority) TurboFan waits for 48 000 calls counted in Ignition and Sparkplug, and
  Maglev code counts none, so no JS function reaches TurboFan: Predator crowd 2.5 in Chrome 158 had none of its ~300
  there, logic STEP_MS 7.41 / 6.28 ms against 5.13 / 4.23 (one run a side, code log on: E-292; R-0994's
  `--efficiency-mode=false` run was this). A visible window tiers as `--no-efficiency-mode` does. Battery-saver mode
  turns TurboFan off (V8's source).
