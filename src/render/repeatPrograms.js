import { GlProgram, GpuProgram } from '../vendor/pixi.min.js';
import { WEED_REPEAT_GLSL, WEED_REPEAT_WGSL } from './shaderChunks.js';

/**
 * N-563: the second program of a sprite batch's passes, for the frames that hold a sprite whose texture repeats
 * (setTileWorld, setTileLocal). With mip levels the first one draws a line at every repeat's edge (shaderChunks.js
 * WEED_REPEAT_GLSL says why), and reading every sprite the right way costs the colour pass 2 to 68 % more: so a frame
 * with no such sprite draws with the first program, its text untouched, and one with some with this one.
 */

/**
 * An atlas read whose level the GPU takes from the place in the frame, as the sprites' passes write it: its mip bias, if
 * it has one.
 */
const GLSL_READ = /texture\(uTexture, (?:weedAt\(\)|vec3\(uvd?, vRepeat\.z\))(?:, (-?[\d.]+))?\)/g;
const WGSL_READ = /textureSample(?:Bias)?\(uTexture, uSampler, (?:weedUv\([^()]*\)|uvd?), weedPage\(in\.vRepeat\)(?:, (-?[\d.]+))?\)/g;

/**
 * N-663: any atlas read whose level the GPU takes from the place, however it is written, and its line. One left after the
 * rewrite is a form GLSL_READ or WGSL_READ does not know. The reads that choose their level (textureLod, textureGrad,
 * texelFetch; textureSampleLevel, textureSampleGrad, textureLoad: the shadow maps' cards) and the size queries are not.
 */
const GLSL_OWN_LEVEL = /[^\n]*\btexture(?:Proj)?(?:Offset)?\s*\(\s*uTexture\b[^\n]*/;
const WGSL_OWN_LEVEL = /[^\n]*\btextureSample(?:Bias)?\s*\(\s*uTexture\b[^\n]*/;
/** The name GlProgram.from puts in a WebGL program's text. */
const SHADER_NAME = /#define SHADER_NAME (\S+)/;

/**
 * A sprite's texel: weedRepeat's read where its texture repeats, the plain one anywhere else. The plain read stays out of
 * the branch: one that takes its own level inside it makes D3D run both sides for every sprite.
 */
const WEED_READ_GLSL = `${WEED_REPEAT_GLSL}
vec4 weedRead(float bias) {
  vec4 t = texture(uTexture, weedAt(), bias);
  vec2 dx = dFdx(vPlace) * exp2(bias);
  vec2 dy = dFdy(vPlace) * exp2(bias);
  if (max(vRepeat.x, vRepeat.y) > 0.5) t = weedRepeat(dx, dy);
  return t;
}
`;

/** WEED_READ_GLSL's WGSL twin, the varyings passed in. */
const WEED_READ_WGSL = `${WEED_REPEAT_WGSL}
fn weedRead(vAtlasUV: vec4<f32>, vRepeat: vec3<f32>, vPlace: vec2<f32>, bias: f32) -> vec4<f32> {
  var t = textureSampleBias(uTexture, uSampler, weedUv(vAtlasUV, vRepeat, vPlace), weedPage(vRepeat), bias);
  let dx = dpdx(vPlace) * exp2(bias);
  let dy = dpdy(vPlace) * exp2(bias);
  if (max(vRepeat.x, vRepeat.y) > 0.5) { t = weedRepeat(vAtlasUV, vRepeat, vPlace, dx, dy); }
  return t;
}
`;

/**
 * N-663: `read`, the text whose atlas reads `pattern` made weedRead's, or null where `source` has none; throws where a read
 * whose level the GPU takes is left (`ownLevel`), which would draw every frame with the first program and its line.
 */
function rewritten(source, read, ownLevel, pattern, name) {
  const left = ownLevel.exec(read);
  if (left !== null) {
    throw new Error(`WeedJS: ${name}: an atlas read the repeat program cannot rewrite (repeatPrograms.js ${pattern} knows `
      + `its forms; without it a repeated texture draws a line at each repeat's edge, N-563): ${left[0].trim()}`);
  }
  return read === source ? null : read;
}

/**
 * A sprite pass's fragment shader (GLSL) with its atlas reads made weedRead's, or null where it has none whose level the
 * GPU takes. Throws on such a read GLSL_READ does not know.
 * @param {string} fragment
 * @param {string} [name] the pass, for the error (the program's own name where GlProgram.from put it in)
 * @returns {string|null}
 */
export function repeatReadsGlsl(fragment, name = SHADER_NAME.exec(fragment)?.[1] ?? 'a sprite pass') {
  const read = fragment.replace(GLSL_READ, (_, bias) => `weedRead(${bias ?? '0.0'})`);
  const out = rewritten(fragment, read, GLSL_OWN_LEVEL, 'GLSL_READ', name);
  return out === null ? null : out.replace('void main() {', (main) => WEED_READ_GLSL + main);
}

/** repeatReadsGlsl's WGSL twin, over a sprite pass's module (its every entry point). */
export function repeatReadsWgsl(source, name = 'a sprite pass') {
  const read = source.replace(WGSL_READ, (_, bias) => `weedRead(in.vAtlasUV, in.vRepeat, in.vPlace, ${bias ?? '0.0'})`);
  const out = rewritten(source, read, WGSL_OWN_LEVEL, 'WGSL_READ', name);
  return out === null ? null : `${out}\n${WEED_READ_WGSL}`;
}

/** A WebGL program's second one, or null. */
function glTwin(program) {
  const fragment = repeatReadsGlsl(program.fragment);
  return fragment === null ? null : GlProgram.from({ vertex: program.vertex, fragment, name: 'sprites-repeat' });
}

/** A WebGPU program's second one (its bindings the same), or null. */
function gpuTwin(program) {
  const { vertex, fragment, layout, gpuLayout, name } = program;
  const source = repeatReadsWgsl(fragment.source, name);
  return source === null ? null : GpuProgram.from({
    vertex: { source: vertex.source === fragment.source ? source : vertex.source, entryPoint: vertex.entryPoint },
    fragment: { source, entryPoint: fragment.entryPoint },
    layout,
    gpuLayout,
    name: `${name}-repeat`,
  });
}

/**
 * The second programs of a renderer's sprite batches, each made the first time a frame asks for it and compiled away from
 * the frames (WebGL's links and WebGPU's pipelines run on the driver's threads: scripts/buildPixi.mjs weedLinkAhead,
 * weedTwinPipelines). Until one is ready its pass draws with the first program. They are Pixi's as the first ones are:
 * its caches keep them, and they go with the renderer. N-663: a pass whose atlas read the rewrite does not know throws as
 * its twin is made: on WebGL at load for the G-buffer's (prepare), else in the first frames that repeat a texture.
 * repeatPrograms.test.js makes the twin of every pass the engine builds.
 */
export class RepeatPrograms {
  /** @param {object} renderer Pixi's @param {boolean} useWebGpu */
  constructor(renderer, useWebGpu) {
    this._renderer = renderer;
    this._useWebGpu = useWebGpu;
    /** Program → { twin, ready }, each twin → the program it is of. */
    this._twins = new Map();
    this._plain = new Map();
    /** WebGL: the programs whose twin has drawn once (warm), and the shaders a warm draw lent a twin to, with their own. */
    this._warmed = new Set();
    this._lent = [];
  }

  /**
   * WebGL: starts the links of `shaders`' twins (null entries skipped), so a warm draw or a frame that repeats a texture
   * finds them linked. Made at load, they link with the scene's other programs (pixiWorker _linkProgramsAhead).
   * @param {Array} shaders
   */
  prepare(shaders) {
    if (this._useWebGpu) return;
    for (let i = 0; i < shaders.length; i++) {
      const program = shaders[i]?.glProgram;
      if (program && !this._twins.has(program) && !this._plain.has(program)) this._start(program);
    }
  }

  /**
   * WebGL: each of `shaders` whose program has not drawn yet gets its twin for one draw (unwarm puts the program back), so
   * the twin's first draw, which ANGLE compiles again for a program of two targets (0.2 to 0.3 s on the GPU process's
   * thread), comes with the program's own. Whether any did.
   * @param {Array} shaders
   * @returns {boolean}
   */
  warm(shaders) {
    if (this._useWebGpu) return false;
    const lent = this._lent;
    for (let i = 0; i < shaders.length; i++) {
      const shader = shaders[i];
      const program = shader.glProgram;
      if (this._plain.has(program) || this._warmed.has(program)) continue;
      this._warmed.add(program);
      if (!this._twins.has(program)) this._start(program);
      const twin = this._twins.get(program).twin;
      if (twin === null) continue;
      shader.glProgram = twin;
      lent.push(shader, program);
    }
    return lent.length > 0;
  }

  /** The programs warm lent a twin to, back. */
  unwarm() {
    const lent = this._lent;
    for (let i = 0; i < lent.length; i += 2) lent[i].glProgram = lent[i + 1];
    lent.length = 0;
  }

  /**
   * Each of `shaders` on its second program once that is ready (`repeats`), or back on its first one.
   * @param {Array} shaders a batch's Pixi Shaders, null where it has none
   * @param {boolean} repeats whether the frame to draw holds a texture that repeats
   */
  point(shaders, repeats) {
    const field = this._useWebGpu ? 'gpuProgram' : 'glProgram';
    // One a frame: the driver takes 36 ms of the frame that hands it a batch's nine.
    let mayStart = true;
    for (let i = 0; i < shaders.length; i++) {
      const shader = shaders[i];
      if (shader === null) continue;
      const program = shader[field];
      const plain = this._plain.get(program);
      if (repeats ? plain !== undefined : plain === undefined) continue;
      if (!repeats) {
        shader[field] = plain;
        continue;
      }
      const entry = this._twins.get(program);
      if (entry !== undefined) {
        if (this._isReady(program, entry)) shader[field] = entry.twin;
      } else if (mayStart) {
        mayStart = false;
        this._start(program);
      }
    }
  }

  /** Makes `program`'s second one; on WebGL its link starts. */
  _start(program) {
    const twin = this._useWebGpu ? gpuTwin(program) : glTwin(program);
    this._twins.set(program, { twin, ready: false });
    if (twin === null) return;
    this._plain.set(twin, program);
    if (!this._useWebGpu) this._renderer.shader.weedLinkAhead(twin);
  }

  /** Whether `program`'s second one can draw without a wait; on WebGPU its pipelines start the first time it is asked. */
  _isReady(program, entry) {
    if (entry.twin === null || entry.ready) return entry.ready;
    entry.ready = this._useWebGpu
      ? this._renderer.pipeline.weedTwinPipelines(program, entry.twin)
      : this._renderer.shader.weedLinksRunning() === 0;
    return entry.ready;
  }
}
