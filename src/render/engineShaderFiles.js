/**
 * N-303 CR-17: the engine shader files the renderer fetches at boot, as `[key, file]` pairs: each file under
 * /src/shaders/ lands in the worker's `_engineShaders[key]`. A bundle embeds every one of them
 * (tests/node/bundleEngineShaders.test.js).
 */
export const ENGINE_SHADERS_WGSL = [
  ['sprite', 'instancedSprite.wgsl'],
  ['shadowWgsl', 'instancedSpriteShadow.wgsl'],
  ['lfSplat', 'lfSplat.wgsl'],
  ['lfLightSplat', 'lfLightSplat.wgsl'],
  ['lookVert', 'fullscreenLook.vert.wgsl'],
  ['lightingFrag', 'lightingBasic.wgsl'],
  ['colliderFill', 'colliderFill.wgsl'],
  ['meshUvFill', 'meshUvFill.wgsl'],
  ['tilemapGid', 'tilemapGid.wgsl'],
  // DX-FLOORNORMALS: a tilemap's relief, and a tiling or static layer's picture's, for the floor normal target.
  ['tilemapGidNormal', 'tilemapGidNormal.wgsl'],
  ['floorPictureNormal', 'floorPictureNormal.wgsl'],
  ['decalTile', 'decalTile.wgsl'],
  // DX-GPUDECALS: a stamp into a decal page; the fragment's text is joined to the vertex's (and to the GPU particles'
  // landing pass), so it has a key of its own.
  ['decalStamp', 'decalStamp.wgsl'],
  ['decalStampFragWgsl', 'decalStampFrag.wgsl'],
];

/** WebGL's; the additive sprite variant is made from `spriteFrag` once it arrives (shaderVariants.js). */
export const ENGINE_SHADERS_GLSL = [
  ['spriteVert', 'instancedSprite.vert.glsl'],
  ['shadowVert', 'instancedSpriteShadow.vert.glsl'],
  ['spriteFrag', 'instancedSprite.frag.glsl'],
  ['lfSplatVert', 'lfSplat.vert.glsl'],
  ['lfSplatFrag', 'lfSplat.frag.glsl'],
  ['lfLightSplatVert', 'lfLightSplat.vert.glsl'],
  ['lfLightSplatFrag', 'lfLightSplat.frag.glsl'],
  ['lookVert', 'fullscreenLook.vert.glsl'],
  ['faceFrag', 'faceMap.frag.glsl'],
  ['sunMapFrag', 'sunShadowMap.frag.glsl'],
  ['lightingFrag', 'lightingBasic.frag.glsl'],
  ['colliderFillVert', 'colliderFill.vert.glsl'],
  ['colliderFillFrag', 'colliderFill.frag.glsl'],
  ['meshUvFillVert', 'meshUvFill.vert.glsl'],
  ['meshUvFillFrag', 'meshUvFill.frag.glsl'],
  ['tilemapGidVert', 'tilemapGid.vert.glsl'],
  ['tilemapGidFrag', 'tilemapGid.frag.glsl'],
  ['tilemapGidNormalFrag', 'tilemapGidNormal.frag.glsl'],
  ['floorPictureNormalVert', 'floorPictureNormal.vert.glsl'],
  ['floorPictureNormalFrag', 'floorPictureNormal.frag.glsl'],
  ['decalTileVert', 'decalTile.vert.glsl'],
  ['decalTileFrag', 'decalTile.frag.glsl'],
  ['decalStampVert', 'decalStamp.vert.glsl'],
  ['decalStampFrag', 'decalStamp.frag.glsl'],
];

/** GPU particle layers' (LAYER_KIND.PARTICLES), fetched only in a scene that has one. */
export const PARTICLE_SHADERS_WGSL = [['gpuParticle', 'gpuParticle.wgsl']];
export const PARTICLE_SHADERS_GLSL = [
  ['gpuParticleVert', 'gpuParticle.vert.glsl'],
  ['gpuParticleFrag', 'gpuParticle.frag.glsl'],
];
