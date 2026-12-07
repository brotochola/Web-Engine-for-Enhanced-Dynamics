/**
 * Pixi v8 Mesh GPU bind groups 0/1. Required on every custom GpuProgram
 * even when the shader does not read them (mesh pipe always binds them).
 */

export function isWgslSource(source) {
  return typeof source === 'string' && /@(vertex|fragment|compute)\b/.test(source);
}

export function gpuProgramFromWgsl(GpuProgram, source, name, fragEntry = 'mainFrag') {
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: fragEntry },
  });
}

/** Pixi 8.20 layout is VERTEX|FRAGMENT but still sampleType float. Override for rgba32float LUT. */
export function gpuStageVF() {
  const S = globalThis.GPUShaderStage;
  return S ? S.VERTEX | S.FRAGMENT : 3;
}
export function gpuStageF() {
  const S = globalThis.GPUShaderStage;
  return S ? S.FRAGMENT : 2;
}

/**
 * N-303 CR-18: a program's bind layout with Pixi's two first groups, as every engine program declares them (group 0 the
 * global uniforms, group 1 the mesh's local uniforms), and `group2`, its own resources, when it has any. An array, as
 * Pixi's ProgramLayout is: since 8.23 its encoder sets the groups from 0 to `layout.length` (an object set none).
 */
export function pixiGroupsLayout(group2) {
  const layout = [{ globalUniforms: 0 }, { localUniforms: 0 }];
  if (group2 !== undefined) layout[2] = group2;
  return layout;
}

/** pixiGroupsLayout's two groups in a gpuLayout: a uniform buffer each, seen by both stages. */
export function pixiGroupsGpuLayout() {
  const vf = gpuStageVF();
  return [
    [{ binding: 0, visibility: vf, buffer: { type: 'uniform' } }],
    [{ binding: 0, visibility: vf, buffer: { type: 'uniform' } }],
  ];
}

/**
 * The light pass (lightingBasic.wgsl). `faces`: the face map at binding 4 (DX-FACES, DX-MAPS); `sunMap`: the sun's shadow
 * map at binding 5 (DX-SHADOW3D), both read with textureLoad.
 */
export function lightingGpuProgram(
  GpuProgram, source, name, faces = false, sunMap = false, lampMap = false, ids = false, walls = false, floorNormals = false,
) {
  const vf = gpuStageVF();
  const f = gpuStageF();
  return GpuProgram.from({
    name,
    vertex: { source, entryPoint: 'mainVert' },
    fragment: { source, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout({
      uLightData: 0,
      uniforms: 1,
      // 2 and 3 free (the shadows' layer's map and sampler until E-531).
      ...(faces ? { uFaceMap: 4 } : {}),
      ...(sunMap ? { uSunMap: 5 } : {}),
      // DX-SHADOW3D (F7): the lamps' shadow map.
      ...(lampMap ? { uLampMap: 6 } : {}),
      // DX-GBUF: the G-buffer's entity ids map (faceMap.js FACE_IDS_SELF), with the faces.
      ...(faces && ids ? { uFaceIds: 7 } : {}),
      // OL-4: the walls' rows (lampWallRow.js); binding 8 is the light tiles' (lightTiles.js).
      ...(faces && ids && walls ? { uWallRows: 9 } : {}),
      // DX-FLOORNORMALS: the floor's relief (floorNormals.js), with the faces.
      ...(faces && floorNormals ? { uFloorNormals: 10 } : {}),
    }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        {
          binding: 0,
          visibility: f,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false },
        },
        { binding: 1, visibility: vf, buffer: { type: 'uniform' } },
        ...(faces
          ? [{ binding: 4, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(sunMap
          ? [{ binding: 5, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(lampMap
          ? [{ binding: 6, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(faces && ids
          ? [{ binding: 7, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(faces && ids && walls
          ? [{ binding: 9, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
        ...(faces && floorNormals
          ? [{ binding: 10, visibility: f, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } }]
          : []),
      ],
    ],
  });
}

/**
 * @param {boolean} [scene] DX-POST: a SCREEN pass that reads uScene too, at binding 3 of group 2 (wgslPrelude)
 * @param {boolean} [gbuf] DX-GBUFSHADER: one that reads the G-buffer too (uGbufFace, uGbufIds) at the next two bindings
 */
/**
 * A look's program: its uniforms (binding 0), uTexture (1) and uSampler (2), then the textures it reads besides, in the
 * prelude's order (buildLookPrelude): uScene, uSource (DX-LAYERPASSES), the G-buffer's maps.
 * @param {{ scene?: boolean, source?: boolean, gbuf?: boolean }} [reads]
 */
export function lookGpuProgram(GpuProgram, fragmentSource, name, vertexSource, reads = {}) {
  if (!vertexSource) {
    throw new Error(
      'WeedJS: Fullscreen look vertex WGSL was not loaded before look program creation.'
    );
  }
  const vf = gpuStageVF();
  const f = gpuStageF();
  const extra = [];
  if (reads.scene) extra.push('uScene');
  if (reads.source) extra.push('uSource');
  if (reads.gbuf) extra.push('uGbufFace', 'uGbufIds');
  return GpuProgram.from({
    name,
    vertex: { source: vertexSource, entryPoint: 'mainVert' },
    fragment: { source: fragmentSource, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout({
      customUniforms: 0, uTexture: 1, uSampler: 2,
      ...Object.fromEntries(extra.map((resource, i) => [resource, 3 + i])),
    }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
        { binding: 2, visibility: f, sampler: { type: 'filtering' } },
        ...extra.map((_, i) => (
          { binding: 3 + i, visibility: f, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } }
        )),
      ],
    ],
  });
}
