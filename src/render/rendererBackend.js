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
export function errorYSortInvalid(value) {
  return `WeedJS: config.renderer.ySort must be true or false. Got ${JSON.stringify(value)}.`;
}

/**
 * The painter (by foot Y) when on. Anything but true and false (unset is false) throws.
 * @param {unknown} value
 * @returns {boolean}
 */
export function normalizeYSort(value) {
  if (value === undefined || value === null || value === '' || value === false) return false;
  if (value === true) return true;
  throw new Error(errorYSortInvalid(value));
}

export function ySortEnabled(mode) {
  return mode === true;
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
 * @returns {'webgl'|'webgpu'|null} null for unset (undefined, null or ''), until the scene's init resolves it
 *   (resolveDefaultRendererBackend); a check that meets null takes WebGL's side
 */
export function normalizeRendererBackend(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (value === RENDERER_BACKEND_WEBGL || value === RENDERER_BACKEND_WEBGPU) {
    return value;
  }
  throw new Error(
    `WeedJS: config.renderer.backend must be "webgl" or "webgpu" (or unset). Got "${value}". Set renderer.backend on the scene.`
  );
}

const LOOK_BOTH = Object.freeze({ wgsl: true, glsl: true });
const LOOK_NEITHER = Object.freeze({ wgsl: false, glsl: false });

/**
 * DX-BACKENDDEFAULT: the versions a layer's look shader (its shader.fragment: an asset name, or
 * { webgl, webgpu }) comes in: a map's webgpu and webgl entries, or a path's by its end (.wgsl; .frag, .vert, .glsl); a
 * path that says neither is read and told by its source (neither when it cannot be fetched). No look: both.
 * @returns {Promise<{ wgsl: boolean, glsl: boolean }>}
 */
async function lookVersions(fragment, shaderAssets, fetchText) {
  if (!fragment) return LOOK_BOTH;
  let entry = fragment;
  if (typeof fragment === 'string') {
    // A string names an assets.shaders entry; one that names none is not loaded, and the load says so (errorLookMissing).
    if (!shaderAssets || !Object.prototype.hasOwnProperty.call(shaderAssets, fragment)) return LOOK_NEITHER;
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
 * DX-BACKENDDEFAULT: renderer.backend left unset resolved before the workers start (the renderer's GPU is theirs):
 * 'webgl', unless the scene needs WebGPU: a layer with a compute shader, or a layer's look shader with a WGSL version and
 * no GLSL one (told by path, then by source). Then 'webgpu', with one console line that says why.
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

/** WebGPU's default maxStorageBufferBindingSize: every device binds at least this much. */
export const WEBGPU_DEFAULT_STORAGE_BINDING = 134217728;
/** The largest texture side WebGL2 GPUs the engine draws on all allow, which it counted on before it asked the GPU. */
export const WEBGL_DEFAULT_TEXTURE_SIDE = 4096;
/** WebGPU's default maxTextureDimension2D: every device allows at least this side. */
export const WEBGPU_DEFAULT_TEXTURE_SIDE = 8192;

/**
 * The largest 2D texture side the scene's backend allows: the GPU's own (gpuLimits.js maxTextureSize), or the portable
 * side when the GPU was not asked. The light-data texture is a column a light, so it is also the most lights a frame.
 * @param {object} [config] the scene's config
 * @param {object|null} [limits] the GPU's limits
 * @returns {number}
 */
export function textureSideMax(config, limits = null) {
  const own = typeof limits?.maxTextureSize === 'number' && limits.maxTextureSize > 0 ? limits.maxTextureSize : 0;
  if (own > 0) return own;
  return normalizeRendererBackend(config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU
    ? WEBGPU_DEFAULT_TEXTURE_SIDE
    : WEBGL_DEFAULT_TEXTURE_SIDE;
}

/** A statics row's texels a texture row holds: GPU_INDEXED_TEX_ROW rows of three RGBA32UI texels (3 072 texels wide). */
const STATICS_TEXTURE_WIDTH = GPU_INDEXED_TEX_ROW * (GPU_INDEXED_STATIC_FLOATS / 4);
const STATICS_ROW_BYTES = GPU_INDEXED_STATIC_FLOATS * 4;

/**
 * E-162: the most statics rows indexed and keyed frames take on a GPU with only the portable limits (what the engine
 * assumed before it asked the GPU; keyedStaticsMax gives a real GPU's): on WebGPU the whole texture rows of the default
 * storage binding (2 795 520), on WebGL a texture of 4 096 rows of GPU_INDEXED_TEX_ROW statics rows each, 3 072 texels
 * wide (4 194 304).
 */
export const INDEXED_SPRITES_MAX_WEBGPU =
  Math.floor(WEBGPU_DEFAULT_STORAGE_BINDING / STATICS_ROW_BYTES / GPU_INDEXED_TEX_ROW) * GPU_INDEXED_TEX_ROW;
export const INDEXED_SPRITES_MAX_WEBGL = WEBGL_DEFAULT_TEXTURE_SIDE * GPU_INDEXED_TEX_ROW;

const positive = (v) => (typeof v === 'number' && v > 0 ? v : 0);

/** A count with its thousands apart ("1 048 575"), for a message. */
function spaced(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * E-187: the most statics rows (whole texture rows of GPU_INDEXED_TEX_ROW) the scene's backend holds, from the GPU's own
 * limits (gpuLimits.js: { maxStorageBytes, maxBufferBytes, maxTextureSize }; a field it lacks, or no limits at all,
 * counts the portable ones). WebGPU: the storage binding, within the buffer size, over a row's bytes. WebGL: the texture's
 * rows, MAX_TEXTURE_SIZE of them, when the texture's width fits it (0 when it does not).
 * @param {object} [config] the scene's config
 * @param {object|null} [limits] the GPU's limits
 * @returns {number}
 */
export function keyedStaticsMax(config, limits = null) {
  if (normalizeRendererBackend(config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU) {
    const binding = positive(limits?.maxStorageBytes) || WEBGPU_DEFAULT_STORAGE_BINDING;
    const buffer = positive(limits?.maxBufferBytes);
    const bytes = buffer > 0 ? Math.min(binding, buffer) : binding;
    return Math.floor(bytes / STATICS_ROW_BYTES / GPU_INDEXED_TEX_ROW) * GPU_INDEXED_TEX_ROW;
  }
  const side = positive(limits?.maxTextureSize) || WEBGL_DEFAULT_TEXTURE_SIDE;
  return side >= STATICS_TEXTURE_WIDTH ? side * GPU_INDEXED_TEX_ROW : 0;
}

/** What holds the statics, for a message: the limit the rows come from, and whose it is. */
function staticsLimitText(config, limits) {
  const whose = limits ? 'this GPU' : "the portable limits (the GPU's own could not be read)";
  if (normalizeRendererBackend(config?.renderer?.backend) === RENDERER_BACKEND_WEBGPU) {
    const binding = positive(limits?.maxStorageBytes) || WEBGPU_DEFAULT_STORAGE_BINDING;
    const buffer = positive(limits?.maxBufferBytes);
    const bytes = buffer > 0 ? Math.min(binding, buffer) : binding;
    return `WebGPU's storage binding on ${whose} (${spaced(bytes)} bytes, ${STATICS_ROW_BYTES} a row)`;
  }
  const side = positive(limits?.maxTextureSize) || WEBGL_DEFAULT_TEXTURE_SIDE;
  return `WebGL's texture on ${whose} (MAX_TEXTURE_SIZE ${spaced(side)}, ${spaced(STATICS_TEXTURE_WIDTH)} texels wide)`;
}

/**
 * E-177, E-188, E-194, E-492: the rows the keyed statics table needs: a key for each entity, decoration slot, LiquidFun
 * particle and particle slot, then one slot for each row of the queue (a row without a key); DX-ONEPATH step 2: and of
 * each custom sprite layer's queue (`layerRows`, their rows together).
 * @param {{ entities: number, decorations?: number, liquidFun?: number, particles?: number, maxSprites: number, layerRows?: number }} parts
 * @returns {number}
 */
export function keyedStaticsNeed(parts) {
  return (parts.entities | 0) + (parts.decorations | 0) + (parts.liquidFun | 0) + (parts.particles | 0) + (parts.maxSprites | 0)
    + (parts.layerRows | 0);
}

/**
 * The load error for a scene whose keyed statics table does not fit the GPU (no frame goes split for it), or null: what
 * it needs (each part), what the GPU holds, and what to lower.
 * @param {object} config the scene's config
 * @param {{ entities: number, decorations?: number, liquidFun?: number, particles?: number, maxSprites: number }} parts
 * @param {object|null} [limits] the GPU's limits (gpuLimits.js)
 * @returns {string|null}
 */
export function keyedStaticsError(config, parts, limits = null) {
  const need = keyedStaticsNeed(parts);
  const max = keyedStaticsMax(config, limits);
  if (need <= max) return null;
  const list = [
    [parts.entities, 'entities'], [parts.decorations, 'decoration slots'], [parts.liquidFun, 'LiquidFun particles'],
    [parts.particles, 'particle slots'], [parts.maxSprites, 'queue rows (renderer.maxVisibleRenderables)'],
    [parts.layerRows, "custom layers' rows (their maxItems)"],
  ].filter(([n]) => (n | 0) > 0).map(([n, what]) => `${spaced(n)} ${what}`).join(' + ');
  return `WeedJS: the scene's sprites need ${spaced(need)} rows in the keyed statics table (${list}), but ${staticsLimitText(config, limits)} holds `
    + `${spaced(max)}. Lower the entity pools, decoration.maxDecorations, particle.maxParticles, physics.liquidFun.maxCount, `
    + "renderer.maxVisibleRenderables or the custom layers' maxItems.";
}

/** keyedStaticsError, thrown. */
export function assertKeyedStaticsFit(config, parts, limits = null) {
  const why = keyedStaticsError(config, parts, limits);
  if (why !== null) throw new Error(why);
}

/**
 * The load error for a keyed table of `keyRows` rows the device Pixi drew with cannot hold (the page asked a GPU that
 * is not the one the renderer got), or null.
 * @param {boolean} webgpu
 * @param {number} keyRows
 * @param {object|null} limits the device's limits (gpuLimits.js limitsOfRenderer)
 * @returns {string|null}
 */
export function keyedRowsDeviceError(webgpu, keyRows, limits) {
  const config = { renderer: { backend: webgpu ? RENDERER_BACKEND_WEBGPU : RENDERER_BACKEND_WEBGL } };
  const max = keyedStaticsMax(config, limits);
  if ((keyRows | 0) <= max) return null;
  return `WeedJS: the keyed statics table has ${spaced(keyRows)} rows, but ${staticsLimitText(config, limits)} holds ${spaced(max)}. `
    + 'Lower the entity pools, decoration.maxDecorations, particle.maxParticles, physics.liquidFun.maxCount or renderer.maxVisibleRenderables.';
}

/**
 * E-162: whether the main sprites go to the renderer as indexed frames when the painter's order moved: whenever there is
 * a renderer config. A queue of `maxSprites` rows the backend does not hold is a load error.
 * @param {object} [renderer] config.renderer
 * @param {number} maxSprites the queue's rows (maxVisibleRenderables)
 * @param {object|null} [limits] the GPU's limits (gpuLimits.js)
 * @returns {boolean}
 */
export function indexedSpritesEnabled(renderer, maxSprites, limits = null) {
  if (!renderer) return false;
  const config = { renderer };
  const max = keyedStaticsMax(config, limits);
  if ((maxSprites | 0) > max) {
    throw new Error(`WeedJS: the indexed sprite frames need ${spaced(maxSprites)} statics rows (renderer.maxVisibleRenderables), but `
      + `${staticsLimitText(config, limits)} holds ${spaced(max)}. Lower the entity pools, decoration.maxDecorations, particle.maxParticles `
      + 'or renderer.maxVisibleRenderables.');
  }
  return true;
}

/**
 * E-177: whether Pixi draws the main sprites as keyed frames (their statics kept by entity on the GPU, the changed
 * ones scattered there: a draw into a texture on WebGL, a compute pass over a storage buffer on WebGPU, E-187), whenever
 * there is a renderer config. DX-ONEPATH step 1(c): whichever worker packs them (preRender.packGpuSprites 'pixi',
 * or 'preRender': pre-render runs the same keyed kernel and Pixi uploads what it wrote). The table's size is a load
 * error when it does not fit (assertKeyedStaticsFit), never a reason to draw split.
 * @param {object} [config] the scene's config
 * @returns {boolean}
 */
export function keyedSpritesEnabled(config) {
  const renderer = config?.renderer;
  if (!renderer) return false;
  const pack = config.preRender?.packGpuSprites;
  return pack === 'pixi' || pack === 'preRender';
}

/**
 * DX-ONEPATH step 1(c): whether pre-render runs the keyed pack (keyed frames, preRender.packGpuSprites 'preRender'): its
 * GPU queue buffers then hold each frame's keyed rows, slots and updates, with room for an update a row.
 * @param {object} [config] the scene's config
 * @returns {boolean}
 */
export function preRenderKeyedPack(config) {
  return keyedSpritesEnabled(config) && config.preRender.packGpuSprites === 'preRender';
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
 * The scene's backend checked at construction: 'webgl' with a compute layer throws; unset (null) passes, the scene's
 * init resolves it.
 * @returns {'webgl'|'webgpu'|null}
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
    // DX-FLOORNORMALS: a shader floor's normals, checked as its fragment.
    if (shader.normalFragment) {
      const asset = shaderFragmentKey(shader.normalFragment, backend);
      const path = resolveShaderPath(asset, assets, backend);
      const source = loaded[asset];
      if (!source) throw errorLookMissing(layerName, asset);
      assertLookShaderCompatible({ backend, layerName, asset, path, source });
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
