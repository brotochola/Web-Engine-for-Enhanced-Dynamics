# Choosing the worker for a job

Some jobs can run in either of two workers, or by either of two paths, and the picture is the same either way. The
defaults suit most games. A game whose Pixi worker is busy with its own costly shaders, look passes or custom layers can
hand some of Pixi's CPU work to the pre-render worker. These options stay supported: every path is tested to give the
same result as the other (see "How the paths are kept equal" below).

Everything here is a load-time key of `static config`, read when the scene starts.

| Key | Values (default first) | What it moves |
| --- | --- | --- |
| `preRender.packGpuSprites` | `'pixi'`, `'preRender'` | Building the sprites' GPU rows (the keyed pack): Pixi's CPU, or pre-render's |
| `preRender.sortSprites` | the packing worker, `'none'` | The painter (`renderer.ySort`'s order): it runs in the worker that packs |
| `preRender.skipCull` | `null` (automatic), `true`, `false` | Pre-render's viewport test: done, or every sprite queued |
| `debug.opaquePass` | `'auto'`, `true`, `false` | The GPU's opaque pass for solid sprites: drawn, or not |
| `renderer.backend` | `null` (WebGL unless the scene needs WebGPU), `'webgl'`, `'webgpu'` | Which GPU API draws |

## How to see where the time goes

- **The debug UI** (`new GameEngine({ debug: true })`): the Performance panel has a row per worker, `Render` (the Pixi
  worker) and `PreRender` among them, each with its `Step` (ms of work a frame) and `Load`. The slowest `Step` is the
  worker that sets the frame rate. With `debug: { collectDetailedStats: true }` in the scene's config, a row opens into
  its parts: Pixi's `Upload` (the sprites' pack and upload), `Sort` (its painter), `Custom` (custom layers), `Present`;
  pre-render's `Collect`, `Sort`, `Emit`, `SpritePack`. The GPU row shows the GPU, the backend and the opaque pass's
  setting.
- **In code:** `scene.readWorkerStepMs()` gives each worker's last `Step` (`renderer` is Pixi, `preRender` pre-render),
  for a game's own overlay or a test that compares the two settings.
- **A trace:** Chrome DevTools' Performance tab records every worker's thread. The Pixi worker's sprite pack shows as
  `updateSpritesFromRenderQueue` and the WebAssembly function `pack_sprites_keyed_rows` under it; pre-render's as
  `packSpriteAndShadowQueues`.

## `preRender.packGpuSprites`: who builds the sprites' rows

Each frame, every sprite on screen becomes a row the GPU draws from: its place, and its size, tint and frame when they
changed. By default the Pixi worker builds those rows from the render queue pre-render hands it. With `'preRender'`,
pre-render builds them as it writes the queue, and Pixi only uploads them.

- **Switch when** the `Render` row's `Step` is the slowest of all and its `Upload` part is a large share of it (or a trace
  of the Pixi thread shows `pack_sprites_keyed_rows`), while `PreRender`'s `Step` leaves room in the frame. Typical case:
  many sprites plus look shaders or custom layers that keep Pixi busy.
- **What changes:** Pixi's `Upload` falls and pre-render's `SpritePack` rises by about the same: the work moves, it does
  not vanish. Keep it where the frame has more room.
- **Stay on the default** when pre-render is the slower worker (its `Collect` or `Emit` is large: many sprites to cull,
  lights, decorations), or when the frame waits on the GPU, not on a worker.

```js
class Battle extends WEED.Scene {
  static config = {
    renderer: { ySort: true },
    // Pixi runs heavy look shaders here: pre-render packs and sorts the sprites instead.
    preRender: { packGpuSprites: 'preRender', sortSprites: 'preRender' },
  };
}
```

## `preRender.sortSprites`: who runs the painter

With `renderer.ySort` on, the painter orders the sprites by their foot line (and `zIndex`) before they are packed. It
runs in the worker that packs, so it follows `packGpuSprites`: leave it out, or give the same worker. `'none'` draws in
the order the queue was written, with no painter. Naming the other worker throws at load (it would sort rows that worker
does not pack). Without `renderer.ySort` it is `'none'`. Its time is the `Sort` part of whichever row runs it.

## `preRender.skipCull`: test each sprite against the view, or queue them all

`null` (the default) skips the viewport test while the camera, unturned, sees the whole world (a one-screen game), and
tests otherwise. `true` always queues every sprite, off-screen too; `false` always tests. The sprites on screen are the
same either way; skipping saves pre-render's `Collect` and sends Pixi and the GPU the off-screen rows as well.

- **Try `true`** when nearly every sprite is on screen anyway and pre-render's `Collect` is its biggest part.
- **Try `false`** when the world is a little larger than the view and the automatic choice still skips: Pixi's `Upload`
  and the GPU pay for rows nobody sees.
- `CameraInOutListener` and `isOnScreen` count a sprite queued while skipping as on camera.

## `debug.opaquePass`: the GPU's opaque pass

Solid sprites (pixels fully opaque or fully clear) can be drawn first, nearest first, with the depth test, so the GPU
skips the pixels they hide. `'auto'` draws the pass on GPUs where it pays and leaves it off on Intel's integrated GPUs
and tile-based ones, read from the renderer's name. The picture is the same either way; only the GPU's time changes.

- **Try `false`** when the GPU row's time (`GPU_STEP_MS`) is high on a GPU `'auto'` turns it on for, or **`true`** on
  one it leaves off, and compare that GPU time with the scene held still.

## `renderer.backend`: WebGL or WebGPU

Left out, the scene draws with WebGL unless it needs WebGPU (a compute layer, or a look shader written only in WGSL),
and says which in one console line. Both run the same passes, each in its own shading language. Set it to compare the
two on the player's GPU; `'webgl'` with a compute layer throws.

## How many workers

`logic.numberOfLogicWorkers`, `spatial.numberOfSpatialWorkers` and `physics.numberOfPhysicsWorkers` split one job over
more threads rather than moving it: see [Workers architecture](./WORKERS_ARCHITECTURE.md).

## How the paths are kept equal

- `packGpuSprites`: pre-render's keyed pack is checked, frame for frame, against Pixi's on real sprite batches
  (`tests/node/preRenderKeyedPack.test.js`, WebGL and WebGPU).
- `sortSprites`: both workers' painters order the same frames the same way (`tests/node/painterRadixWired.test.js`).
- `skipCull`: the culled frame's rows are the skipping frame's rows for the same sprites, word for word
  (`tests/node/preRenderCollectWasm.test.js`).
- The whole picture: `npm run test:dualpath` draws a still scene both ways for `packGpuSprites` (with `ySort`, on
  WebGL and WebGPU), `skipCull` and `opaquePass`, and requires the two pictures to match pixel for pixel.
