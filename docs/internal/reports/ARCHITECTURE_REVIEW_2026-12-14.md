# WeedJS: external architecture review of `main` after DX-ONEPATH (44ed20aa to 14 December 2026)

> An outside reader's review, asked for by the owner on 2026-12-14 before v0.19.0: Fable 5.2, told to criticise freely,
> read-only. Kept as written. File and line references are as of main 3a75ddb0. What came of it: four bugs filed the same
> day, N-657 (F1, the bundle's module rewriter), N-658 (F7, the renderer's ring reader), N-659 (F8, the audio cursor) and
> N-660 (F9, the stale pages); the architecture and API findings wait for the owner. The shallow clone in section 1's note
> was this PC's measure:all: `tests/bench/ci/sweep.mjs` fetched an empty revision at depth 1 into the main clone. It was
> undone the same night with nothing lost, and the sweep was fixed (483674bc).

Reviewer: external, first contact with the code. Read-only: no browser, no suites, no benchmarks. Everything below
comes from reading the code and the docs, plus three Node probes (function sizes with acorn, the config key count, and
the bundle's game-script transformer fed ordinary ES modules). Nothing was observed in a running game. Each finding
says how sure I am.

## 1. Summary

1. The low-level shared-memory work is good: small lock-free protocols, each with one writer, are designed with care
   (message ring, decoration marks, row hand-over, wasm kernels with no state). The risk is not there.
2. The risk is one level up. The shipped bundle runs the game's own modules in workers through a regex-based ES-module
   rewriter, not through the browser's module loader. Ordinary module syntax fails or changes meaning there, and only
   there (F1, confirmed by probe).
3. The renderer worker is now the junction of six or more different sync protocols, sits on a Pixi patched by a
   1 036-line text-patch script, and wraps `GPUBuffer.prototype`. `PixiRenderer` is 4 277 lines with 248 constructor
   fields. This is the part most likely to stop the engine from changing (F2, F3).
4. Every contract is kept two to four times by hand (JS, C, GLSL, WGSL, classic-script twins) and held together by tests
   that read source text or run shader text through regexes. Shader variants are made by regex over other shaders (F3, F4).
5. Scene state lives in class statics and module variables; a central hand-written reset list is what makes
   `keepWorkers` (on by default) safe (F5).
6. One time-based hand-off and one unguarded reader in the new particle path (F6, F7); one small audio precision
   bug, confirmed by reading (F8).
7. The user-facing architecture page and the internal index were already wrong three days after they were written (F9).
8. About 964 commits touched `src/` or `wasm/` in eight days. CI gates only Node tests: no browser, no bundle. The
   speed protocol is rigorous; nothing equivalent protects correctness of what ships (F12, section 4).
9. Operational, not architectural: during this review (01:35 local) something made the main clone shallow. `main` now
   shows 9 commits. See the note below.

### Note: the main clone became shallow during the review

At 01:35 on 14 December a file `.git/shallow` appeared with one line, `3a75ddb0c496800d0cb59301c493342c2d30cb95`, in
the same minute as new worktrees (`a`, `b`, `3a75ddb0…-b`, `8c4ee4f5…-a`, `wt-pcm19`). From then on
`git rev-parse --is-shallow-repository` says `true`, `git rev-list --count main` says 9, and 44ed20aa is "not an
ancestor" of main. The objects are still there (`git cat-file -t 44ed20aa` is `commit`; 3a75ddb0's own parent line
is intact), so nothing is lost, but `git log`, blame, merge-base and anything that walks history now stop at
3a75ddb0. At the start of my session, a few minutes earlier, `git log` walked back to 6 December, so the older
commits are in the object store. I ran only read-only git commands (diff, log, rev-list, rev-parse, ls-files,
merge-base, cat-file, for-each-ref) and did not touch it.

I could not establish the cause. What I can say: it is the minute a measure:all of v0.18.0 against 3a75ddb0 started
from this session's scratchpad (`pcm19.sh`: its first stage, `tests/bench/ci/sceneAb.mjs`, took the sitting lock at
01:35:35 and made those worktrees), and the one line in the file is that run's side B. The only depth fetches in the
repository's tools are `tests/bench/ci/fetchRevs.mjs:12` (`git fetch --depth=1 origin <rev>`) and
`tests/bench/ci/sweep.mjs:74` and `:89` (`--depth=2` and `--depth=1` with `--filter=blob:none`), written for
GitHub's one-commit checkouts; I found no call path from `sceneAb.mjs` to them, and `sweep.mjs` fetches only when a
commit is missing. A linked worktree shares the main clone's `.git`, so a depth fetch run inside any worktree marks
the main clone. Someone should look before the next merge, release notes or A/B against an old revision, and those
CI tools should refuse to fetch at depth outside CI.

## 2. Subsystems reviewed

Chosen because they decide what the engine can become:

1. **GPU particles and bullets**: `src/core/gpuParticles.js`, `gpuEffect.js`, `gpuCallRow.js`, `gpuParticleFollow.js`,
   `particleEmitter.js`, `src/util/gpuParticleLayout.js`, `src/render/gpuParticleCalls.js`, `gpuParticleBatch.js`,
   `src/render/pixi/particleLayers.js`, `src/workers/gpuDecalStamps.js`, and how their tests hold JS, GLSL and WGSL together.
2. **Worker life cycle and scene change**: `src/core/workerPool.js`, `AbstractWorker._resetForNextScene`,
   `src/util/engineModuleReset.js`, `src/util/wasmKernel.js`, GPU loss in `gameEngine.js`.
3. **How game code is loaded in workers**: `src/util/utils.js` (the blob module path), `sceneScript.js`.
4. **Decorations drawn by the GPU**: `decorationMarks.js`, `decorationCopy.js`, `decorationChunks.js`,
   `decorationStreamMerge.js`, the pool's locks.
5. **Spatial row ownership**: `src/util/spatialOwnership.js` and the hand-over in `spatialWorker.js`.
6. **Shared-memory contracts across languages**: `wasmMemoryMap.js`, `wasmColumnTable.js`, `bulletTickClient.js` against
   `wasm/bulletTick.c`, `src/box2d/*Impl.js`, `physicsHostImpl.js`, `messageRing.js`.
7. **The renderer's structure**: `pixiWorker.js`, `instancedSpriteBatch.js`, `frameEncoder.js`, `repeatPrograms.js`,
   `scripts/buildPixi.mjs` (structure and coupling, not the lighting maths).
8. **Audio, live config, API surface, tests, CI, bundle**: `soundTable.js`, `soundManager.js` (header),
   `audioMixerProcessor.js`, `sceneConfig.js`, `rendererControl.js`, `src/index.js`, `weedNames.js`,
   `types/weed.d.ts` (parts), `docs/guide/WORKERS_ARCHITECTURE.md`, `tests/node` (statistics and samples),
   `.github/workflows`, `scripts/buildBundle.js` (header).

**Left out**: the atlas builder and packer in C and the baked format; `weedjsPost.js` (Box2D glue) beyond its shape;
all lighting, shadow maps, pixel depth and G-buffer shaders; save format 11; the quality governor's stepping logic; the
SIMD kernels' arithmetic; LiquidFun; navigation; tilemaps; the debug UI; the demos. I did not check any numeric claim
in the devlog.

## 3. Findings, most severe first

### F1. The shipped bundle loads the game's modules in workers through a regex rewriter (design, bug risk)

**What.** In the bundle every worker is a blob worker. A game's scene and entity files are fetched as text and turned
into a `new Function` body by string replaces: imports are deleted or turned into reads of worker globals, exports
are collected by regex, and every export of every game file is copied onto the worker's global object. On the page
the same file is loaded by the browser's own `import()`. So one game file runs under two module systems, and the
non-standard one is the one users get: npm publishes only `dist/*.min.js`.

**Where.** `src/util/utils.js:1408` (`rewriteBlobImports`), `:1353` (`blobImportBinding`: a named import becomes
`globalThis.<name>`), `:1439` (`transformBlobScript`), `:1474` (`collectBlobScriptDeps`), `:1921`
(`loadSingleScript`: `canEvalText` when `isBlobWorker`), `:1968` (`globalContext[key] = module[key]`).

**Evidence (Node probe on `transformBlobScript` and `collectBlobScriptDeps`, confirmed):**

| Game code | What the bundle's workers do with it |
| --- | --- |
| `export const A = 1, B = 2;` | `B` is silently not exported |
| `export const { a, b } = o;` | compile error (`Unexpected token 'export'`) |
| `export { helper } from './helper.js';` | compile error |
| `export * from './helper.js';` | compile error |
| `import * as H from './helper.js'` | the import is deleted; `H.helper()` throws at call time |
| a string containing `export default class Foo` | the string is rewritten and a bogus `exports.default = Foo` is appended |
| a template string containing `import { X } from './x.js'` | that text is deleted from the string, and `x.js` is fetched as a dependency |
| `import { Soldier } from '/game/soldier.js'` | not followed: only `./`, `/demos/` and `/tests/` specifiers are (`:1489`), so `Soldier` exists only if something else loaded it |

Two more consequences by reading: named imports resolve through one global namespace per worker, so two game files
that export the same name collide; and load order is found by throwing and retrying, so a module's top-level side
effects before the throw (a `ParticleEmitter.define`, for instance) run more than once.

**Why it matters.** It limits what a game may write to a dialect I did not find documented (the "same class name"
rule is in `COMMON_MISTAKES.md`; I searched that file, `DEPLOY.md`, `START.md`, `FIRST_GAME.md`, the README and the
bible for the rest and found nothing), and it fails only in production. The engine's own developers mostly
run `--src`, where modules are native. `/demos/` and `/tests/` hard-coded in `src/` also breaks the team's own rule
that the engine has no special case for this repository.

**Suggestion.** One path. The guide already says a game file does not import the engine and takes names from `WEED`.
With that as the only rule, a blob worker can call the native `import()` on the scene's absolute URL (the code already
has `nativeImport` to get past webpack), and the transformer, the dependency crawler, `blobModules`, the retry loop and
the hot-reload twin all go. I believe Chrome allows dynamic `import()` of an absolute same-origin URL in a classic blob
worker, but I could not run a browser: verify that first. If it cannot be done, use a real lexer (es-module-lexer is a
few KB), give each module its own namespace object, and throw on syntax you do not support.

**How sure.** The failures: confirmed by probe. That the bundle takes this path for every game file: by reading, high.
That native import works in the blob workers: not verified.

### F2. The renderer worker has become the place where everything meets (design, complexity)

**What.** The guide says the Pixi worker "Never touches game state" and only consumes the queue pre-render builds. Since
this week it reads, each with its own protocol and its own clock:

- the keyed render queue from pre-render (double buffer, frame-locked);
- the published physics pose snapshot, the queue's pose, or live `Transform` for meshes (`pixiWorker.js:1148-1166`);
- live `Collider`, `RigidBody`, `MeshGeometry`, `SpriteRenderer.zIndex`, `DecorationComponent.owner` columns;
- the decorations' dirty marks, which it clears (`decorationCopy.js:16`, `DecorationMarks.take`), then its own retained
  chunk lists in painter order and a merge of two sorted streams every frame an entity moved
  (`decorationChunks.js`, `decorationStreamMerge.js`);
- the particle and bullet rings of every writer thread, at the sim clock's "now" (`particleLayers.js:111`), plus the
  bullets' table of ends;
- decal tile dirty flags, LiquidFun data, control words for lighting, renderer and sun.

`PixiRenderer` is 4 277 lines, 145 methods, a 472-line constructor with 248 fields. `InstancedSpriteBatch` is 3 380
lines with a 674-line constructor and 212 fields. `PreRenderWorker` is 4 686 lines with 285 constructor fields.

**Why it matters.** The thread that submits to the GPU, the one a weak GPU already makes the bottleneck, now also
sorts, merges, culls and lists. More important, a frame is assembled from sources latched at different moments, and
there is no single statement of which moment each one represents. Each addition was measured to be faster; nobody
owns the sum.

**Suggestion.** Write down the renderer's inputs as a short list of feeds, each with one of two contracts only: a
versioned snapshot (the queue) or mark-then-copy (the decorations). Give each feed a class with its own fields, so
the 248-field constructor goes away. Move list building that does not need the GPU context (the particle call lists,
the decoration gather and merge) to pre-render or to the idle "particle" worker, and hand the renderer finished
ranges.

**How sure.** The reads and sizes: confirmed. Visible temporal mismatch between feeds: not observed, a suspicion
(question Q3).

### F3. Pixi is kept by patching its text, and the engine wraps WebGPU prototypes (design, bug risk)

**What.** `scripts/buildPixi.mjs` is 1 036 lines of `replaceOnce` anchors over Pixi 8.23.0's source: eight patch
families (pass garbage, draw garbage, parallel links, lost boot, dual source, stencil mark, frame encoder, WebGPU pass
garbage). `src/render/webgpu/frameEncoder.js` (470 lines) replaces Pixi's submit-per-render-call with one encoder a
frame. To keep WebGPU's ordering it tracks the first use of every buffer and texture in WeakMaps, wraps the queue's
write methods, and replaces `GPUBuffer.prototype.destroy`, `GPUBuffer.prototype.mapAsync` and
`GPUTexture.prototype.destroy` for the whole worker (`frameEncoder.js:66`). A write to a resource already used in the
frame ends the open pass, submits and reopens it with its state replayed. The header gives the gain: 0.31 ms of the
Pixi worker's frame in Predator on a GTX 1650.

**Why it matters.** This re-implements queue ordering semantics on top of a library that does not know about it. Any
resource use the tracker does not see (a bind group made outside Pixi's entries, a copy, a compute pass) puts a write
before commands that should have read the old bytes: a one-frame glitch that depends on the GPU and the scene. Every
Pixi upgrade becomes a port. Meanwhile the engine already owns its batch, all its shaders in two languages, its
uniform handling and its encoder.

**Suggestion.** Decide. Either stop patching Pixi for sub-millisecond gains and accept its costs, or own a thin GPU
layer (pipelines, bind groups, targets, a state cache) and drop Pixi. With what is already custom, the second is
probably less code than the patch script plus the workarounds. Do not stay in between.

**How sure.** What the code does: confirmed. That it has produced a wrong frame: not observed.

### F4. Contracts are kept in step by hand across four languages; variants and tests work on source text (complexity, bug risk, tests)

**What.**

- A particle's maths exists in GLSL, WGSL and JS (`gpuParticleRecord.js`, `gpuParticleLanding.js`), plus a reference
  in `tests/reference/`. The tests keep them equal by running the shader text as JavaScript after regex rewrites
  (`tests/helpers/gpuParticleShaderRun.mjs`), in doubles, which the file itself says is not what a GPU computes.
- Kernel column tables are an enum in C and a list of names in JS "slot for slot" (`wasm/bulletTick.c`,
  `bulletTickClient.js:18`).
- The physics host is a classic script, so it re-declares component schemas (`physicsHostImpl.js:144`, with the note
  "keep in sync" and a "ponytail" to-do) and carries its own copy of the frame-totals writer (`:104`). The audio
  worklet re-declares `SoundManager`'s constants. CLAUDE.md's "append, don't move" rule is this problem written as policy.
- Shader variants are made by regex over other shaders' final text. `repeatReadsGlsl` (`repeatPrograms.js:48`)
  returns `null` when its pattern matches nothing, which is also what "this shader has no atlas read" returns. A
  reformatted shader silently loses its repeat program, and the bug N-563 fixed comes back with no error. There are
  about 200 replace or split-join call sites under `src/render`; over 50 of the plain `.replace(` ones are visibly
  on shader text.
- 23 JS files embed shader source besides the 37 files in `src/shaders/`.
- A kernel entry point is called with positional byte offsets: `pack_sprites_keyed_rows` takes 19 arguments
  (`wasm/gpuPack.c:608`). Two swapped offsets of the same type compile and run.

**Why it matters.** Each pair works today because one author holds all of it in mind. The safety net is tests that
match text, which pass when the text is the same and say nothing about behaviour on a GPU.

**Suggestion.** One schema file per layout, from which a build step writes the JS constants, a C header, the GLSL and
WGSL constant blocks and the classic-script prelude. For shader variants, named hook points that throw when missing,
or `#define`-style permutations. For two shading languages, see section 4: the cheapest fix is to have one.

**How sure.** Confirmed by reading. The silent-null case in `repeatPrograms.js` is by reading, not triggered.

### F5. Scene state is in statics and module variables; a hand-written list resets it (design, bug risk)

**What.** `resetEngineModules` (`engineModuleReset.js:70`) is about 80 hand-written resets over some 60 modules.
`src/` (without debug and vendor) has 64 static containers, 221 module-level `let` variables and 43 module-level
Maps or Sets. `keepWorkers`, on by default, reuses the worker realms, so whatever this list forgets survives into the
next scene. Only the Pixi worker overrides `releaseSceneResources`. In Node the reset is tested behaviourally for
the spatial worker, plus the renderer's destroy call (`workersKeptAcrossScenes.test.js`); the logic, particle and
pre-render workers rely on a browser script (`sceneChangeParity.mjs`) that CI does not run.

**Why it matters.** I looked for a leak and did not find one: `massByHand` in `rigidBody.js`, my best candidate, is
cleared at spawn. But the design gives no way to know the list is complete, and each new module-level cache is a new
chance. Some state is kept on purpose (`PRESETS` in `gpuParticles.js:75`, the flash presets), which makes "is this
one a bug?" a question only the author can answer.

**Suggestion.** Put the reset next to the state: a module that keeps scene state registers `onSceneReset(fn)` where
it declares it, and a test loads every module in a Node worker, runs a scene cycle, and compares each module's
statics with a fresh realm's, with an explicit allow-list for what is meant to survive. Longer term, a `SceneContext`
object that the scene owns and drops.

**How sure.** The numbers: confirmed. An actual leak: none found.

### F6. A landed particle waits a fixed 16 frames for its decal (bug risk, design)

**What.** A particle that stays where it lands is drawn still for `GPU_STAMP_HOLD_FRAMES = 16` frames of sim time
(`gpuParticleLayout.js:173`, applied in `gpuCallRow.js:210`) and then vanishes. Between the emit and the end of that
hold the particle worker must have worked out its landing and stamped it, and the renderer must have uploaded the
tile. The worker spreads a backlog over `DRAW_TICKS = 8` of its own updates (`gpuDecalStamps.js:32`). The comments say the constant was raised from 4
because a tenth of 200 000 drops went missing for two or three frames.

**Why it matters.** It is a timeout standing in for an acknowledgement. The hold is in sim time; the stamping pace is
in worker frames; the tile upload is in renderer frames. On the phone work that started this week (workers at 30 Hz
with `sceneFixedFps`, a 45 Hz panel) eight worker frames are 267 ms, the length of the hold itself, so only the
particle's flight time is left as margin. I expect drops that blink out before their stain appears there.

**Suggestion.** A watermark instead of a count: the particle worker publishes "every landing before sim time T is
stamped", the renderer advances its own copy when those tiles are uploaded and passes it as a uniform, and the shader
holds a landed particle until T passes its landing time.

**How sure.** The mechanism: confirmed. The blink on a phone: a suspicion, not observed.

### F7. The renderer reads the particle rings without checking that the writer did not come round (bug risk, low)

**What.** The decal reader re-reads the ring's count after copying and throws away what may be torn
(`gpuDecalStamps.js:131`). The renderer's reader does not: `RingDraw.update` (`gpuParticleBatch.js:158`) loads the
count once, uploads the new recipe rows, then `_look` and `_list` (`gpuParticleCalls.js:72`, `:116`) read each call's
row, `_list` reading `COUNT` a second time. The only margin is `readableCalls`, one largest emit
(`gpuParticleLayout.js:246`). If the writer laps during that window, `_list` can count more particles than
`words` holds (`gpuParticleCalls.js:22`); the writes past the end are dropped by the typed array but `count` and the
instance count keep the larger number.

**Why it matters.** It needs a ring close to full of live calls, which is already the case the engine warns about, so
this is a wrong frame in a bad moment, not a crash. But the two readers of one ring follow different rules.

**Suggestion.** Clamp `count` to `words.length` in `_list`, and re-check the count after the pass as the decal reader
does, dropping the frame's new rows when the writer lapped.

**How sure.** By reading only. Low probability.

### F8. The audio cursor is a float32 read back every block (bug, low; confirmed by reading)

**What.** Each voice's sample position lives in a Float32 slot. The mixer loads it at the start of every 128-frame
block, advances a double, and stores it back (`audioMixerProcessor.js:180-223`, `:231-280`).

**Why it matters.** A float32 has 24 bits. Past sample 2^22 (87 s at 48 kHz) the stored position has half-sample
steps, past 2^24 (5.8 minutes) whole even samples. At pitch exactly 1 the block advance is still exact. At any other
pitch every block starts from a rounded position: a small phase jump 375 times a second on long music or ambience.
Loops are safe while the recording is short, because the cursor wraps at its length.

**Suggestion.** The slot has room: keep the whole part in an Int32 word and the fraction in the float, or use a
Float64 view over two words.

### F9. The docs fell behind the code within days (docs)

- `docs/guide/WORKERS_ARCHITECTURE.md:264` says the Pixi worker "Never touches game state"; `:281` has it updating
  `ParticleContainer` sprites (the name appears once in `src/`, in a comment saying there is no such path); the
  particle worker section still ticks bullets with a "trail" and "screen visibility" and builds visible bullet
  lists, while the commit that finished DX-GPUBULLETS (2b448cdb) says it deleted the bullets' sprite columns, visible
  list and emit rows. This is a user-facing page.
- `docs/internal/README.md:24` ("Current priorities, as of 2026-12-10") lists as "explicitly deferred (do not start
  unasked)" E-203, SST-9, DX-AUTOQUALITY, DX-GPCLEAR, DX-GPFOLLOW and DX-ADDBOX. All six were built by 13 December.
  Lines 79 and 80 describe the GPU bullets and audio plans as "nothing built"; both are built.
- `instancedSpriteBatch.js`'s header still describes what it was.

CLAUDE.md tells every session to start from that README for priorities. A stale index is worse than none when the
readers are agents that follow it.

**Suggestion.** Generate the "current priorities" block from the register, since the register is declared the
source of truth. Make the architecture page's buffer tables a build output of the same schema as F4, or delete the
tables and keep the prose.

### F10. API consistency (API)

- **Units.** One emit config mixes px per frame of 16.67 ms (speeds), px per frame squared (gravity), 1/s (drag),
  ms (lifespans), degrees (`angleXY`, `rotation`), radians (`spread`) and degrees per ms (`angularVelocity`)
  (`types/weed.d.ts:1374`). Physics is in px/s. With no users and no backwards compatibility, this is the moment to
  pick seconds, px/s and one angle unit everywhere.
- **Strictness.** `define` throws on an unknown key; a literal `emit` ignores it (`weed.d.ts:1376`). The engine's
  stated policy elsewhere is that a typo shows.
- **Stateful modifiers.** `ParticleEmitter.withVz(…).withScaleFactor(…).emitPreset(…)` writes module state that the
  next emit consumes (`particleEmitter.js:152`). A `with*` whose emit is skipped by a branch leaks into the next one.
- **Names.** A sound's key is `channel` and every message calls it a bus (`soundTable.js`). `maxParticles` is the
  capacity of each emitting thread, so the real ceiling depends on the worker count (documented, still a trap). The
  "particle worker" no longer moves particles.
- **Surface.** `WEED` exports 111 shared names plus the page's. Several are internals: `GpuParticles` beside
  `ParticleEmitter`, `DEBUG_SELECTED_ENTITY_OFFSET`, `ENTITY_GLOW_SORT_BIAS`, `FORCE_PROCESS_ON_LOGIC_WORKER_NONE`,
  `logicWorkerThatShouldTick`, `resolveForceProcessOnLogicWorker`, `decorationNoParent`, `setupWorkerCommunication`.
  The config has 236 keys with defaults, more without.
- **Raw columns.** The guide teaches direct writes to component columns. For world decorations a direct write is now
  silently not drawn, because only setters mark the slot (`decorationMarks.js:3`); for attached decorations it still
  works (the cars demo does it). Same class, two rules. Either make decoration columns private or make every write path mark.

### F11. God classes, and a rule that treats the symptom (complexity)

`src/` has 8 336 functions; 104 are over 100 lines, 38 over 200, 12 over 400. `weedjsPost.js` is one 4 341-line
function; `physicsHostImpl.js` one of 1 594. `GameObject` has 216 members; `_spawnAt` is 566 lines. The rule "declare
every field in the constructor" is correct for V8, and its result is constructors of 470 to 670 lines. The cause is
classes with five jobs. A sub-object has its own stable shape: the spatial worker's fifteen `_own*` fields are an
`Ownership` object waiting to be extracted. The split of `preRenderWorker.js` (N-256) is on the internal index's
deferred list; I would rank it above any further speed item.

### F12. Tests: many, but a large share match text, and CI never opens a browser (tests)

- 898 files in `tests/node`. 165 use the real-worker harness and 26 start real threads: that part is good.
- About 150 files read `src/` or shader text. A narrow regex finds 310 asserts on source text in 60 files. Some pin a
  comment (`pairKeyComment.test.js`) or a deletion (`cellVersionBufferRemoved.test.js`). `workerShape.test.js` is a
  lint rule written as line regexes. CLAUDE.md says to prefer behavioural tests; the suite does not follow it.
- `.github/workflows/checks.yml` runs the Node suite, the demo tests and the type check. No browser and no bundle
  build. The bundle smoke tests, the scene cycle, the play test and the capture comparisons run only on the owner's
  PC, when someone runs them. So nothing in CI covers F1's path, any shader on a GPU, or a scene change in a real
  browser.
- The devlog says it itself: "four thousand tests said everything was fine. Nobody played."

**Suggestion.** Move the lint-like tests to ESLint rules on the AST. Delete tests that pin comments. Add one CI job
that builds the bundle and runs the bundle's Node tests plus a headless Chromium on software GL for the cycle, play
and one capture comparison; it will not measure anything, it only has to fail when the picture is black.

### F13. Decorations: two draw paths with different rules, and unbounded spin locks (design)

World decorations are drawn from the GPU copy; attached ones and custom layers still go through the particle worker's
sway and the queue. That is two paths for one job a week after "one path per job", with the column rule of F10 as its
visible seam. Separately, `DecorationPool`, `DecorationSpatial`, `MeshGeometry` and `SharedAtomicPool` take
compare-exchange spin locks with no bound (`decorationPool.js:154`). On a phone with more engine threads than cores a
descheduled holder makes every waiter burn its time slice. Workers can spin briefly and then `Atomics.wait`.

### F14. Build and bundle (brief)

One file of 1.7 MB (production) or 2.05 MB (debug), in four variants, with workers, Box2D and shaders gzipped and
base64-embedded, inflated by a synchronous JS gunzip shipped in the bundle. It needs `'unsafe-eval'` in a CSP
(`DEPLOY.md:138`): generated accessors, `new Function` for imports, and F1. Any change invalidates the whole file in
the cache, and wasm cannot stream-compile from base64. A file mode exists (`dist/files/`) but the npm package's
`files` list does not include it. `engine.wasm` and `box2dWasm.wasm` are committed binaries; `wasm/modules.json` pins
the kernels' clang to one commit of LLVM's development branch, so rebuilding them byte for byte means building that
compiler first. `scripts/buildBundle.js` is 1 105 lines.

### F15. Smaller notes

- `ParticleEmitter.define` ids are per thread and depend on the order modules evaluate. Fine while an id never
  crosses a thread; nothing prevents a game from putting one in a message.
- `resetWorkerForPool` gives a worker 5 s to reset, then starts a new one: reasonable. `keepWorkers: false` remains
  as a second path, and a game that relies on fresh module state is told to use it.
- `contiguousOwnership` and `rebalanceOwnership` allocate two small arrays per weighing; harmless, but it is the
  kind of thing the team measures elsewhere.
- 5 606 ticket ids (656 distinct) appear in `src/` comments. A comment like "N-158" explains nothing without a 4 MB
  register. Keep the sentence, drop the id, or keep ids only where a test names them.

## 4. Architecture critique

**Three projects share this repository.** A disciplined shared-memory kernel layer; a renderer that grew by
accretion on a patched library; and a research log (a 4 MB register, a 440 KB plan, a 4 956-line devlog, 655 bench
files against 497 source files). The first is good. The third is impressive and sets the culture. The second is
where the engine will get stuck, and the culture of the third is part of why: every change is justified by a
measured gain, and nothing measures what it costs to keep.

**The keep rule has no cost side.** "Keep at 3 % and 75 % of pairs" admits any change that is faster, however much
machinery it adds. `frameEncoder.js` is the example: 470 lines, prototype wrapping and a Pixi patch for 0.31 ms. I
would add a second number to every row: lines added, third-party code patched, contracts duplicated. A change that
patches a library or adds a hand-kept twin should need 10 %, not 3 %. And there should be a protocol for removals as
strict as the one for additions.

**"Copy the hot loop" should be "generate the hot loop".** The rule against shared helpers in hot loops is backed by
measurements and I do not dispute them. The C side already does the right thing: `engine.wasm` has 74 exports in
families (`pack_sprites` x6, `publish_batch` x4, `collect_sprites` x4, `bullet_tick` x4), and the ones I opened are
thin entry points over one inline core called with constant flags (`wasm/gpuPack.c:608`), so the compiler makes the
copies. The JS side is told to copy by hand (the audio mixer's two mix loops at `audioMixerProcessor.js:180` and
`:231` are an example from this week). The rule as written bans abstraction; it should ban run-time abstraction and
ask for build-time abstraction in JS too, as the C has it. I did not measure how much JS is duplicated this way.

**The largest dual path left is the GPU backend.** DX-ONEPATH removed double paths in the sprite pipeline. Every
program still exists in GLSL and WGSL, with tests that transliterate both, variants derived twice, and a patched
library to straddle them. The direction is Chrome only and no fallbacks, and compute layers are already WebGPU-only.
If the phone measurements under way allow it, choosing WebGPU alone would remove more code and more risk than any
item I saw on the plan. If they do not, generate the GLSL from the WGSL at build time (naga or tint do this) and
stop writing the second one by hand.

**Scene state should belong to a scene.** Statics everywhere made the first version simple and `keepWorkers` fragile
(F5). The same statics are why a test must build the world through globals, and why two scenes can never coexist
(a loading screen over a paused game, an editor preview beside the game).

**The worker set is history, not design.** Spatial, physics, logic, "particle", pre-render, Pixi: a fixed chain of
six stages, one of them named after work that moved to the GPU and now, by the devlog's own words, idle. Row
ownership (E-586) shows the team knows how to assign work by measured load. I would apply that idea to the stages
themselves: a small set of jobs (bullets, attached sway, decal stamps, navigation, list building for the renderer)
that the scene assigns to threads according to core count, so that a four-core phone runs three or four threads and a
desktop runs eight. The option being measured for the phone this week is every worker on a 30 Hz timer, which keeps
all the hand-offs and halves the rate.

**Hand-offs between threads should be acknowledged, not timed.** The decal hold (F6) waits 16 frames and hopes. It is
the only one I verified; the other `*_HOLD_FRAMES` constants I saw are cache hysteresis or a bounded wait for a target
that is not active yet, which are fair uses. The engine has good primitives for the right way (epochs, marks,
absolute counters). Use them at this level too.

**Game code deserves the browser's module loader** (F1). It is the one place where the engine's cleverness directly
limits what a user may write.

**Velocity.** About 964 commits touched `src/` or `wasm/` in eight days (counted before the clone went shallow), for
+37 546 / -23 354 lines there and +35 648 / -12 226 in `tests/node`, with two releases inside the range (v0.17.0
tagged 7 December, v0.18.0 tagged 10 December). One day's devlog entry is titled "The Day After a Release: Reading
What I Shipped". No reviewer, human or not, can hold that
rate, and the suite that gates it cannot see a picture. I would slow the merge rate to what a browser gate in CI can
check, and spend the difference on F2, F4 and F11, which no speed row will ever ask for.

**What I would stop doing.**

- Patching Pixi's text. Wrapping platform prototypes.
- Rewriting shader text and user JavaScript with regexes.
- Writing the same layout or the same maths by hand in a second language.
- Tests that match source text, pin comments or commemorate deletions.
- Adding config keys. 236 is already more than a user can learn.
- Fixed-frame holds between threads.
- Merging to `main` on the strength of Node tests alone.
- Calling a page "architecture" if nothing regenerates it.

## 5. What is good

- **The wasm kernels' discipline.** No globals, no data, one import (the shared memory), a build rule that enforces
  it, instances cached in a WeakMap per memory so an old scene's memory can be collected (`wasmKernel.js:92`). This
  is the right shape and it is rare.
- **The small concurrent protocols.** The two-level mark bitmap (`decorationMarks.js`), the multi-producer message
  ring that zeroes behind itself (`messageRing.js:85`), the row hand-over in which no row ever has two owners
  (`spatialWorker.js:819`), the particle rings with one writer each. I tried to break each on paper and could not,
  outside the overflow case in F7. The comments state the invariant, which is what such code needs.
- **Recipes instead of records for particles.** Writing a burst as its parameters and a seed is a strong idea, and
  deleting the CPU particle engine outright instead of keeping both took nerve.
- **Errors that name the mistake.** Unknown config keys with the nearest match, a live config that throws on a
  load-only key instead of ignoring the write (`sceneConfig.js`), sounds that fail at load with their name.
- **GPU loss handled by the save path** (`gameEngine.js:611`): heavy, but one path, and it exercises the save.
- **Honesty in the log.** Regressions and wrong guesses are written down with numbers. Most projects hide them.

## 6. Questions for the authors

1. Has native `import()` been tried inside the bundle's blob workers? If it works, is there any reason left for the
   regex loader?
2. Is WebGL still required once the phone numbers are in? What would have to be true to drop it?
3. Particles are evaluated at the sim clock's now; sprites come from the latched queue; world decorations from marks
   taken that frame; meshes from one of three pose sources. Has anyone filmed a fast entity with a `follow` trail, a
   mesh and an attached decoration at 30 Hz workers to see whether they stay together?
4. What tells you `resetEngineModules` is complete today? Would you accept a test that diffs module state across a
   scene cycle?
5. Which Pixi patches would you keep if each had to pay 10 % on its own scene? Is there a plan for the next Pixi upgrade?
6. Why is the physics host still a classic script? Emscripten can emit ES modules with module workers; would that
   remove the `*Impl.js` twins and the hand-mirrored schemas?
7. Is `keepWorkers: false` meant to stay? Under "one path" it is a fallback.
8. What made the main clone shallow at 01:35 on 14 December, and do the A/B worktree tools depend on full history?
9. Who reads the code besides the agents that write it? Several choices (ids in comments, 500-line constructors, text
   tests) are comfortable for a writer with perfect recall of the register and hard for anyone else.
10. For a four-core phone, is the intended answer fewer threads or slower threads?
