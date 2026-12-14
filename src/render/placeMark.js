/**
 * The place mark: where each pixel of the sprites stands on the floor, in the target's depth, for the GPU particles that
 * stand among them (a layer's `sortWithEntities`: sortedParticles.js, whose pixels test it). It is a draw of its own over
 * the entities' instances, after their colour draws, colour off: each solid pixel (alpha 0.5 and up, lightEdges.js
 * entityMarkGlsl) writes the floor place of the sprite it belongs to, whatever the depth held, in the painter's order, so
 * a pixel keeps the place of the sprite on top there. No colour draw changes, so neither does the order among sprites, and
 * the caller shows it only while such a layer has live particles. A sprite that reaches none of them is left out (uParticles,
 * the box they are in): no pixel of theirs reads its place.
 *
 * On the canvas, for a view whose entities write no pixel depth (pixelDepth.js: an oblique camera with height maps, faces or
 * walls writes its own, which the particles test as it is). N-665: and in the unshaded target in any view (its twin,
 * `unshadedHost`), which holds none of the canvas's depth: the unshaded particles drawn there again test it, so what stands
 * in front of them hides them there as on the canvas. With pixel depth it gives a sprite's every pixel its foot's place, as
 * an upright sprite's pixels have; a roof or a wall seen from its side stands nearer there than on the canvas, so an
 * unshaded particle just behind its foot takes the light there instead of glowing. The depth is pixelDepth.js's formula,
 * at band 0 and painter step 0, of the line the painter sorted the sprite by:
 *   - an entity's sprite: its lower edge (util/sortIndexByKey.js spriteSortFootY);
 *   - a piece character's layer: its root's y;
 *   - a decoration: its depth foot code (N-450), or its y;
 *   - anything else (a particle's row): its y.
 * A sprite under zIndex 0 stands behind every particle (depth 1) and one over it in front of them (depth 0): instances are
 * in the painter's order, so two of their indexes tell the three apart (entityZones).
 */
import { Container, GlProgram, GpuProgram, Mesh, Shader, State, UniformGroup } from '../vendor/pixi.min.js';
import { glProgramFrom } from './webgl/glProgram.js';
import { instancedSpriteIndexedGpuProgram } from './webgpu/instancedSpriteWgsl.js';
import { spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from './spriteIndexed.js';
import { ENTITY_MARK_ENTRY, entityMarkGlsl, entityMarkWgsl } from './lightEdges.js';
import { gbufAttributeGlsl, gbufAttributeWgsl } from './faceMap.js';
import { DEPTH_FOOT_GLSL, DEPTH_FOOT_WGSL, DEPTH_FORMULA_FACES, PIXEL_DEPTH_FLOOR_STEPS } from './pixelDepth.js';
import { replaceOnce } from './shaderEdit.js';
import { RenderStep } from './renderStep.js';

/** An instance index past every frame's: no sprite stands over zIndex 0. */
export const NO_ZONE = 16777216;

/**
 * The instances' three zones by zIndex, from their rows in the painter's order: out[0] the first instance at zIndex 0 or
 * over, out[1] the first over it, out[2] how many zIndex values the frame has under 0 (the pixel depth's band of zIndex 0,
 * gbufWord.js, 7 at most).
 * A key is zIndex * band + y * 128 (orderSortKey), so a sprite at zIndex 0 past the world's edges lands in the next zone
 * over, where it stands behind or in front of the particles as its y already says.
 * @param {Float32Array} out
 * @param {Uint32Array} rowWords each instance's queue row, its low 24 bits
 * @param {number} count
 * @param {Float32Array} sortKey the queue's keys, by row
 * @param {number} band zSortBand
 * @param {Float64Array} [decoKeys] E-203: each decoration slot's painter key (decorationChunks.js keyOf), for the
 *   instances drawn from the decorations' copy (row word DECO_ROW_MARK | slot), merged at their float32 key
 */
export function entityZones(out, rowWords, count, sortKey, band, decoKeys = NO_DECO_KEYS) {
  const start = firstAtKey(rowWords, count, sortKey, decoKeys, 0, 0);
  out[0] = start;
  out[1] = firstAtKey(rowWords, count, sortKey, decoKeys, band, start);
  let under = 0;
  for (let i = 0; i < start && under < 7; under++) {
    const z = Math.floor(instanceKey(rowWords[i], sortKey, decoKeys) / band);
    i = firstAtKey(rowWords, start, sortKey, decoKeys, (z + 1) * band, i + 1);
  }
  out[2] = under;
}

const NO_DECO_KEYS = new Float64Array(0);

/** An instance's painter key: its queue row's, or a decoration's (top byte 255) as the stream merge took it. */
function instanceKey(word, sortKey, decoKeys) {
  return word >>> 24 === 255 ? Math.fround(decoKeys[word & 0xffffff]) : sortKey[word & 0xffffff];
}

/** The first instance from `from` whose key is `key` or more; `count` when there is none. */
function firstAtKey(rowWords, count, sortKey, decoKeys, key, from) {
  let lo = from | 0;
  let hi = count | 0;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (instanceKey(rowWords[mid], sortKey, decoKeys) < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const POSITION_GLSL = '  gl_Position = vec4(clip.xy, aInstDepth, 1.0);\n';
const POSITION_WGSL = '  out.position = vec4<f32>(clip.xy, aInstDepth, 1.0);\n';

/** The locals of the depth formula for a sprite at zIndex 0, from its foot (`terms`: uDepth). */
const depthText = (terms) => `  float band = 0.0;
  float painter = 0.0;
  float u = clamp((depthFootY * ${terms}.x - ${terms}.z) * ${terms}.w, 0.0, 1.0);
`;

/**
 * N-640: the halos' draw after the particles (haloPass.js) keeps the mark's depth with three changes. A halo stands at its
 * light's foot (preRenderEmit.c glow_row), not at its quad's lower edge, one floor step nearer, as pixelDepth.js
 * GLOW_IN_FRONT puts it, so its own lamp post does not hide it. One under zIndex 0 stands just short of the far end, so
 * what was drawn at depth 1 leaves it be and the particles' solid pixels still hide it. And none is left out for being far
 * from the particles: the entities' draw left every halo to this one.
 */
const HALO_NEARER = `  u = min(u + 1.0 / ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0, 1.0);\n`;
/** The depth of a halo under zIndex 0: GLSL's clip z (-1 to 1) and WGSL's (0 to 1), short of the far end. */
const HALO_UNDER_GLSL = '0.99996';
const HALO_UNDER_WGSL = '0.99998';

/**
 * instancedSprite.vert.glsl (before its indexed form: spriteIndexed.js) writing the sprite's place as its depth.
 * @param {string} source
 * @param {{ halo?: boolean }} [opts] `halo`: the halos' draw's (HALO_NEARER)
 */
export function placeMarkVertex(source, { halo = false } = {}) {
  const what = 'the place mark\'s sprite vertex shader';
  const declared = replaceOnce(source, 'uniform vec4 uTileWorld;\n',
    'uniform vec4 uTileWorld;\nuniform vec4 uDepth; // pixelDepth.js pixelDepthTerms\nuniform vec4 uZones; // placeMark.js entityZones; z: the entity count\n' +
    'uniform vec4 uParticles; // min x, min y, max x, max y of the world the particles are in\n', what);
  const foot = halo ? '' : `
  // An entity's sprite sorts by its lower edge (util/sortIndexByKey.js spriteSortFootY), a layer of a piece by its root.
  if (!weedPieceRow && aInstSlot < uZones.z && aInstAnchor != vec2(0.5, 1.0)) {
    vec2 edge = (vec2(0.5, aInstScale.y < 0.0 ? 0.0 : 1.0) - aInstAnchor) * aInstSize * aInstScale;
    depthFootY += edge.x * aInstRotCS.y + edge.y * aInstRotCS.x;
  }`;
  const cull = halo ? '' : `  // The circle round its picture, turned as it is; a sheared one always draws.
  vec2 middle = (aInstTrim.xy + 0.5 * aInstTrim.zw - aInstAnchor * aInstSize) * aInstScale;
  middle = vec2(middle.x * c - middle.y * s, middle.x * s + middle.y * c) + aInstXY;
  float reach = 0.5 * length(aInstTrim.zw * aInstScale);
  if (!isShear && (any(lessThan(middle + reach, uParticles.xy)) || any(greaterThan(middle - reach, uParticles.zw)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
  return replaceOnce(declared, POSITION_GLSL, `${POSITION_GLSL}${DEPTH_FOOT_GLSL}${foot}
${depthText('uDepth')}${halo ? HALO_NEARER : ''}  float instance = float(gl_InstanceID);
  gl_Position.z = instance < uZones.x ? ${halo ? HALO_UNDER_GLSL : '1.0'} : (instance >= uZones.y ? -1.0 : (${DEPTH_FORMULA_FACES}) * 2.0 - 1.0);
${cull}`, what);
}

/** placeMarkVertex for instancedSprite.wgsl. */
export function placeMarkWgsl(source, { halo = false } = {}) {
  const what = 'the place mark\'s sprite WGSL';
  let out = replaceOnce(source, '  uTileWorld: vec4<f32>,\n', '  uTileWorld: vec4<f32>,\n  uDepth: vec4<f32>,\n  uZones: vec4<f32>,\n  uParticles: vec4<f32>,\n', what);
  out = replaceOnce(out, '  @location(1) aInstXY: vec2<f32>,\n',
    '  @location(1) aInstXY: vec2<f32>,\n  @builtin(instance_index) weedInstance: u32,\n', what);
  const depth = depthText('uniforms.uDepth').replace(/^ {2}float /gm, '  let ');
  const foot = halo ? '' : `  if (!weedPieceRow && aInstSlot < uniforms.uZones.z && any(aInstAnchor != vec2<f32>(0.5, 1.0))) {
    let edge = (vec2<f32>(0.5, select(1.0, 0.0, aInstScale.y < 0.0)) - aInstAnchor) * aInstSize * aInstScale;
    depthFootY += edge.x * aInstRotCS.y + edge.y * aInstRotCS.x;
  }
`;
  const cull = halo ? '' : `  var middle = (aInstTrim.xy + 0.5 * aInstTrim.zw - aInstAnchor * aInstSize) * aInstScale;
  middle = vec2<f32>(middle.x * c - middle.y * s, middle.x * s + middle.y * c) + aInstXY;
  let reach = 0.5 * length(aInstTrim.zw * aInstScale);
  if (!isShear && (any(middle + reach < uniforms.uParticles.xy) || any(middle - reach > uniforms.uParticles.zw))) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  }
`;
  // The halo's u moves, so its declaration does too.
  const placed = halo ? depth.replace('  let u = ', '  var u = ') + HALO_NEARER : depth;
  return replaceOnce(out, POSITION_WGSL, `${POSITION_WGSL}${DEPTH_FOOT_WGSL}${foot}${placed}  let instance = f32(weedInstance);
  out.position.z = select(select(${DEPTH_FORMULA_FACES}, 0.0, instance >= uniforms.uZones.y), ${halo ? HALO_UNDER_WGSL : '1.0'}, instance < uniforms.uZones.x);
${cull}`, what);
}

/**
 * The depth written whatever it held, colour off, for the meshes after it; `on` false: back to what the sprites draw with.
 * WebGL writes no depth with the test off, so its test stays on and always passes; WebGPU's state says so itself.
 */
const depthOnlyStep = (on) => new RenderStep('weed-place-mark', (renderer) => {
  const gl = renderer.gl;
  if (gl) gl.depthFunc(on ? gl.ALWAYS : gl.LESS);
  renderer.colorMask.setMask(on ? 0 : 15);
});

/** A keyed batch's place mark: `host` goes after the batch's meshes in their container. */
export class PlaceMark {
  /**
   * @param {object} opts
   * @param {string} opts.label
   * @param {boolean} opts.webgpu
   * @param {object} opts.shaders the engine's shader sources (shaders.sprite; shaders.spriteVert and `fragment`)
   * @param {string} opts.fragment the batch's colour fragment shader (WebGL)
   * @param {string} opts.fragmentEntry the batch's colour fragment entry (WebGPU): the halos' draw's (N-640)
   * @param {string} opts.blendMode the batch's: the halos' draw's
   * @param {number} opts.poseBlock
   * @param {boolean} opts.gbuf whether the batch's geometries carry the G-buffer words
   * @param {Float32Array} opts.tileWorld
   * @param {object} opts.resources the batch's by-row resources; its uniform group is the mark's own
   * @param {import('../vendor/pixi.min.js').Geometry} opts.geometry the batch's, by row
   */
  constructor({ label, webgpu, shaders, fragment, fragmentEntry, blendMode, poseBlock, gbuf, tileWorld, resources, geometry }) {
    this._terms = new Float32Array(4);
    this._zones = new Float32Array([0, NO_ZONE, 0, 0]);
    this._particles = new Float32Array(4);
    this._uniforms = new UniformGroup({
      uTileWorld: { value: tileWorld, type: 'vec4<f32>' },
      uDepth: { value: this._terms, type: 'vec4<f32>' },
      uZones: { value: this._zones, type: 'vec4<f32>' },
      uParticles: { value: this._particles, type: 'vec4<f32>' },
    });
    const name = `${label}-place`;
    const program = webgpu
      ? { gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, PlaceMark._wgsl(shaders.sprite, poseBlock, gbuf), ENTITY_MARK_ENTRY, name, { poses: true }) }
      : { glProgram: glProgramFrom(GlProgram, PlaceMark._vertex(shaders.spriteVert, poseBlock, gbuf), entityMarkGlsl(fragment), name) };
    /** The program, for the setters of the batch's atlas and table. */
    this.shader = new Shader({ ...program, resources: { ...resources, uniforms: this._uniforms } });
    const state = new State();
    state.blend = false;
    state.depthTest = !webgpu;
    state.depthMask = true;
    state.culling = false;
    this._mesh = new Mesh({ geometry, shader: this.shader, state, label: name });
    this._mesh.cullable = false;
    /** The mark on the canvas: after the batch's meshes in their container. */
    this.host = new Container();
    this.host.label = name;
    this.host.visible = false;
    this.host.addChild(depthOnlyStep(true), this._mesh, depthOnlyStep(false));
    // N-665: the same draw into the unshaded target (lighting.js _renderUnshaded), before the unshaded particles.
    this._unshadedMesh = new Mesh({ geometry, shader: this.shader, state, label: `${name}-unshaded` });
    this._unshadedMesh.cullable = false;
    /** The mark in the unshaded target, in any view: shown with `show`, put in the target's frame by the lighting. */
    this.unshadedHost = new Container();
    this.unshadedHost.label = `${name}-unshaded`;
    this.unshadedHost.visible = false;
    this.unshadedHost.addChild(depthOnlyStep(true), this._unshadedMesh, depthOnlyStep(false));

    // N-640: the halos, drawn after the particles (haloPass.js), at the depth this mark gives them; colour on.
    const haloName = `${label}-halos`;
    const haloProgram = webgpu
      ? { gpuProgram: instancedSpriteIndexedGpuProgram(GpuProgram, PlaceMark._wgsl(shaders.sprite, poseBlock, gbuf, true), fragmentEntry, haloName, { poses: true }) }
      : { glProgram: glProgramFrom(GlProgram, PlaceMark._vertex(shaders.spriteVert, poseBlock, gbuf, true), fragment, haloName) };
    /** The halos' program, for the setters of the batch's atlas and table. */
    this.haloShader = new Shader({ ...haloProgram, resources: { ...resources, uniforms: this._uniforms } });
    const haloState = new State();
    haloState.blend = true;
    haloState.blendMode = blendMode;
    haloState.depthTest = true;
    haloState.depthMask = false;
    haloState.culling = false;
    /** The halos' draw: haloPass.js puts it after the particles and shows it with the mark. */
    this.haloMesh = new Mesh({ geometry, shader: this.haloShader, state: haloState, label: haloName });
    this.haloMesh.blendMode = blendMode;
    this.haloMesh.cullable = false;
    this.haloMesh.visible = false;
  }

  static _vertex(source, poseBlock, gbuf, halo = false) {
    const marked = placeMarkVertex(source, { halo });
    return spriteIndexedVertex(gbuf ? gbufAttributeGlsl(marked) : marked, { poseBlock });
  }

  static _wgsl(source, poseBlock, gbuf, halo = false) {
    const marked = placeMarkWgsl(source, { halo });
    const attributed = gbuf ? gbufAttributeWgsl(marked) : marked;
    return spriteRowsWgsl(spriteIndexedWgsl(halo ? attributed : entityMarkWgsl(attributed)), poseBlock);
  }

  /**
   * Shows the mark over this frame's geometry (the one the batch's mesh drew): in the unshaded target, and on the canvas
   * unless `canvas` is false (a view with pixel depth).
   * @param {import('../vendor/pixi.min.js').Geometry} geometry
   * @param {Float32Array} zones entityZones
   * @param {number} entityCount the pool's: a key under it is an entity's
   * @param {Float32Array} particles min x, min y, max x, max y of the world the particles are in
   * @param {boolean} [canvas=true]
   */
  show(geometry, zones, entityCount, particles, canvas = true) {
    const z = this._zones;
    z[0] = zones[0];
    z[1] = zones[1];
    z[2] = entityCount;
    this._particles.set(particles);
    this._uniforms.update();
    if (this._mesh.geometry !== geometry) this._mesh.geometry = geometry;
    if (this._unshadedMesh.geometry !== geometry) this._unshadedMesh.geometry = geometry;
    if (this.haloMesh.geometry !== geometry) this.haloMesh.geometry = geometry;
    this.host.visible = canvas;
    this.unshadedHost.visible = true;
  }

  hide() {
    this.host.visible = false;
    this.unshadedHost.visible = false;
    this.haloMesh.visible = false;
  }

  /** The view's floor span (pixelDepth.js pixelDepthTerms), the particles' own; before show. */
  setView(terms) {
    for (let k = 0; k < 4; k++) this._terms[k] = terms[k];
  }

  destroy() {
    this.host.destroy({ children: true });
    this.unshadedHost.destroy({ children: true });
    this.shader.destroy();
    this.haloMesh.destroy();
    this.haloShader.destroy();
  }
}
