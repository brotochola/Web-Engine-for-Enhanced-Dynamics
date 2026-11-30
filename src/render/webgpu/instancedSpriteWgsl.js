import { gpuStageF, gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './pixiMeshWgsl.js';
import { ANIM_CLIPS_BINDING, POSES_BINDING, gbufWordFromStaticsWgsl } from '../spriteIndexed.js';
import { MAPS_TABLE_BINDING } from '../twinTexel.js';
import { OPAQUE_RECTS_BINDING } from '../opaquePass.js';

export function instancedSpriteShadowGpuProgram(GpuProgram, source, name) {
  if (!source) {
    throw new Error('WeedJS: Shadow sprite WGSL was not loaded before GpuProgram creation.');
  }
  const vf = gpuStageVF();
  const f = gpuStageF();
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout({ uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3 }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: vf,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
      ],
    ],
  });
}

/**
 * DX-SHADOW3D: the sun map's programs and the renders' solids (sunShadowMap.js sunMapWgsl / sunMapColumnsWgsl): the
 * shadow program's bindings, the atlas readable from the vertex stage (a column reads its cell's alpha there) and, with
 * `maps`, the atlas's twin page as binding 5 (a column's height); with `lampTiles` (F7, the lamps' map, lampShadowMap.js)
 * the tiles' lamps as binding 6; with `statics` (E-395, a map over keyed caster rows, spriteIndexedWgsl) the statics as
 * binding 4, a read-only storage buffer.
 * @param {string} fragEntry 'mainFragMap' (the map: the height), 'mainFragLamp' (the lamps' map) or 'mainFrag' (the
 *   shadows' layer)
 */
export function sunShadowGpuProgram(GpuProgram, source, fragEntry, name, { maps = false, lampTiles = false, statics = false } = {}) {
  if (!source) {
    throw new Error('WeedJS: Shadow sprite WGSL was not loaded before GpuProgram creation.');
  }
  const vf = gpuStageVF();
  const f = gpuStageF();
  const group2 = { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3 };
  if (maps) {
    group2.uMaps = 5;
    // DX-SHADOW3D: the renders' footprints, which the columns sweep north to (sunShadowMap.js FOOTPRINT_WGSL).
    group2.uFoot = 7;
    // E-496: the maps table, each frame's window in the twin page (twinTexel.js MAPS_TABLE_WGSL).
    group2.uMapsLut = MAPS_TABLE_BINDING;
  }
  if (lampTiles) group2.uLampTiles = 6;
  if (statics) {
    group2.uStatics = 4;
    // DX-GPUANIM phase 4: the clip table the statics' animation records are read with (spriteIndexed.js weedAnimTex).
    group2.uAnimClips = ANIM_CLIPS_BINDING;
  }
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: vf,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
        ...(statics ? [{ binding: 4, visibility: vf, buffer: { type: 'read-only-storage' } }] : []),
        ...(maps
          ? [{ binding: 5, visibility: vf, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(lampTiles
          ? [{ binding: 6, visibility: vf, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(maps
          ? [{ binding: 7, visibility: vf, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(maps ? [mapsTableBinding(vf)] : []),
        ...(statics ? [animClipsBinding(vf)] : []),
      ],
    ],
  });
}

/** DX-GPUANIM phase 4: the clip table as group 2's ANIM_CLIPS_BINDING, read in the vertex stage (spriteIndexed.js). */
function animClipsBinding(vf) {
  return { binding: ANIM_CLIPS_BINDING, visibility: vf, buffer: { type: 'read-only-storage' } };
}

/** DX-MAPS: the atlas's twin page as group 2's binding 5, read by textureLoad in the fragment (the face pass). */
function mapsBinding(f) {
  return { binding: 5, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } };
}

/** E-496: the maps table as group 2's MAPS_TABLE_BINDING, read in the vertex stage (twinTexel.js twinWindow). */
function mapsTableBinding(vf) {
  return { binding: MAPS_TABLE_BINDING, visibility: vf, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } };
}

/**
 * The sprite program. With `maps`, the face pass's form (faceMap.js faceMapWgsl): the atlas's twin page as group 2's
 * binding 5, which an explicit layout must name or the pipeline fails its validation.
 */
export function instancedSpriteGpuProgram(GpuProgram, source, fragEntry, name, { maps = false } = {}) {
  if (!source) {
    throw new Error(
      'WeedJS: Instanced sprite WGSL was not loaded before GpuProgram creation.'
    );
  }
  const vf = gpuStageVF();
  const f = gpuStageF();
  const group2 = { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3 };
  if (maps) {
    group2.uMaps = 5;
    group2.uMapsLut = MAPS_TABLE_BINDING;
  }
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: vf,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
        ...(maps ? [mapsBinding(f), mapsTableBinding(vf)] : []),
      ],
    ],
  });
}

/**
 * E-569: the opaque pass's program (opaquePass.js opaqueVertexWgsl, opaqueFragmentWgsl), the sprite program's bindings and
 * the batch's pose stream as group 2's binding 4, a read-only storage buffer; with `keyed` (opaqueSlotsVertexWgsl, a keyed
 * frame drawn by its pose stream) the statics at binding 4 as the indexed program has them, then the pose stream at 5 and
 * the slot stream at 6; E-567: with `poses` too (a keyed frame drawn by queue row: its pose stream holds each slot's queue
 * row), the queue's pose columns at POSES_BINDING. E-576: with `inner` (opaquePass.js opaqueInnerWgsl, the inner draw),
 * the frames' solid rectangles at OPAQUE_RECTS_BINDING and the atlas readable from the vertex stage too (its size and
 * levels).
 */
export function instancedSpriteOpaqueGpuProgram(GpuProgram, source, name, { keyed = false, poses = false, inner = false } = {}) {
  if (!source) {
    throw new Error('WeedJS: Instanced sprite WGSL was not loaded before GpuProgram creation.');
  }
  const vf = gpuStageVF();
  const f = gpuStageF();
  const group2 = keyed
    ? { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3, uStatics: 4, uOpPoses: 5, uOpSlots: 6 }
    : { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3, uOpPoses: 4 };
  const rows = keyed && poses;
  if (rows) group2.uPoses = POSES_BINDING;
  if (inner) group2.uOpRects = OPAQUE_RECTS_BINDING;
  if (keyed) group2.uAnimClips = ANIM_CLIPS_BINDING;
  const storage = (binding) => ({ binding, visibility: vf, buffer: { type: 'read-only-storage' } });
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: inner ? vf : f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: vf,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
        ...(keyed ? [storage(4), storage(5), storage(6)] : [storage(4)]),
        ...(rows ? [storage(POSES_BINDING)] : []),
        ...(inner ? [storage(OPAQUE_RECTS_BINDING)] : []),
        ...(keyed ? [storage(ANIM_CLIPS_BINDING)] : []),
      ],
    ],
  });
}

/**
 * E-162: the indexed sprite program (spriteIndexed.js spriteIndexedWgsl), the sprite program's bindings and the
 * statics as group 2's binding 4, a read-only storage buffer; with `maps` the atlas's twin page as binding 5. E-567:
 * with `poses` (spriteRowsWgsl, a keyed frame drawn by queue row) the queue's pose columns at POSES_BINDING, read-only
 * storage too.
 */
export function instancedSpriteIndexedGpuProgram(GpuProgram, source, fragEntry, name, { maps = false, poses = false } = {}) {
  if (!source) {
    throw new Error('WeedJS: Instanced sprite WGSL was not loaded before GpuProgram creation.');
  }
  // E-455 step 3: one that reads the G-buffer words takes a statics frame's word from its statics row.
  source = gbufWordFromStaticsWgsl(source);
  const vf = gpuStageVF();
  const f = gpuStageF();
  const group2 = { uTexture: 0, uSampler: 1, uTexLut: 2, uniforms: 3, uStatics: 4, uAnimClips: ANIM_CLIPS_BINDING };
  if (maps) {
    group2.uMaps = 5;
    group2.uMapsLut = MAPS_TABLE_BINDING;
  }
  if (poses) group2.uPoses = POSES_BINDING;
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
    layout: pixiGroupsLayout(group2),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: f, sampler: { type: 'filtering' } },
        {
          binding: 2,
          visibility: vf,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 3, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 4, visibility: vf, buffer: { type: 'read-only-storage' } },
        ...(maps ? [mapsBinding(f), mapsTableBinding(vf)] : []),
        ...(poses ? [{ binding: POSES_BINDING, visibility: vf, buffer: { type: 'read-only-storage' } }] : []),
        animClipsBinding(vf),
      ],
    ],
  });
}
