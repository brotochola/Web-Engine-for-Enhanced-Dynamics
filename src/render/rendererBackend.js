/**
 * Renderer backend ('webgl' | 'webgpu') and shader-dialect checks.
 * Error messages are full sentences for scene authors.
 * DX-BACKENDDEFAULT: a scene that leaves renderer.backend unset (null) draws with WebGL, or with WebGPU where it needs
 * it (resolveDefaultRendererBackend, before the workers start).
 */

import { GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_ROW } from './gpuQueueLayout.js';
import { lookPassesOf } from './lookPassConfig.js';
import { pointwiseProblem } from './pointwisePass.js';

export const RENDERER_BACKEND_WEBGL = 'webgl';
export const RENDERER_BACKEND_WEBGPU = 'webgpu';
/** DX-BACKENDAUTO: WebGPU where it works, WebGL where it does not (resolveAutoRendererBackend, before the workers start). */
export const RENDERER_BACKEND_AUTO = 'auto';

export const Y_SORT_CPU = 'cpu';

export function errorYSortInvalid(value) {
  return `WeedJS: config.renderer.ySort must be true, "cpu", or false. Got ${JSON.stringify(value)}. Using false.`;
}

/**
 * CPU painter when on.
 * @param {unknown} value
 * @returns {false|'cpu'}
 */
export function normalizeYSort(value) {
  if (value === undefined || value === null || value === '' || value === false) return false;
  if (value === true || value === Y_SORT_CPU) return Y_SORT_CPU;
  console.error(errorYSortInvalid(value));
  return false;
}

export function ySortEnabled(mode) {
  return mode === Y_SORT_CPU || mode === true;
}

export const PACK_GPU_SPRITES_PRERENDER = 'preRender';
export const PACK_GPU_SPRITES_PIXI = 'pixi';
export const SORT_SPRITES_NONE = 'none';
export const SORT_SPRITES_PRERENDER = 'preRender';
export const SORT_SPRITES_PIXI = 'pixi';

export function errorPackGpuSpritesInvalid(value) {
  return `WeedJS: config.preRender.packGpuSprites must be "preRender" or "pixi". Got ${JSON.stringify(value)}.`;
}

export function errorSortSpritesInvalid(value) {
  return `WeedJS: config.preRender.sortSprites must be "none", "preRender", or "pixi". Got ${JSON.stringify(value)}.`;
}

/**
 * One owner for GPU sprite pack, one owner for the CPU painter. Never both sort.
 * @param {{ ySort?: unknown, packGpuSprites?: unknown, sortSprites?: unknown }} opts
 * @returns {{ packGpuSprites: 'preRender'|'pixi', sortSprites: 'none'|'preRender'|'pixi' }}
 */
export function resolveSpritePipeline(opts) {
  const o = opts || {};
  const yOn = ySortEnabled(o.ySort);

  let pack = o.packGpuSprites;
  if (pack === undefined || pack === null || pack === '') pack = PACK_GPU_SPRITES_PIXI;
  if (pack !== PACK_GPU_SPRITES_PRERENDER && pack !== PACK_GPU_SPRITES_PIXI) {
    throw new Error(errorPackGpuSpritesInvalid(pack));
  }
  // The painter goes where the pack is when the scene names no sorter.
  const defaultSort = !yOn ? SORT_SPRITES_NONE : pack === PACK_GPU_SPRITES_PIXI ? SORT_SPRITES_PIXI : SORT_SPRITES_PRERENDER;

  let sort = o.sortSprites;
  if (sort === undefined || sort === null || sort === '') sort = defaultSort;
  if (
    sort !== SORT_SPRITES_NONE &&
    sort !== SORT_SPRITES_PRERENDER &&
    sort !== SORT_SPRITES_PIXI
  ) {
    throw new Error(errorSortSpritesInvalid(sort));
  }

  if (!yOn) sort = SORT_SPRITES_NONE;

  if (sort === SORT_SPRITES_PIXI && pack === PACK_GPU_SPRITES_PRERENDER) {
    throw new Error(
      'WeedJS: config.preRender.sortSprites "pixi" needs packGpuSprites "pixi". Pre-render would pack rows that Pixi ignores.'
    );
  }
  if (sort === SORT_SPRITES_PRERENDER && pack === PACK_GPU_SPRITES_PIXI) {
    throw new Error(
      'WeedJS: config.preRender.sortSprites "preRender" needs packGpuSprites "preRender". The SoA is not permuted.'
    );
  }

  return { packGpuSprites: pack, sortSprites: sort };
}

const WGSL_RE = /@(?:vertex|fragment|compute)\b/;
const GLSL_RE = /(?:#version\s+\d+|gl_FragColor|gl_FragCoord|gl_Position|precision\s+(?:highp|mediump|lowp)\s+float|void\s+main\s*\()/;

export function dialectLabel(dialect) {
  if (dialect === 'wgsl') return 'WGSL';
  if (dialect === 'glsl') return 'GLSL';
  return 'unknown';
}

export function detectShaderDialectFromPath(path) {
  if (typeof path !== 'string' || !path) return null;
  const clean = path.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.wgsl')) return 'wgsl';
  if (clean.endsWith('.frag') || clean.endsWith('.vert') || clean.endsWith('.glsl')) return 'glsl';
  return null;
}

export function detectShaderDialectFromSource(source) {
  if (typeof source !== 'string' || !source.trim()) return null;
  const wgsl = WGSL_RE.test(source);
  const glsl = GLSL_RE.test(source);
  if (wgsl && !glsl) return 'wgsl';
  if (glsl && !wgsl) return 'glsl';
  if (wgsl && glsl) return 'wgsl';
  return null;
}

/**
 * @param {unknown} value
 * @returns {'webgl'|'webgpu'|'auto'|null} 'auto', and null for unset (undefined, null or ''), until the scene's init
 *   resolves them (resolveAutoRendererBackend, resolveDefaultRendererBackend); a check that meets null takes WebGL's side
 */
export function normalizeRendererBackend(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (value === RENDERER_BACKEND_WEBGL || value === RENDERER_BACKEND_WEBGPU || value === RENDERER_BACKEND_AUTO) {
    return value;
  }
  throw new Error(
    `WeedJS: config.renderer.backend must be "webgl", "webgpu" or "auto". Got "${value}". Set renderer.backend on the scene.`
  );
}

const LOOK_BOTH = Object.freeze({ wgsl: true, glsl: true });
const LOOK_NEITHER = Object.freeze({ wgsl: false, glsl: false });

/**
 * DX-BACKENDAUTO, DX-BACKENDDEFAULT: the versions a layer's look shader (its shader.fragment: an asset name, a path, or
 * { webgl, webgpu }) comes in: a map's webgpu and webgl entries, or a path's by its end (.wgsl; .frag, .vert, .glsl); a
 * path that says neither is read and told by its source (neither when it cannot be fetched). No look: both.
 * @returns {Promise<{ wgsl: boolean, glsl: boolean }>}
 */
async function lookVersions(fragment, shaderAssets, fetchText) {
  if (!fragment) return LOOK_BOTH;
  let entry = fragment;
  if (typeof fragment === 'string' && shaderAssets && Object.prototype.hasOwnProperty.call(shaderAssets, fragment)) {
    entry = shaderAssets[fragment];
  }
  if (entry && typeof entry === 'object') {
    return {
      wgsl: typeof entry.webgpu === 'string' && entry.webgpu !== '',
      glsl: typeof entry.webgl === 'string' && entry.webgl !== '',
    };
  }
  if (typeof entry !== 'string' || !entry) return LOOK_NEITHER;
  let dialect = detectShaderDialectFromPath(entry);
  if (!dialect) {
    try {
      dialect = detectShaderDialectFromSource(await fetchText(entry));
    } catch {
      dialect = null;
    }
  }
  return { wgsl: dialect === 'wgsl', glsl: dialect === 'glsl' };
}

async function fetchShaderText(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(String(res.status));
  return res.text();
}

/**
 * DX-BACKENDAUTO: renderer.backend 'auto' resolved before the workers start (the renderer's GPU is theirs): 'webgpu' when
 * the browser gives a WebGPU adapter and every layer's look shader has a WGSL version, else 'webgl' with one console
 * warning that says why. A compute layer requires WebGPU: without it the scene fails naming that layer.
 * @param {object} config the scene's config (renderer.backend 'auto')
 * @param {object} [shaderAssets] the scene's shader assets (static assets.shaders: a path or { webgl, webgpu } a name)
 * @param {{ gpu?: object|null, fetchText?: (path: string) => Promise<string>, warn?: (message: string) => void }} [env]
 *   navigator.gpu, a fetch of a shader's text and the warning's sink (tests pass their own)
 * @returns {Promise<'webgl'|'webgpu'>}
 */
export async function resolveAutoRendererBackend(config, shaderAssets = {}, env = {}) {
  const gpu = 'gpu' in env ? env.gpu : globalThis.navigator?.gpu;
  const fetchText = env.fetchText ?? fetchShaderText;
  const warn = env.warn ?? ((message) => console.warn(message));
  const layers = config?.layers || {};
  const names = Object.keys(layers);
  let why = null;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    why = 'this browser has no WebGPU';
  } else {
    let adapter = null;
    try {
      adapter = await gpu.requestAdapter();
    } catch {
      adapter = null;
    }
    if (!adapter) why = 'the browser gave no WebGPU adapter';
  }
  if (why === null) {
    for (const name of names) {
      for (const pass of lookPassesOf(layers[name]?.shader)) {
        if ((await lookVersions(pass.fragment, shaderAssets, fetchText)).wgsl) continue;
        why = `layer "${name}"'s look shader has no WGSL version`;
        break;
      }
      if (why !== null) break;
    }
  }
  if (why === null) return RENDERER_BACKEND_WEBGPU;
  const compute = names.find((name) => layers[name]?.shader?.compute);
  if (compute !== undefined) {
    throw new Error(
      `WeedJS: Layer "${compute}" uses a compute shader, which requires WebGPU, and renderer.backend "auto" cannot draw with WebGPU here: ${why}.`
    );
  }
  warn(`WeedJS: renderer.backend "auto" draws with WebGL: ${why}.`);
  return RENDERER_BACKEND_WEBGL;
}

/**
 * DX-BACKENDDEFAULT: renderer.backend left unset resolved before the workers start (the renderer's GPU is theirs):
 * 'webgl', unless the scene needs WebGPU: a layer with a compute shader, or a layer's look shader with a WGSL version and
 * no GLSL one (told by path, then by source, as 'auto' tells them). Then 'webgpu', with one console line that says why.
 * WebGL draws as fast or faster in the owner scenes on a GTX 1650, and in the fill-heavy ones on a Radeon iGPU (R-2082).
 * No adapter is asked for: a scene that needs WebGPU fails without it as one that sets 'webgpu' does.
 * @param {object} config the scene's config (renderer.backend unset)
 * @param {object} [shaderAssets] the scene's shader assets (static assets.shaders: a path or { webgl, webgpu } a name)
 * @param {{ fetchText?: (path: string) => Promise<string>, info?: (message: string) => void }} [env] a fetch of a
 *   shader's text and the line's sink (tests pass their own)
 * @returns {Promise<'webgl'|'webgpu'>}
 */
export async function resolveDefaultRendererBackend(config, shaderAssets = {}, env = {}) {
  const fetchText = env.fetchText ?? fetchShaderText;
  const info = env.info ?? ((message) => console.info(message));
  const layers = config?.layers || {};
  const names = Object.keys(layers);
  const compute = names.find((name) => layers[name]?.shader?.compute);
  let why = compute === undefined ? null : `layer "${compute}" has a compute shader`;
  for (let i = 0; why === null && i < names.length; i++) {
    for (const pass of lookPassesOf(layers[names[i]]?.shader)) {
      const versions = await lookVersions(pass.fragment, shaderAssets, fetchText);
      if (versions.glsl || !versions.wgsl) continue;
      why = `layer "${names[i]}"'s look shader has only a WGSL version`;
      break;
    }
  }
  if (why === null) return RENDERER_BACKEND_WEBGL;
  info(`WeedJS: the scene draws with WebGPU: renderer.backend is not set and ${why}.`);
  return RENDERER_BACKEND_WEBGPU;
}

/** WebGPU's default maxStorageBufferBindingSize: every device binds this much. */
export const WEBGPU_DEFAULT_STORAGE_BINDING = 134217728;

/**
 * E-162: the most queue rows indexed frames take, where every GPU the engine draws on holds their statics: on WebGPU
 * the rows of the default storage binding (2 796 202), on WebGL a texture of 4 096 rows of GPU_INDEXED_TEX_ROW statics
 * rows each, 3 072 texels wide (4 194 304; WebGL2 GPUs allow 4 096 texels a side and more). Past it the frames go split.
 */
export const INDEXED_SPRITES_MAX_WEBGPU = Math.floor(WEBGPU_DEFAULT_STORAGE_BINDING / (GPU_INDEXED_STATIC_FLOATS * 4));
export const INDEXED_SPRITES_MAX_WEBGL = 4096 * GPU_INDEXED_TEX_ROW;

/**
 * E-162: whether the main sprites go to the renderer as indexed frames when the painter's order moved: unless
 * renderer.indexedSprites is false, for a queue of `maxSprites` rows the backend surely holds.
 * @param {object} [renderer] config.renderer
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @returns {boolean}
 */
export function indexedSpritesEnabled(renderer, maxSprites) {
  if (!renderer || renderer.indexedSprites === false) return false;
  const webgpu = normalizeRendererBackend(renderer.backend) === RENDERER_BACKEND_WEBGPU;
  return (maxSprites | 0) <= (webgpu ? INDEXED_SPRITES_MAX_WEBGPU : INDEXED_SPRITES_MAX_WEBGL);
}

/**
 * E-187: the most keys a keyed batch's statics hold on the scene's backend (INDEXED_SPRITES_MAX_*: the rows every GPU
 * of that backend holds).
 * @param {object} [config] the scene's config
 * @returns {number}
 */
export function keyedStaticsMax(config) {
  return normalizeRendererBackend(config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU
    ? INDEXED_SPRITES_MAX_WEBGPU
    : INDEXED_SPRITES_MAX_WEBGL;
}

/**
 * E-177: whether Pixi draws the main sprites as keyed frames (their statics kept by entity on the GPU, the changed
 * ones scattered there: a draw into a texture on WebGL, a compute pass over a storage buffer on WebGPU, E-187): where
 * Pixi packs them (preRender.packGpuSprites 'pixi'), unless renderer.indexedSprites is false,
 * and when the backend's statics hold a row for every entity and every queue row (keyedStaticsMax).
 * @param {object} [config] the scene's config
 * @param {number} entities the scene's entities
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @returns {boolean}
 */
export function keyedSpritesEnabled(config, entities, maxSprites) {
  const renderer = config?.renderer;
  if (!renderer || renderer.indexedSprites === false) return false;
  if (config.preRender?.packGpuSprites !== 'pixi') return false;
  return (entities | 0) + (maxSprites | 0) <= keyedStaticsMax(config);
}

/**
 * E-188: whether a scene whose sprites go keyed (keyedSpritesEnabled) keys its decorations too, by pool slot past the
 * entities: when the statics also hold a row for every decoration slot.
 * @param {number} entities the scene's entities
 * @param {number} decorations decoration.maxDecorations
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @param {number} [max] the backend's keys (keyedStaticsMax; WebGL's by default)
 * @returns {boolean}
 */
export function keyedDecorationsFit(entities, decorations, maxSprites, max = INDEXED_SPRITES_MAX_WEBGL) {
  return (decorations | 0) > 0 && (entities | 0) + (decorations | 0) + (maxSprites | 0) <= max;
}

/**
 * E-194: whether a keyed scene keys its LiquidFun particles too, by particle index past the keyed decorations: when the
 * statics also hold a row for every particle LiquidFun may have.
 * @param {number} entities the scene's entities
 * @param {number} keyedDecorations the decoration slots keyed before them (0: none)
 * @param {number} liquidFun physics.liquidFun.maxCount
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @param {number} [max] the backend's keys (keyedStaticsMax; WebGL's by default)
 * @returns {boolean}
 */
export function keyedLiquidFunFit(entities, keyedDecorations, liquidFun, maxSprites, max = INDEXED_SPRITES_MAX_WEBGL) {
  return (liquidFun | 0) > 0
    && (entities | 0) + (keyedDecorations | 0) + (liquidFun | 0) + (maxSprites | 0) <= max;
}

/**
 * E-492: whether a keyed scene keys its particles too, by particle slot past the keyed decorations and LiquidFun
 * particles: when the statics also hold a row for every particle slot.
 * @param {number} entities the scene's entities
 * @param {number} keyedBefore the decoration slots and LiquidFun particles keyed before them (0: none)
 * @param {number} particles particle.maxParticles
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @param {number} [max] the backend's keys (keyedStaticsMax; WebGL's by default)
 * @returns {boolean}
 */
export function keyedParticlesFit(entities, keyedBefore, particles, maxSprites, max = INDEXED_SPRITES_MAX_WEBGL) {
  return (particles | 0) > 0 && (entities | 0) + (keyedBefore | 0) + (particles | 0) + (maxSprites | 0) <= max;
}

export function pixiRendererTypeName(type, RendererType) {
  if (RendererType) {
    if (type === RendererType.WEBGPU) return 'WEBGPU';
    if (type === RendererType.WEBGL) return 'WEBGL';
  }
  if (type === 2) return 'WEBGPU';
  if (type === 1) return 'WEBGL';
  return String(type);
}

export function errorPixiTypeMismatch(backend, actualName) {
  return new Error(
    `WeedJS: This scene requested renderer.backend "${backend}", but Pixi initialized as ${actualName}.`
  );
}

export function errorMissingGpuDevice() {
  return new Error(
    'WeedJS: This scene requested renderer.backend "webgpu", but a GPUDevice is missing. Set renderer.backend to "webgl" if this machine has no WebGPU, or check GPU support.'
  );
}

export function errorShaderFetchFailed(name, path, status) {
  return new Error(
    `WeedJS: Failed to load shader asset "${name}" from ${path} (HTTP ${status}). Check static.assets.shaders.`
  );
}

/**
 * A shader's text with LF line ends. A clone made with core.autocrlf (Git for Windows' default) or a file saved by a
 * Windows editor has CR LF, and the engine's rewrites find their lines by "\n" (spriteIndexed.js: 'void main() {\n'):
 * such a clone threw 'the sprite vertex shader needs one "void main() {"' (review N-169). GLSL and WGSL both read CR,
 * LF and CR LF as one line end, so the shader means the same.
 * @param {string} source
 * @returns {string}
 */
export function shaderSourceLf(source) {
  return source.indexOf('\r') < 0 ? source : source.replace(/\r\n?/g, '\n');
}

export function errorLookMissing(layerName, asset) {
  return new Error(
    `WeedJS: Layer "${layerName}" look shader "${asset}" was not loaded. Add it to static.assets.shaders.`
  );
}

export function errorComputeMissing(layerName, asset) {
  return new Error(
    `WeedJS: Layer "${layerName}" compute shader "${asset}" was not loaded. Add it to static.assets.shaders.`
  );
}

export function errorWebglCompute(layerName) {
  return new Error(
    `WeedJS: Layer "${layerName}" uses a compute shader, which requires WebGPU. This scene has renderer.backend "webgl". Set renderer.backend to "webgpu", or remove shader.compute from that layer.`
  );
}

export function errorPathBodyMismatch(asset, path, extDialect, bodyDialect) {
  return new Error(
    `WeedJS: Shader asset "${asset}" at ${path} does not match its contents (file looks like ${dialectLabel(extDialect)}, source looks like ${dialectLabel(bodyDialect)}). Fix the file or the path.`
  );
}

export function errorLookWrongBackend(layerName, asset, path, dialect, backend) {
  if (dialect === 'wgsl' && backend === RENDERER_BACKEND_WEBGL) {
    return new Error(
      `WeedJS: Layer "${layerName}" look shader "${asset}" is WGSL (${path}), but renderer.backend is "webgl". Point that asset at a .frag GLSL file, or set renderer.backend to "webgpu".`
    );
  }
  if (dialect === 'glsl' && backend === RENDERER_BACKEND_WEBGPU) {
    return new Error(
      `WeedJS: Layer "${layerName}" look shader "${asset}" is GLSL (${path}), but renderer.backend is "webgpu". Point that asset at a .wgsl file, or set renderer.backend to "webgl".`
    );
  }
  return new Error(
    `WeedJS: Layer "${layerName}" look shader "${asset}" (${path}) is not compatible with renderer.backend "${backend}".`
  );
}

export function errorComputeNotWgsl(layerName, asset, path) {
  return new Error(
    `WeedJS: Layer "${layerName}" compute shader "${asset}" must be WGSL. Got GLSL (${path}). Compute shaders only run on WebGPU.`
  );
}

export function errorCompileFailed(kind, asset, layerName, backendLabel, original) {
  const orig = original && original.message ? original.message : String(original || 'unknown error');
  return new Error(
    `WeedJS: Failed to compile ${kind} shader "${asset}" for layer "${layerName}" on ${backendLabel}: ${orig}`
  );
}

export function errorShaderMapMissingBackend(asset, backend) {
  return new Error(
    `WeedJS: Shader asset "${asset}" has no path for renderer.backend "${backend}". Use a string path or { webgl, webgpu }.`
  );
}

export function shaderFragmentKey(fragment, backend) {
  if (!fragment) return null;
  if (typeof fragment === 'string') return fragment;
  if (typeof fragment === 'object') {
    const key =
      backend === RENDERER_BACKEND_WEBGL
        ? 'webgl'
        : backend === RENDERER_BACKEND_WEBGPU
          ? 'webgpu'
          : null;
    const path = key && fragment[key];
    if (typeof path === 'string' && path) return path;
    throw errorShaderMapMissingBackend('fragment', backend || 'unspecified');
  }
  return null;
}

/**
 * Resolve a shader asset to a fetch path.
 * `shaderAssets[name]` may be a string or `{ webgl, webgpu }`.
 */
export function resolveShaderPath(asset, shaderAssets, backend) {
  const entry = shaderAssets && shaderAssets[asset];
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    const key =
      backend === RENDERER_BACKEND_WEBGL
        ? 'webgl'
        : backend === RENDERER_BACKEND_WEBGPU
          ? 'webgpu'
          : null;
    if (key && typeof entry[key] === 'string' && entry[key]) return entry[key];
    throw errorShaderMapMissingBackend(asset, backend || 'unspecified');
  }
  if (typeof asset === 'string' && (asset.includes('/') || asset.includes('.'))) return asset;
  return asset;
}

/**
 * Resolve dialect from path then body. Throws on path/body mismatch.
 * @returns {'wgsl'|'glsl'|null}
 */
export function resolveShaderDialect(asset, path, source) {
  const extDialect = detectShaderDialectFromPath(path);
  const bodyDialect = detectShaderDialectFromSource(source);
  if (extDialect && bodyDialect && extDialect !== bodyDialect) {
    throw errorPathBodyMismatch(asset, path, extDialect, bodyDialect);
  }
  return extDialect || bodyDialect;
}

export function collectComputeAssetNames(shader) {
  const names = [];
  const raw = shader?.compute;
  if (!raw) return names;
  if (typeof raw === 'string') {
    names.push(raw);
    return names;
  }
  if (typeof raw.source === 'string') names.push(raw.source);
  const passes = Array.isArray(raw.passes) ? raw.passes : [];
  for (let i = 0; i < passes.length; i++) {
    const src = passes[i]?.source;
    if (typeof src === 'string') names.push(src);
  }
  const seen = Object.create(null);
  const out = [];
  for (let i = 0; i < names.length; i++) {
    if (seen[names[i]]) continue;
    seen[names[i]] = 1;
    out.push(names[i]);
  }
  return out;
}

/**
 * The scene's backend checked at construction: 'webgl' with a compute layer throws; 'auto' and unset (null) pass, the
 * scene's init resolves them.
 * @returns {'webgl'|'webgpu'|'auto'|null}
 */
export function assertSceneRendererConfig(config) {
  const backend = normalizeRendererBackend(config?.renderer?.backend);
  const layers = config?.layers;
  if (backend === RENDERER_BACKEND_WEBGL && layers) {
    for (const name of Object.keys(layers)) {
      if (layers[name]?.shader?.compute) {
        throw errorWebglCompute(name);
      }
    }
  }
  if (config?.renderer) {
    config.renderer.ySort = normalizeYSort(config.renderer.ySort);
  }
  return backend;
}

export function assertLookShaderCompatible({ backend, layerName, asset, path, source }) {
  const dialect = resolveShaderDialect(asset, path, source);
  if (!dialect) {
    throw new Error(
      `WeedJS: Layer "${layerName}" look shader "${asset}" (${path}) could not be identified as GLSL or WGSL. Use a .frag file on WebGL or a .wgsl file on WebGPU.`
    );
  }
  if (backend === RENDERER_BACKEND_WEBGL && dialect !== 'glsl') {
    throw errorLookWrongBackend(layerName, asset, path, dialect, backend);
  }
  if (backend === RENDERER_BACKEND_WEBGPU && dialect !== 'wgsl') {
    throw errorLookWrongBackend(layerName, asset, path, dialect, backend);
  }
  return dialect;
}

export function assertComputeShaderCompatible({ layerName, asset, path, source }) {
  const dialect = resolveShaderDialect(asset, path, source);
  if (dialect !== 'wgsl') {
    throw errorComputeNotWgsl(layerName, asset, path || asset);
  }
  return dialect;
}

/**
 * After shader assets are fetched: look dialect vs backend, compute must be WGSL.
 */
export function assertLoadedShadersCompatible({ backend, layers, shaderAssets, loadedSources }) {
  if (!layers) return;
  const assets = shaderAssets || {};
  const loaded = loadedSources || {};
  for (const layerName of Object.keys(layers)) {
    const shader = layers[layerName]?.shader;
    if (!shader) continue;
    for (const pass of lookPassesOf(shader)) {
      const asset = shaderFragmentKey(pass.fragment, backend);
      const path = resolveShaderPath(asset, assets, backend);
      const source = loaded[asset];
      if (!source) throw errorLookMissing(layerName, asset);
      assertLookShaderCompatible({ backend, layerName, asset, path, source });
      if (shader.pointwise === true) {
        const problem = pointwiseProblem(source, backend === RENDERER_BACKEND_WEBGPU);
        if (problem !== null) throw new Error(`WeedJS: layer "${layerName}" is pointwise and ${problem} (shader "${asset}").`);
      }
    }
    if (shader.compute) {
      const names = collectComputeAssetNames(shader);
      for (let i = 0; i < names.length; i++) {
        const asset = names[i];
        const path = resolveShaderPath(asset, assets, backend);
        const source = loaded[asset];
        if (!source) throw errorComputeMissing(layerName, asset);
        assertComputeShaderCompatible({ layerName, asset, path, source });
      }
    }
  }
}
