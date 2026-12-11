/**
 * The finished picture of a GPU particle look layer that stands among the entities (pixi/sortedParticles.js), drawn over
 * the canvas once: each pixel at the depth of the particles it shows, whose places gpuParticleDepth.js's PLACES pass left
 * in a smaller texture (their sum by cover, and their cover). Two draws: the solid pixels (alpha 0.5 and up), which write
 * their depth, so what stands behind them hides, and the others, which test it. A layer that does not blend 'normal' has
 * no solid pixels.
 *
 * A look may colour a pixel no particle covered (a blur, an outline): it takes the places round it, and past two of their
 * texels (PLACES_SCALE) from any, the floor under it.
 */
import { Buffer, BufferUsage, Geometry, GlProgram, GpuProgram, Mesh, Shader, State, UniformGroup } from '../vendor/pixi.min.js';
import { PIXI_GROUPS_WGSL } from './shaderChunks.js';
import { glProgramFrom } from './webgl/glProgram.js';
import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { FLOOR_VIEW, PLACES_SCALE, particleDepthText } from './gpuParticleDepth.js';

/** The cover under which a texel says nothing about its place (a 16-bit float's sum of nearly nothing). */
const MIN_COVER = 1 / 512;
/** A solid pixel's least alpha; 2: a layer without solid pixels. */
const SOLID_FROM = 0.5;

const VERTEX_GLSL = `#version 300 es
in vec2 aUV;
uniform mat3 uProjectionMatrix;
uniform vec4 uPicture; // the canvas in px, the zIndex band, the view's height in floor places
out vec2 vUV;

void main() {
  vec3 clip = uProjectionMatrix * vec3(aUV * uPicture.xy, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vUV = aUV;
}
`;

const fragmentGlsl = (solid) => {
  const { locals, depth } = particleDepthText('float', 'place', 'uPicture.z');
  return `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTexture; // premultiplied
uniform highp sampler2D uPlaces; // the particles' places from the middle of the view, by cover, and their cover
uniform vec4 uPicture;
uniform float uSolidFrom;
uniform vec4 uColor; // the mesh's group colour: its alpha is the layer's
out vec4 finalColor;

void main() {
  finalColor = texture(uTexture, vUV) * uColor.a;
  if (finalColor.a ${solid ? '<' : '>='} uSolidFrom || finalColor == vec4(0.0)) discard;
  vec2 texel = 1.0 / vec2(textureSize(uPlaces, 0));
  vec2 at = vUV * uPicture.xy * ${PLACES_SCALE} * texel;
  vec2 sum = textureLod(uPlaces, at, 0.0).xy;
  if (sum.y < ${MIN_COVER}) {
    for (int k = 0; k < 9; k++) sum += textureLod(uPlaces, at + vec2(k % 3 - 1, k / 3 - 1) * texel, 0.0).xy;
  }
  float place = clamp(0.5 + (sum.y < ${MIN_COVER} ? (vUV.y - 0.5) * uPicture.w : sum.x / sum.y), 0.0, 1.0);
${locals}  gl_FragDepth = ${depth};
}
`;
};

const wgslSource = () => {
  const { locals, depth } = particleDepthText('let', 'place', 'uniforms.uPicture.z');
  const entry = (name, drop) => `
@fragment
fn ${name}(in: VertexOut) -> PictureOut {
  let c = textureSample(uTexture, uSampler, in.vUV) * localUniforms.uColor.a;
  if (c.a ${drop} uniforms.uSolidFrom || all(c == vec4<f32>(0.0))) { discard; }
  return PictureOut(c, pictureDepth(in.vUV));
}
`;
  return `${PIXI_GROUPS_WGSL}
struct PictureUniforms {
  uPicture: vec4<f32>, // the canvas in px, the zIndex band, the view's height in floor places
  uSolidFrom: f32,
}
@group(2) @binding(0) var uTexture: texture_2d<f32>; // premultiplied
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uPlaces: texture_2d<f32>; // the particles' places from the middle of the view, by cover, and their cover
@group(2) @binding(3) var uPlacesSampler: sampler;
@group(2) @binding(4) var<uniform> uniforms: PictureUniforms;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aUV: vec2<f32>) -> VertexOut {
  let clip = globalUniforms.uProjectionMatrix * vec3<f32>(aUV * uniforms.uPicture.xy, 1.0);
  return VertexOut(vec4<f32>(clip.xy, 0.0, 1.0), aUV);
}

struct PictureOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
}

fn pictureDepth(uv: vec2<f32>) -> f32 {
  let texel = 1.0 / vec2<f32>(textureDimensions(uPlaces));
  let at = uv * uniforms.uPicture.xy * ${PLACES_SCALE} * texel;
  var sum = textureSampleLevel(uPlaces, uPlacesSampler, at, 0.0).xy;
  if (sum.y < ${MIN_COVER}) {
    for (var k = 0; k < 9; k++) { sum += textureSampleLevel(uPlaces, uPlacesSampler, at + vec2<f32>(vec2<i32>(k % 3 - 1, k / 3 - 1)) * texel, 0.0).xy; }
  }
  var mean = (uv.y - 0.5) * uniforms.uPicture.w;
  if (sum.y >= ${MIN_COVER}) { mean = sum.x / sum.y; }
  let place = clamp(0.5 + mean, 0.0, 1.0);
${locals}  return ${depth};
}
${entry('mainFragSolid', '<')}${entry('mainFragSoft', '>=')}`;
};

function pictureGpuProgram(source, entryPoint, name) {
  const vf = gpuStageVF();
  const f = gpuStageF();
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint },
    layout: pixiGroupsLayout({ uTexture: 0, uSampler: 1, uPlaces: 2, uPlacesSampler: 3, uniforms: 4 }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        { binding: 2, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 3, visibility: f, sampler: { type: 'filtering' } },
        { binding: 4, visibility: vf, buffer: { type: 'uniform' } },
      ],
    ],
  });
}

/** One look layer's picture among the entities: `solid` and `soft`, its two meshes. */
export class PlacedPicture {
  /**
   * @param {boolean} webgpu
   * @param {string} label
   * @param {import('../vendor/pixi.min.js').TextureSource} empty what both textures are until setTextures
   */
  constructor(webgpu, label, empty) {
    this._view = new Float32Array(4);
    this._uniforms = new UniformGroup({
      uPicture: { value: this._view, type: 'vec4<f32>' },
      uSolidFrom: { value: SOLID_FROM, type: 'f32' },
    });
    this._resources = { uTexture: empty, uSampler: empty.style, uPlaces: empty, uPlacesSampler: empty.style, uniforms: this._uniforms };
    this._geometry = new Geometry({
      attributes: { aUV: { buffer: new Buffer({ data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), usage: BufferUsage.VERTEX }), format: 'float32x2' } },
      indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
    const source = webgpu ? wgslSource() : '';
    this.solid = this._mesh(webgpu, source, true, `${label}-solid`);
    this.soft = this._mesh(webgpu, source, false, `${label}-soft`);
    this._texture = empty;
    this._places = empty;
  }

  _mesh(webgpu, source, solid, name) {
    const program = webgpu
      ? { gpuProgram: pictureGpuProgram(source, solid ? 'mainFragSolid' : 'mainFragSoft', name) }
      : { glProgram: glProgramFrom(GlProgram, VERTEX_GLSL, fragmentGlsl(solid), name) };
    const state = new State();
    state.blend = true;
    state.depthTest = true;
    state.depthMask = solid;
    state.culling = false;
    const mesh = new Mesh({ geometry: this._geometry, shader: new Shader({ ...program, resources: { ...this._resources } }), state, label: name });
    mesh.cullable = false;
    mesh.visible = false;
    return mesh;
  }

  /** The picture and its places (TextureSources); both the empty one before either is destroyed. */
  setTextures(texture, places) {
    if (texture === this._texture && places === this._places) return;
    this._texture = texture;
    this._places = places;
    for (const mesh of [this.solid, this.soft]) {
      const resources = mesh.shader.resources;
      resources.uTexture = texture;
      resources.uSampler = texture.style;
      resources.uPlaces = places;
      resources.uPlacesSampler = places.style;
    }
  }

  /**
   * This frame's view and look.
   * @param {Float32Array} floorView FLOOR_VIEW: the span the places are in, and the zIndex band the layer stands in
   * @param {number} canvasW
   * @param {number} canvasH
   * @param {number} viewHeight the view's height in world px
   * @param {string} blend the layer's blend mode
   * @param {number} alpha
   */
  show(floorView, canvasW, canvasH, viewHeight, blend, alpha) {
    const view = this._view;
    view[0] = canvasW;
    view[1] = canvasH;
    view[2] = floorView[FLOOR_VIEW.BAND];
    view[3] = viewHeight * floorView[0] * floorView[3];
    const solid = blend === 'normal';
    this._uniforms.uniforms.uSolidFrom = solid ? SOLID_FROM : 2;
    this._uniforms.update();
    this.solid.visible = solid;
    this.soft.visible = true;
    for (const mesh of [this.solid, this.soft]) {
      if (mesh.blendMode !== blend) mesh.blendMode = blend;
      mesh.alpha = alpha;
    }
  }

  hide() {
    this.solid.visible = false;
    this.soft.visible = false;
  }

  destroy() {
    for (const mesh of [this.solid, this.soft]) {
      mesh.shader.destroy();
      mesh.destroy();
    }
    this._geometry.destroy(true);
  }
}
