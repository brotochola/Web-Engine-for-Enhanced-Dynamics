import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const stubDir = path.join(root, 'scripts', 'pixi-stubs');

/**
 * F3 (BACKLOG_END_PLAN stage 6.6, what each patch is worth): `--skip <family>[,<family>]` builds Pixi without those
 * families, so a revision can be timed and weighed with one of them off; `--out <file>` writes the bundle elsewhere than
 * src/vendor/pixi.min.js. Only families that buy speed, garbage or a start without waits can be left out. A family that
 * fixes a bug cannot (FIXES), nor the parts the engine needs whatever is skipped: the WebGL shader sync (N-109's integer
 * units are in it), N-470's buffer names and SST-7's pipelines built ahead are in every build. A family's engine side may
 * need a change of its own to run without it: parallel-links (repeatPrograms.js calls weedLinkAhead and
 * weedLinksRunning), frame-encoder (pixiWorker binds the FrameEncoder, which calls the uniform batch's weedReset) and
 * dual-source (a WebGPU device with 'dual-source-blending' makes the light edges use Pixi's 'weed-multiply-add').
 */
const SKIPPABLE = [
  'pass-garbage', 'draw-garbage', 'parallel-links', 'frame-encoder', 'dual-source', 'webgpu-pass-garbage', 'sent-range',
];
const FIXES = { 'lost-boot': 'N-458', 'stencil-mark': 'N-299' };

function buildArgs(argv) {
  const skip = new Set();
  let out = path.join(root, 'src', 'vendor', 'pixi.min.js');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip' && i + 1 < argv.length) {
      for (const name of argv[++i].split(',')) {
        if (name === '') continue;
        if (FIXES[name] !== undefined) return `${name} fixes a bug (${FIXES[name]}): it is in every build`;
        if (!SKIPPABLE.includes(name)) return `no patch family ${name} (skippable: ${SKIPPABLE.join(', ')})`;
        skip.add(name);
      }
    } else if (arg === '--out' && i + 1 < argv.length) {
      out = path.resolve(argv[++i]);
    } else {
      return `unknown argument ${arg} (--skip <family>[,<family>], --out <file>)`;
    }
  }
  return { skip, out };
}

const args = buildArgs(process.argv.slice(2));
if (typeof args === 'string') {
  console.error(`buildPixi: ${args}`);
  process.exit(2);
}
/** Whether a patch family is in this build. */
const on = (family) => !args.skip.has(family);

function stubPixiBackends() {
  return {
    name: 'stub-pixi-backends',
    setup(build) {
      build.onResolve({ filter: /\/CanvasRenderer\.mjs$/ }, () => {
        return { path: path.join(stubDir, 'canvasRenderer.mjs') };
      });
    },
  };
}

/** Replace `from` in `src` once; the build fails when Pixi no longer has it (an upgrade moved the code). */
function replaceOnce(src, from, to, file) {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + from.length) >= 0) {
    throw new Error(`buildPixi: the patch anchor is not in ${file} exactly once: ${JSON.stringify(from)}`);
  }
  return src.slice(0, at) + to + src.slice(at + from.length);
}

/** An onLoad that applies `patch(src, file)` to the Pixi module matching `filter`. */
function patchModule(build, filter, patch) {
  build.onLoad({ filter }, async (args) => {
    const src = patch(await fs.readFile(args.path, 'utf8'), args.path);
    return { contents: src, loader: 'js', resolveDir: path.dirname(args.path) };
  });
}

/**
 * Pixi's per-pass paths without garbage: renderer.render, which the engine calls once per RT pass. A top-level bind of
 * the global uniforms made a Matrix, a Point and two objects, the bind stack an object per entry, startRenderPass a
 * closure, Color.toArray and the GC tick's loop an array iterator. The objects stay, one per stack depth. A Matrix's
 * fields are tagged, so each double written to one is a heap number: the uniforms' matrix and the projection are written
 * field by field, only where they change.
 * N-158: and the stacks each render call empties (the render targets', the global uniforms' active lists) are popped
 * empty, not cut with `length = 0`: V8 drops the backing store of an array whose length is set to 0, so the next push
 * made a new one (17 slots), each render call.
 */
function patchPixiPassGarbage() {
  return {
    name: 'patch-pixi-pass-garbage',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]renderTarget[\\/]GlobalUniformSystem\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          '    this._renderer = renderer;\n  }\n  reset() {\n',
          '    this._renderer = renderer;\n' +
            '    this._weedRoot = { worldTransformMatrix: new Matrix(), worldColor: 4294967295, offset: new Point() };\n' +
            '    this._weedData = [];\n' +
            '  }\n  reset() {\n',
          file,
        );
        src = replaceOnce(
          src,
          '    this._activeUniforms.length = 0;\n    this._activeBindGroups.length = 0;\n  }\n  start(options) {\n',
          '    while (this._activeUniforms.length !== 0) this._activeUniforms.pop();\n' +
            '    while (this._activeBindGroups.length !== 0) this._activeBindGroups.pop();\n  }\n  start(options) {\n',
          file,
        );
        src = replaceOnce(
          src,
          `    uniforms.uWorldTransformMatrix.copyFrom(globalUniformData.worldTransformMatrix);
    uniforms.uWorldTransformMatrix.tx -= globalUniformData.offset.x;
    uniforms.uWorldTransformMatrix.ty -= globalUniformData.offset.y;
`,
          `    const weedTo = uniforms.uWorldTransformMatrix;
    const weedFrom = globalUniformData.worldTransformMatrix;
    const weedTx = weedFrom.tx - globalUniformData.offset.x;
    const weedTy = weedFrom.ty - globalUniformData.offset.y;
    if (weedTo.a !== weedFrom.a) weedTo.a = weedFrom.a;
    if (weedTo.b !== weedFrom.b) weedTo.b = weedFrom.b;
    if (weedTo.c !== weedFrom.c) weedTo.c = weedFrom.c;
    if (weedTo.d !== weedFrom.d) weedTo.d = weedFrom.d;
    if (weedTo.tx !== weedTx) weedTo.tx = weedTx;
    if (weedTo.ty !== weedTy) weedTo.ty = weedTy;
`,
          file,
        );
        return replaceOnce(
          src,
          `    const currentGlobalUniformData = this._stackIndex ? this._globalUniformDataStack[this._stackIndex - 1] : {
      projectionData: renderTarget,
      worldTransformMatrix: new Matrix(),
      worldColor: 4294967295,
      offset: new Point()
    };
    const globalUniformData = {
      projectionMatrix: projectionMatrix || this._renderer.renderTarget.projectionMatrix,
      resolution: size || renderTarget.size,
      worldTransformMatrix: worldTransformMatrix || currentGlobalUniformData.worldTransformMatrix,
      worldColor: worldColor || currentGlobalUniformData.worldColor,
      offset: offset || currentGlobalUniformData.offset,
      bindGroup: null
    };
`,
          `    const currentGlobalUniformData = this._stackIndex ? this._globalUniformDataStack[this._stackIndex - 1] : this._weedRoot;
    const depth = this._stackIndex;
    const globalUniformData = this._weedData[depth] || (this._weedData[depth] = {
      projectionMatrix: null,
      resolution: null,
      worldTransformMatrix: null,
      worldColor: 0,
      offset: null,
      bindGroup: null
    });
    globalUniformData.projectionMatrix = projectionMatrix || this._renderer.renderTarget.projectionMatrix;
    globalUniformData.resolution = size || renderTarget.size;
    globalUniformData.worldTransformMatrix = worldTransformMatrix || currentGlobalUniformData.worldTransformMatrix;
    globalUniformData.worldColor = worldColor || currentGlobalUniformData.worldColor;
    globalUniformData.offset = offset || currentGlobalUniformData.offset;
`,
          file,
        );
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]renderTarget[\\/]RenderTargetSystem\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          '    this._renderTargetStack = [];\n',
          '    this._renderTargetStack = [];\n    this._weedStackEntries = [];\n',
          file,
        );
        src = replaceOnce(
          src,
          '  renderStart(options) {\n    this._renderTargetStack.length = 0;\n',
          '  renderStart(options) {\n    while (this._renderTargetStack.length !== 0) this._renderTargetStack.pop();\n',
          file,
        );
        return replaceOnce(
          src,
          `    this._renderTargetStack.push({
      target: options.target,
      clear: false,
      clearColor: void 0,
      frame: options.frame ? options.frame.clone() : void 0,
      mipLevel: options.mipLevel,
      layer: options.layer,
      flipY: options.flipY
    });
`,
          `    const weedDepth = this._renderTargetStack.length;
    const weedEntry = this._weedStackEntries[weedDepth] || (this._weedStackEntries[weedDepth] = {
      target: null,
      clear: false,
      clearColor: void 0,
      frame: void 0,
      mipLevel: void 0,
      layer: void 0,
      flipY: void 0
    });
    weedEntry.target = options.target;
    weedEntry.frame = options.frame ? options.frame.clone() : void 0;
    weedEntry.mipLevel = options.mipLevel;
    weedEntry.layer = options.layer;
    weedEntry.flipY = options.flipY;
    this._renderTargetStack.push(weedEntry);
`,
          file,
        );
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]renderTarget[\\/]GlRenderTargetAdaptor\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          `    renderTarget.colorAttachments.forEach((attachment) => {
      this._renderer.texture.unbind(attachment.texture);
    });
    const gl = this._renderer.gl;
    this.bindFramebuffer(gpuRenderTarget.framebuffer);
`,
          `    const weedAttachments = renderTarget.colorAttachments;
    for (let i = 0; i < weedAttachments.length; i++) this._renderer.texture.unbind(weedAttachments[i].texture);
    const gl = this._renderer.gl;
    this.bindFramebuffer(gpuRenderTarget.framebuffer);
`,
          file,
        ));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]renderTarget[\\/]calculateProjection\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          `  pm.identity();
  pm.a = 1 / width * 2;
  pm.d = sign * (1 / height * 2);
  pm.tx = -1 - x * pm.a;
  pm.ty = -sign - y * pm.d;
`,
          `  const a = 1 / width * 2;
  const d = sign * (1 / height * 2);
  const tx = -1 - x * a;
  const ty = -sign - y * d;
  if (pm.a !== a) pm.a = a;
  if (pm.b !== 0) pm.b = 0;
  if (pm.c !== 0) pm.c = 0;
  if (pm.d !== d) pm.d = d;
  if (pm.tx !== tx) pm.tx = tx;
  if (pm.ty !== ty) pm.ty = ty;
`,
          file,
        ));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]GCSystem\.mjs$/, (src, file) => {
        // The render call's clock in whole ms, a small integer: it is stored in every resource a draw touches
        // (`_gcLastUsed`), through a setter (BufferResource) and stores of many shapes, and a fractional ms boxed a heap
        // number at each of them. The GC compares it with a timeout of seconds.
        src = replaceOnce(src, '    this.enabled = options.gcActive;\n    this.now = performance.now();\n',
          '    this.enabled = options.gcActive;\n    this.now = Math.floor(performance.now());\n', file);
        src = replaceOnce(src, '  prerender({ container }) {\n    this.now = performance.now();\n',
          '  prerender({ container }) {\n    this.now = Math.floor(performance.now());\n', file);
        return replaceOnce(src, `    for (const child of renderGroup.renderGroupChildren) {
      this._updateInstructionGCTick(child, gcTick);
    }
`,
          `    const weedChildren = renderGroup.renderGroupChildren;
    for (let i = 0; i < weedChildren.length; i++) this._updateInstructionGCTick(weedChildren[i], gcTick);
`,
          file);
      });
      patchModule(build, /[\\/]color[\\/]Color\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          `    const [r, g, b, a] = this._components;
    out[0] = r;
    out[1] = g;
    out[2] = b;
    out[3] = a;
`,
          `    const c = this._components;
    out[0] = c[0];
    out[1] = c[1];
    out[2] = c[2];
    out[3] = c[3];
`,
          file,
        ));
      // N-158: a render group's transform update walked its depths with for…in over integer keys (V8 makes their key
      // array at each loop: once a render call). The group keeps its depths in an ascending list, for…in's order.
      // And the render call starts the global uniforms with one options object, not a new one (bind reads it only).
      patchModule(build, /[\\/]scene[\\/]container[\\/]RenderGroupSystem\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          'const tempMatrix = new Matrix();\n',
          'const tempMatrix = new Matrix();\nconst weedUniformStart = { worldTransformMatrix: null, worldColor: 0 };\n',
          file,
        );
        return replaceOnce(
          src,
          '    renderer.globalUniforms.start({\n' +
            '      worldTransformMatrix: transform ? container.renderGroup.localTransform : container.renderGroup.worldTransform,\n' +
            '      worldColor: container.renderGroup.worldColorAlpha\n    });\n',
          '    const weedStart = weedUniformStart;\n' +
            '    weedStart.worldTransformMatrix = transform ? container.renderGroup.localTransform : container.renderGroup.worldTransform;\n' +
            '    weedStart.worldColor = container.renderGroup.worldColorAlpha;\n' +
            '    renderer.globalUniforms.start(weedStart);\n' +
            '    weedStart.worldTransformMatrix = null;\n',
          file,
        );
      });
      patchModule(build, /[\\/]scene[\\/]container[\\/]RenderGroup\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          '    this.childrenToUpdate = /* @__PURE__ */ Object.create(null);\n',
          '    this.childrenToUpdate = /* @__PURE__ */ Object.create(null);\n    this._weedDepths = [];\n',
          file,
        );
        return replaceOnce(
          src,
          '      childrenToUpdate = this.childrenToUpdate[child.relativeRenderGroupDepth] = {\n' +
            '        index: 0,\n        list: []\n      };\n',
          '      childrenToUpdate = this.childrenToUpdate[child.relativeRenderGroupDepth] = {\n' +
            '        index: 0,\n        list: []\n      };\n' +
            '      const weedDepths = this._weedDepths;\n' +
            '      let weedAt = weedDepths.length;\n' +
            '      while (weedAt > 0 && weedDepths[weedAt - 1] > child.relativeRenderGroupDepth) weedAt--;\n' +
            '      weedDepths.splice(weedAt, 0, child.relativeRenderGroupDepth);\n',
          file,
        );
      });
      patchModule(build, /[\\/]scene[\\/]container[\\/]utils[\\/]updateRenderGroupTransforms\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '  for (const j in childrenToUpdate) {\n    const renderGroupDepth = Number(j);\n' +
            '    const childrenAtDepth = childrenToUpdate[j];\n',
          '  const weedDepths = renderGroup._weedDepths;\n' +
            '  for (let weedK = 0; weedK < weedDepths.length; weedK++) {\n    const renderGroupDepth = weedDepths[weedK];\n' +
            '    const childrenAtDepth = childrenToUpdate[renderGroupDepth];\n',
          file,
        ));
    },
  };
}

/**
 * Pixi's per-draw paths without garbage. Each draw walked integer-keyed objects with for…in (V8 builds a key array
 * for every such loop), built a string key, or made an options object.
 * - WebGL: the shader sync walks a per-shader plan (scripts/pixi-stubs/shaderSyncPolyfill.mjs), checked by each
 *   BindGroup's `_resourceKeys`.
 * - WebGPU: the mesh adapter draws with one options object; a Geometry keeps its last pipeline, for its cache and key;
 *   BindGroup's `_touchKeys` (read at every bind group switch, by `_touch`) holds no arrow over `this`, which made V8
 *   allocate a context at each call, cached or not (pixijs issue #12391, PR #12460: drop this once it is released).
 *   Pixi 8.23 does the rest upstream, as this build patched it before (E-152): BindGroup lists its binding numbers in
 *   `_resourceKeys` for the loops that walked its resources and keys itself by two numbers (#12229, #12278), the
 *   encoder walks its bind groups and vertex buffers by index (#12229), a BindGroup keeps its cache entry, for its
 *   layout and system (#12278), and no sampler is stamped on rebind (#12288). E-464's uniform copy without a submit of
 *   its own is upstream's too (#12345).
 * - WebGL (N-158): the state system's blend and polygon offset checks keep their slots. Turning blending off spliced
 *   its check out of the list (an array of the removed one each time) and turning it on pushed it back (the list grown
 *   again): about 320 B a frame of Predator by night. A check turned off leaves a no-op in its slot, which the next
 *   one turned on takes.
 * `--skip draw-garbage` leaves out all but the shader sync (its N-109 units fix a bug) and PipelineSystem's N-470 and
 * SST-7 parts, which this onLoad of it applies in every build.
 */
function patchPixiDrawGarbage() {
  return {
    name: 'patch-pixi-draw-garbage',
    setup(build) {
      build.onResolve({ filter: /\/generateShaderSyncPolyfill\.mjs$/ }, () => {
        return { path: path.join(stubDir, 'shaderSyncPolyfill.mjs') };
      });
      // SST-7: and the pipelines built ahead (pipelinesAhead), N-470's buffer names (attributeNamesKeyed) and E-485's
      // colour format id (colorFormatsKept, webgpu-pass-garbage's), in this onLoad: esbuild takes the first one that
      // answers.
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]pipeline[\\/]PipelineSystem\.mjs$/, (src, file) => {
        if (on('draw-garbage')) src = pipeKeptOnGeometry(src, file);
        src = attributeNamesKeyed(pipelinesAhead(src, file), file);
        return on('webgpu-pass-garbage') ? colorFormatsKept(src, file) : src;
      });
      if (!on('draw-garbage')) return;
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]shader[\\/]BindGroup\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          'class BindGroup {\n',
          '/** WeedJS (#12391): the binding numbers `_touch` stamps, every one but the samplers; no closure over the group. */\n' +
            'function weedTouchKeys(group) {\n' +
            '  const keys = group._resourceKeys;\n' +
            '  const out = [];\n' +
            '  for (let i = 0; i < keys.length; i++) {\n' +
            '    if (group.resources[keys[i]]?._resourceType !== "textureSampler") out.push(keys[i]);\n' +
            '  }\n' +
            '  return out;\n' +
            '}\n' +
            'class BindGroup {\n',
          file,
        );
        return replaceOnce(
          src,
          '    this._touchKeysValue ?? (this._touchKeysValue = this._resourceKeys.filter((index) => this.resources[index]?._resourceType !== "textureSampler"));\n',
          '    this._touchKeysValue ?? (this._touchKeysValue = weedTouchKeys(this));\n',
          file,
        );
      });
      patchModule(build, /[\\/]scene[\\/]mesh[\\/]gpu[\\/]GpuMeshAdapter\.mjs$/, (src, file) => {
        // One options object, kept. firstInstance is in it from the start, since the encoder reads it: one shape for every draw.
        src = replaceOnce(
          src,
          'class GpuMeshAdapter {\n',
          'const weedMeshDraw = { geometry: null, shader: null, state: null, firstInstance: void 0 };\nclass GpuMeshAdapter {\n',
          file,
        );
        return replaceOnce(
          src,
          '    renderer.encoder.draw({\n      geometry: mesh._geometry,\n      shader,\n      state: mesh.state\n    });\n',
          '    const options = weedMeshDraw;\n    options.geometry = mesh._geometry;\n    options.shader = shader;\n' +
            '    options.state = mesh.state;\n    renderer.encoder.draw(options);\n' +
            '    options.geometry = null;\n    options.shader = null;\n    options.state = null;\n',
          file,
        );
      });
      // N-158: a mesh whose geometry swaps between two (the engine's sprite batches draw a ring of two, a frame each)
      // stays subscribed to both: the setter moved its update listener from one to the other at every swap, a listener
      // object and the emitter's list each time (about 700 B a frame of the barrio). The mesh hears the geometry it
      // has and the one before it (an update of the one before only marks its view changed again).
      patchModule(build, /[\\/]scene[\\/]mesh[\\/]shared[\\/]Mesh\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          '    this._geometry.on("update", this.onViewUpdate, this);\n    this.roundPixels = roundPixels ?? false;\n',
          '    this._geometry.on("update", this.onViewUpdate, this);\n    this._weedPrevGeometry = null;\n' +
            '    this.roundPixels = roundPixels ?? false;\n',
          file,
        );
        src = replaceOnce(
          src,
          '    if (this._geometry === value) return;\n    this._geometry?.off("update", this.onViewUpdate, this);\n' +
            '    value.on("update", this.onViewUpdate, this);\n    this._geometry = value;\n',
          '    if (this._geometry === value) return;\n    const weedPrev = this._weedPrevGeometry;\n' +
            '    if (weedPrev !== value) {\n      weedPrev?.off("update", this.onViewUpdate, this);\n' +
            '      value.on("update", this.onViewUpdate, this);\n    }\n' +
            '    this._weedPrevGeometry = this._geometry;\n    this._geometry = value;\n',
          file,
        );
        return replaceOnce(
          src,
          '    this._geometry?.off("update", this.onViewUpdate, this);\n    this._texture = null;\n',
          '    this._geometry?.off("update", this.onViewUpdate, this);\n' +
            '    this._weedPrevGeometry?.off("update", this.onViewUpdate, this);\n    this._weedPrevGeometry = null;\n' +
            '    this._texture = null;\n',
          file,
        );
      });
      // N-158: and the WebGL one (its encoder's draw reads the options and keeps nothing): about 360 B a frame of
      // Predator by night.
      patchModule(build, /[\\/]scene[\\/]mesh[\\/]gl[\\/]GlMeshAdaptor\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          'class GlMeshAdaptor {\n',
          'const weedMeshDraw = { geometry: null, shader: null, state: null };\nclass GlMeshAdaptor {\n',
          file,
        );
        return replaceOnce(
          src,
          '    renderer.encoder.draw({\n      geometry: mesh._geometry,\n      shader,\n      state: mesh.state\n    });\n',
          '    const options = weedMeshDraw;\n    options.geometry = mesh._geometry;\n    options.shader = shader;\n' +
            '    options.state = mesh.state;\n    renderer.encoder.draw(options);\n' +
            '    options.geometry = null;\n    options.shader = null;\n    options.state = null;\n',
          file,
        );
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]geometry[\\/]Geometry\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '    this._layoutKey = 0;\n',
          '    this._layoutKey = 0;\n    this._weedPipeCache = null;\n    this._weedPipeKey = NaN;\n    this._weedPipe = null;\n',
          file,
        ),
      );
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]state[\\/]GlStateSystem\.mjs$/, (src, file) =>
        'function weedNoCheck() {}\n' +
        replaceOnce(
          src,
          '    if (value && index === -1) {\n      this.checks.push(func);\n' +
            '    } else if (!value && index !== -1) {\n      this.checks.splice(index, 1);\n    }\n',
          '    // WeedJS (N-158): a check turned off leaves a no-op in its slot, which the next one turned on takes.\n' +
            '    if (value && index === -1) {\n      const free = this.checks.indexOf(weedNoCheck);\n' +
            '      if (free === -1) this.checks.push(func);\n      else this.checks[free] = func;\n' +
            '    } else if (!value && index !== -1) {\n      this.checks[index] = weedNoCheck;\n    }\n',
          file,
        ),
      );
    },
  };
}

/**
 * E-475: Pixi links a WebGL program the first time it binds it and waits for the link (generateProgram reads
 * LINK_STATUS right after linkProgram): Predator by night waited 2.1 s in its first frames, 1.3 s of it for the light
 * pass. With KHR_parallel_shader_compile the driver links on threads of its own, and nothing waits until something is
 * read back from the program. So:
 * - generateProgram comes in two halves: weedStartProgram compiles, attaches and links, reading nothing back;
 *   weedFinishProgram reads the link (LINK_STATUS, attributes, uniforms) and makes the GlProgramData.
 * - GlShaderSystem.weedLinkAhead(program) starts a program's link; weedLinksRunning() asks COMPLETION_STATUS_KHR of the
 *   links started (never waiting: Chrome answers from a query); the program's first bind finishes the link started
 *   instead of starting another (_createProgramData).
 * - GlProgram.weedMade: when the engine sets it to an array, every program made from then on is pushed on it.
 */
function patchPixiParallelLinks() {
  return {
    name: 'patch-pixi-parallel-links',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]shader[\\/]program[\\/]generateProgram\.mjs$/, (src, file) => {
        src = replaceOnce(src, 'function generateProgram(gl, program) {\n', 'function weedStartProgram(gl, program) {\n', file);
        src = replaceOnce(
          src,
          '  gl.linkProgram(webGLProgram);\n',
          '  gl.linkProgram(webGLProgram);\n' +
            '  return { webGLProgram, glVertShader, glFragShader, done: false };\n' +
            '}\n' +
            'function weedFinishProgram(gl, program, { webGLProgram, glVertShader, glFragShader }) {\n' +
            // Pixi 8.23 reads it after the link too: the uniform blocks' fixed slots start past a feedback buffer (#12307).
            '  const transformFeedbackVaryings = program.transformFeedbackVaryings;\n',
          file,
        );
        return replaceOnce(
          src,
          'export { generateProgram };',
          'function generateProgram(gl, program) {\n' +
            '  return weedFinishProgram(gl, program, weedStartProgram(gl, program));\n' +
            '}\n\n' +
            'export { generateProgram, weedStartProgram, weedFinishProgram };',
          file,
        );
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]shader[\\/]GlShaderSystem\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          "import { generateProgram } from './program/generateProgram.mjs';",
          "import { generateProgram, weedStartProgram, weedFinishProgram } from './program/generateProgram.mjs';",
          file,
        );
        src = replaceOnce(
          src,
          '    this._renderer = renderer;\n  }\n  contextChange(gl) {\n    this._gl = gl;\n',
          '    this._renderer = renderer;\n' +
            '    this._weedLinks = /* @__PURE__ */ Object.create(null);\n' +
            '    this._weedParallel = null;\n' +
            '  }\n' +
            '  contextChange(gl) {\n' +
            '    this._gl = gl;\n' +
            '    this._weedLinks = /* @__PURE__ */ Object.create(null);\n' +
            // Enabled before any link: Chrome begins a link's completion query only while the extension is on.
            '    this._weedParallel = gl.getExtension("KHR_parallel_shader_compile");\n',
          file,
        );
        return replaceOnce(
          src,
          `  _createProgramData(program) {
    const key = program._key;
    this._programDataHash[key] = generateProgram(this._gl, program);
    return this._programDataHash[key];
  }
`,
          `  _createProgramData(program) {
    const key = program._key;
    const weedStarted = this._weedLinks[key];
    if (weedStarted !== void 0) {
      delete this._weedLinks[key];
      this._programDataHash[key] = weedFinishProgram(this._gl, program, weedStarted);
    } else {
      this._programDataHash[key] = generateProgram(this._gl, program);
    }
    return this._programDataHash[key];
  }
  /** WeedJS (E-475): starts \`program\`'s link, reading nothing back; returns whether it started one. */
  weedLinkAhead(program) {
    const key = program._key;
    if (this._programDataHash[key] || this._weedLinks[key] !== void 0 || program.vertex === null) return false;
    this._weedLinks[key] = weedStartProgram(this._gl, program);
    return true;
  }
  /** WeedJS (E-475): how many links weedLinkAhead started are still running; 0 without the extension. Never waits. */
  weedLinksRunning() {
    const ext = this._weedParallel;
    if (ext === null) return 0;
    const gl = this._gl;
    let running = 0;
    for (const key in this._weedLinks) {
      const link = this._weedLinks[key];
      if (link.done) continue;
      // false while it links; true once done, null on a lost context (nothing to wait for then).
      if (gl.getProgramParameter(link.webGLProgram, ext.COMPLETION_STATUS_KHR) === false) running++;
      else link.done = true;
    }
    return running;
  }
`,
          file,
        );
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]shader[\\/]GlProgram\.mjs$/, (src, file) => {
        src = replaceOnce(
          src,
          '    this._key = createIdFromString(`${this.vertex}:${this.fragment}`, "gl-program");\n  }\n',
          '    this._key = createIdFromString(`${this.vertex}:${this.fragment}`, "gl-program");\n' +
            '    if (_GlProgram.weedMade !== null) _GlProgram.weedMade.push(this);\n' +
            '  }\n',
          file,
        );
        return replaceOnce(
          src,
          '_GlProgram.defaultOptions = {\n',
          '_GlProgram.weedMade = null;\n_GlProgram.defaultOptions = {\n',
          file,
        );
      });
    },
  };
}

/**
 * SST-7 step 3 (E-495): Pixi makes a WebGPU render pipeline the first time it draws with it, with the synchronous
 * createRenderPipeline: Dawn compiles it on the GPU process's thread and the frames wait. So:
 * - _createPipeline comes in two halves: _weedPipelineDescriptor builds the descriptor, _createPipeline makes it as before.
 * - PipelineSystem.weedPipelineAhead(geometry, program, state, topology, renderTarget) builds, with
 *   createRenderPipelineAsync, the pipeline getPipeline would make for that draw into `renderTarget` (its formats, sample
 *   count, depth and flip; the colour mask whole and the stencil off, as a pass starts), and puts it in the cache
 *   getPipeline reads, under the same key, once built. The system's own target state is left as it was.
 * - N-563: a program keeps what each of its pipelines was made from (_weedPipes), and weedTwinPipelines(program, twin)
 *   builds the same ones for `twin`, a program with its bindings and outputs.
 */
const PIPELINE_AHEAD = `    (program._weedPipes || (program._weedPipes = [])).push({
      descriptor, cache: this._pipeCache, layout: geometry._layoutKey, state: state.data, blend: state._blendModeId,
      topology: topologyStringToId[topology], overrides: overrides.id, asked: false, failed: false
    });
    return descriptor;
  }
  /**
   * WeedJS (N-563): whether \`twin\` has every pipeline \`program\` has been drawn with; the ones it lacks start building,
   * asynchronously. False while \`program\` has none. One that fails is left to getPipeline, which says why.
   */
  weedTwinPipelines(program, twin) {
    const pipes = program._weedPipes || [];
    let ready = pipes.length > 0;
    for (const pipe of pipes) {
      const { descriptor, cache } = pipe;
      const key = getGraphicsStateKey(pipe.layout, twin._layoutKey, pipe.state, pipe.blend, pipe.topology, pipe.overrides);
      if (pipe.failed || cache.has(key)) continue;
      ready = false;
      if (pipe.asked) continue;
      pipe.asked = true;
      this._gpu.device.createRenderPipelineAsync({
        ...descriptor,
        vertex: { ...descriptor.vertex, module: this._getModule(twin.vertex.source) },
        fragment: { ...descriptor.fragment, module: this._getModule(twin.fragment.source) },
        layout: this._renderer.shader.getProgramData(twin).pipeline,
        label: "PIXI Pipeline (" + twin.name + ")"
      }).then((pipeline) => {
        if (!cache.has(key)) cache.set(key, pipeline);
      }, () => {
        pipe.failed = true;
      });
    }
    return ready;
  }
  /** WeedJS (SST-7): getPipeline's pipeline for this draw into renderTarget, built ahead, asynchronously; null if it has one. */
  weedPipelineAhead(geometry, program, state, topology, renderTarget) {
    const saved = [this._multisampleCount, this._colorFormatId, this._depthStencilFormat, this._depthStencilFormatData,
      this._depthReadOnly, this._stencilReadOnly, this._invertFrontFace];
    // setRenderTarget writes the target's formats into the system's own list (_setColorFormats): kept to put back.
    const colorFormats = this._colorFormats.slice();
    const colorMask = this._colorMask;
    const stencilMode = this._stencilMode;
    this._colorMask = 15;
    this.setStencilMode(STENCIL_MODES.DISABLED);
    this.setRenderTarget(renderTarget);
    let built = null;
    try {
      if (!geometry._layoutKey) {
        ensureAttributes(geometry, program.attributeData);
        this._generateBufferKey(geometry);
      }
      topology || (topology = geometry.topology);
      const key = getGraphicsStateKey(
        geometry._layoutKey, program._layoutKey, state.data, state._blendModeId, topologyStringToId[topology], emptyOverrides.id
      );
      const cache = this._pipeCache;
      this._weedBuilding || (this._weedBuilding = /* @__PURE__ */ new WeakMap());
      let building = this._weedBuilding.get(cache);
      if (!building) this._weedBuilding.set(cache, building = /* @__PURE__ */ new Set());
      if (!cache.has(key) && !building.has(key)) {
        building.add(key);
        const descriptor = this._weedPipelineDescriptor(geometry, program, state, topology, emptyOverrides);
        built = this._gpu.device.createRenderPipelineAsync(descriptor).then((pipeline) => {
          building.delete(key);
          if (!cache.has(key)) cache.set(key, pipeline);
        }, (error) => {
          building.delete(key);
          throw error;
        });
      }
    } finally {
      [this._multisampleCount, this._colorFormatId, this._depthStencilFormat, this._depthStencilFormatData,
        this._depthReadOnly, this._stencilReadOnly, this._invertFrontFace] = saved;
      const formats = this._colorFormats;
      formats.length = colorFormats.length;
      for (let i = 0; i < colorFormats.length; i++) formats[i] = colorFormats[i];
      this._colorMask = colorMask;
      this.setStencilMode(stencilMode);
      this._updatePipeHash();
    }
    return built;
  }
`;

/** E-152 (draw-garbage): a geometry keeps its last pipeline, for its cache and key (Geometry declares the fields). */
function pipeKeptOnGeometry(src, file) {
  return replaceOnce(
    src,
    '    let pipeline = this._pipeCache.get(key);\n    if (!pipeline) {\n' +
      '      pipeline = this._createPipeline(geometry, program, state, topology, overrides);\n' +
      '      this._pipeCache.set(key, pipeline);\n    }\n    return pipeline;\n',
    '    const cache = this._pipeCache;\n' +
      '    if (geometry._weedPipeCache === cache && geometry._weedPipeKey === key) return geometry._weedPipe;\n' +
      '    let pipeline = cache.get(key);\n    if (!pipeline) {\n' +
      '      pipeline = this._createPipeline(geometry, program, state, topology, overrides);\n' +
      '      cache.set(key, pipeline);\n    }\n' +
      '    geometry._weedPipeCache = cache;\n    geometry._weedPipeKey = key;\n    geometry._weedPipe = pipeline;\n' +
      '    return pipeline;\n',
    file,
  );
}

/** SST-7: PipelineSystem's source with the pipelines built ahead (applied in patchPixiDrawGarbage's onLoad of it). */
function pipelinesAhead(src, file) {
  src = replaceOnce(
    src,
    '  _createPipeline(geometry, program, state, topology, overrides) {\n    const device = this._gpu.device;\n',
    '  _createPipeline(geometry, program, state, topology, overrides) {\n' +
      '    return this._gpu.device.createRenderPipeline(this._weedPipelineDescriptor(geometry, program, state, topology, overrides));\n' +
      '  }\n' +
      '  _weedPipelineDescriptor(geometry, program, state, topology, overrides) {\n',
    file,
  );
  return replaceOnce(src, '    const pipeline = device.createRenderPipeline(descriptor);\n    return pipeline;\n  }\n', PIPELINE_AHEAD, file);
}

/**
 * E-485: a pass's colour formats interned without joining them into a new string at each pass: each render target keeps
 * the list it was interned with and its id (a WeakMap, so a target dropped takes its entry along), and one that has not
 * changed reuses the id.
 */
function colorFormatsKept(src, file) {
  src = replaceOnce(src, '    this._colorFormats = ["bgra8unorm"];\n',
    '    this._colorFormats = ["bgra8unorm"];\n    this._weedFormatIds = new WeakMap();\n', file);
  return replaceOnce(src, '    this._colorFormatId = getColorFormatId(formats.join("|"));\n',
    '    const kept = this._weedFormatIds.get(renderTarget);\n' +
      '    let same = kept !== void 0 && kept.formats.length === formats.length;\n' +
      '    for (let i = 0; same && i < formats.length; i++) same = kept.formats[i] === formats[i];\n' +
      '    if (same) {\n      this._colorFormatId = kept.id;\n      return;\n    }\n' +
      '    this._colorFormatId = getColorFormatId(formats.join("|"));\n' +
      '    this._weedFormatIds.set(renderTarget, { formats: formats.slice(), id: this._colorFormatId });\n', file);
}

/**
 * N-470: on WebGPU Pixi caches the vertex buffers a draw binds by the geometry's layout key and the program's attribute
 * locations key, and the cached entry holds the program's attribute names. Neither key has the names, so two programs
 * with their attributes at the same locations, drawing geometries laid out alike, share one entry: the barrio's GPU
 * particle layer, whose mesh has aQuad alone where it reads its records from storage (E-570), was given the aPosition
 * of the light pass's quad drawn before it, and setGeometry read `geometry.attributes.aPosition.buffer` of undefined in
 * every frame. The locations key takes each attribute's name with its location (applied in patchPixiDrawGarbage's
 * onLoad of it).
 */
function attributeNamesKeyed(src, file) {
  return replaceOnce(src, '      keyGen[index++] = attribute.location;\n',
    '      keyGen[index++] = `${attributeKeys[i]}@${attribute.location}`;\n', file);
}

/**
 * N-458: Pixi's boot asks how many ifs a fragment shader takes by compiling ever smaller ones until one compiles. With the
 * WebGL context lost none does, the count reaches 0 and the loop never ends (a core at 100 %, the load waiting for ever):
 * it throws there instead, and the renderer's boot waits for the context (pixiWorker._startPixi).
 */
function patchPixiLostBoot() {
  return {
    name: 'patch-pixi-lost-boot',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]batcher[\\/]gl[\\/]utils[\\/]checkMaxIfStatementsInShader\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '        maxIfs = maxIfs / 2 | 0;\n',
          '        maxIfs = maxIfs / 2 | 0;\n' +
            '        if (maxIfs === 0) throw new Error("Pixi: no fragment shader compiles (the WebGL context may be lost)");\n',
          file,
        ));
    },
  };
}

/**
 * E-575: a blend mode with dual-source blending, 'weed-multiply-add': colour = src0 + dst x src1 (alpha = src0's), the
 * light multiplied and the unshaded colour added in one draw (lightEdges.js). WebGL has it with WEBGL_blend_func_extended
 * (the map makes it where the context offers that), WebGPU with 'dual-source-blending' (requestGpuDevice.js asks for it);
 * State gives it an id of its own, so WebGPU's pipeline key tells it from 'normal'. A program using it declares
 * `#extension GL_EXT_blend_func_extended`, which GLSL ES 3.00 takes only before any other token: insertVersion moves
 * such lines right after the version line, where Pixi's precision lines would otherwise come before them (a program
 * without one is as before, byte for byte).
 */
function patchPixiDualSource() {
  return {
    name: 'patch-pixi-dual-source',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]state[\\/]State\.mjs$/, (src, file) =>
        replaceOnce(src, '  max: 10\n};\n', '  max: 10,\n  "weed-multiply-add": 11\n};\n', file));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]state[\\/]GpuBlendModesToPixi\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '\nexport { GpuBlendModesToPixi };\n',
          '\nGpuBlendModesToPixi["weed-multiply-add"] = {\n' +
            '  alpha: { srcFactor: "one", dstFactor: "zero", operation: "add" },\n' +
            '  color: { srcFactor: "one", dstFactor: "src1", operation: "add" }\n' +
            '};\n\nexport { GpuBlendModesToPixi };\n',
          file,
        ));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]state[\\/]mapWebGLBlendModesToPixi\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '  return blendMap;\n}\n',
          '  const dualSource = gl.getExtension("WEBGL_blend_func_extended");\n' +
            '  if (dualSource) blendMap["weed-multiply-add"] = [gl.ONE, dualSource.SRC1_COLOR_WEBGL, gl.ONE, gl.ZERO];\n' +
            '  return blendMap;\n}\n',
          file,
        ));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gl[\\/]shader[\\/]program[\\/]preprocessors[\\/]insertVersion\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '  return `#version 300 es\n${src}`;\n',
          '  const extensions = [];\n' +
            '  src = src.replace(/^[ \\t]*#extension[^\\n]*\\n/gm, (line) => {\n' +
            '    extensions.push(line);\n' +
            '    return "";\n' +
            '  });\n' +
            '  return "#version 300 es\\n" + extensions.join("") + src;\n',
          file,
        ));
    },
  };
}

/**
 * N-299: a stencil mode that marks where a draw draws, whatever is there: mode 6 ('always', 'replace' with the reference,
 * both faces) in the table both backends read their stencil modes from. Pixi's own are its masks' (equal and increment,
 * equal, not equal, ...); GlStencilSystem takes a mode's compare and pass op from this table, WebGPU's pipeline the whole
 * state, the mode in its global key (three bits: 6 fits). The entities draw their mark under it (lightEdges.js), set by
 * the engine's stencil steps (renderStep.js STENCIL_MARK).
 */
function patchPixiStencilMark() {
  return {
    name: 'patch-pixi-stencil-mark',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]state[\\/]GpuStencilModesToPixi\.mjs$/, (src, file) =>
        replaceOnce(
          src,
          '\nexport { GpuStencilModesToPixi };\n',
          '\n/** WeedJS (N-299): always, replace with the reference (scripts/buildPixi.mjs patchPixiStencilMark). */\n' +
            'GpuStencilModesToPixi[6] = {\n' +
            '  stencilFront: { compare: "always", passOp: "replace" },\n' +
            '  stencilBack: { compare: "always", passOp: "replace" }\n' +
            '};\n\nexport { GpuStencilModesToPixi };\n',
          file,
        ));
    },
  };
}

/**
 * E-464b: one command encoder a frame on WebGPU. Pixi makes an encoder, finishes it and submits it in every render call
 * (renderStart, postrender); the engine makes about ten a frame. The encoder system gets a `weedFrame` slot for the
 * engine's FrameEncoder (src/render/webgpu/frameEncoder.js): while a frame is open, a render call records into the
 * frame's encoder and submits nothing, and the encoder tells the frame what each pass uses (its bind groups, vertex and
 * index buffers, attachments) and its stencil reference. Pixi's uniform batch, written from offset 0 in every render
 * call, keeps its offsets for the whole frame instead and uploads only what a call added (no command has used those
 * bytes yet); it holds twice the bytes, so a frame flushes it before a render call could run out of what one call had.
 * The uniform batch's onLoad also applies webgpu-pass-garbage's part of it (uniformBatchPatched), with or without this.
 */
function patchPixiFrameEncoder() {
  return {
    name: 'patch-pixi-frame-encoder',
    setup(build) {
      if (on('frame-encoder')) {
        patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]GpuEncoderSystem\.mjs$/, (src, file) => {
          src = replaceOnce(src, '    this._renderer = renderer;\n    for (let i = 0; i < 16; i++) {\n',
            '    this._renderer = renderer;\n    this.weedFrame = null;\n    this.commandEncoder = null;\n' +
              '    this.renderPassEncoder = null;\n    this._passEncoder = null;\n    for (let i = 0; i < 16; i++) {\n', file);
          src = replaceOnce(src, '  renderStart() {\n    this.commandFinished = new Promise(',
            '  renderStart() {\n    if (this.weedFrame !== null && this.weedFrame.renderStart()) return;\n    this.commandFinished = new Promise(', file);
          src = replaceOnce(src,
            '    this._passEncoder = this.commandEncoder.beginRenderPass(gpuRenderTarget.descriptor);\n    this.renderPassEncoder = this._passEncoder;\n',
            '    this._passEncoder = this.commandEncoder.beginRenderPass(gpuRenderTarget.descriptor);\n    this.renderPassEncoder = this._passEncoder;\n' +
              '    if (this.weedFrame !== null) this.weedFrame.passBegun();\n', file);
          src = replaceOnce(src, '  setStencilReference(stencilReference) {\n',
            '  setStencilReference(stencilReference) {\n    if (this.weedFrame !== null) this.weedFrame.stencilSet(stencilReference);\n', file);
          // The buffer's upload first, then the pass read: an upload that splits the pass sets the buffer on the new one.
          src = replaceOnce(src,
            '    this._boundVertexBuffer[index] = buffer;\n' +
              '    this.renderPassEncoder.setVertexBuffer(index, this._renderer.buffer.updateBuffer(buffer));\n',
            '    this._boundVertexBuffer[index] = buffer;\n' +
              '    if (this.weedFrame !== null) this.weedFrame.useBuffer(buffer);\n' +
              '    const gpuBuffer = this._renderer.buffer.updateBuffer(buffer);\n' +
              '    this.renderPassEncoder.setVertexBuffer(index, gpuBuffer);\n', file);
          src = replaceOnce(src,
            '    this.renderPassEncoder.setIndexBuffer(this._renderer.buffer.updateBuffer(buffer), indexFormat);\n',
            '    if (this.weedFrame !== null) this.weedFrame.useBuffer(buffer);\n' +
              '    const gpuBuffer = this._renderer.buffer.updateBuffer(buffer);\n' +
              '    this.renderPassEncoder.setIndexBuffer(gpuBuffer, indexFormat);\n', file);
          src = replaceOnce(src, '    slot.entry = bindGroup._gpuEntry;\n',
            '    slot.entry = bindGroup._gpuEntry;\n    if (this.weedFrame !== null) this.weedFrame.useBindGroup(bindGroup);\n', file);
          return replaceOnce(src, '  postrender() {\n    this.finishRenderPass();\n',
            '  postrender() {\n    this.finishRenderPass();\n    if (this.weedFrame !== null && this.weedFrame.postrender()) return;\n', file);
        });
        // The batches' texture groups go to the pass straight from the adaptor, not through the encoder's setBindGroup.
        patchModule(build, /[\\/]rendering[\\/]batcher[\\/]gpu[\\/]GpuBatchAdaptor\.mjs$/, (src, file) =>
          replaceOnce(src, '    encoder.renderPassEncoder.setBindGroup(1, gpuBindGroup);\n',
            '    encoder.renderPassEncoder.setBindGroup(1, gpuBindGroup);\n' +
              '    if (encoder.weedFrame !== null) encoder.weedFrame.useBindGroup(batch.bindGroup);\n', file));
      }
      if (on('frame-encoder') || on('webgpu-pass-garbage')) {
        patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]GpuUniformBatchPipe\.mjs$/, uniformBatchPatched);
      }
      if (on('frame-encoder')) {
        patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]buffer[\\/]UboBatch\.mjs$/, (src, file) =>
          replaceOnce(src, '    this.data = new Float32Array(65535);\n', '    this.data = new Float32Array(65535 * 2);\n', file));
      }
    },
  };
}

/**
 * Pixi's uniform batch with E-485's bind group lookup (webgpu-pass-garbage) and E-464b's offsets kept for the frame
 * (frame-encoder), each only in a build that has its family.
 */
function uniformBatchPatched(src, file) {
  const frame = on('frame-encoder');
  const epochs = on('webgpu-pass-garbage');
  src = replaceOnce(src, '    this._renderer = renderer;\n    this._batchBuffer = new UboBatch(',
    '    this._renderer = renderer;\n' + (frame ? '    this.weedUploaded = 0;\n' : '') + (epochs ? '    this.weedEpoch = 1;\n' : '') +
      '    this._batchBuffer = new UboBatch(', file);
  if (epochs) {
    // E-485: a group's bind group in this render call is stamped on the group with the call's epoch, not kept in a
    // dictionary made again at each render call's end (an object and its grown properties a call).
    src = replaceOnce(src,
      '    if (!duplicate && this._bindGroupHash[group.uid]) {\n      return this._bindGroupHash[group.uid];\n    }\n',
      '    if (!duplicate && group.weedBatchEpoch === this.weedEpoch) {\n      return group.weedBatchGroup;\n    }\n', file);
    src = replaceOnce(src,
      '    this._bindGroupHash[group.uid] = this._getBindGroup(offset / minUniformOffsetAlignment);\n' +
        '    return this._bindGroupHash[group.uid];\n',
      '    group.weedBatchEpoch = this.weedEpoch;\n' +
        '    group.weedBatchGroup = this._getBindGroup(offset / minUniformOffsetAlignment);\n' +
        '    return group.weedBatchGroup;\n', file);
    src = replaceOnce(src, '    this._bindGroupHash = /* @__PURE__ */ Object.create(null);\n    this._batchBuffer.clear();\n',
      '    this.weedEpoch++;\n    this._batchBuffer.clear();\n', file);
  }
  if (!frame) return src;
  return replaceOnce(src, '  renderEnd() {\n    this._uploadBindGroups();\n    this._resetBindGroups();\n  }\n',
    '  renderEnd() {\n' +
      '    const frame = this._renderer.encoder.weedFrame;\n' +
      '    if (frame !== null && frame.active) {\n' +
      '      this.weedUpload();\n' +
      (epochs ? '      this.weedEpoch++;\n' : '      this._bindGroupHash = /* @__PURE__ */ Object.create(null);\n') +
      '      return;\n' +
      '    }\n' +
      '    this._uploadBindGroups();\n    this._resetBindGroups();\n  }\n' +
      '  /** E-464b: the bytes added since the last upload, in the buffer as laid out and in the shifted copies. */\n' +
      '  weedUpload() {\n' +
      '    const from = this.weedUploaded;\n' +
      '    const to = this._batchBuffer.byteIndex;\n' +
      '    if (to <= from) return;\n' +
      '    const frame = this._renderer.encoder.weedFrame;\n' +
      '    const bufferSystem = this._renderer.buffer;\n' +
      '    const data = this._batchBuffer.data;\n' +
      '    frame.writeUnused(bufferSystem.getGPUBuffer(this._buffers[0]), from, data.buffer, data.byteOffset + from, to - from);\n' +
      '    const start = from > minUniformOffsetAlignment ? from : minUniformOffsetAlignment;\n' +
      '    for (let i = 1; i < this._buffers.length && to > start; i++) {\n' +
      '      frame.writeUnused(bufferSystem.getGPUBuffer(this._buffers[i]), start - minUniformOffsetAlignment, data.buffer, data.byteOffset + start, to - start);\n' +
      '    }\n' +
      '    this.weedUploaded = to;\n' +
      '  }\n' +
      '  /** E-464b: the frame was submitted: the batch starts again at offset 0. */\n' +
      '  weedReset() {\n' +
      '    this._batchBuffer.clear();\n' +
      '    this.weedUploaded = 0;\n' +
      '  }\n',
    file);
}

/**
 * E-485: Pixi's WebGPU passes without garbage. Each pass built its descriptor anew (a map's closure and array, an
 * attachment object a colour target, the depth attachment, the descriptor, a result pair, the open pass's record) and
 * the uniform batch's groups get the fields its bind group cache stamps on them in their constructor. WebGPU reads a
 * pass descriptor when the pass begins, so each render target keeps one and fills it in place; a field the pass does
 * not set is undefined, which WebGPU reads as absent. The family's parts in other files are applied by the onLoad
 * already there (esbuild takes the first that answers), in a build that has the family: the uniform batch's bind group
 * lookup (uniformBatchPatched) and a pass's colour format id (colorFormatsKept).
 */
function patchPixiWebGpuPassGarbage() {
  return {
    name: 'patch-pixi-webgpu-pass-garbage',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]shader[\\/]UniformGroup\.mjs$/, (src, file) =>
        replaceOnce(src, '    this.isUniformGroup = true;\n',
          '    this.isUniformGroup = true;\n    this.weedBatchEpoch = 0;\n    this.weedBatchGroup = null;\n', file));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]renderTarget[\\/]GpuRenderTarget\.mjs$/, (src, file) =>
        replaceOnce(src, 'class GpuRenderTarget {\n  constructor() {\n',
          'class GpuRenderTarget {\n  constructor() {\n    this.weedDescriptor = null;\n', file));
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]renderTarget[\\/]GpuRenderTargetAdaptor\.mjs$/, (src, file) => {
        src = replaceOnce(src, '    this._activePass = null;\n  }\n  init(',
          '    this._activePass = null;\n' +
            '    this._weedPass = { renderTarget: null, mipLevel: 0, layer: 0, depthStencil: false };\n' +
            '    this._weedBuilt = { descriptor: null, restore: null };\n' +
            '  }\n  init(', file);
        src = replaceOnce(src, '    this._activePass = { renderTarget, mipLevel, layer, depthStencil: hasDepthStencil };\n',
          '    const pass = this._weedPass;\n' +
            '    pass.renderTarget = renderTarget;\n    pass.mipLevel = mipLevel;\n    pass.layer = layer;\n' +
            '    pass.depthStencil = hasDepthStencil;\n    this._activePass = pass;\n', file);
        src = replaceOnce(src,
          '    const colorAttachments = renderTarget.colorAttachments.map(\n      (colorAttachment, i) => {\n',
          '    const weedDesc = gpuRenderTarget.weedDescriptor ?? (gpuRenderTarget.weedDescriptor = {\n' +
            '      colorAttachments: [], depthStencilAttachment: void 0, label: void 0, weedDepth: null });\n' +
            '    const sourceAttachments = renderTarget.colorAttachments;\n' +
            '    let colorAttachments = weedDesc.colorAttachments;\n' +
            '    if (colorAttachments.length !== sourceAttachments.length) {\n' +
            '      colorAttachments = weedDesc.colorAttachments = [];\n' +
            '      for (let i = 0; i < sourceAttachments.length; i++) {\n' +
            '        colorAttachments.push({ view: null, resolveTarget: void 0, storeOp: "store", loadOp: "load", depthSlice: void 0, clearValue: void 0 });\n' +
            '      }\n' +
            '    }\n' +
            '    for (let i = 0; i < sourceAttachments.length; i++) {\n      {\n        const colorAttachment = sourceAttachments[i];\n', file);
        src = replaceOnce(src,
          '        const baseAttachment = {\n' +
            '          view,\n' +
            '          resolveTarget,\n' +
            '          storeOp: transient ? "discard" : colorAttachment.storeOp ?? "store",\n' +
            '          loadOp\n' +
            '        };\n' +
            '        if (colorTexture.dimension === "3d") {\n' +
            '          baseAttachment.depthSlice = layer;\n' +
            '        }\n' +
            '        if (load) {\n' +
            '          baseAttachment.clearValue = [0, 0, 0, 0];\n' +
            '        } else if (loadOp === "clear") {\n' +
            '          baseAttachment.clearValue = colorAttachment.clearValue ?? clearValue ?? renderTargetSystem.defaultClearColor;\n' +
            '        }\n',
          '        const baseAttachment = colorAttachments[i];\n' +
            '        baseAttachment.view = view;\n' +
            '        baseAttachment.resolveTarget = resolveTarget;\n' +
            '        baseAttachment.storeOp = transient ? "discard" : colorAttachment.storeOp ?? "store";\n' +
            '        baseAttachment.loadOp = loadOp;\n' +
            '        baseAttachment.depthSlice = colorTexture.dimension === "3d" ? layer : void 0;\n' +
            '        baseAttachment.clearValue = load ? WEED_CLEAR_NONE : loadOp === "clear"' +
            ' ? colorAttachment.clearValue ?? clearValue ?? renderTargetSystem.defaultClearColor : void 0;\n', file);
        src = replaceOnce(src, '        return baseAttachment;\n      }\n    );\n', '      }\n    }\n', file);
        src = replaceOnce(src,
          '      depthStencilAttachment = {\n' +
            '        view: this._renderer.texture.getTextureRenderTargetView(\n' +
            '          attachment.texture,\n' +
            '          mipLevel,\n' +
            '          layer,\n' +
            '          attachment.viewDescriptor\n' +
            '        )\n' +
            '      };\n',
          '      depthStencilAttachment = weedDesc.weedDepth ?? (weedDesc.weedDepth = {\n' +
            '        view: null, stencilLoadOp: void 0, stencilStoreOp: void 0, stencilClearValue: void 0, stencilReadOnly: void 0,\n' +
            '        depthLoadOp: void 0, depthStoreOp: void 0, depthClearValue: void 0, depthReadOnly: void 0 });\n' +
            '      depthStencilAttachment.view = this._renderer.texture.getTextureRenderTargetView(\n' +
            '        attachment.texture, mipLevel, layer, attachment.viewDescriptor);\n' +
            '      depthStencilAttachment.stencilLoadOp = void 0;\n      depthStencilAttachment.stencilStoreOp = void 0;\n' +
            '      depthStencilAttachment.stencilClearValue = void 0;\n      depthStencilAttachment.stencilReadOnly = void 0;\n' +
            '      depthStencilAttachment.depthLoadOp = void 0;\n      depthStencilAttachment.depthStoreOp = void 0;\n' +
            '      depthStencilAttachment.depthClearValue = void 0;\n      depthStencilAttachment.depthReadOnly = void 0;\n', file);
        src = replaceOnce(src,
          '    const descriptor = {\n' +
            '      colorAttachments,\n' +
            '      depthStencilAttachment,\n' +
            '      label: renderTarget.label\n' +
            '    };\n' +
            '    return { descriptor, restore: restoreList };\n',
          '    weedDesc.depthStencilAttachment = depthStencilAttachment;\n' +
            '    weedDesc.label = renderTarget.label;\n' +
            '    const built = this._weedBuilt;\n' +
            '    built.descriptor = weedDesc;\n' +
            '    built.restore = restoreList;\n' +
            '    return built;\n', file);
        return replaceOnce(src, 'class GpuRenderTargetAdaptor {\n',
          '/** E-485: the clear value of an attachment opened with clear in place of load. */\n' +
            'const WEED_CLEAR_NONE = [0, 0, 0, 0];\n' +
            'class GpuRenderTargetAdaptor {\n', file);
      });
    },
  };
}

/**
 * E-660: a buffer whose owner says which bytes it has sent (`weedSent`, [first, end) in bytes; empty: Pixi's way) is made
 * unmapped at its first bind and gets only those bytes. Pixi makes a buffer with data mapped and copies the whole array
 * into it there: a GPU particle ring's recipes (18 MB at 524 288 particles a thread) cost the renderer about 20 ms at
 * the layer's first emit, most of it never sent yet. Sends before that bind only bump the update id (no listener yet);
 * after it they go out as Pixi's own ranges.
 */
function patchPixiSentRange() {
  return {
    name: 'patch-pixi-sent-range',
    setup(build) {
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]shared[\\/]buffer[\\/]Buffer\.mjs$/, (src, file) => {
        src = replaceOnce(src, '    this.shrinkToFit = shrinkToFit ?? true;\n  }\n',
          '    this.shrinkToFit = shrinkToFit ?? true;\n    this.weedSent = WEED_UNTRACKED;\n  }\n', file);
        return replaceOnce(src, 'class Buffer extends EventEmitter {\n',
          '/** E-660: a buffer whose sent bytes nobody tracks (scripts/buildPixi.mjs patchPixiSentRange). */\n' +
            'const WEED_UNTRACKED = new Uint32Array(0);\n' +
            'class Buffer extends EventEmitter {\n', file);
      });
      patchModule(build, /[\\/]rendering[\\/]renderers[\\/]gpu[\\/]buffer[\\/]GpuBufferSystem\.mjs$/, (src, file) =>
        replaceOnce(src,
          '  createGPUBuffer(buffer) {\n' +
            '    const gpuBuffer = this._gpu.device.createBuffer(buffer.descriptor);\n' +
            '    buffer._updateID = 0;\n' +
            '    if (buffer.data) {\n',
          '  createGPUBuffer(buffer) {\n' +
            '    const sent = buffer.weedSent;\n' +
            '    if (sent.length === 2) buffer.descriptor.mappedAtCreation = false;\n' +
            '    const gpuBuffer = this._gpu.device.createBuffer(buffer.descriptor);\n' +
            '    buffer._updateID = 0;\n' +
            '    if (sent.length === 2) {\n' +
            '      const data = buffer.data;\n' +
            '      if (data && sent[1] > sent[0]) {\n' +
            '        this._gpu.device.queue.writeBuffer(gpuBuffer, sent[0], data.buffer, data.byteOffset + sent[0], sent[1] - sent[0]);\n' +
            '      }\n' +
            '    } else if (buffer.data) {\n',
          file));
    },
  };
}

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: [path.join(root, 'scripts', 'buildPixiWorker.js')],
  bundle: true,
  format: 'esm',
  minify: true,
  outfile: args.out,
  plugins: [
    stubPixiBackends(), patchPixiDrawGarbage(), on('pass-garbage') && patchPixiPassGarbage(),
    on('parallel-links') && patchPixiParallelLinks(), patchPixiLostBoot(), patchPixiFrameEncoder(),
    on('dual-source') && patchPixiDualSource(), patchPixiStencilMark(),
    on('webgpu-pass-garbage') && patchPixiWebGpuPassGarbage(), on('sent-range') && patchPixiSentRange(),
  ].filter(Boolean),
  logLevel: 'info',
});

if (result.errors.length) process.exit(1);
if (args.skip.size !== 0) console.log(`buildPixi: without ${[...args.skip].join(', ')}`);
