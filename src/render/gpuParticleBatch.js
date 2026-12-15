// The renderer's side of a GPU particle layer (LAYER_KIND.PARTICLES): an instanced quad a word of each writer ring's
// list (gpuParticleLayout.js). A word names its particle's call and its index in it, and the vertex shader draws the
// particle's numbers from the call's recipe and evaluates them at its age (src/shaders/gpuParticle.*).
//
// Each frame, per ring: the recipes of the calls published since the last one go to the GPU (gpuRingArray.js), the
// particles that count are listed (gpuParticleCalls.js: those of the calls that have not ended and can be in view), what
// is new in the list goes too, and one draw a pass draws it. In a scene whose particles light it, one draw more, into the
// light's target (gpuParticleLights.js).

import {
  Buffer,
  BufferUsage,
  Container,
  Geometry,
  GlProgram,
  GpuProgram,
  Mesh,
  Shader,
  State,
  TextureSource,
  UniformGroup,
} from '../vendor/pixi.min.js';
import { ATLAS_VIEW, whiteAtlasSource } from './atlasPages.js';
import { RingCalls } from './gpuParticleCalls.js';
import { GpuParticleEnds } from './gpuParticleEnds.js';
import {
  FLOOR_VIEW, GPU_PARTICLE_PASS, PARTICLE_PLACES_FRAGMENT, SORTED_PARTICLE_ENTRIES, gpuParticlePasses, particlePlacesVertex,
  particlePlacesWgsl, sortedParticleFragment, sortedParticleVertex, sortedParticleWgsl, unshadedParticleVertex, unshadedParticleWgsl,
  withoutUnshadedVertex, withoutUnshadedWgsl,
} from './gpuParticleDepth.js';
import { PARTICLE_LIGHT_ENTRY, PARTICLE_LIGHT_FRAGMENT, particleLightVertex, particleLightWgsl } from './gpuParticleLights.js';
import { GpuRingArray, RECIPES_SHAPE, WORDS_SHAPE } from './gpuRingArray.js';
import { releasePixiBindGroupsOnResource } from './releasePixiBindGroups.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { GpuParticles } from '../core/gpuParticles.js';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLAG, GPU_LANDING_TABLE, GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RING,
} from '../util/gpuParticleLayout.js';

/** Animation indices per row of the anim-start lookup (uAnimStart): gpuParticle.wgsl reads 64 as a mask and a shift. */
export const GPU_ANIM_LUT_WIDTH = 64;

const INF = Infinity;
const QUAD = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
const QUAD_INDEX = new Uint32Array([0, 1, 2, 0, 2, 3]);
const NO_LANDINGS_SHAPE = Object.freeze({ format: 'rgba32uint', channels: 4, texels: 1, rowShift: 0 });

/** DX-GPUDECALS: a ring's landing slots (GPU_LANDING_TABLE), a word a call row, as gpuRingArray.js sends an array. */
export const LANDING_SLOTS_SHAPE = Object.freeze({ format: 'r32uint', channels: 1, texels: 1, rowShift: GPU_LANDING_TABLE.SLOTS_ROW_SHIFT });

/**
 * WebGPU program: the sprite batch's bind groups plus, in group 2, the anim-start lookup (binding 4), the ring's words (5),
 * its recipes (6), the bullets' ends (7, gpuParticleEnds.js), its landing slots (8) and its landing table (9); a landing
 * stamp's (gpuParticleLandings.js) the decal pages' table too (10).
 * @param {typeof GpuProgram} GpuProgramClass
 * @param {string} source gpuParticle.wgsl
 * @param {string} fragEntry 'mainFrag', 'mainFragAdd', one of SORTED_PARTICLE_ENTRIES or PARTICLE_LIGHT_ENTRY
 * @param {string} name
 * @param {string} [vertEntry] the vertex entry: 'mainVert', or a landing's
 * @param {boolean} [pageTable] whether it reads the decal pages' table (a landing stamp)
 */
export function gpuParticleGpuProgram(GpuProgramClass, source, fragEntry, name, vertEntry = 'mainVert', pageTable = false) {
  if (!source) throw new Error('WeedJS: GPU particle WGSL was not loaded before GpuProgram creation.');
  const vf = gpuStageVF();
  const f = gpuStageF();
  const v = vf & ~f;
  const lookup = { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false };
  const words = { sampleType: 'uint', viewDimension: '2d', multisampled: false };
  const names = { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3, uAnimStart: 4, uWords: 5, uRecipes: 6, uEnds: 7, uLandingSlots: 8, uLandings: 9 };
  const group = [
    { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: ATLAS_VIEW, multisampled: false } },
    { binding: 1, visibility: f, sampler: { type: 'filtering' } },
    { binding: 2, visibility: vf, texture: lookup },
    { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
    { binding: 4, visibility: vf, texture: lookup },
    { binding: 5, visibility: v, buffer: { type: 'read-only-storage' } },
    { binding: 6, visibility: v, buffer: { type: 'read-only-storage' } },
    { binding: 7, visibility: v, buffer: { type: 'read-only-storage' } },
    { binding: 8, visibility: v, buffer: { type: 'read-only-storage' } },
    { binding: 9, visibility: v, texture: words },
  ];
  if (pageTable) {
    names.uPageTable = 10;
    group.push({ binding: 10, visibility: v, texture: words });
  }
  return GpuProgramClass.from({
    name,
    vertex: { source, entryPoint: vertEntry },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(names),
    gpuLayout: [...pixiGroupsGpuLayout(), group],
  });
}

/**
 * DX-GPUDECALS: what a ring binds as its landing table until it has one (a ring with no call that stays on the floor, or
 * particle.decals off): one RGBA32UI texel that nothing reads. WebGL makes it as the ring's arrays are made (an integer
 * texture in the top units, N-109).
 * @param {import('./gpuRingArray.js').RingTextures|null} textures WebGL's; null on WebGPU
 * @param {string} label
 */
export function noLandingTable(textures, label) {
  const source = textures !== null ? textures.make(NO_LANDINGS_SHAPE, 1, label) : TextureSource.from({
    resource: new Uint32Array(4), width: 1, height: 1, format: 'rgba32uint', scaleMode: 'nearest', addressMode: 'clamp-to-edge',
    autoGenerateMipmaps: false, label,
  });
  source.autoGarbageCollect = false;
  return source;
}

/**
 * Animation index -> the atlas lookup's texture id (0 = `whiteTexture`).
 * Packed RGBA32F, the id in red, GPU_ANIM_LUT_WIDTH per row.
 * @param {number[]} animationFrameStart
 * @param {number} whiteTexture
 * @returns {{ data: Float32Array, width: number, height: number }}
 */
export function packAnimStartLookup(animationFrameStart, whiteTexture) {
  const n = Math.max(1, animationFrameStart?.length | 0);
  const height = Math.max(1, Math.ceil(n / GPU_ANIM_LUT_WIDTH));
  const data = new Float32Array(GPU_ANIM_LUT_WIDTH * height * 4).fill(-1);
  for (let a = 0; a < n; a++) {
    const id = a === 0 ? whiteTexture : animationFrameStart[a];
    data[a * 4] = Number.isFinite(id) ? id : -1;
  }
  return { data, width: GPU_ANIM_LUT_WIDTH, height };
}

/** One ring's draw state on the renderer: a mesh a pass, all over the same list of particles. */
class RingDraw {
  /**
   * @param {object} ring one of GpuParticles' rings
   * @param {{ kind: string, container: Container, state: State, program: GlProgram|GpuProgram }[]} passes the layer's draws
   * @param {object} resources the layer's shader resources; the ring adds its own
   * @param {object} uniforms the uniforms of the ring's group, every shader's of it: the clock is set once a frame
   * @param {string} label
   * @param {import('./gpuRingArray.js').RingTextures|null} textures WebGL's; null on WebGPU
   */
  constructor(ring, passes, resources, uniforms, label, textures) {
    this.ring = ring;
    this.label = label;
    this.calls = new RingCalls(ring);
    this.words = new GpuRingArray(this.calls.words, WORDS_SHAPE, `${label}-words`, textures);
    this.recipes = new GpuRingArray(ring.recipeBits, RECIPES_SHAPE, `${label}-recipes`, textures);
    /**
     * DX-GPUDECALS: each call row's first slot in the ring (GPU_LANDING_TABLE), for the particles that stay on the floor:
     * gpuParticleLandings.js writes and sends those rows. The texture has its storage from its first send (E-647).
     */
    this.landingSlots = new Uint32Array(ring.callRows);
    this.slots = new GpuRingArray(this.landingSlots, LANDING_SLOTS_SHAPE, `${label}-landing-slots`, textures);
    /** Its landing table: the ring's own once it has a call that stays on the floor (setLandingTable), or none. */
    this.landings = resources.uLandings;
    /** What it binds for none (the layer's noLandingTable): setLandingTable(noLandings) before the ring's own goes. */
    this.noLandings = resources.uLandings;
    /** The landings' shaders over the ring, whose textures follow its own (setTextures): gpuParticleLandings.js's. */
    this.followers = [];
    /** This frame's clock on the ring's epoch, as the shaders have it: the last frame's now (prevNow), and now. */
    this.clocks = new Float32Array(2);
    /** Whether destroy() ran: gpuParticleLandings.js lets go of what it made for the ring then. */
    this.destroyed = false;
    this.uniforms = new UniformGroup(uniforms);
    this.geometry = new Geometry({
      attributes: { aQuad: { buffer: new Buffer({ data: QUAD, usage: BufferUsage.VERTEX }), format: 'float32x2', stride: 8, offset: 0 } },
      indexBuffer: new Buffer({ data: QUAD_INDEX, usage: BufferUsage.INDEX }),
    });
    this.geometry.instanceCount = 0;
    this.meshes = passes.map(({ container, state, program }) => {
      const shader = new Shader({
        [textures === null ? 'gpuProgram' : 'glProgram']: program,
        resources: {
          ...resources, uniforms: this.uniforms, uWords: this.words.source, uRecipes: this.recipes.source, uLandingSlots: this.slots.source,
        },
      });
      const mesh = new Mesh({ geometry: this.geometry, shader, state });
      mesh.blendMode = state.blendMode;
      mesh.cullable = false;
      mesh.visible = false;
      container.addChild(mesh);
      return mesh;
    });
    /** The one of them that draws the particles' lights: the last, in a scene that has them. */
    this.light = passes[passes.length - 1].kind === GPU_PARTICLE_PASS.LIGHT ? this.meshes[passes.length - 1] : null;
    /** DX-GPUBULLETS: the sim ms the last unshaded call this ring took ends (the unshaded pass runs until then). */
    this.unshadedUntil = new Float64Array(1).fill(-Infinity);
  }

  /** The calls of rows [from, from + n) (absolute), sent this frame: the latest end of those that are unshaded. */
  _noteUnshaded(from, n) {
    const { recipeBits, calls, callRows, epoch } = this.ring;
    const until = this.unshadedUntil;
    for (let k = 0; k < n; k++) {
      const row = (from + k) & (callRows - 1);
      if ((recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.EASES] & GPU_FLAG.UNSHADED) === 0) continue;
      const end = epoch[0] + calls[row * GPU_CALL_WORDS + GPU_CALL.END_F];
      if (end > until[0]) until[0] = end;
    }
  }

  /** Rebind the atlas, its lookup and the anim-start lookup, in its draws and in its landings'. */
  setTextures(atlasSource, lutSource, animStartSource) {
    for (const { shader: { resources } } of this.meshes) bindTextures(resources, atlasSource, lutSource, animStartSource);
    for (let k = 0; k < this.followers.length; k++) bindTextures(this.followers[k].resources, atlasSource, lutSource, animStartSource);
  }

  /** DX-GPUDECALS: the landing table every draw of the ring reads (gpuParticleLandings.js makes it and lets it go). */
  setLandingTable(source) {
    this.landings = source;
    for (let p = 0; p < this.meshes.length; p++) this.meshes[p].shader.resources.uLandings = source;
  }

  /**
   * Send the calls published since the last frame and what is new in this one's list; how many particles are in it. A
   * call leaves the list once it ended by `ended` (sim ms): with particle.decals the last frame's clock, so a particle that
   * stays on the floor is drawn on the frame whose window holds its landing (gpuParticleLandings.js), however late in it
   * its call ends.
   */
  update(info, ended, view) {
    const { header, callRows } = this.ring;
    // DX-GPCLEAR: the mark first, so that it is never past the calls read after it.
    const cleared = Atomics.load(header, GPU_RING.CLEARED) >>> 0;
    const calls = Atomics.load(header, GPU_RING.CALLS) >>> 0;
    if (calls === 0) return 0;
    const list = this.calls;
    // A renderer that was away for more than the ring holds sends the ring.
    const rows = Math.min((calls - list.taken) >>> 0, callRows);
    this.recipes.send((calls - rows) >>> 0, rows);
    this._noteUnshaded((calls - rows) >>> 0, rows);
    const fitted = list.left === 0;
    list.list(calls, ended, view, Atomics.load(header, GPU_RING.EPOCH_GEN) >>> 0, cleared);
    if (fitted && list.left > 0) {
      GpuParticles.lost(info, this.ring, `has more particles alive in view than this ring draws (${this.ring.capacity}): the oldest are left out.`);
    }
    this.words.send(list.changedFrom, list.count - list.changedFrom);
    this.geometry.instanceCount = list.count;
    const shows = list.count > 0;
    for (let p = 0; p < this.meshes.length; p++) this.meshes[p].visible = shows;
    if (this.light !== null) this.light.visible = shows && list.lit();
    return list.count;
  }

  destroy() {
    for (const mesh of this.meshes) {
      const shader = mesh.shader;
      mesh.destroy();
      shader.destroy();
    }
    this.geometry.destroy(true);
    // DX-GPUDECALS: its followers (the landings' draws, which gpuParticleLandings.js lets go of the next frame) bind its
    // recipes and slots too: their bind groups go first (N-475: a buffer destroyed while bound warns).
    if (this.followers.length > 0) {
      releasePixiBindGroupsOnResource(this.recipes.source);
      releasePixiBindGroupsOnResource(this.slots.source);
    }
    this.words.destroy();
    this.recipes.destroy();
    this.slots.destroy();
    this.followers.length = 0;
    this.destroyed = true;
  }
}

/** The atlas, its lookup and the anim-start lookup into a shader's resources: those given. */
function bindTextures(resources, atlasSource, lutSource, animStartSource) {
  if (atlasSource) {
    resources.uTexture = atlasSource;
    resources.uSampler = atlasSource.style;
  }
  if (lutSource) resources.uTexLut = lutSource;
  if (animStartSource) resources.uAnimStart = animStartSource;
}

export class GpuParticleLayerBatch {
  /**
   * @param {object} opts
   * @param {object} opts.info GpuParticles.layerOf(...) of this layer
   * @param {import('./gpuRingArray.js').RingTextures|null} opts.textures WebGL's; null draws with WebGPU
   * @param {object} opts.shaders the Pixi worker's engine shaders
   * @param {object} opts.atlasSource
   * @param {object} opts.lutSource
   * @param {object} opts.animStartSource
   * @param {GpuParticleEnds} [opts.ends] the bullets' ends, every layer's (DX-GPUBULLETS); none: one of its own, empty
   * @param {string} opts.blendMode Pixi blend mode name ('normal', 'add', ...)
   * @param {boolean} [opts.additive] color-only output (an additive layer drawn on the stage)
   * @param {boolean} [opts.pixelSnap]
   * @param {boolean} [opts.sorted] the layer stands among the entities (gpuParticleDepth.js: the passes it draws in), not at
   *   its zIndex; setFloorView gives it the view
   * @param {boolean} [opts.look] the layer has a look shader
   * @param {boolean} [opts.unshaded] the layer stands under the light: its unshaded particles may be drawn on the canvas
   *   after it (GPU_PARTICLE_PASS.UNSHADED), and its other passes leave them out then (setUnshadedAfterLight)
   * @param {number|null} [opts.lightsScaleY] in a scene whose particles light it, the floor's y scale: their pools'
   * @param {boolean} [opts.decals] particle.decals is on: a particle that stays on the floor is drawn until a frame stamps
   *   it (gpuParticleLandings.js); off, it is gone as one that despawns
   * @param {number} [opts.lastFrameMs] the clock of the frame before its first (sim ms), where batches drew the layer's rings
   *   before this one (the layers made again): its first frame's window starts there, so no landing is stamped again
   *   and no stamped particle drawn again; -Infinity (none) by default
   * @param {string} [opts.label]
   */
  constructor(opts) {
    const { info, textures, blendMode = 'normal', lightsScaleY = null } = opts;
    this.info = info;
    this.decals = !!opts.decals;
    this.sorted = !!opts.sorted;
    this.look = !!opts.look;
    this.label = opts.label || `gpu-particles-${info.name}`;
    this.pixelSnap = !!opts.pixelSnap;
    /** The layer's draws (GPU_PARTICLE_PASS), each with its container: one, or a sorted layer's two; then the lights'. */
    this.passes = gpuParticlePasses(this.sorted, this.look, !!opts.additive).map((kind) => this._pass(kind, blendMode, opts));
    /**
     * DX-GPUBULLETS: its unshaded particles' draw. N-670: on the canvas after the light (the lighting draws its container),
     * with the layer's blend, as its colour draws would.
     */
    this.unshaded = opts.unshaded ? this._pass(GPU_PARTICLE_PASS.UNSHADED, blendMode, opts) : null;
    if (this.unshaded !== null) this.passes.push(this.unshaded);
    /** Their lights' draw, the last of them: its container is drawn into the light's target. Null: they light nothing. */
    this.light = lightsScaleY === null ? null : this._pass(GPU_PARTICLE_PASS.LIGHT, 'add', opts);
    if (this.light !== null) this.passes.push(this.light);
    /** What the caller puts on the stage or draws into the layer's picture: the first pass's. */
    this.container = this.passes[0].container;
    /** Particles the last frame drew: none alive in view is 0. */
    this.drawnParticles = 0;
    /** N-670: whether its unshaded particles are drawn after the light, not in its other passes (setUnshadedAfterLight). */
    this.unshadedAfterLight = false;
    /** A sorted layer's floor span (pixelDepth.js pixelDepthTerms): setFloorView. */
    this._floorTerms = new Float32Array(4);
    const atlas = opts.atlasSource || whiteAtlasSource();
    /** A table of ends of its own where it was given none (a layer drawn alone: tests, tools), released with it. */
    this._ownEnds = opts.ends ? null : new GpuParticleEnds(null, textures);
    const ends = opts.ends ?? this._ownEnds;
    /** DX-GPUDECALS: the landing table its rings bind until one has its own (noLandingTable), released with it. */
    this._noLandings = noLandingTable(textures, `${this.label}-no-landings`);
    const resources = {
      uTexture: atlas, uSampler: atlas.style, uTexLut: opts.lutSource, uAnimStart: opts.animStartSource, uEnds: ends.source,
      uLandings: this._noLandings,
    };
    this.rings = info.rings.map((ring, r) => new RingDraw(
      ring, this.passes, resources, this._uniforms(lightsScaleY ?? 1, ring.capacity), `${this.label}-ring${r}`, textures,
    ));
    /** The clock of the last frame it was updated (sim ms; -Infinity before the first): the frame's prevNow. */
    this._prevClock = new Float64Array(1).fill(opts.lastFrameMs ?? -INF);
  }

  /** One of the layer's draws: where its meshes go, how they blend and take the depth (gpuParticleDepth.js), its program. */
  _pass(kind, blendMode, opts) {
    const container = new Container();
    container.label = kind === GPU_PARTICLE_PASS.COLOUR ? this.label : `${this.label}-${kind}`;
    const state = new State();
    state.blend = true;
    state.blendMode = blendMode;
    state.depthTest = kind === GPU_PARTICLE_PASS.SOLID || kind === GPU_PARTICLE_PASS.SOFT || (kind === GPU_PARTICLE_PASS.UNSHADED && this.sorted);
    state.depthMask = kind === GPU_PARTICLE_PASS.SOLID;
    state.culling = false;
    return { kind, container, state, program: this._program(kind, opts) };
  }

  _program(kind, opts) {
    const { shaders } = opts;
    const lights = kind === GPU_PARTICLE_PASS.LIGHT;
    const additive = opts.additive && !lights;
    const name = `${this.label}-${kind}`;
    const places = kind === GPU_PARTICLE_PASS.PLACES;
    const unshaded = kind === GPU_PARTICLE_PASS.UNSHADED;
    // N-670: beside an UNSHADED pass, the colour and the places leave the unshaded particles out while it draws them.
    const shaded = !!opts.unshaded && !lights && !unshaded;
    // Its pixels have a depth of their own. (A look layer's picture is drawn as any other's.)
    const deep = kind === GPU_PARTICLE_PASS.SOLID || kind === GPU_PARTICLE_PASS.SOFT;
    if (opts.textures === null) {
      let source = shaders.gpuParticle;
      if (source && lights) return gpuParticleGpuProgram(GpuProgram, particleLightWgsl(source), PARTICLE_LIGHT_ENTRY, name);
      if (source && unshaded) {
        return gpuParticleGpuProgram(GpuProgram, unshadedParticleWgsl(source, this.sorted), additive ? 'mainFragAdd' : 'mainFrag', name);
      }
      if (source && shaded) source = withoutUnshadedWgsl(source);
      if (source && places) source = particlePlacesWgsl(source);
      else if (source && deep) source = sortedParticleWgsl(source, kind);
      return gpuParticleGpuProgram(GpuProgram, source, additive ? 'mainFragAdd' : SORTED_PARTICLE_ENTRIES[kind] || 'mainFrag', name);
    }
    let vertex = shaders.gpuParticleVert;
    let fragment = additive ? shaders.gpuParticleFragAdd : shaders.gpuParticleFrag;
    if (!vertex || !fragment) throw new Error('WeedJS: GPU particle GLSL was not loaded before GlProgram creation.');
    if (unshaded) {
      vertex = unshadedParticleVertex(vertex, this.sorted);
    } else if (lights) {
      vertex = particleLightVertex(vertex);
      fragment = PARTICLE_LIGHT_FRAGMENT;
    } else if (places) {
      vertex = particlePlacesVertex(vertex);
      fragment = PARTICLE_PLACES_FRAGMENT;
    } else if (deep) {
      vertex = sortedParticleVertex(vertex, kind);
      if (!additive) fragment = sortedParticleFragment(fragment, kind);
    }
    if (shaded) vertex = withoutUnshadedVertex(vertex);
    return GlProgram.from({ vertex, fragment, name });
  }

  _uniforms(floorScaleY, capacity) {
    const { growth, fade } = this.info;
    const uniforms = {
      uGpuParticles: { value: new Float32Array(4), type: 'vec4<f32>' },
      // w: whether the unshaded particles are drawn after the light (N-670: setUnshadedAfterLight), 1 or 0.
      uTowardsCamera: { value: new Float32Array([growth, fade, floorScaleY, 0]), type: 'vec4<f32>' },
      // DX-GPUDECALS: the last frame's now on the ring's epoch (prevNow), particle.decals 1 or 0, the ring's slot mask.
      uLanding: { value: new Float32Array([-INF, this.decals ? 1 : 0, capacity - 1, 0]), type: 'vec4<f32>' },
    };
    if (this.sorted) uniforms.uDepth = { value: this._floorTerms, type: 'vec4<f32>' };
    if (this.sorted && this.look) uniforms.uPlacesPad = { value: 0, type: 'f32' };
    return uniforms;
  }

  /** DX-GPUBULLETS: whether an unshaded particle of the layer may be alive at sim ms `now`. */
  unshadedLive(now) {
    if (this.unshaded === null) return false;
    for (let r = 0; r < this.rings.length; r++) if (this.rings[r].unshadedUntil[0] > now) return true;
    return false;
  }

  /** Rebind the atlas, its lookup and the anim-start lookup (they are rebuilt when spritesheets load). */
  setTextures(atlasSource, lutSource, animStartSource) {
    for (const r of this.rings) r.setTextures(atlasSource, lutSource, animStartSource);
  }

  /**
   * N-670: whether its unshaded particles are drawn on the canvas after the light this frame (its UNSHADED pass, which the
   * lighting draws there), which its other passes then leave out (withoutUnshadedVertex: uTowardsCamera.w); otherwise
   * they draw them, lit.
   * @param {boolean} on
   */
  setUnshadedAfterLight(on) {
    if (this.unshadedAfterLight === on) return;
    this.unshadedAfterLight = on;
    for (let r = 0; r < this.rings.length; r++) {
      const group = this.rings[r].uniforms;
      group.uniforms.uTowardsCamera[3] = on ? 1 : 0;
      group.update();
    }
  }

  /**
   * A sorted layer's view this frame.
   * @param {Float32Array} view its floor span (pixelDepth.js pixelDepthTerms), the zIndex band it stands in, and the world
   *   px a particle is widened by in the places' texture (FLOOR_VIEW)
   */
  setFloorView(view) {
    const terms = this._floorTerms;
    for (let k = 0; k < 4; k++) terms[k] = view[k];
    for (let r = 0; r < this.rings.length; r++) {
      const group = this.rings[r].uniforms;
      group.uniforms.uGpuParticles[3] = view[FLOOR_VIEW.BAND];
      if (this.look) group.uniforms.uPlacesPad = view[FLOOR_VIEW.PAD];
      group.update();
    }
  }

  /** `box` (min x, min y, max x, max y of the world) grown to hold the particles this frame draws. */
  growBox(box) {
    for (let r = 0; r < this.rings.length; r++) {
      const { count, box: own } = this.rings[r].calls;
      if (count === 0) continue;
      for (let k = 0; k < 2; k++) {
        box[k] = Math.min(box[k], own[k]);
        box[k + 2] = Math.max(box[k + 2], own[k + 2]);
      }
    }
  }

  /**
   * Send what was emitted since the last frame, and set what every ring draws in this one and its clock.
   * @param {Float64Array} clock clock[0] is Time.simNowMs (Time.readSimNowInto): a typed array, since a double
   *   passed to a call TurboFan does not inline is boxed
   * @param {Float32Array} view min x, min y, max x, max y of the world in view
   */
  update(clock, view) {
    let drawn = 0;
    const prev = this._prevClock;
    if (prev[0] > clock[0]) prev[0] = -INF; // a clock that went back (another scene's): no last frame
    // DX-GPUDECALS: with decals, a call is drawn until the last frame's clock is past its end (RingDraw.update).
    const ended = this.decals && prev[0] > -INF ? prev : clock;
    for (let r = 0; r < this.rings.length; r++) {
      const draw = this.rings[r];
      // DX-GPUDECALS: the frame's window on the ring's epoch, every frame, as f32s: this frame's now is the next one's
      // prevNow to the bit while the epoch stays (gpuParticleLandings.js reads them).
      const epoch = draw.ring.epoch[0];
      draw.clocks[0] = prev[0] - epoch;
      draw.clocks[1] = clock[0] - epoch;
      const particles = draw.update(this.info, ended, view);
      if (particles === 0) continue;
      const group = draw.uniforms.uniforms;
      const u = group.uGpuParticles;
      u[0] = draw.clocks[1];
      u[1] = this.pixelSnap ? 1 : 0;
      u[2] = this.info.heightScaleY; // DX-WORLD3D 1e: a heighted particle is drawn z times it higher
      group.uLanding[0] = draw.clocks[0];
      draw.uniforms.update();
      drawn += particles;
    }
    prev[0] = clock[0];
    this.drawnParticles = drawn;
  }

  destroy() {
    for (const r of this.rings) r.destroy();
    this.rings.length = 0;
    for (const pass of this.passes) pass.container.destroy({ children: false });
    // DX-GPUDECALS: the landings' draws of its rings may bind these still (see RingDraw.destroy).
    if (this._ownEnds !== null) {
      releasePixiBindGroupsOnResource(this._ownEnds.source);
      this._ownEnds.destroy();
    }
    releasePixiBindGroupsOnResource(this._noLandings);
    this._noLandings.destroy();
  }
}
