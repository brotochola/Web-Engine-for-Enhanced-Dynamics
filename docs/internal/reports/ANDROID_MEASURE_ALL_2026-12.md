# WeedJS on an Android phone (DX-ANDROID, AND-6), December 2026

How WeedJS runs on a standard Android phone, measured from 2026-12-13 to 12-14. The aim was to understand it completely
before deciding anything (owner, 12-14). The plan for phones and for the governor is made with the owner afterwards. Its
starting points are listed at the end. Every number comes from a register record (R-xxxx); the plan and the tools are in
[ANDROID_MEASURE_ALL_PLAN.md](../ANDROID_MEASURE_ALL_PLAN.md).

## The phone

- Moto g84: Snapdragon 695, 2 big cores (Cortex-A78, 2.2 GHz) and 6 small ones (A55, 1.8 GHz), Adreno 619, 8 GB.
- A 90 Hz panel, 1080 x 2400 at devicePixelRatio 2.5. A page is 432 x 757 CSS pixels.
- Chrome 158 for Android. WebGL is ANGLE over Qualcomm's OpenGL ES 3.2; WebGPU runs on Vulkan.
- Reached over wireless adb and raw CDP, on battery, the heat gate before every run (under 39 °C, thermal status 0).

## How a frame is made on it

Predator at its default load (crowd 1, the light every 2nd frame) is the reference. It is the heaviest demo, and the one
where every limit shows.

**1. Android picks the screen's rate, not the page.** The panel runs at 90 Hz and SurfaceFlinger holds Chrome at 45 (every
other refresh). After a while untouched it drops to 30, then 24 (R-2783). No web API asks for a rate. The same Predator
draws 28.6 fps with the screen at 60 Hz and 40.2 at 45 (R-2795). That gap is larger than any quality lever's. The workers
run as a pipeline, so the frame is the slowest stage's, about 17-22 ms. At 60 Hz that just misses a 16.7 ms refresh and
waits for the next, which makes 30 fps. On the 90 Hz panel a frame can reach the screen on any 11.1 ms refresh, so less is
lost waiting.

**2. The CPU is the limit at the default crowd; on WebGL the GPU has room to spare.**
- Free-running, Chrome's page process uses 3.4-3.6 cores. The 2 big cores are 89-90 % busy, and both clusters sit at
  their top clock three quarters of the time (R-2798).
- Each worker's CPU time, in ms per second (the Linux scheduler's count):

  | thread | ms/s | of it on the big cores |
  |---|---|---|
  | Box2D's main thread | 713 | 49 % |
  | Box2D's 3 task threads | 283 each | 32 % |
  | spatial | 592 | 59 % |
  | pre-render | 336 | 33 % |
  | renderer | 262 | 44 % |
  | logic, 2 workers | 227 and 161 | 16-29 % |
  | particle | 39 | |
  | the page's main thread | 56 | |
  | Chrome's GPU process, main thread | 353 | 44 % |

- **11 busy threads on 8 cores.** Android spreads them, and the busiest spend about half their time on the small cores
  (R-2788, R-2798). A page cannot pin a thread, and Chrome's performance hints are off on Qualcomm chips (vendor reading in
  the plan).
- **A worker in a scene is far slower than the phone's core alone.** Alone on the page's thread, the repo's microbenches
  run 1.70x slower than on this PC at the median, up to 5.6x on memory-heavy ones (R-2802). In a scene the workers run 4-7
  times slower than on GitHub's Linux ARM machines, and 10-21 times in predatorCrowd (R-2779). The difference is the small
  cores, eleven threads sharing eight, and memory shared with the GPU: a phone's budget is set by those, not by a
  kernel's speed.
- **The GPU frame is 23.7 ms on WebGPU** (pass timestamps, R-2790). The canvas's sprites take 9.3 ms of it, the tilemap
  2.2, and the lamp atlas's clear 1.9 every 2nd frame. Writing a 4096 x 2048 target back to memory costs that much on a
  tiler.
- **On WebGL the GPU is busy under half the time, at a low clock** (the Adreno's own counters through Snapdragon Profiler,
  no root, R-2806): 45 % busy at a 390 MHz mean, 7.6 M GPU cycles a frame. WebGPU spends 2.5 times that (18.9 M, 70 %
  busy at 584 MHz) for fewer frames. Predator reads 140-170 MB a frame and its shaders wait on texture fetches 17 % of the
  time.
- Predator turns from GPU-bound to CPU-bound between crowd 0.8 and 1.5 (R-2792). Its default crowd sits where both limits
  meet.

**3. Where the CPU time goes inside each worker** (V8's profiles, R-2797):
- spatial: gather_batch 39 %, publish_batch_agg 26 %, rebuildOwnedRows 17 %;
- pre-render: collect_sprites_aloft 45 %, emit_rows 27 %;
- logic: _resolveListDirections about 21 %, the state machines about 20 %;
- Box2D's main thread: the narrow phase (b2CollideTask) 17-22 % and the solver (b2ExecuteBlock) 14-18 %. About a fifth of
  it is waiting on its own task threads: spins 9-13 % and a mutex 9-11 %.
- **Nothing that V8 refuses to optimize, in any worker.** GC is under 1.5 % everywhere but the page's 7-8 %, and the page
  is 7-9 % busy.

**4. More threads buy no frames on this phone, and fewer cost none.**
- At crowd 2.5, 1 to 6 threads all draw 15-17 fps. More threads mostly slow spatial: 30-38 ms with 1-3 threads, 47-58 with
  4-6 (R-2791).
- At the default crowd 1, 1, 2 or 4 threads draw the same (38.7-39.9 fps free, 29.8-29.9 at 30) at the same watts, within
  the phone's spread (R-2800). The 3 task threads run 0.85 cores free-running (R-2798), but that shows neither in the frames
  nor in the battery's draw.
- One logic worker instead of Predator's two draws the same at the same watts. It takes 6.6 ms a frame instead of 3.1,
  which nothing waits for (R-2801).
- The frame is the pipeline's slowest stage (spatial and physics, 13-15 ms of their own) and the GPU, not the number of
  threads.

**5. A busy GPU slows WebGL's CPU workers.**
- With nothing drawn, the CPU workers run 1.6-1.9 times faster on WebGL (R-2782).
- WebGPU draws Predator at 21-27 fps where WebGL draws 28-37. bunnyMark 20 000 is the other way: 37.5 against 24
  (R-2792).

**6. Light scenes are the screen's, heavy ones the CPU's or the GPU's.**
- All 97 scenes boot and draw on both backends (R-2774). The light ones draw 45 fps: the screen's rate, not a limit.
- bunnyMark is the GPU's: 60 fps at 5 000 bunnies, 24 at 20 000 on WebGL with every worker under 5 ms (R-2792).
- selfShadowStress with 16 lamps takes 153 ms of GPU a frame. Its light pass is about 92 of them (R-2775).

**7. The frames on screen are unevenly spaced** (SurfaceFlinger's frame timeline, R-2798).
- Free, WebGL, 38 a second: about half the gaps are 22 ms (two refreshes), and the rest 11, 33 or 45 ms.
- Held at 30: only about 3 frames in 10 come 33 ms after the previous one, and the rest come 11, 22, 45 or 56 ms after.
- SurfaceFlinger marks 54-84 % of Chrome's frames late free-running, and 25 % at 30.
- The cause at 30: `fixedFps` runs each worker on a timer, the renderer included, not on the screen's refresh. A 33.3 ms
  timer drifts against a 11.1 ms refresh grid.

**8. Input:** a touch reaches the screen in 21-30 ms in a light scene at 60 fps, and in 80-90 ms in Predator, which carries
a touch through logic, physics, spatial, pre-render, the renderer and the GPU (R-2787, R-2796).

**9. Memory** (PSS, R-2796):
- the page's renderer process 531-554 MB;
- Chrome's GPU process 249-355 MB;
- JS heaps only 5-12 MB a worker: the rest is shared buffers and wasm memories.
- That fits on 8 GB. On a 3-4 GB phone it is the first thing to check.

**10. Heat and battery.**
- Predator for 10 minutes on battery stays at 34.8 °C and thermal status 0 (R-2783). It drew about 1.9 W, 12 % of the
  battery an hour, but the screen had dropped to 30 then 24 Hz untouched and the governor sat at its lowest level.
- Free-running at 45 Hz it draws 3.3-3.9 W, and held at 30, 2.6-3.2 W (R-2796, R-2800, R-2801).

**11. Noise.** One run's drawn fps is not a reading on the phone: Predator varies 24-44 fps between identical 6 s runs
(R-2778). Comparisons need GPU times, CPU times, or many long pairs.

## The owner's questions (12-14)

**The light at 30 fps as a governor step.** It exists: `lighting.updateInterval`, the governor's step 2, and Predator
already draws its light every 2nd frame. On the phone it barely moves Predator (R-2795):
- WebGL draws 37-44 fps whichever light lever is set;
- on WebGPU, the light every 3rd or 4th frame gives 34-36 against 33, and half the frame's pixels gives 37-39;
- the light's resolution alone changes nothing.
- The frame is set by the CPU and by the screen's mode, so the light is not where a phone's time goes in Predator.

**The farthest zoom out for Predator on a phone.** Speed does not limit it: Predator draws 23-30 fps at every zoom from 1
to 0.25 on both backends, at the same watts (R-2795). The work is the world's, not the screen's.
- What limits it is reading the game on a 432-pixel-wide screen. At 0.25 a person is about 8 CSS pixels tall: visible, but
  too small to follow or to touch. At 0.5 they are about 16.
- My recommendation: 0.5 for play with the fingers, 0.35 as the farthest for watching the action, 0.25 only for an
  overview. (The pictures are in `tests/results/android/and-zoom-2026-12-14/`, not kept in git.)

**The whole scene at 30.** It is the best lever measured on the phone (R-2796, R-2798):
- every worker steady at 29-30 frames;
- 17 % fewer watts (3.0 against 3.6 W);
- half the CPU, and the work moves onto the big cores: 67-71 % of it, against 40-42 % free;
- the small cores' clock falls from 1.7 to 1.1 GHz;
- the touch is not slower (54-81 ms against 80-85).
- **What it lacks is evenness:** at 30 the frames reach the screen 11-56 ms apart, because the timer is not the screen's
  refresh.

## Still unmeasured, and why

- **The GPU's clock and busy share: measured since, without root** (R-2806). Android refuses the Adreno's trace events
  and `/sys/class/kgsl` to adb's shell (R-2798), but `/dev/kgsl-3d0` is open to it, and Qualcomm's Snapdragon Profiler
  reads the GPU's counters through it (realtime mode; the owner picks the metrics in its window, its data is a SQLite
  file). The GPU's per-draw times still need WebGPU's pass timestamps.
- **Chrome's own events in the system trace:** they need the phone's Chrome flag "Enable Perfetto system tracing", the
  owner's setting.
- **Repeated deopts** (not "never optimized", which R-2797 rules out): they need `--trace-deopt`, a Chrome command-line
  file the phone's Chrome flags must allow.
- **The screen held at 60 Hz:** a phone setting. With it, steady 30 is every 2nd refresh, and the comparison with 45 Hz is
  clean.

## Where a plan could start (for the owner and me to decide)

Each line says what was measured, what it would change, and whether it touches the API (that needs the owner's OK).

1. **Steady pacing on the screen's refresh (N-661).** When a frame rate is held below the screen's, the renderer draws on the
   refresh (requestAnimationFrame) and skips refreshes: every 3rd at 90 Hz, every 2nd at 60. At 45 Hz there is no steady
   30, only 45 or 22.5. Evidence: R-2798's uneven gaps. No API change if it is how `fixedFps` paces the renderer.
2. **A frame-rate target the governor can lower.** On a phone that cannot hold the screen's rate, it drops to the next rate
   that divides it, before cutting quality: 17 % of the battery, half the CPU and the same touch (R-2796). It needs a
   config key and its default: an API decision.
3. **Worker counts on phones: neutral.** 1, 2 or 4 Box2D threads, and 1 or 2 logic workers, draw the same at the same watts
   (R-2791, R-2800, R-2801). Fewer threads would only free cores when another worker needs them. Low priority.
4. **The governor's order on phones (N-662).** Rate first, then the frame's pixels, then the light. In Predator on this phone the
   light's levers buy least (R-2795). Branch `dx-android-profile` already brings `renderScale: 'auto'` (1.5x at most on
   tiled GPUs, R-2777) and the governor's undo and screen-drop fixes (R-2776, R-2786). Merging it waits on the owner.
5. **The lamp atlas on a tiler (E-653).** Its 4096 x 2048 clear costs 1.93 ms each time the light is drawn, every 2nd
   frame, about 0.9 ms of a 23.7 ms GPU frame on average, as much as drawing its casters (R-2790). A smaller atlas, or
   one sized to the lamps in view, on tiled GPUs.
6. **E-502 (the opaque pass on tiled GPUs).** The rule that turns it off on tiled GPUs is wrong for WebGL on the Adreno:
   the pass doubles bunnyMark's frames there (R-2785). From 0.5 to 3 screens of cover it never lost a drawn frame, and it
   costs the renderer about 0.6 ms of CPU a frame (R-2789). On WebGPU it buys nothing. The Adreno's counters (R-2806): it
   cuts bunnyMark's GPU cycles a frame 5.8 times, and costs Predator nothing on the GPU (7.4 M against 7.6 M cycles, the
   same memory traffic). The change is held for this plan.
7. **CPU work that every device pays:** spatial's gather and publish (0.4 of a core here), pre-render's
   collect_sprites_aloft, logic's directions. These are the engine's usual CPU lane, measured on the PC as always.
8. **Content advice for game developers (the guide):** a phone holds about half of Predator's crowd at 30 with margin
   (R-2792), the zoom limits above, and the frame's pixels (renderScale) as the GPU's lever. On an Adreno, WebGL (the
   engine's default) costs Predator's GPU 2.5 times less than WebGPU (R-2806).
9. **Measuring on phones from now on:** the tools are in `tests/bench/android/`. A phone row in measure:all at each
   release needs the owner present for the pairing.
