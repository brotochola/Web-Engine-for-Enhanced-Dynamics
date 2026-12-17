# Weed Box2D runtime (`src/box2d`)

Physics worker for **Box2D 3.2.0 WASM** (pthreads + SharedArrayBuffer). Its entry is [`physicsWorker.js`](physicsWorker.js): it holds the messages that come early, imports the Emscripten glue [`box2dWasm.js`](box2dWasm.js) (an ES module whose default export makes the module) and [`physicsHost.js`](physicsHost.js), which creates Box2D's memory from the worker's name, makes the bridge [`weedjsPost.js`](weedjsPost.js), speaks Weed's `init`/`start` and calls `weedjsDoStep` in-process. Every file here is an ES module with real imports; the layouts the host shares with the components come from small import-free modules (`src/components/*Layout.js`, `src/core/*Layout.js`), so the physics worker never loads the component graph.

## Layout

| File                          | Role                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `box2dWasm.js` / `.wasm`      | Emscripten glue (ES module, `export default createBox2dModule`) + binary                                   |
| `physicsWorker.js`            | Worker entry: early messages held, glue and host imported (blob, file or source)                           |
| `physicsHost.js`              | Weed protocol + frame loop + `weedjsDoStep`; Box2D's memory from `physics pages=N`                         |
| `weedjsPost.js`               | `createWeedjsPost(Module)`: world create/destroy, sync, command ring drain, step                           |
| `physicsApi.js`               | `createPhysicsApi(Module)`: `PhysicsWorld` / `BodyHandle` over `cwrap`                                     |
| `box2dConstants.js`           | Enums / state channels                                                                                     |
| `box2dCommandRing.js`         | Pose / vel / fixedRotation / LiquidFun create commands                                                     |
| `box2dQueryRingCore.js`       | Query ring layout and the physics side; `box2dQueryRing.js` is the logic side                              |
| `box2dQueryAabb.js`, `box2dOverlapCircle.js`, `box2dCastRayAll.js`, `box2dRayCast.js`, `liquidFunQuery.js` | Single-flight query SABs |
| `box2dContactRing.js`, `box2dContactHitRing.js`, `box2dJointBreakRing.js` | Event rings                                                    |
| `box2dHotFields.js`           | Bind Transform/RigidBody hot views onto WASM HEAP                                                          |

## Dist / npm bundle

`npm run make_bundle` emits **3** single-file artifacts into `dist/`:

| Artifact                                          | Notes                                                                 |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `weed.prod.bundle.esm.min.js` / `.prod.bundle.min.js` | Debug stubs, ESM and UMD (`main` / `module` / `exports["."]`)     |
| `weed.bundle.esm.min.js`                          | Debug UI, ESM only (`exports["./debug"]`)                             |

WASM is gzip-embedded in all 3, and so are the workers, the glue, the shaders and the debug CSS: one gzip stream (base64)
that the bundle starts inflating as it loads (`WEED.ensureEmbeddedSources()`, awaited before the first `Worker()`).

The physics worker is webpack's copy of `physicsWorker.js` (`workers/physicsWorker.min.js`), prefixed with the glue's text
(`__weedBox2dGlue`) and the gzipped wasm (`__weedBox2dWasm`). At runtime `getBox2dWorkerUrl()` creates one blob URL for it;
the entry imports the glue from a blob URL of its own and instantiates the wasm itself (`instantiateWasm`). Pthreads start
from the glue's URL as module workers (`wasm/weed_post.js` in the fork). The file mode (`--files`, `dist/files/`) writes
`box2d/physicsWorker.js`, `box2d/box2dWasm.js` and `box2d/box2dWasm.wasm` side by side. Smoke: `dist/index.html`
(`?bundle=` to pick an artifact).

## Rebuild from sibling Box2D tree

From `Box2d_3.2_C_-_liquidfun`:

```bat
weedjs\build_for_weed.bat
```

Default: **pthread pool 0 + `-flto=full`** (`weedjs\build_for_weed.bat`). The link does not prewarm workers. `physics.numberOfPhysicsWorkers` is 1..32 (`B2_MAX_WORKERS`, clamped by the host), default 4; the pre-rename key `box2dWorkerCount` still works with a warning; helpers started are `count - 1`. The link is `-sEXPORT_ES6 -sMODULARIZE -sEXPORT_NAME=createBox2dModule` with the post-js `wasm/weed_post.js` (pthreads from the glue's own URL), `OUTPUT_NAME box2dWasm`, runs a post-link `wasm-opt` size pass, and copies **only** `box2dWasm.js` + `.wasm` into this folder (`WEED_BOX2D_DIR` picks another one). The `.bat` refuses a glue that is not the ES module or lacks the post-js. After a CMake name change, `build_for_weed.bat clean` then rebuild.

**Memory.** The link imports its memory (`-sIMPORTED_MEMORY`) and accepts 16 MB to 2 GB
(`-sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=2GB`, only so the import takes a range). `physicsHost.js` creates the memory
from the physics worker's name (`physics pages=N`, set from `physics.wasmMemoryMB` by `src/box2d/box2dMemory.js`) with
initial = maximum, so it never grows, and passes it as `Module.wasmMemory`.
`-sABORTING_MALLOC` turns a failed grow into `abort("OOM")`, which the host shows on screen. The host refuses a heap of
the wrong size. Design and survey:
[`docs/internal/BOX2D_MEMORY_PLAN.md`](../../docs/internal/BOX2D_MEMORY_PLAN.md). The glue is committed
with CRLF line endings; the build writes LF.

**WASM only.** Weed never needs sibling native `test.exe`, samples, or `demo_*.exe`. Correctness after a C change is Weed Node WASM tests + L2/visual, not ctest.

Fluids: `liquidfun-c` is compiled into this WASM. Integration and SAB rules: [`docs/guide/LIQUIDFUN.md`](../../docs/guide/LIQUIDFUN.md).

## Shapeless bodies / Collider composition

Wrapper exports (sibling `box2d/src/wasm_wrapper.c`):

- `create_body` — body, no shapes (RigidBody-only path)
- `body_add_shape_box` / `circle` / `polygon` — **append** a new shape (compound bodies)
- `body_set_shape_*` — replace the first shape, or create if the body is shapeless
- `body_set_chain` — replace the body's shapes with one `b2ChainShape` (open polylines: first and last points are ghosts)
- `body_clear_shapes` — destroy the chain, then **all** leftover shapes; body remains (unit mass if dynamic)
- `body_set_density` / `filter` / `friction` / `restitution` — apply to every shape on the body

Weed host wiring and product semantics: [`docs/guide/PHYSICS.md`](../../docs/guide/PHYSICS.md#rigidbody--collider-composition). Node gate: `tests/node/rbColliderComposition.wasm.test.js`.
