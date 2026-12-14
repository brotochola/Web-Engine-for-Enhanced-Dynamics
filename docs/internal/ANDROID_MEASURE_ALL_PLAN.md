# Android cell phone measure:all (DX-ANDROID)

**Filed 2026-12-13 at the owner's request:** "nunca testeamos ni medimos en celular, así que aprovechá y hacé todo: ver
cómo responden WebGL y WebGPU, en todas las escenas, incluso quizá deberíamos hacer un measure:all en el celu ... y seguro
surjan cosas que haya que optimizar para celulares en general". No sitting on a phone existed before this one: E-524 (a
tile-based phone GPU), E-523 (depth and stencil not stored) and E-502 (the opaque pass on tiled GPUs) waited for a phone
and are folded in here.

The plan has four parts. It makes the tools that reach the phone. It boots and draws every scene there on both backends.
It times the scenes as measure:all times them on GitHub's machines, and again with drawing. It turns what the phone shows
into rows, each measured on the phone.

## The phone

The owner's **Moto g84 5G**:

| Part | What it is |
| --- | --- |
| Chip | Qualcomm SM6375 (Snapdragon 695): 2 big cores at 2.2 GHz and 6 small ones at 1.8 GHz (`hardwareConcurrency` 8), 8 GB |
| GPU | Adreno 619, a tile-based GPU |
| Screen | 1080 x 2400, 60/90/120 Hz; Chrome sees 432 x 960 CSS px at devicePixelRatio 2.5 |
| Software | Android 14, Chrome 158 |
| WebGL 2 | ANGLE on OpenGL ES 3.2. Textures up to 8192, 16 texture units, 4 samples, highp in fragment shaders. Float and half-float colour buffers, ASTC and ETC. **No timer query, so no GPU time on WebGL.** |
| WebGPU | Adapter `qualcomm` / `adreno-6xx`. **timestamp-query**, ASTC, ETC2, float32-blendable, textures up to 16384 |
| Wasm | SIMD, threads; `crossOriginIsolated` through `localhost` |

## How we reach it (proven 2026-12-13)

- **adb:** `D:\tv_hack\tools\platform-tools\adb.exe` (version 37). Its mdns finds the phone. The SDK's adb in
  `D:\Android\sdk` is version 31 and finds nothing. Turning on wireless debugging takes the owner's pairing code and port
  every time. The connect port then shows in `adb mdns services` (`_adb-tls-connect._tcp`). 192.168.1.46 is the living
  room's TV stick, not the phone.
- **The server:** `adb reverse tcp:8000 tcp:8000` makes the phone's `localhost:8000` this PC's dev server, which listens
  on this machine only.
- **Chrome:** `adb forward tcp:9333 localabstract:chrome_devtools_remote`, then raw CDP over one tab's WebSocket.
  - Playwright's `connectOverCDP` hangs: it attaches to every tab the owner has open.
  - Chrome on Android refuses `/json/new`, so the driver reuses an empty new tab and never touches the owner's tabs.
  - Chrome must be in front: a Chrome in the background answers nothing. To bring it there, start Chrome with its
    launcher intent (as its icon does). Never `am start -a VIEW` with a URL: Motorola shows a phishing screen.
- **The page:** the same `integratedWorkerBenchmark.html`, with prepare, beginMeasure, collect and `seriesMs` (each
  worker's frames second by second). The driver also reads `AutoQuality.level` and the tab's visibility once a second.
  A first version of the driver is in the 2026-12-13 session's scratchpad. AND-0 moves it to `tests/bench/android/`.

## First readings (2026-12-13, R-2768)

selfShadowStressScene `lamps=16 n=1200` (DX-AUTOQUALITY's scene on the Radeon). Phone unplugged, battery 41 %, battery
at 31-32 °C, thermal status 0. Warm-up 15 s, window 20 s (the first run 10 s). One run each.

| Canvas | autoQuality | Drawn fps | Renderer own ms | Logic fps | Level |
| --- | --- | --- | --- | --- | --- |
| 980 x 1719 (bench page, no viewport tag) | off | 3.2 | 15.1 | 18.7 | 0 |
| 980 x 1719 | on | 13.9 | 3.6 | 46.8 | 4 |
| 432 x 800 (what a demo gets) | off | 9.0 | 9.2 | 40.1 | 0 |
| 432 x 800 | on | 23.1 | 4.6 | 34.7 | 4 |

The Radeon draws the same scene at 1920 x 1080 at 37-38 fps off and 57-58 fps on. What the four rows say:

- **It boots and draws:** the right picture and no console error.
- **The GPU sets the frame.** The renderer works 9-15 ms and waits the rest.
- **At 216 x 400 px (level 4 of a demo-sized canvas) it still draws 23 fps:** the pixels are not the cost. Something that
  does not shrink with the canvas is: the 16 lamps' shadow maps, the casters' geometry, or the passes themselves (AND-4).
- **Logic loses frames when the GPU is saturated:** 18.7 fps against 46.8. It never reaches 60, even when its own time is
  1-2 ms (AND-5).

## Rules for a phone sitting

- **One sitting at a time:** `tests/results/PHONE.lock`, made and released as SITTING.lock is (noclobber, released only
  by its holder). No browser starts on this PC, so SITTING.lock is not needed. A bench on this PC still competes with
  the dev server, so check that none is running.
- **Heat:**
  - Before each run, log the battery's temperature, the thermal status, the battery level, charging or not, and the
    CPU clocks.
  - Start a run only at thermal status 0 and a battery under 39 °C (charging keeps an idle phone at 36-37 °C). Pause 20-30 s between runs, longer if the battery
    got warmer.
  - A run that ended above status 0 is marked as such and not compared.
  - Phones slow down within minutes, so A and B alternate (ABAB) and an A/A comes first: it gives the phone's detection
    limit.
- **The screen** stays on, the phone stays still, Chrome stays in front. The owner sets this up (see *What the owner
  does*). Nothing on the phone is unlocked or changed from here.
- **Canvas sizes.** Every scene runs at what a demo gets on this phone: the bench page with the demos' viewport tag,
  about 432 x 800 CSS px, drawn at 1 px a CSS px. The heaviest scenes also run at the sharp size, 1080 x about 2000
  (AND-5's DPR question).
- **What is recorded:**
  - drawn fps (the renderer's exact frames over the window) and each worker's own time a frame;
  - the quality level;
  - the GPU time of each pass on WebGPU (timestamp-query);
  - the heat log;
  - a screenshot from the middle of the window.

## Steps

**AND-0, the tools (`tests/bench/android/`, in their own commits before anything they measure).** Each needs one plain
test that runs without a phone.

- `adb.mjs`:
  - finds adb, pairs and connects through mdns, sets up reverse and forward;
  - reads the phone's state (battery, temperature, thermal status, clocks, the app in front);
  - brings Chrome to the front.
- `phoneBench.mjs`: one run in the reused tab, writing the JSON the desktop runner writes plus the heat log. Its options
  are scene, query, warm-up, window, backend, canvas size and screenshot.
- The bench page gets two options:
  - `rendererBackend`, so any scene runs on WebGPU without a knob of its own (today only a few demos have one);
  - the demos' viewport tag (`width=device-width`), so the canvas is what a demo gets.
- `phoneSweep.mjs` runs a list of scenes, both backends, with the heat gate and the lock.
- `webgpuFrameRecorder`'s per-pass timestamps work through the phone driver.
- `compareCaptures.mjs` reads the phone's screenshots.

**AND-1, health: every scene boots and draws, WebGL and WebGPU.**

- **Scenes:** the 97 of `ALL_SCENE_PATHS` (the demos, then the stress scenes, as sceneSmoke.mjs takes them).
- **Each run:** 5 s to load, 5 s of warm-up, 5 s of window.
- **What is kept:** whether it booted, the console errors, the fatal overlay, and the picture against the PC's capture of
  the same seed (`still=1` where the scene has it), with the drawn fps alongside.
- **Time:** about 25 s a run, 194 runs: about 1 h 30 of phone time in blocks of about 25 minutes.
- **What it gives:** a table. Every scene that fails or draws wrong becomes an N- row of its own.
- **What to look for:**
  - the 8192 texture cap on WebGL (the bigAtlas LUT once failed at 8192 frames);
  - float targets;
  - memory (Chrome on Android kills a tab that uses too much);
  - the shaders' precision;
  - "Attribute 0 is disabled" in the console.

**AND-2, the phone scoreboard: measure:all's scenes on the phone.**

- **Scenes:** the nine of `sceneAb.mjs` (bunnyMark 60 000, Predator crowd 0.4 and 2.5, boids, balls, littleCity,
  particleEmit, decals, ray) and DX-AUTOQUALITY's two scenes.
- **Each scene:**
  - without drawing (`--no-draw`, as on GitHub's machines: the CPU workers alone, which is how measure:all reads the
    phone's ARM CPU);
  - drawing on WebGL;
  - drawing on WebGPU;
  - from the sources and from the production bundle.
- **What it gives:** each worker's own time and the drawn fps, a table per backend.
- **The loads:** `calibrateScoreboardLoads.mjs` finds the load each scene holds at 60 and at 30 fps on the phone. That is
  the phone's capacity: how many entities, particles and bodies a game can have there.
- **Time:** about 2-3 h of phone time.

**AND-3, two revisions (measure:all's shape).**

- **What:** the last release against HEAD on the phone, ABAB with an A/A first, AND-2's scenes. Kernels in the phone's
  V8 too: a page runs the 151 Node microbenches. 123 need only `node:path` and `node:url` (shimmed); 28 need `fs`,
  `assert` or `perf_hooks`, and step 0 counts how many run as they are.
- **After that:** the phone joins measure:all for every release, beside GitHub's machines. It needs the owner present for
  the pairing, so it runs when he releases.
- **Time:** about 3 h of phone time the first time, then about 1 h 30 a release.

**AND-4, the GPU on a tile-based GPU (E-524's list, E-523, E-502).** Read on WebGPU per pass (timestamp-query). WebGL has
no timer, so on WebGL a cost reads only as drawn fps. Each item is its own row and its own ABAB on the phone:

- (a) **What sets the frame** in selfShadowStressScene at a demo's size: its passes and their GPU times. Then shadow maps
  with fewer or smaller tiles, and the casters.
- (b) **Store ops:** depth and stencil not stored. On WebGPU `depthStoreOp` / `stencilStoreOp` set to `'discard'`; on
  WebGL `invalidateFramebuffer`, only where gpuClass says tiled (E-523).
- (c) **The opaque pass** on a tiled GPU (E-502: discard defeats the tiles' hidden-surface removal).
- (d) **The instance buffers' uploads:** one `bufferSubData` a flush, against the whole buffer (Phaser's history: 26x
  fewer binds on an iPhone).
- (e) **Pixi's batcher with 16 samplers** against fewer: Phaser forces one unit on Android.
- (f) **Half-float light and shadow targets** where float is used now.
- (g) **mediump** where a shader needs no more.
- (h) **MSAA** costs on tiles.

**AND-5, the questions a phone raises about the engine.** Each becomes a row. Those that change the API (a key, a default,
an export) wait for the owner's OK.

- **DPR.** The engine draws at CSS pixels: `devicePixelRatio` is read nowhere but the audio panel. On this phone a demo
  draws 432 x 800 px and the browser stretches it 2.5 times, which looks soft. A sharp frame is 6.25 times the pixels.
  The question: `renderScale` above 1, a `resolution: 'device'`, or a cap ("at most 2x, at most N megapixels"). Measure
  what each costs here. Answered by AND-7.
- **autoQuality on a phone.** Level 4 still draws 14-23 fps here.
  - `autoQualityMinFps` is 55 by default, while the phone draws 60, 90 or 120 Hz.
  - Levels past 4: shadows every third frame, lamps' shadows off past N, a smaller shadow map.
  - The step down takes 1 s a level, so a phone that boots at level 0 waits 4 s or more at 3 fps.
- **Logic loses frames while the GPU is saturated:** 18.7 against 46.8 fps. It never reaches 60, although its own time is
  1-2 ms. What paces it: the main thread, the frame clock, the GPU process taking the big cores? Read with a trace from
  the phone (CDP Tracing). A likely answer: each worker paces itself with its own requestAnimationFrame
  (`abstractWorker.js`), and Chrome sends fewer BeginFrames while the GPU is behind, so logic slows with drawing. Test it
  with logic on `fixedFps`.
- **Workers on 2 big and 6 small cores:**
  - `hardwareConcurrency` 8 sizes the pools as if all cores were equal;
  - how many logic and spatial workers, and how many Box2D threads, run best here;
  - whether a worker on a small core sets the frame;
  - affinity cannot be set, so this is measured, not reasoned.
- **Memory:** the SABs' sizes, `physics.wasmMemoryMB`, the atlases. The largest scene that loads, and what Chrome kills.
- **Loading over Wi-Fi:** the bundle, the wasm, the atlases. The time to the first frame, from the dev server and from the
  production build.
- **Heat over time:** Predator for 10 minutes, fps and temperature every second. Where the phone throttles, and what
  autoQuality does then.
- **Touch input:** INPUT_LAG with taps sent over CDP (`Input.dispatchTouchEvent`).
- **Battery:** milliampere-hours a minute per scene (`dumpsys batterystats`, `current_now`), on battery only.
- **Refresh rate:** whether Chrome paces at 60 or 120 here, and what `fixedFps` and the frame pacer do with it. AND-1 hints
  at it: many light scenes draw 43-45 fps with the renderer's own time at 1-3 ms, others 58-60. That looks like a 90 Hz
  screen missing every other vsync (90 / 2 = 45), not a lack of power. Read the screen's rate during a run
  (`dumpsys SurfaceFlinger`) and the frame intervals.

**AND-6, the report.**

- `docs/internal/reports/ANDROID_MEASURE_ALL_2026-12.md`: the phone's tables next to the PC's for the same scenes.
- A record for each sitting, the rows filed and a DEVLOG entry.
- The guide gets what a game dev needs to know about phones, once it is measured.

**AND-7, the phone profile: the engine adapts to a phone on its own (owner, 2026-12-13).** Branch `dx-android-profile`.
It changes two defaults, so it merges only after the owner has seen the API, the numbers and the pictures.

- **`renderer.renderScale: 'auto'`, the default for every device:**
  - the page's `devicePixelRatio`, capped so the canvas stays within a pixel budget for its GPU class;
  - the budgets: discrete 8.3 MP (a 4K frame), integrated and unknown 2.1 MP (a full-HD frame), tiled 0.75 MP (1.5x on
    this phone: R-2777), software 1x;
  - never under 1x on a HiDPI screen;
  - a number keeps its meaning, now up to 4.
- **`renderer.autoQuality: 'auto'`, the default:** the governor on tiled GPUs (phones), off elsewhere. `true` and `false`
  keep their meaning.
- **The plumbing:** the page's DPR reaches the workers with each resize, and a change of it (a window dragged to another
  screen, the browser's zoom) resizes at the same size. The GPU class comes from `gpuClass.js`, never from the user agent.
- **What is measured:**
  - drawn fps at scales 1, 1.5, 2, 2.5 and 'auto' in Predator, headlights, lightBench and bunnyMark (10 000), on both
    backends, with the governor off, to set the tiled budget;
  - the same scenes with `autoQuality: 'auto'`, to see the governor hold the frame rate;
  - pictures at 1x and 'auto' on both backends (sharpness), and the PC at DPR 1 identical to main (`compareCaptures.mjs`).

## Order

1. AND-0 (tools, no phone needed).
2. AND-1 (health).
3. AND-2 (scoreboard).
4. AND-4 (a), which today's readings point at first.
5. AND-5's logic and DPR rows.
6. The rest of AND-4 and AND-5.
7. AND-3 at the next release.

Fixes found on the way follow the usual rules: one change per commit, both pictures on both backends, ABAB on the phone,
and no regression on the PC.

## What the owner does

- **Each session:** turn on wireless debugging and give the pairing code and port. Leave Chrome open in front with an empty
  new tab.
- **During a sitting:** leave the phone alone. Set the screen to stay on for the sitting (Settings → Display → Screen
  timeout → 30 min). Turn on Do Not Disturb.
- **Power:** say whether sittings run on the charger. Charging heats the battery, and battery readings need it unplugged.
  The default here is unplugged above 40 %, charging between blocks.
- **API changes:** OK any that AND-5 proposes before it merges.

## Time

- **Phone time:** about 7-8 hours in all, in blocks of about 25 minutes:
  - AND-1 about 1 h 30;
  - AND-2 about 2-3 h;
  - AND-4 (a) to (h) about 30 min each;
  - AND-3 about 3 h.
- **My time:** about 1 h for the tools. The rest is reading results and filing rows, about 10 minutes a block.
