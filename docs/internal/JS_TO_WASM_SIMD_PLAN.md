# JS → WebAssembly + SIMD: everything that can move, one item at a time, each tested and measured

Written 2026-12-21 at the owner's ask; started the same day. Rows `WS-1` to `WS-10` in the register.

## Progress

| Item | Status | Record | The number |
| --- | --- | --- | --- |
| WS-1 (the facing pass skips standing entities, logic) | kept | R-3061 | logic 11.37 -> 8.98 ms (-20.9 %) at 200 000 bodies, 97 % standing |
| WS-2 (emit_rows writes four plain sprite rows at a time, pre-render) | dropped (Gate 1) | R-3058 | plain runs 11.9 % of rows (bunny mix), 0.0 % (Predator); the gate needs 50 % |
| WS-3 (bullet_tick moves four bullets at a time in an empty cell, misc) | kept (as a scalar test) | R-3062 | misc 10.79 -> 8.42 ms (-22 %) in bulletStormScene at 150 000 bullets |
| WS-4 (the animation-end pass skips what cannot end, logic) | kept | R-3071 | logic 7.485 -> 6.393 ms (-14.3 %) in lpcCrowdScene ?ends=1 at 100 000 |
| WS-5 (onScreenEnter / onScreenExit: the kernel finds who crossed the edge, logic) | kept | R-3069 | logic 8.254 -> 2.417 ms (-70.7 %) at 350 000 listeners |
| WS-6 (a .lpc action's step events: a next-event time per character, logic) | kept (the owner unblocked it: fastest exact form, API unchanged) | R-3063, R-3064, R-3072 | logic 9.958 -> 4.018 ms (-59.7 %) in lpcCrowdScene ?events=1 at 100 000 |
| WS-7 (pre-render places the children of drawn parents in a kernel) | kept (float32, the owner's call) | R-3060, R-3065, R-3070 | the passes -74..-84 % in Chrome; preRender 2.077 -> 1.590 ms (-23.4 %) in parentStressScene; the still frame holds again |
| WS-8 (LiquidFun's particles off the screen culled four at a time, pre-render) | dropped (Gate 1) | R-3059 | 0.0 % of particles off screen; the gate needs 30 % |
| WS-9 (the atlas bake's pixel loops in a SIMD kernel, load time) | kept | R-3067 | cold bake of the heights set -30.3 % (lightBench -8.9 %), the same bytes |
| WS-10 (the neighbour gather's reject four at a time in an export of its own, spatial, kernel only) | dropped, the float32 combination too (WS-10c, the owner's ask) | R-3068, R-3073 | dense +11.0 %, boids -1.1 % (slower in 3 of 3 runs); WS-10c: kernel +24..+43 % in Chrome, but spatial in Boids +1.6 % (tie), Predator -2.6..-4.1 % (below the floor) |

The end of the plan, `npm run bench:kernels -- --vs 880322cb` (the commit before step 0), 2026-12-21 18:10-18:18 on
this PC, Node, 5 rounds a side: the scoreboard's 38 kernel rows hold no WS scan kernel (those have no row; their numbers
are the items' records), so it is a regression guard. One row moved past the tool's bar: bullets (`storm`) 409 -> 476
ops/s (+16.4 %, 100 % of rounds), which is WS-3. Nothing the plan touched got slower. Two rows read lower and the tool
calls both a tie: layerFeedBodies -14.2 % (samples under the 3 ms floor, 3-4 ops each) and messageRingWriters4 -19.5 %
(four threads); neither's code changed since 880322cb (`git diff 880322cb HEAD -- src/util/layerFeed.js
src/core/layer.js src/components/collider.js src/util/messageRing.js src/core/messages.js` is empty).

## Context

The owner asked (2026-12-21) for a plan to move to WebAssembly with SIMD everything that can move, each item tested
and measured, written so a less capable model can execute it. It follows two read-only reports of the same day: which
per-entity loops still run in JavaScript, and which shipped kernels (`wasm/*.c`) have no SIMD. The owner also said he
is tired of measuring in circles, so the measuring here is bounded: one premise number, one kernel bench (Node and
Chrome), one short scene sitting per item, and an item that fails a gate is closed with its number, not retried.

This reopens, for the items listed here only, what the register closed on 2026-12-11 ("no plain ports to wasm"): the
owner asked for it. A port still ships only when it wins its gates.

Outcome wanted: fewer milliseconds in the worker that limits each owner scene (logic in lpcCrowd, pre-render in the
roaming sprite scenes, misc in bulletStorm), with bit-identical results, and a register row per item that says what
was measured and why it stayed or went.

## Who executes, and the rules that are easy to break

You (the executing model) work in `d:\xampp\htdocs\multithreadad-game-engine`, branch `main`, in the main folder. Read
`CLAUDE.md` first; it wins over this plan wherever they differ. The rules below are the ones this work trips on.

1. **One item at a time, in order, alone.** No parallel agents: every kernel rebuilds the binary `src/wasm/engine.wasm`
   and edits `wasm/modules.json` and `src/wasm/kernelTables.js`; two writers cannot merge those.
2. **Find code by name, not by line.** Line numbers in this plan are hints from 2026-12-21. Use Grep for the function.
3. **Never change a public API, a config key, a default, or a demo.** If an item seems to need it, stop that item
   (rule 9).
4. **One benchmark, browser, suite or build at a time on this PC**, each under the shared lock. From Git Bash:
   ```bash
   L=tests/results/SITTING.lock
   if (set -o noclobber; echo "wasm-simd $$" > "$L") 2>/dev/null; then <the command>; rm -f "$L"; else echo busy; fi
   ```
   If it prints `busy`, wait and try again later; never delete a lock you did not create. Inside one hold, commands
   run one after another.
5. **Sittings** (anything that prints a time) only on AC power, no PowerShell calls while one runs, and from Git Bash
   with `MSYS_NO_PATHCONV=1` (else `/tests/...` becomes `C:/Program Files/Git/tests/...`).
6. **Commits:** one change per commit; the measurement tools in their own commit before the change they measure; a
   speed commit's message carries its numbers; the register (`docs/internal/hypotheses.json`) alone in its commit; no
   AI attribution trailers of any kind; do not push. Commit only when `npm run lint`, `npm run test:node` and
   `npm run test:demos` are green (register-only and docs-only commits need no suite). Write the message to a file and
   use `git commit -F <file>`. Some files are CRLF (`git ls-files --eol <file>`): edit those with the Edit tool only.
7. **Bit-identical output.** Every kernel here must write exactly the bytes the JavaScript writes, and call the game's
   hooks for the same entities in the same order. The parity test is written before the kernel and is never weakened.
8. **Engine code rules that bite here** ([ENGINE_CODE_RULES.md](./ENGINE_CODE_RULES.md)): no shared helper or
   loop-invariant branch merged into a hot loop (copy the loop for the rare case); nothing rare after a hot loop in the
   same function; every field of a worker class declared in its constructor with its final type (an empty typed array,
   never `null`); new per-entity arrays a cache line apart (`nextColumnByte`, or `lineUp(...) + LINE` as
   `src/core/childWalkLayout.js` does); whatever a change creates ships with its release and a test of it.
9. **When to stop an item.** Stop it, record `parked` with what you found, and go to the next item when: the parity
   test still fails after three honest attempts; a column the kernel needs cannot be placed in the kernel's memory
   without an API change; `node scripts/buildWasm.mjs --check` fails for a reason you cannot explain; or a suite that
   was green before your change is red and the cause is not in your diff. Never weaken, skip or delete a test to get
   past a gate.
10. **Reporting.** After each item, write to the owner in plain rioplatense Spanish: la idea, qué se hizo, el número,
    el veredicto. Name every item with its title ("WS-3 (las balas de a cuatro)"), never a bare id.

## Step 0: once, before the first item

1. `git status` clean, `git log -1`. Then, under the lock: `npm run lint`, `npm run test:node`, `npm run test:demos`.
   All green, or stop and report (do not start on a red tree).
2. Toolchain check, under the lock: `node scripts/buildWasm.mjs --check`. It rebuilds every kernel and compares the
   bytes with the committed binaries. If it fails on an untouched tree, stop and report: the toolchain differs
   (`../Box2d_3.2_C_-_liquidfun/emsdk/upstream/bin`, or `--llvm-bin <dir>`).
3. Copy this plan to `docs/internal/JS_TO_WASM_SIMD_PLAN.md` (drop the Spanish summary), add one line for it under
   "Plans" in `docs/internal/README.md`. Add a progress table at its top (one row per item: status, record id, one
   number). Commit (docs only).
4. File the register rows. The tool has no "new row" command; rows are added with the register's own load and save.
   Write this to a scratch file outside the repo and run it from the repo root with `node <file>`:
   ```js
   import { pathToFileURL } from 'node:url';
   const R = await import(pathToFileURL(process.cwd() + '/scripts/hypothesesRegister.mjs').href);
   const reg = R.loadRegistry();
   let n = Math.max(...reg.hypotheses.map((h) => (/^E-(\d+)$/.exec(h.id || '') || [0, 0])[1] | 0));
   const date = R.localStamp().date;
   const rows = [ /* one { alias, area, title, next } per item, from the tables below */ ];
   for (const r of rows) {
     reg.hypotheses.push({ date, refs: [], records: [], result: '', kind: 'speed', status: 'open', id: `E-${++n}`,
       area: r.area, title: r.title, aliases: [r.alias], statusText: `Filed ${date} from JS_TO_WASM_SIMD_PLAN.md.`, next: r.next });
   }
   R.saveRegistry(reg);
   ```
   `alias` is `WS-1` … `WS-10`; the record tool finds a row by its alias, so every later command uses `--hyp WS-n`.
   `title` = the item's heading below plus its premise number; `next` = its first step. Check with
   `node scripts/hypotheses.mjs show WS-1`. Commit the register alone ("Register: WS-1 to WS-10 filed (…)").

## The recipe every item follows

Templates to read once, before WS-1 (they are the two newest kernels, and every file an item touches is in them):
`git show --stat e5765e76` (E-697, `wasm/captureMarks.c`, a SIMD kernel with a tiny client) and
`git show --stat c1d74301` (N-711, `wasm/childCompose.c`: a kernel with a column table, a region of its own in the
engine's memory, a client that checks every column is in that memory, and its JavaScript moved to `tests/reference/`).
Read [SIMD_PLAN.md](./SIMD_PLAN.md) ("What we learned") and HOW_WE_MEASURE's "WebAssembly kernels".

### Facts about the kernels' memory you must know

- A kernel imports one thing: the engine block's shared memory (`data.renderQueueMemory` in a worker). It can read only
  what lives there. `src/util/wasmMemoryMap.js` lists the regions: Transform, RigidBody, Collider, SpriteRenderer,
  DirectionalSprite (`directionalSprite`), LpcAnimComponent (`lpcAnim`), AdobeAnimComponent, the bullets, the queues.
  With physics the block sits inside Box2D's memory, and Transform's pose columns move there at `box2dReady`: a client
  must write its column table again whenever a column object changes (see how `logicWorker._composeChildren` compares
  `this._childKernelX !== x`).
- Not in the block: the per-type active lists (`EntityClass._activeList`, a SharedArrayBuffer of their own), the
  decimated buckets, `previousScreenVisibility`, and any plain JS array a worker allocates.
- A client checks `column.buffer === memory.buffer && column.length >= n` for every column it passes; when one fails,
  the kernel is not used for that type (see `columnTable` in `src/core/childComposeClient.js`).
- A JS→wasm call costs 4–5 ns: one call per chunk of entities, never per entity.

### The "scan" shape (WS-1, WS-4, WS-5, WS-6 share it)

A logic pass that walks a list of entity ids, rejects almost all of them with a few column tests, and calls JavaScript
for the rest becomes:

1. JS copies the next `CHUNK = 4096` ids of the list (or bucket) into its worker's `in` array in the block (widened to
   u32: `in.set(list.subarray(1 + pos, 1 + pos + n))`).
2. One kernel call tests them (SIMD, four ids a step) and writes the ids that survive (the ones JavaScript must look
   at) to the worker's `out` array, in list order; it returns how many.
3. JS runs today's per-entity code, unchanged, on the survivors. The kernel only skips entities for which today's code
   would do nothing; so the result is identical by construction, and the kernel never calls a hook.

The scratch lives in a new region `logicScan` of the engine block: one slice per logic worker (header 64 B, the
kernel's column table, `in` and `out` of 4096 u32 each, each array a cache line apart). Add it the way `childWalk` was
added in c1d74301 (`src/util/wasmMemoryMap.js`, `src/util/renderQueueMemory.js`, a layout module
`src/core/logicScanLayout.js` free of engine imports, the workers' bind). The region is created with WS-1's kernel
commit (a region nobody uses is dead code) and reused by WS-4, WS-5 and WS-6. Types whose entities are forced onto a
worker (`_resolveForced…`, `_scanForced…`) keep today's JavaScript loop: they are the rare case and stay a loop of their
own.

SIMD inside a scan: ids are not contiguous, so load by lane (`wasm_f32x4_make(vx[e0], vx[e1], vx[e2], vx[e3])`), and
give runs a fast path: when the four ids are e, e+1, e+2, e+3 (one vector compare with `run_of(e)`, as `persist_run` in
`wasm/preRenderEmit.c` does), load the columns contiguously (`wasm_v128_load`, `four8`, `four16`). Write survivors
without a branch: `out[n] = id; n += survives;` per lane (so `out` must hold a whole chunk). Screen in float32 only when
it is conservative: "surely nothing to do" is skipped, anything near the border survives and JavaScript decides it
exactly. Where the arithmetic must be exact in the kernel itself, use doubles (`wasm_f64x2_promote_low_f32x4`, two
lanes at a time): the same IEEE operations in the same order as the JavaScript, and the build already has
`-ffp-contract=off`.

### Steps, gates and commits (every item, in this order)

| Step | What | Passes when |
| --- | --- | --- |
| A. Premise | Read the row and `node scripts/hypotheses.mjs find <words>` for what was tried. Time today's loop with the item's bench at the owner scene's load (commands in the item). Record it (`--verdict note`). | **Gate 1:** the loop costs ≥ 0.3 ms a frame at that load, or ≥ 5 % of its worker's step in a trace on record. Else record `dropped` (`--status dropped`) with the number; next item. |
| B. Tools commit | Bench cases as a browser-safe module `tests/bench/<name>Cases.mjs` (no `node:` imports), the Node bench `tests/bench/<name>Microbench.mjs`, the Chrome module `tests/bench/chrome/<name>.mjs` (copy `childComposeCases.mjs`, `childComposeMicrobench.mjs`, `chrome/childCompose.mjs`), a scene knob if the item says one is missing, and the parity test `tests/node/<name>Parity.test.js` that drives today's JavaScript on a seeded random world and stores what it wrote and which hooks it called (the kernel side is added in step D). | suites green; commit "Bench: …". |
| C. Kernel, scalar then SIMD | `wasm/<name>.c` (start from `wasm/captureMarks.c`: `INLINE`, `export_name`, pointers as byte offsets through a table), its exports in `wasm/modules.json` twice (the engine module's sources and exports, and a module of its own with `"test": true, "engine": true`, output `tests/fixtures/wasm/<name>.wasm`), its table in `src/wasm/kernelTables.js` and a line in `scripts/kernelHeaders.mjs`. Build under the lock: `node scripts/buildWasm.mjs --only <name>` while iterating, `node scripts/buildWasm.mjs` before a commit. First a scalar port, line by line, until the parity cases pass against it; then the SIMD form; both timed. | **Gate 2:** in Chrome (`MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/<name>.mjs`, three runs, medians), the fastest form is ≥ 15 % faster than the JavaScript on the item's main case and not > 3 % slower on any case. Node agrees in sign. Else: delete the kernel files, keep the tools commit, record `dropped` with the table of times; next item. If scalar C beats SIMD, ship scalar and say why in the record. |
| D. Wiring commit | The client `src/<where>/<name>Client.js` (copy `src/util/captureMarksClient.js`; with a table, `src/core/childComposeClient.js`), the worker's call, fields declared in the constructor, the parity test extended to run the wired path through the real worker (`tests/bench/workerHarness.mjs`) against the stored JavaScript result, an ASan group `tests/asan/kernels/<name>.mjs` (copy `atlasFrameScan.mjs`, add the name to `KERNELS` in `tests/asan/runAsan.mjs`; `node tests/asan/runAsan.mjs <name>` under the lock, the first run builds the runtime for a few minutes). JavaScript that nothing in `src/` calls any more moves to `tests/reference/<name>Js.mjs`. | `npm run lint`, `npm run test:node`, `npm run test:demos`, `node scripts/buildWasm.mjs --check`, ASan: all green. Commit with the kernel numbers in the message. |
| E. Scene | One A/B sitting on the owner scene, both sides from worktrees, under the lock, on AC power: `MSYS_NO_PATHCONV=1 node tests/bench/runPredatorAbab.mjs --name ws<n> --vs <commit before D> --hyp-rev <commit D> --scene <scene path> --scene-export <Class> --query <k=v> --owner <kind> --pairs 4 --early --pool` (read the script's header for the exact scene flags; kinds are the runner's worker kinds: logic, preRender, misc, spatial, pixi, physics). When the item says Predator runs the path, a second sitting with Predator's default scene as a guard. | **Gate 3:** the runner prints KEPT → status `kept`. NEUTRAL → `kept-kernel` (the kernel won, the scene did not move; it stays). REGRESSION (any worker ≥ 3 % worse) → `git revert` the wiring commit (and the kernel commit), status `dropped`. A result between (−3 % in fewer than 3 of 4 pairs) is NEUTRAL: do not add pairs to chase it. |
| F. Record | `node scripts/hypotheses.mjs record --hyp WS-<n> --title "…" --verdict <word> --status <word> --commits <hashes> --text-file <note.md>`: the premise, the kernel table (JS, scalar C, SIMD; Node and Chrome), the sitting's deltas per worker with pairs, one sentence of why. Never link files under `tests/results/`. Commit the register alone. Add a `docs/internal/DEVLOG.md` entry for a kept item. Tick the plan's progress table. Report to the owner (rule 10). | — |

Losing variants are deleted, their times kept in the record. No new config knob, no switch between the JavaScript and
the kernel at run time.

## The items, in order

Each heading is the row's title. "Owner scene" is where Gate 3 runs. Stress scenes live in `tests/bench/stressScenes/`.

### WS-1 — The facing pass skips, in a SIMD kernel, the entities that stand in the direction they already draw (logic)

- **Today:** `logicWorker.js` `_resolveDirections` → `_resolveListDirections` / `_resolveBucketDirections` /
  `_resolveForcedDirections`. Per entity of each directional type: `Transform.active`, then E-597's stand test
  (`facingFrom === VELOCITY`, `RigidBody.active`, `directionIndex !== NO_DIRECTION`, `!(vx² + vy² > 16)`), then
  `directionIndex !== notified`. On record: 18–22 % of logic's step in a Predator trace (2026-12-14), where 97 % of the
  facing entities stand.
- **Premise:** `node tests/bench/directionalSpriteMicrobench.mjs --n 40000 --cold --cases ds4still,stand5,still3`
  (`stand5` is today's pass, `still3` its floor). Scale to the scene's count.
- **Kernel** `wasm/facingScan.c`, export `facing_stand_scan(table, count) → survivors` (the scan shape). An id does not
  survive when `active[e] == 0`, or when all of: `facingFrom[e] == 1`, `body[e] != 0`, `directionIndex[e] != 65535`,
  `vx² + vy² <= 15.99f` in float32 (conservative: between 15.99 and 16, NaN and infinities survive), and
  `directionIndex[e] == notified[e]`. Everything else survives. Columns: `Transform.active` (u8), `C.facingFrom` (u8),
  `RigidBody.active` (u8), `RigidBody.vx/vy`, `C.directionIndex` and `C.notified` (u16), where C is the type's
  component (DirectionalSprite or LpcAnimComponent: one table per component, written into the worker's slice before
  the call). `RigidBody.vx` and `vy` are not in the component's schema: physics binds them on Box2D's heap
  ("HEAP-bound" in `src/components/rigidBody.js`). Read their element type where they are bound and write the kernel
  for that type; they are in the kernel's memory only once Box2D is up, so the client's buffer check decides per
  frame, and the table is written again when the column objects change. The kernel writes nothing but `out`.
- **Wiring:** the body of `_resolveListDirections` and `_resolveBucketDirections` becomes: chunk → kernel → for each
  survivor, the loop body they have today (stand test included, so a border case is decided by the same code). A type
  without `RigidBody.active`, a type whose columns are not in the block, and forced types keep today's loops.
- **Parity:** seeded worlds (standing, walking, turning, manual facing, rotation source, no body, inactive slots, speeds
  of exactly 4 px/s, NaN velocity, entities despawned between frames), 300 frames; every facing column, the sprite's
  `animationState` and flip, and the list of `onDirectionChanged(entity, name)` calls in order must equal today's.
- **Bench cases:** 40 000 and 240 000 entities; 97 % standing (main case), all standing, all walking (the kernel rejects
  nothing: must not be > 3 % slower), ids in order and shuffled, `--cold`.
- **Owner scene:** `directionalSpriteStressScene.js` (`?n=200000`, most standing: check its knobs) with `--owner logic`;
  Predator as the guard (it runs this path).
- **Then WS-1b**, a row of its own, only if WS-1 is kept and the all-walking case is where `lpcCrowdScene.js` spends its
  pass (time it with a new `lpc4walk` case first): the kernel also settles a mover that keeps its direction. It writes
  `aimX/aimY` (= vx, vy, or rotC, rotS for the rotation source) and runs `keepsDirection` of `src/core/facingCore.js` in
  doubles (`dot = x·cos[cur] + y·sin[cur]; dot > 0 && dot·dot >= (x·x + y·y)·keepCos2[cur]`, `keepCos2Zero` when the
  margin is 0, never kept when the margin is another number). For LpcAnimComponent the table is the four LPC directions
  and `assetId[e] != 0`; for DirectionalSprite a per-sheet table in the block (count, cos, sin, keepCos2, keepCos2Zero,
  anim, flip) and the mover is settled only when `animationState[e]` and its flip already are that direction's.
  Anything else survives. Same parity test, same gates.

### WS-2 — emit_rows writes four plain sprite rows at a time when the camera moves (pre-render)

- **Today:** `wasm/preRenderEmit.c`: `emit_rows` → `rows_in_place` → `sprite_row`, one row at a time, scalar. SIMD
  exists only on the still-camera path (`persist_run`, E-609). On record: `emit_rows` is 25–30 % of pre-render's step in
  Predator, and emit + collect about 80 % in the roaming sprite scene (R-2947). No SIMD attempt on this path is on
  record.
- **Tools first:** `tests/bench/preRenderEmitWasmMicrobench.mjs` times one mix today, Predator's (animated people,
  one-frame props, a shadow caster on every sprite). Add a second mix modelled on `bunnyMarkRoamStressScene.js`
  (one-frame sprites, ids in order, no casters), through the bench's own variant mechanism (`runKernelVariants.mjs`).
- **Premise (two numbers):** today's ns a row on both mixes (`wasmKeyedSkip`, the variant the product runs); and the
  share of rows that sit in a plain run in each mix, counted in the bench's setup (JavaScript, no kernel change).
  Gate 1 also needs that share ≥ 50 % in at least one mix; the other mix is then the "must not get slower" case.
- **A plain run** is rows i..i+3 where, for all four: collector type 0; entity ids e..e+3 consecutive; the queue has
  keyed flags and all four flags are 0; no repeat (`sRepeatX | sRepeatY == 0`) and `tilesDirty == 0`; not animated
  (`sAnimated == 0`); the same sheet and animation, known to the tables (`global_anim` once), `aFrame < frameCount`;
  the texture computed equals `aLastTex` for all four; the four rows agree on inherit and on the statics decision.
  Then the run writes exactly what four `sprite_row` calls write: alpha, scaleX, scaleY (contiguous loads at e, stores
  at the row), rotC/rotS when not inherited, tint and anchors only when statics, type 0, texture, the key change words
  (`kc[2] = kFrame`, `kc[0]` when the sprite was missing a frame), the pose words, the sort key and shadow terms through
  today's helpers. Any condition false → the four rows go through `sprite_row` as today.
- **How:** read `sprite_row` to its end first and list every byte it writes; a write the run forgets is the bug to
  expect. `plain_run4` is a function of its own next to `persist_run`; `rows_in_place` gets a copy for the
  `inq && all` case that tries runs (back off as SIMD_PLAN.md says: after a failed run, 4 rows scalar, then 8 … up to
  256, so a scene with no runs pays one test in 256 rows). The other copies stay as they are.
- **Parity:** the existing emit parity tests against `tests/reference/preRenderEmitJs.mjs` must stay green untouched;
  add cases built to hit every condition above one at a time (a run broken by a dirty flag at lane 0, 1, 2, 3; a
  recycled slot; a tile; an animated sprite; a mirrored scale; mixed inherit). `node tests/asan/runAsan.mjs
  preRenderEmit` (the group exists).
- **Owner scene:** `bunnyMarkRoamStressScene.js` and `keyedPackStressScene.js` with a moving camera,
  `--owner preRender`; Predator as the guard.

### WS-3 — bullet_tick moves four bullets at a time when their step stays in one empty cell (misc)

- **Today:** `wasm/bulletTick.c` tick: per bullet, a grid walk (cast), then the move in doubles. SIMD only inside a
  crowded cell (E-611). `bulletStormScene.js`: 150 000 bullets, misc 11.4 ms a frame.
- **Premise (two numbers):** `node tests/bench/bulletTickWasmMicrobench.mjs`; and, counted in
  `tests/reference/bulletTickJs.mjs` on the bench's worlds, the share of active bullets whose start and end cell are
  the same cell and that cell is empty or outside the grid. Gate 1 also needs that share ≥ 60 %.
- **Kernel change:** in tick, a block of four slots takes the fast path when all four are active and, for each,
  `len <= 1e-6` or (`floor(px·inv) == floor((px + rotC·len)·inv)`, the same in y, and the cell's count is 0 or the cell
  is outside the grid). Those bullets cannot hit: write prevX/prevY, `x = (float)(px + vx·dt)`, y likewise, with the
  doubles the scalar code uses (`wasm_f64x2_promote_low_f32x4`, multiply, add, demote), and append the four slots to
  the active list in order. Otherwise the four go through today's per-bullet code. The four exported forms
  (`bullet_tick_lean`, `_ids32`, `_slots32`, `_u32`) keep their signatures.
- **Parity:** `tests/reference/bulletTickJs.mjs` is the oracle and its tests stay untouched; add worlds with bullets on
  cell borders, outside the grid, of zero speed, with a NaN position, and with one inactive slot in each lane.
- **Owner scene:** `bulletStormScene.js` (and `bulletStressScene.js`), `--owner misc`. Predator does not run it enough
  to judge: skip the guard and say so.

### WS-4 — The animation-end pass skips, in a SIMD kernel, what cannot end this frame (logic)

- **Today:** `logicWorker.js` `_scanAnimationEnds` → `_scanList/Bucket/Forced…` for sprites, Adobe clips and .lpc
  actions, then `_animationEndAt` / `_adobeEndAt` / `_lpcEndAt`. It runs only for types that define `onAnimationEnd`.
- **Tools first:** check whether `animatedSpriteStressScene.js` and `lpcCrowdScene.js` have a type with
  `onAnimationEnd`; if not, add a query knob that defines a static one that counts (the scenes are tools, not demos).
- **Premise:** a new bench of the three scans on 100 000 entities (mostly looping; 5 % playing once; 1 % ending).
- **Kernel** `wasm/animScan.c` (the scan shape, the `logicScan` region), three exports, one per kind, each a copy of its
  JavaScript test: sprite survives when `active != 0 && loop != 1 && isAnimated != 0 && rate > 0 && seen != start + 1`;
  Adobe and .lpc when `active != 0 && component.active != 0 && loop == 0 && rate > 0 && seen != start + 1`. Read each
  column's type in its component's schema first; `start + 1` is a JavaScript double that does not wrap, so compare as
  64-bit (`(uint64_t)start + 1 == seen`). Survivors run today's `_…EndAt`.
- **Parity:** the ordered list of `onAnimationEnd` calls and `animationEndSeen` after 600 frames of random plays,
  pauses, rate changes, loops, despawns and respawns into the same slot.
- **Owner scene:** the scene the knob went into, `--owner logic`.

### WS-5 — onScreenEnter / onScreenExit: a SIMD kernel finds the entities that crossed the screen's edge (logic)

- **Today:** `logicWorker.js` `_runScreenTypes` → `checkScreenVisibility` per entity of every type with
  `CameraInOutListener`: `Camera.isOnScreen(x, y)`, compare with `previousScreenVisibility[e]`, a compare-exchange and
  the hook on a change. Almost no entity changes in a frame.
- **Tools first:** no stress scene defines these hooks. Add `screenEdgeStressScene.js` (N entities drifting, a panning
  camera, static hooks that count) and a bench.
- **Memory:** `previousScreenVisibility` moves from its own SharedArrayBuffer (`buffers.screenVisibilityData`,
  `src/util/sceneSharedBuffers.js`) into a region `screenSeen` of the block, one byte an entity, present only when a
  class lists the component (as today). Every reader binds the new place; the save/restore and scene-reset paths that
  touch it too (grep the name).
- **Kernel** `wasm/screenScan.c`, `screen_change_scan(table, count, zoom, camX, camY, canvasW, canvasH) → survivors`; it
  also writes how many ids were active (today's `visited`) into its results word. In doubles, exactly as
  `Camera.isOnScreen`: `sx = (x − camX)·zoom`, sy likewise, visible when `sx >= 0 && sx <= canvasW && sy >= 0 &&
  sy <= canvasH`. An id survives when `active[e] == 1` and visible differs from `seen[e]`. Survivors run today's
  `checkScreenVisibility(e, null)` inside today's try/catch loop.
- **Rare cases stay JavaScript loops of their own:** a turned camera (`rotation != 0`), no camera data, forced types.
- **Parity:** the ordered list of enter/exit calls and the seen bytes over 600 frames of pans, zooms, entities exactly
  on each edge, spawns on and off screen, despawns inside a hook.
- **Owner scene:** `screenEdgeStressScene.js`, `--owner logic`.

### WS-6 — A .lpc action's step events: a next-event time per character, and the scan in the kernel (logic)

- **Today:** `_lpcEventsAt` does a compare-exchange and walks its clip's steps for every playing character every frame,
  though a step with an event passes a few times a second.
- **Premise:** bench `_scanListLpcEvents` on 100 000 walking characters of a type with `onAnimationEvent` (knob in
  `lpcCrowdScene.js` if missing).
- **This item stops after Gate 1 for a design review.** If the premise passes, write in the row: the column to append to
  LpcAnimComponent (the clock unit of the character's next step that has an event), every setter that must reset it
  (action, clip, loop, rate, pause, resume, asset, spawn, re-anchor), and the test that would catch a missed one (random
  scripts of those setters against today's told events). Record `blocked` ("waits for review") and go on. Build it only
  after the owner or the supervising session says so; then it reuses `wasm/animScan.c` and the clock arithmetic of
  `clock_units` in `wasm/preRenderEmit.c` (move it to a shared header, as `wasm/rayScreen.h` is shared).

### WS-7 — Pre-render places the children of drawn parents in a kernel (pre-render)

- **Today:** `preRenderWorker.js` `_composeChildren` and `_placeChildren` walk the whole child list in JavaScript every
  frame (logic's own walk is already `wasm/childCompose.c`, N-711: 69.5 µs in JS, 19.0 µs in SIMD per 4 000 children).
- **Premise:** `node tests/bench/placeChildrenMicrobench.mjs --children 12000` and `parentStressScene.js`'s pre-render
  step.
- **This item stops after Gate 1 for a design review.** The loop's state (`_childPose`, `_childTurn`, `_childLocal`:
  80 bytes an entity in doubles, allocated today only once a child exists) would have to live in the block, whose size
  is fixed when the scene is made, and `_displayPose` / `_drawnPose` (latched, interpolated and held poses) would have
  to exist in C. If the premise passes, write in the row what memory that takes at 600 000 entities, whether float32
  would keep a still frame bit-identical (N-700, N-714 are the bugs this loop fixed: read both rows), and stop. Record
  `blocked` ("waits for review").

### WS-8 — LiquidFun's particles off the screen are culled four at a time (pre-render)

- **Today:** `preRenderWorker.js` `collectVisibleLiquidFun`: per particle, two multiplies and four compares in
  JavaScript, then `collectRenderable(7, i)`.
- **Premise (two numbers):** the loop's time at `liquidFunStressScene.js`'s particle count (a bench case on the worker
  through `workerHarness.mjs`), and the share of particles off screen in that scene. Gate 1 also needs ≥ 30 % off
  screen: the kernel only saves the rejects.
- **Kernel** `wasm/lfCull.c`, `lf_cull(xByte, yByte, count, zoom, offX, offY, minX, maxX, minY, maxY, outByte) → kept`:
  doubles as the JavaScript (`sx = x·zoom − offX`), kept indices to a region `lfKept` (4 bytes a particle). Only when
  `lf.x.buffer` is the kernel's memory (the particles are in Box2D's heap, which holds the block when physics runs); the
  frame without camera bounds and the unbound case keep today's loops. JS then runs today's body on the kept indices.
- **Parity:** the collected rows, in order, against today's loop. Per CLAUDE.md, also run `liquidFunStressScene.js` with
  `?water=1.5` once and look at the picture.
- **Owner scene:** `liquidFunStressScene.js`, `--owner preRender`.

### WS-9 — The atlas bake's pixel loops in a SIMD kernel (load time)

- **Today:** `src/render/spriteMaps.js` (`fixOutline`, `normalsFromHeight`, `readHeights`, `opaqueMask`, `twinTexels`),
  called by `src/core/atlas/twinPage.js` `paintMapsPage`. E-672 rewrote them in JavaScript (`fixOutline` 179 → 50 ms on
  LightBench's bake). They run once per bake, and `atlasCache.js` keeps the result.
- **Premise:** `node tests/bench/bakeLoopsMicrobench.mjs --mode cold --sets lightBench,heights`. Gate 1 here: the
  functions to port sum ≥ 30 ms on a set.
- **Kernel** `wasm/bakeLoops.c` on the atlas kernels' own memory (`src/core/atlas/atlasKernels.js`: the pixels are
  copied in, as atlasPack and atlasFrameScan do). Start with `fixOutline`'s interior loop: 16 pixels of opaque and four
  heights at a time decide "an opaque neighbour within step" (nothing to raise, the common case inside a surface); a
  pixel that fails goes through the exact scalar code in the JavaScript's order. Then `normalsFromHeight`. One function
  per commit, each through Gates 2 and 3.
- **Parity:** `tests/reference/bakeLoopsJs.mjs` and the bench's "same bytes" check; frames 1, 2 and 3 px wide or high.
- **Gate 3 here is not a scene sitting:** the cold bench's total for the set, ≥ 15 % lower, three runs.

### WS-10 — The neighbour gather's reject, four candidates at a time, in an export of its own (spatial; kernel only)

- **On record:** E-612 was never built; E-147 put the four-wide reject inside the shared loop and lost (Predator
  −1.8 %, Boids 3 % worse). `gather_batch` is 38–40 % of spatial's step in Predator.
- **Do only this:** a test variant `wasm/test/spatialGatherReject4.c` (beside `spatialGatherF32.c` and
  `spatialGatherExact.c`) with the reject in an export of its own, timed against the shipped kernel with
  `node tests/bench/spatialGatherWasmMicrobench.mjs` and in Chrome, on a dense case and a Boids-like case. Record the
  table. ≥ 10 % on the dense case with the other not slower → `screened`, and the row says "wire it: a decision for
  review". Else `dropped`. No change in `src/`.

## Not in this plan, and what would reopen each

| What | Why not | Reopens with |
| --- | --- | --- |
| The spatial grid rebuild (`rebuildOwnedRows` and its family) | Tried: C gave +10.9 % in the kernel only (W6, screened), its SIMD screen 0.1 ms (E-616, dropped), ceiling −15 % (E-267, rejected) | A trace where it is over a third of spatial's step |
| `gather_light`, the light kernels | No light kernel left to widen (R-2348) | A new light path |
| Flowfield and A* (`wasm/navFlowfield.c`) | Queues and a heap: nothing to put in lanes | — |
| Pixi's keyed pack, pose and opaque kernels | Five SIMD reshapings tied or lost on 2026-12-19; the loop is memory-bound (R-2973) | A change of the row layout |
| The audio mixer | 0.1 ms of a 2.67 ms budget | A scene with hundreds of voices |
| Box2D's solver | Its own fork, already SIMD | — |
| Ticks, contacts, messages, spawns | They call the game's JavaScript per entity | — |
| The misc worker's cell-sleep and walkability loops | No number on record shows a cost | A trace with either ≥ 5 % of misc's step |

## Verification

Per item, all of these, in this order (the recipe's steps D to F):

1. `npm run lint`; `npm run test:node` (about 3 650 tests, 2 minutes); `npm run test:demos`.
2. `node scripts/buildWasm.mjs --check`: the committed `engine.wasm` and fixtures are what the sources build, and the
   kernel rules hold (one import, listed exports only, no globals, data or tables).
3. The item's parity test passes on the wired path, and fails when you break the kernel on purpose once (flip one
   comparison, see it red, restore): a parity test that cannot fail proves nothing.
4. `node tests/asan/runAsan.mjs <kernel>`: no report, same bytes as the shipped kernel.
5. Kernel times in Node (`node tests/bench/<name>Microbench.mjs --both`) and in Chrome (`chromeKernel.mjs`), three runs
   each, in the record.
6. The scene sitting's verdict line and its per-worker deltas, in the record.
7. Run the owner scene once in a window (`npm run dev`, open the scene) and watch it for ten seconds: characters turn,
   bullets hit, hooks fire. A capture is not enough for motion.

At the end of the plan: under the lock, `npm run bench:kernels -- --vs <the commit before step 0>` for the list of
kernels that moved, and one line per item in the plan's progress table (status, record id, the number). The release
and `npm run measure:all` are the owner's call, not part of this plan.
