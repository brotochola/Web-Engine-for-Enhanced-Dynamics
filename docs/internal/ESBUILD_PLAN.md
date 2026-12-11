# DX-ESBUILD — the bundles built with esbuild, as fast to run as webpack's

Filed 2026-12-11 at the owner's word: use esbuild without losing the bundles' speed, in the kernels and in the scenes.
It takes up N-172, closed 2026-11-28.

**Closed the same day (2026-12-11): esbuild is not used, and a build takes 23 s instead of 59, with the same code in it.**

| Step | What came out |
| --- | --- |
| EB-1, where the 59 s went | Terser 22 s, `scripts/shaderStrip.js` 10, Babel 9, webpack itself 7, the wrapping passes 5 |
| EB-0, a kernel through a real build in d8 | `tests/bench/kernelThroughBuild.mjs` sees N-172's loss: +33.5 % on the setters, +18 % on neighbour rows |
| The loss's cause | A binding that crosses an ES module file: V8 reads its cell again at each use, also in the file that exports it. `const` written as `var`, constants not inlined and kept names each change nothing |
| Its cure, a local `const` for each one | The kernels level (+4.2, −0.2 %); Predator at crowd 2.5 from +36 % to +10 % in logic (8 pairs, 2 won), physics +11, renderer +9. Not today's speed: dropped |
| EB-2, esbuild as webpack's minifier | 4.0 s a worker pass against 21.0, but the workers' code +7.6 % in gzip, +12.7 % with class names kept, which the engine needs: it leaves the unused functions inside a module's scope, which Terser removes. Past the 5 % below: dropped, no scene run |
| What made the build faster | The shader stripper 9.1 → 3.3 s, Babel out (the same statements, 21.0 → 13.3 s a worker pass), the debug and the production build at once |

EB-3 and EB-4 were not built: they were for dropping webpack, and no one waits for that at 23 s. What would open this again: V8
folding imported bindings (the kernel tool says so in two minutes), or esbuild removing unused code inside functions. Not
looked for: what the last 10 % of the cured build is. The rest of this file is the plan as it was filed.

**The bar.** A bundle that runs as fast as today's and weighs about the same, built in seconds. If the code it makes is
slower, the faster build does not matter and webpack stays.

## What is known

| Fact | From |
| --- | --- |
| A build takes 53 s here. The two worker passes (debug, production) take 20.5 and 17.2 s of it, the three passes that wrap the bundles 4 s; the other 11 s are not split (processes starting, gzip) | webpack's own times, 2026-12-11 (R-2435's runs) |
| esbuild bundles and minifies the page and seven workers in 0.24 s | R-2435 |
| esbuild with ES module workers and shared chunks: green, 3.5 s a build, 368 packages fewer, and Predator at crowd 2.5 slower: logic +26 %, particle +24 %, renderer +18 %, pre-render +10 %. GitHub's machines read logic +18 and +24 %. Predator's default crowd and Boids did not show it | R-2043, R-2044 |
| esbuild with each worker whole, a classic script, Terser after it: level with webpack (logic −4.6 %, spatial +2.0 %, within the noise) | R-2048 |
| That bundle weighed 2 395 KB in gzip against 1 275, and 1 031 in brotli against 936 | R-2048 |
| So the slowness came with the shared ES module chunks. Which part of it (the import bindings, the modules, the chunks) was not isolated | R-2048 |
| TurboFan folds a module's `const`; esbuild writes a bundled module's top-level `const` as `var`, and does not inline a constant of a module in an import cycle, as the engine's core modules are | N-236, R-2043 |
| A setter past 75 bytes of bytecode is called instead of inlined; a minifier moves that size | E-459, N-234 (`scripts/checkBundleSetters.mjs`) |
| Terser's `reduce_funcs` made a closure at each call; it is off for that | E-469 |
| The engine reads class names through `.name`: esbuild has no list of names to keep, only `keepNames`, about 85 KB raw | R-2043 |

The trial's code (f42b6c34 to ab247001) is on no branch. `refs/keep/esbuild-n172` holds it since 2026-12-11, or a
`git gc` would have dropped it.

## EB-0: a way to run the kernels through a build

Today no kernel runs the bundle's code: a kernel imports `src/`, and the bundle exports only the public API. N-172 found
its 20 to 58 % in a scene, late. First a tool, `tests/bench/kernelThroughBuild.mjs --build webpack|<candidate>`:

- It builds a kernel as one more worker entry of the real build: the same loaders, minifier and sharing, so an engine
  module lands where it lands in the product (in `worker_common`, across a chunk) and is reached the same way.
- It runs the result in d8 (Chrome's V8; Node's is older and read the rays 30 % slow, R-2436), webpack's against the
  candidate's, alternated.
- **It must first see the known loss**: the old trial's shared-chunk build has to read slower than webpack's on some
  kernel. If none shows it, the kernels cannot judge a build, and only the scenes decide.

With it, the fact still missing: which part of the shared chunks cost the 20 %.

## EB-1: split the 53 seconds

The worker pass once without Terser, once without Babel, once without both. It says what there is to win in each route.
Minutes of work, and it can end the plan: if Terser and Babel are most of it, EB-2 alone may be enough.

## Three routes, the least change first

**EB-2. webpack stays; esbuild minifies and Babel goes.** The modules, `worker_common` and the page chunk keep their
shape, so N-172's cause cannot appear. Only the minifier changes.

- To settle: the kept names (`keepNames`, or class names left out of the renaming), the console calls each build drops
  (`pure`), the setters' bytecode, and what Babel still changes for browsers that all have SharedArrayBuffer (compare its
  output with and without).
- It drops Babel and Terser but not webpack.

**EB-3. esbuild builds each worker whole, and the bundle folds the repeated code.** The workers' speed is known to be
level (with Terser after; esbuild's own minifier is to be read). What is left is the size: gzip sees 32 KB back, and the
copies of the common code are hundreds of KB apart, which is why brotli finds them and gzip does not.

- Either the browser inflates brotli itself (`DecompressionStream('brotli')`: to check in the Chrome versions the engine
  supports), or the build replaces long repeats with references before gzip and a small decoder puts them back at load.
- Each worker would parse only the code it uses, where today all of them parse `worker_common` whole.

**EB-4. esbuild with the sharing made by hand.** One classic common script, and in each worker a shared module becomes
`const X = common.X`: the form E-77 found folds both from source and in the bundle.

- It holds only for exports that never change after the module runs. `src/` has seven that do (`export let` in
  `atomicFreeList.js` and `entityIdWidth.js`): those need another way, and a test that no new one slips in.
- The same size as today, nothing new at load, and the most code of our own to keep.

**Order:** EB-0, EB-1, EB-2. EB-3 only if dropping webpack is still wanted after that, and EB-4 only if EB-3's size or
its load time fails.

## What a candidate must pass, in this order

It stops at the first one it fails.

1. **The suites:** node, demos, `test:node:bundle`, `test:bundle`, `npm run test:play`, `checkBundleSetters.mjs`.
2. **Size:** production ESM at most 5 % over today's 1 621 KB, raw and as a server sends it (gzip, brotli).
3. **The kernels (EB-0):** every JavaScript kernel the engine's catalog names, 8 alternated rounds in d8. None slower by
   3 % or more past its own A/A limit. The kernels in C do not change with the bundler and are left out.
4. **The scenes, bundle against bundle:** an A/A first (the same code read −3 to +10 % in Predator between two bundles),
   then Predator at crowd 2.5, 8 pairs, every worker's STEP_MS, and Boids, 8 pairs. Predator's default crowd is not enough:
   it did not see N-172's loss.
5. **The start:** `loadWaterfall.mjs --bundle`, cold and warm, Predator and Boids (R-2056's method): no visit later by 10 ms
   or more.
6. **GitHub's machines:** `measure:all` of main against the branch with the bundles on, Linux x64, Linux ARM and Windows.

Each side's `dist/.build-version` is stamped with its own version, or the page refuses the bundle and the run hangs.

## Left out

- **Bun's bundler.** 0.12 s against esbuild's 0.24, with the same ES module chunks (R-2435); Bun runs today's webpack build
  18 % slower.
- **Rspack** (webpack's configuration and chunk shapes, in Rust) was not looked into. If EB-2 falls short and the shape of
  webpack's chunks turns out to be what matters, it is worth an hour before EB-3: it might keep the shape and still build in
  seconds.
